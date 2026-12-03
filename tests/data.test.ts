import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadDay } from '../src/data';

// 2026-11-27 14:00 in Berlin: today is the 27th, tomorrow the 28th.
const NOW = Date.parse('2026-11-27T13:00:00Z');
const TOMORROW_START = Date.parse('2026-11-27T23:00:00Z') / 1000;
const TODAY_START = Date.parse('2026-11-26T23:00:00Z') / 1000;

function day(date: string, start: number | null) {
  const unixSeconds = start === null ? [] : [0, 1, 2, 3].map((i) => start + i * 900);
  return { date, unixSeconds, priceEurPerMwh: unixSeconds.map(() => 100) };
}

const BUSY = { error: 'The price source is busy right now. Please try again in a minute.' };

/**
 * Answers /api/prices from a date → responder map and records the dates asked for. A responder
 * gets the attempt number for its date (1 for the first request), so retries can differ.
 */
function stubApi(responses: Record<string, (attempt: number) => Response>): string[] {
  const asked: string[] = [];
  vi.stubGlobal('fetch', (input: string) => {
    const date = new URL(input, 'http://localhost').searchParams.get('date') ?? '';
    asked.push(date);
    const respond = responses[date];
    const attempt = asked.filter((d) => d === date).length;
    return Promise.resolve(
      respond ? respond(attempt) : Response.json({ error: 'unexpected' }, { status: 500 }),
    );
  });
  return asked;
}

const busy = () => Response.json(BUSY, { status: 503 });

afterEach(() => {
  vi.unstubAllGlobals();
});

// The retry delay is 0 in tests; the real delay is a plain timeout.
const load = () => loadDay(NOW, 0);

describe('loadDay', () => {
  it('shows tomorrow when it is published, without asking for today', async () => {
    const asked = stubApi({ '2026-11-28': () => Response.json(day('2026-11-28', TOMORROW_START)) });
    const result = await load();
    expect(result).toMatchObject({ kind: 'ok', date: '2026-11-28', fallback: null });
    expect(result.kind === 'ok' && result.hours).toEqual([{ start: TOMORROW_START, ctPerKwh: 10 }]);
    expect(asked).toEqual(['2026-11-28']);
  });

  it('falls back to today when tomorrow has no prices yet', async () => {
    stubApi({
      '2026-11-28': () => Response.json(day('2026-11-28', null)),
      '2026-11-27': () => Response.json(day('2026-11-27', TODAY_START)),
    });
    expect(await load()).toMatchObject({ kind: 'ok', date: '2026-11-27', fallback: 'unpublished' });
  });

  it('is empty when neither day has prices', async () => {
    stubApi({
      '2026-11-28': () => Response.json(day('2026-11-28', null)),
      '2026-11-27': () => Response.json(day('2026-11-27', null)),
    });
    expect(await load()).toEqual({ kind: 'empty', date: '2026-11-27' });
  });

  it('retries a server error once and shows tomorrow when the retry succeeds', async () => {
    const asked = stubApi({
      '2026-11-28': (attempt) =>
        attempt === 1 ? busy() : Response.json(day('2026-11-28', TOMORROW_START)),
    });
    expect(await load()).toMatchObject({ kind: 'ok', date: '2026-11-28', fallback: null });
    expect(asked).toEqual(['2026-11-28', '2026-11-28']);
  });

  it('shows today when tomorrow still fails after the retry', async () => {
    const asked = stubApi({
      '2026-11-28': busy,
      '2026-11-27': () => Response.json(day('2026-11-27', TODAY_START)),
    });
    expect(await load()).toMatchObject({ kind: 'ok', date: '2026-11-27', fallback: 'unavailable' });
    expect(asked).toEqual(['2026-11-28', '2026-11-28', '2026-11-27']);
  });

  it('does not retry a client error, but still falls back to today', async () => {
    const asked = stubApi({
      '2026-11-28': () => Response.json({ error: 'Bad date.' }, { status: 400 }),
      '2026-11-27': () => Response.json(day('2026-11-27', TODAY_START)),
    });
    expect(await load()).toMatchObject({ kind: 'ok', fallback: 'unavailable' });
    expect(asked).toEqual(['2026-11-28', '2026-11-27']);
  });

  it('reports the server error when both days fail', async () => {
    const asked = stubApi({ '2026-11-28': busy, '2026-11-27': busy });
    expect(await load()).toEqual({
      kind: 'error',
      message: `Prices could not be loaded (503). ${BUSY.error}`,
    });
    expect(asked).toEqual(['2026-11-28', '2026-11-28', '2026-11-27', '2026-11-27']);
  });

  it("reports tomorrow's error, not 'nothing published', when today is empty", async () => {
    stubApi({
      '2026-11-28': busy,
      '2026-11-27': () => Response.json(day('2026-11-27', null)),
    });
    expect(await load()).toMatchObject({ kind: 'error', message: expect.stringContaining('503') });
  });

  it('retries a network failure and reports it when it persists', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', () => {
      calls += 1;
      return Promise.reject(new TypeError('Failed to fetch'));
    });
    expect(await load()).toMatchObject({
      kind: 'error',
      message: expect.stringContaining('could not be reached'),
    });
    expect(calls).toBe(4);
  });

  it('does not retry a timeout', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', () => {
      calls += 1;
      return Promise.reject(new DOMException('The operation timed out.', 'TimeoutError'));
    });
    expect(await load()).toMatchObject({ kind: 'error' });
    expect(calls).toBe(2);
  });

  it('reports a malformed response without retrying it', async () => {
    const asked = stubApi({
      '2026-11-28': () => Response.json({ unixSeconds: [1, 2], priceEurPerMwh: [3] }),
      '2026-11-27': () => Response.json({ unixSeconds: [1, 2], priceEurPerMwh: [3] }),
    });
    expect(await load()).toMatchObject({
      kind: 'error',
      message: expect.stringContaining('unexpected format'),
    });
    expect(asked).toEqual(['2026-11-28', '2026-11-27']);
  });
});
