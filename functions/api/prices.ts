// GET /api/prices?date=YYYY-MM-DD → one Berlin day of DE-LU day-ahead prices (SPEC §4.7).
// Energy-Charts does not allow cross-origin requests from browsers, so the page asks this
// function instead. It rate-limits quickly, and the Cloudflare addresses we fetch from are shared
// with other sites, so copies are kept in two places: the edge cache of each location (fast, but
// local to it) and Workers KV (shared by every location). A stale copy covers upstream failures.
import {
  KEEP_SECONDS,
  RETRY_AFTER_SECONDS,
  STALE_SERVE_SECONDS,
  type StoredMeta,
  freshSeconds,
  newest,
  parseStoredMeta,
  remainingFreshSeconds,
} from '../../src/lib/cache';
import { isServedDate, parseDateParam, parseUpstream } from '../../src/lib/upstream';

interface Env {
  /** Days with prices, keyed `prices:<date>`; bound in the Pages project settings (docs/deploy.md). */
  readonly PRICES: KVNamespace;
}

const UPSTREAM = 'https://api.energy-charts.info/price';

// Headers of the copy kept in the edge cache; they never reach the browser.
const STORED_AT = 'X-Stored-At';
const FRESH_SECONDS = 'X-Fresh-Seconds';

function json(
  body: unknown,
  status: number,
  cacheSeconds = 0,
  extraHeaders: Record<string, string> = {},
): Response {
  return withHeaders(JSON.stringify(body), status, cacheSeconds, extraHeaders);
}

function withHeaders(
  body: string,
  status: number,
  cacheSeconds: number,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(body, {
    status,
    headers: {
      ...extraHeaders,
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheSeconds > 0 ? `public, max-age=${cacheSeconds}` : 'no-store',
      // public/_headers covers static files only; Function responses set their own.
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

interface StoredDay extends StoredMeta {
  readonly body: string;
}

async function readCached(cacheKey: Request): Promise<StoredDay | null> {
  const cached = await caches.default.match(cacheKey);
  if (!cached) return null;
  const meta = parseStoredMeta({
    storedAtMs: Number(cached.headers.get(STORED_AT)),
    freshSeconds: Number(cached.headers.get(FRESH_SECONDS)),
  });
  return meta && { ...meta, body: await cached.text() };
}

function writeCached(context: EventContext<Env, string, unknown>, key: Request, day: StoredDay) {
  const stored = withHeaders(day.body, 200, KEEP_SECONDS, {
    [STORED_AT]: String(day.storedAtMs),
    [FRESH_SECONDS]: String(day.freshSeconds),
  });
  context.waitUntil(caches.default.put(key, stored));
}

/** KV is a second line: when it fails, the proxy carries on as if it held nothing. */
async function readStored(env: Env, key: string): Promise<StoredDay | null> {
  try {
    const { value, metadata } = await env.PRICES.getWithMetadata(key);
    const meta = parseStoredMeta(metadata);
    return value !== null && meta ? { ...meta, body: value } : null;
  } catch {
    return null;
  }
}

function writeStored(context: EventContext<Env, string, unknown>, key: string, day: StoredDay) {
  const metadata: StoredMeta = { storedAtMs: day.storedAtMs, freshSeconds: day.freshSeconds };
  const write = async () => {
    await context.env.PRICES.put(key, day.body, { expirationTtl: KEEP_SECONDS, metadata });
  };
  // Async, so a missing binding rejects here instead of throwing out of the handler.
  context.waitUntil(write().catch(() => undefined));
}

/** The upstream could not deliver: serve the last good copy if there is one, else an error. */
function upstreamFailed(stale: StoredDay | null, error: Response): Response {
  return stale ? withHeaders(stale.body, 200, STALE_SERVE_SECONDS) : error;
}

async function handleGet(context: EventContext<Env, string, unknown>): Promise<Response> {
  const url = new URL(context.request.url);
  const date = parseDateParam(url.searchParams);
  if (date === null) {
    return json({ error: 'Expected exactly one query parameter: date=YYYY-MM-DD.' }, 400);
  }
  const nowMs = Date.now();
  if (!isServedDate(date, nowMs)) {
    return json({ error: 'Only dates from yesterday to the day after tomorrow are served.' }, 400);
  }

  // Both keys are rebuilt from the validated date, so equivalent requests share one entry.
  const cacheKey = new Request(`${url.origin}/api/prices?date=${date}`);
  const storeKey = `prices:${date}`;
  const remaining = (day: StoredDay) =>
    remainingFreshSeconds(day.storedAtMs, day.freshSeconds, nowMs);

  const cached = await readCached(cacheKey);
  if (cached && remaining(cached) > 0) return withHeaders(cached.body, 200, remaining(cached));

  // Another location may already have fetched the day; KV saves this one an upstream request.
  const stored = await readStored(context.env, storeKey);
  if (stored && remaining(stored) > 0) {
    writeCached(context, cacheKey, stored);
    return withHeaders(stored.body, 200, remaining(stored));
  }
  const stale = newest(cached, stored);

  // Only the validated date goes into the upstream URL; the bidding zone is fixed.
  const query = new URLSearchParams({ bzn: 'DE-LU', start: date, end: date });
  const upstreamUrl = `${UPSTREAM}?${query.toString()}`;

  let upstream: Response;
  try {
    upstream = await fetch(upstreamUrl, { headers: { Accept: 'application/json' } });
  } catch {
    return upstreamFailed(stale, json({ error: 'The price source is unreachable.' }, 502));
  }

  let upstreamBody: unknown;
  if (upstream.status === 404) {
    // Energy-Charts answers 404 "no content available" for a day that is not published yet.
    upstreamBody = { unix_seconds: [], price: [] };
  } else if (upstream.ok) {
    upstreamBody = await upstream.json().catch(() => null);
  } else if (upstream.status === 429) {
    return upstreamFailed(
      stale,
      json({ error: 'The price source is busy right now. Please try again in a minute.' }, 503, 0, {
        'Retry-After': String(RETRY_AFTER_SECONDS),
      }),
    );
  } else {
    return upstreamFailed(
      stale,
      json({ error: `The price source answered ${upstream.status}.` }, 502),
    );
  }

  const points = parseUpstream(upstreamBody);
  if (points === null) {
    return upstreamFailed(
      stale,
      json({ error: 'The price source sent an unexpected response.' }, 502),
    );
  }

  const day: StoredDay = {
    body: JSON.stringify({
      date,
      unixSeconds: points.map((p) => p.start),
      priceEurPerMwh: points.map((p) => p.eurPerMwh),
    }),
    storedAtMs: nowMs,
    freshSeconds: freshSeconds(points.length > 0),
  };
  writeCached(context, cacheKey, day);
  // An unpublished day changes within minutes, so only days with prices are worth sharing.
  if (points.length > 0) writeStored(context, storeKey, day);
  return withHeaders(day.body, 200, day.freshSeconds);
}

/**
 * One handler for every method: GET serves the prices, HEAD the same headers without a body,
 * and anything else is refused with 405. With only a GET handler, Pages answered HEAD with the
 * HTML page.
 */
export const onRequest: PagesFunction<Env> = async (context) => {
  const { method } = context.request;
  if (method === 'GET') return handleGet(context);
  if (method === 'HEAD') {
    const response = await handleGet(context);
    return new Response(null, response);
  }
  return json({ error: 'Only GET and HEAD are supported.' }, 405, 0, { Allow: 'GET, HEAD' });
};
