// GET /api/prices?date=YYYY-MM-DD → one Berlin day of DE-LU day-ahead prices (SPEC §4.7).
// Energy-Charts does not allow cross-origin requests from browsers, so the page asks this
// function instead. It rate-limits quickly, and the Cloudflare addresses we fetch from are shared
// with other sites, so responses are cached at the edge and a stale copy covers upstream failures.
import {
  KEEP_SECONDS,
  RETRY_AFTER_SECONDS,
  STALE_SERVE_SECONDS,
  freshSeconds,
  remainingFreshSeconds,
} from '../../src/lib/cache';
import { isServedDate, parseDateParam, parseUpstream } from '../../src/lib/upstream';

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

interface CachedDay {
  readonly body: string;
  readonly storedAtMs: number;
  readonly freshSeconds: number;
}

async function readCached(cacheKey: Request): Promise<CachedDay | null> {
  const cached = await caches.default.match(cacheKey);
  if (!cached) return null;
  const storedAtMs = Number(cached.headers.get(STORED_AT));
  const lifetime = Number(cached.headers.get(FRESH_SECONDS));
  // A copy without our headers (stored by an older deploy) is ignored.
  if (!Number.isFinite(storedAtMs) || !Number.isFinite(lifetime) || lifetime <= 0) return null;
  return { body: await cached.text(), storedAtMs, freshSeconds: lifetime };
}

/** The upstream could not deliver: serve the last good copy if there is one, else an error. */
function upstreamFailed(stale: CachedDay | null, error: Response): Response {
  return stale ? withHeaders(stale.body, 200, STALE_SERVE_SECONDS) : error;
}

async function handleGet(context: EventContext<unknown, string, unknown>): Promise<Response> {
  const url = new URL(context.request.url);
  const date = parseDateParam(url.searchParams);
  if (date === null) {
    return json({ error: 'Expected exactly one query parameter: date=YYYY-MM-DD.' }, 400);
  }
  const nowMs = Date.now();
  if (!isServedDate(date, nowMs)) {
    return json({ error: 'Only dates from yesterday to the day after tomorrow are served.' }, 400);
  }

  // The key is rebuilt from the validated date, so equivalent requests share one cache entry.
  const cacheKey = new Request(`${url.origin}/api/prices?date=${date}`);
  const cached = await readCached(cacheKey);
  if (cached) {
    const remaining = remainingFreshSeconds(cached.storedAtMs, cached.freshSeconds, nowMs);
    if (remaining > 0) return withHeaders(cached.body, 200, remaining);
  }

  // Only the validated date goes into the upstream URL; the bidding zone is fixed.
  const query = new URLSearchParams({ bzn: 'DE-LU', start: date, end: date });
  const upstreamUrl = `${UPSTREAM}?${query.toString()}`;

  let upstream: Response;
  try {
    upstream = await fetch(upstreamUrl, { headers: { Accept: 'application/json' } });
  } catch {
    return upstreamFailed(cached, json({ error: 'The price source is unreachable.' }, 502));
  }

  let upstreamBody: unknown;
  if (upstream.status === 404) {
    // Energy-Charts answers 404 "no content available" for a day that is not published yet.
    upstreamBody = { unix_seconds: [], price: [] };
  } else if (upstream.ok) {
    upstreamBody = await upstream.json().catch(() => null);
  } else if (upstream.status === 429) {
    return upstreamFailed(
      cached,
      json({ error: 'The price source is busy right now. Please try again in a minute.' }, 503, 0, {
        'Retry-After': String(RETRY_AFTER_SECONDS),
      }),
    );
  } else {
    return upstreamFailed(
      cached,
      json({ error: `The price source answered ${upstream.status}.` }, 502),
    );
  }

  const points = parseUpstream(upstreamBody);
  if (points === null) {
    return upstreamFailed(
      cached,
      json({ error: 'The price source sent an unexpected response.' }, 502),
    );
  }

  const body = JSON.stringify({
    date,
    unixSeconds: points.map((p) => p.start),
    priceEurPerMwh: points.map((p) => p.eurPerMwh),
  });
  const lifetime = freshSeconds(points.length > 0);
  const stored = withHeaders(body, 200, KEEP_SECONDS, {
    [STORED_AT]: String(nowMs),
    [FRESH_SECONDS]: String(lifetime),
  });
  context.waitUntil(caches.default.put(cacheKey, stored));
  return withHeaders(body, 200, lifetime);
}

/**
 * One handler for every method: GET serves the prices, HEAD the same headers without a body,
 * and anything else is refused with 405. With only a GET handler, Pages answered HEAD with the
 * HTML page.
 */
export const onRequest: PagesFunction = async (context) => {
  const { method } = context.request;
  if (method === 'GET') return handleGet(context);
  if (method === 'HEAD') {
    const response = await handleGet(context);
    return new Response(null, response);
  }
  return json({ error: 'Only GET and HEAD are supported.' }, 405, 0, { Allow: 'GET, HEAD' });
};
