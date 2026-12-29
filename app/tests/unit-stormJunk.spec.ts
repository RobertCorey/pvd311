import { test, expect } from '@playwright/test';
import { JUNK, chances, junkOf } from '../src/storm/junk';

test('the lost and found: one new thing a chance, the same after a reload, the fry last, then no more', () => {
  const ins = Array.from({ length: 40 }, (_, i) => ({ day: '2026-12-29', corner: `c${i}` }));
  const all = junkOf([...ins, ...ins]);
  expect(all).toHaveLength(JUNK.length);
  expect(new Set(all).size).toBe(JUNK.length);
  expect(all.at(-1)).toBe('fry');
  for (const n of [0, 1, 7]) expect(junkOf([...ins.slice(0, n), ...ins.slice(0, n)])).toEqual(all.slice(0, n)); // a corner once a day
});

test('the lost and found: a longer patrol turns up more', () => {
  const n = (minutes: number) => junkOf(chances({ id: 'patrol-1', day: '2026-12-29', minutes })).length;
  expect([15, 20, 40, 120].map(n)).toEqual([1, 1, 2, 6]);
});
