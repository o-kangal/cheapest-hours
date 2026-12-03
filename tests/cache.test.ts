import { describe, expect, it } from 'vitest';
import {
  FRESH_SECONDS_WITH_PRICES,
  FRESH_SECONDS_WITHOUT_PRICES,
  KEEP_SECONDS,
  freshSeconds,
  newest,
  parseStoredMeta,
  remainingFreshSeconds,
} from '../src/lib/cache';

const STORED_AT = Date.parse('2026-12-03T12:00:00Z');

describe('freshSeconds', () => {
  it('keeps a published day fresh for a day', () => {
    expect(freshSeconds(true)).toBe(24 * 60 * 60);
  });

  it('asks again soon for a day without prices', () => {
    expect(freshSeconds(false)).toBe(5 * 60);
  });

  it('keeps copies longer than they stay fresh', () => {
    expect(KEEP_SECONDS).toBeGreaterThan(FRESH_SECONDS_WITH_PRICES);
    expect(KEEP_SECONDS).toBeGreaterThan(FRESH_SECONDS_WITHOUT_PRICES);
  });
});

describe('remainingFreshSeconds', () => {
  it('is the full lifetime right after storing', () => {
    expect(remainingFreshSeconds(STORED_AT, 300, STORED_AT)).toBe(300);
  });

  it('counts down with age, in whole seconds', () => {
    expect(remainingFreshSeconds(STORED_AT, 300, STORED_AT + 120_500)).toBe(179);
  });

  it('is 0 once the lifetime has passed', () => {
    expect(remainingFreshSeconds(STORED_AT, 300, STORED_AT + 300_000)).toBe(0);
    expect(remainingFreshSeconds(STORED_AT, 300, STORED_AT + 86_400_000)).toBe(0);
  });

  it('treats a stored time in the future as now', () => {
    expect(remainingFreshSeconds(STORED_AT + 60_000, 300, STORED_AT)).toBe(300);
  });
});

describe('parseStoredMeta', () => {
  it('accepts a stored time and a positive lifetime', () => {
    expect(parseStoredMeta({ storedAtMs: STORED_AT, freshSeconds: 300 })).toEqual({
      storedAtMs: STORED_AT,
      freshSeconds: 300,
    });
  });

  it('rejects missing, damaged or non-positive values', () => {
    expect(parseStoredMeta(null)).toBeNull();
    expect(parseStoredMeta('300')).toBeNull();
    expect(parseStoredMeta({ storedAtMs: STORED_AT })).toBeNull();
    expect(parseStoredMeta({ storedAtMs: '1', freshSeconds: 300 })).toBeNull();
    // A missing header reads as Number(null) = 0 or Number('') = 0; a lifetime of 0 is never stored.
    expect(parseStoredMeta({ storedAtMs: STORED_AT, freshSeconds: 0 })).toBeNull();
    expect(parseStoredMeta({ storedAtMs: Number.NaN, freshSeconds: 300 })).toBeNull();
  });
});

describe('newest', () => {
  const older = { storedAtMs: STORED_AT, freshSeconds: 300, body: 'older' };
  const newer = { storedAtMs: STORED_AT + 1000, freshSeconds: 300, body: 'newer' };

  it('picks the most recently stored copy, whatever the order', () => {
    expect(newest(older, newer)).toBe(newer);
    expect(newest(newer, older)).toBe(newer);
  });

  it('skips missing copies', () => {
    expect(newest(null, older)).toBe(older);
    expect(newest(older, null)).toBe(older);
    expect(newest(null, null)).toBeNull();
  });
});
