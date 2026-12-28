import { test } from '@playwright/test';
import assert from 'node:assert/strict';
import { homeOf, printed } from '../src/storm/home';

const at = (lng: number, i: number) => ({ lat: 41.8 + i / 1000, lng }); // 111 m apart
const hood = (_: number, lng: number) => (lng < -71.5 ? null : lng < -71.4 ? 'West' : 'East');

test('the stamp belongs to the neighborhood with the most places, and a trip elsewhere adds nothing to it', () => {
  const west = [0, 1, 2].map((i) => at(-71.41, i)), east = [0, 1].map((i) => at(-71.39, i));
  assert.deepEqual(homeOf([...east, ...west], hood, () => 30), { hood: 'West', n: 3, of: 12 });
  assert.deepEqual(homeOf([...west, ...west], hood, () => 7), { hood: 'West', n: 3, of: 7 }); // the same corner twice is one place
  assert.equal(homeOf([], hood, () => 30), null);
  assert.equal(homeOf([at(-71.6, 0)], hood, () => 30), null);
});

test('every place prints at least one piece, and the last one finishes the picture', () => {
  for (let of = 7; of <= 12; of++) {
    let last = 0;
    for (let n = 1; n <= of; n++) { const k = printed(n, of).filter(Boolean).length; assert.ok(k > last); last = k; }
    assert.equal(last, 12);
    assert.equal(printed(40, of).filter(Boolean).length, 12);
  }
});
