import { test, expect } from '@playwright/test';
import { merge, readTakenAt, repeats, type Print } from '../src/storm/roll';

// src/storm/roll.ts: what the phone decides about photos by itself.
const print = (id: string, o: Partial<Print> = {}): Print => ({ id, thumb: '', day: '2026-12-29', lat: 41.84, lng: -71.39, corner: null, place: '', hood: null, kind: 'clear', dhash: null, state: 'new', ...o });

test('two tabs: every print once, the one further along, whichever tab has it', () => {
  const a = [print('1'), print('2', { state: 'ok' })], b = [print('1', { state: 'ok' }), print('2'), print('3')];
  expect(merge(a, b).map((p) => [p.id, p.state])).toEqual([['1', 'ok'], ['2', 'ok'], ['3', 'new']]);
  expect(merge(b, a).map((p) => p.state).sort()).toEqual(['new', 'ok', 'ok']);
  const gone = [print('1', { state: 'no' })], back = [print('1', { state: 'todo', rev: 1 })]; // undone
  for (const both of [merge(gone, back), merge(back, gone)]) expect(both[0].state).toBe('todo');
});

test('the same place counts once a day, the same photo never twice, a refused one can be taken again', () => {
  const at = { dhash: null, day: '2026-12-29', corner: null, lat: 41.84, lng: -71.39 };
  expect(repeats([print('1')], at)).toBe('same_place');
  expect(repeats([print('1')], { ...at, day: '2026-12-30' })).toBeNull();
  expect(repeats([print('1')], { ...at, lat: 41.841 })).toBeNull();
  expect(repeats([print('1', { state: 'no' })], at)).toBeNull();
  expect(repeats([print('1', { dhash: '00ff00ff00ff00ff', day: '2026-12-30' })], { ...at, lat: 41.83, dhash: '00ff00ff00ff00fe' })).toBe('same_photo');
});

test('a file without EXIF has no time', async () => {
  expect(await readTakenAt(new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xd9])]))).toBeNull();
});
