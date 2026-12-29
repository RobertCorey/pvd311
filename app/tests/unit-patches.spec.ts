import { test, expect } from '@playwright/test';
import { PATCHES, earned, nextPatch, open, type Tally } from '../src/storm/patchList';

const none: Tally = { out: false, minutes: 0, days: 0, daysLeft: 6, stamp: false, found: new Set(), city: new Set(), reports: 0, crew: 0 };
const have = (t: Partial<Tally>) => PATCHES.filter((p) => earned(p, { ...none, ...t })).map((p) => p.id);

test('patches: the first time out earns one, and a problem earns its own only once the city has it', () => {
  expect(have({})).toEqual([]);
  expect(have({ out: true, days: 1 })).toEqual(['boots']);
  expect(have({ out: true, days: 1, found: new Set(['pothole']) })).toEqual(['boots']);
  expect(have({ out: true, days: 1, found: new Set(['pothole']), city: new Set(['pothole']), reports: 1 })).toEqual(['boots', 'pothole', 'record']);
});
test('patches: the crew ones are for people on the crew, and one already shown is never taken back', () => {
  expect(have({ crew: 120 })).toEqual([]);
  expect(have({ crew: 120, out: true })).toEqual(['boots', 'crew25', 'crew100']);
  expect(nextPatch({ ...none, out: true, minutes: 60 })?.id).toBe('double');
  expect(nextPatch({ ...none, out: true, minutes: 240 })).toBeNull();
  expect(have({ out: true, minutes: 10, had: new Set(['overtime']) })).toEqual(['boots', 'overtime']);
});
test('patches: one that takes more days than are left is not dangled', () => {
  const left = (t: Partial<Tally>) => PATCHES.filter((p) => p.of === 'days' && open(p, { ...none, ...t })).map((p) => p.id);
  expect(left({ days: 0, daysLeft: 5 })).toEqual(['back', 'regular']);
  expect(left({ days: 1, daysLeft: 0 })).toEqual([]);
});
