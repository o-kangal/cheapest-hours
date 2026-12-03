import { describe, expect, it } from 'vitest';
import {
  FRESH_SECONDS_WITH_PRICES,
  FRESH_SECONDS_WITHOUT_PRICES,
  KEEP_SECONDS,
  freshSeconds,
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
