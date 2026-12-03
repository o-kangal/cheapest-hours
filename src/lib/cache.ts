// Edge cache rules of the price proxy (SPEC §4.7). Pure: the caller passes the clock in.

/** A day with prices is final once the auction is published, so it stays fresh for a day. */
export const FRESH_SECONDS_WITH_PRICES = 24 * 60 * 60;

/** A day without prices may be published any minute, so it is asked for again soon. */
export const FRESH_SECONDS_WITHOUT_PRICES = 5 * 60;

/**
 * How long the edge keeps a copy after it was stored. Past its freshness the copy is only served
 * when the upstream fails, so a rate-limited upstream does not break the page. Four days cover
 * every date the proxy serves (yesterday to the day after tomorrow).
 */
export const KEEP_SECONDS = 4 * 24 * 60 * 60;

/** Browser cache lifetime of a stale copy served because the upstream failed. */
export const STALE_SERVE_SECONDS = 60;

/** Seconds the browser should wait before asking again after the upstream rate-limited us. */
export const RETRY_AFTER_SECONDS = 60;

export function freshSeconds(hasPrices: boolean): number {
  return hasPrices ? FRESH_SECONDS_WITH_PRICES : FRESH_SECONDS_WITHOUT_PRICES;
}

/**
 * Whole seconds a copy stored at `storedAtMs` with the given lifetime stays fresh at `nowMs`;
 * 0 when it is stale. A stored time in the future (clock skew between locations) counts as now.
 */
export function remainingFreshSeconds(
  storedAtMs: number,
  lifetimeSeconds: number,
  nowMs: number,
): number {
  const ageSeconds = Math.max(0, (nowMs - storedAtMs) / 1000);
  return Math.max(0, Math.floor(lifetimeSeconds - ageSeconds));
}

/** When a stored copy was made and how long it stays fresh: kept beside the body in both stores. */
export interface StoredMeta {
  readonly storedAtMs: number;
  readonly freshSeconds: number;
}

/**
 * Validates the metadata of a stored copy. Copies written by an older deploy, or damaged ones,
 * yield null and are ignored.
 */
export function parseStoredMeta(value: unknown): StoredMeta | null {
  if (typeof value !== 'object' || value === null) return null;
  const { storedAtMs, freshSeconds: lifetime } = value as Record<string, unknown>;
  if (typeof storedAtMs !== 'number' || !Number.isFinite(storedAtMs)) return null;
  if (typeof lifetime !== 'number' || !Number.isFinite(lifetime) || lifetime <= 0) return null;
  return { storedAtMs, freshSeconds: lifetime };
}

/** The most recently stored of the given copies, or null when there is none. */
export function newest<T extends StoredMeta>(...copies: readonly (T | null)[]): T | null {
  let found: T | null = null;
  for (const copy of copies) {
    if (copy && (found === null || copy.storedAtMs > found.storedAtMs)) found = copy;
  }
  return found;
}
