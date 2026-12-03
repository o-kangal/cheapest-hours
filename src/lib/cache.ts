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
