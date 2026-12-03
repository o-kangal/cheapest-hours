import { toHourly, type HourPrice } from './lib/prices';
import { addDays, berlinDate } from './lib/time';
import { parsePriceSeries } from './lib/upstream';

/**
 * Why today is shown instead of tomorrow: tomorrow has no prices yet, or they could not be
 * loaded. `null` when tomorrow is shown.
 */
export type Fallback = 'unpublished' | 'unavailable' | null;

export type DayResult =
  | {
      readonly kind: 'ok';
      readonly date: string;
      readonly fallback: Fallback;
      readonly hours: HourPrice[];
    }
  | { readonly kind: 'empty'; readonly date: string }
  | { readonly kind: 'error'; readonly message: string };

const TIMEOUT_MS = 10_000;

/** Wait before the one retry of a failed request. */
export const RETRY_DELAY_MS = 2_000;

class LoadError extends Error {
  /** True when asking again soon may succeed: a network error or a 5xx from the server. */
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

async function fetchHours(date: string): Promise<HourPrice[]> {
  let response: Response;
  try {
    response = await fetch(`/api/prices?date=${encodeURIComponent(date)}`, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    // A timeout is not retried: the server already had its chance, and the page would hang.
    const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
    throw new LoadError(
      'The server could not be reached. Check your connection and try again.',
      !timedOut,
    );
  }

  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = isRecord(body) && typeof body['error'] === 'string' ? ` ${body['error']}` : '';
    throw new LoadError(
      `Prices could not be loaded (${response.status}).${detail}`,
      response.status >= 500,
    );
  }

  // Our own proxy, but still checked: a bad deploy should show an error, not a broken chart.
  const points = isRecord(body)
    ? parsePriceSeries(body['unixSeconds'], body['priceEurPerMwh'])
    : null;
  if (points === null) {
    throw new LoadError('The server sent prices in an unexpected format.', false);
  }
  return toHourly(points);
}

/** `fetchHours` with one retry after `retryDelayMs` when the failure may be temporary. */
async function fetchHoursWithRetry(date: string, retryDelayMs: number): Promise<HourPrice[]> {
  try {
    return await fetchHours(date);
  } catch (error) {
    if (!(error instanceof LoadError) || !error.retryable) throw error;
    await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    return fetchHours(date);
  }
}

/**
 * Tomorrow's prices when they are published, otherwise today's (SPEC §4.1). When tomorrow cannot
 * be loaded even after a retry, today's are shown too, so a passing upstream problem does not
 * leave the page empty. `nowMs` decides which Berlin day is "today", so callers and tests
 * control the clock.
 */
export async function loadDay(nowMs: number, retryDelayMs = RETRY_DELAY_MS): Promise<DayResult> {
  const today = berlinDate(nowMs);
  const tomorrow = addDays(today, 1);
  let fallback: Exclude<Fallback, null>;
  let tomorrowError: LoadError | null = null;
  try {
    const tomorrowHours = await fetchHoursWithRetry(tomorrow, retryDelayMs);
    if (tomorrowHours.length > 0) {
      return { kind: 'ok', date: tomorrow, fallback: null, hours: tomorrowHours };
    }
    fallback = 'unpublished';
  } catch (error) {
    if (!(error instanceof LoadError)) throw error;
    tomorrowError = error;
    fallback = 'unavailable';
  }

  try {
    const todayHours = await fetchHoursWithRetry(today, retryDelayMs);
    if (todayHours.length > 0) return { kind: 'ok', date: today, fallback, hours: todayHours };
    // "Nothing published" is only true when tomorrow answered too.
    if (tomorrowError) return { kind: 'error', message: tomorrowError.message };
    return { kind: 'empty', date: today };
  } catch (error) {
    if (error instanceof LoadError) return { kind: 'error', message: error.message };
    throw error;
  }
}
