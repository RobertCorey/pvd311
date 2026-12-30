import { test, expect } from '@playwright/test';
import { troubles, type CityCase } from '../src/storm/trouble';

const c = (id: string, over: Partial<CityCase> = {}): CityCase => ({ id, lat: 41.83, lng: -71.4, category: 'pothole', at: '2026-12-10T12:00:00Z', status: 'Submitted', open: true, street: '1 Hope St', note: null, ...over });

test('reports of one place are one spot: open first, counted, and the first date', () => {
  const [spot, ...rest] = troubles([
    c('old', { at: '2026-12-02T12:00:00Z', status: 'Resolved', open: false, note: 'Filled.' }), c('new', { at: '2026-12-20T12:00:00Z', lat: 41.8301 }),
    c('tree', { category: 'tree', status: 'Resolved', open: false, note: 'Branch cleared' }),
  ]);
  expect(rest).toHaveLength(0);
  expect(spot).toMatchObject({ id: 'new', open: true, street: '1 Hope St', problems: [{ id: 'new', category: 'pothole', n: 2, since: '2026-12-02T12:00:00Z', open: true, note: null }, { id: 'tree', n: 1, open: false, note: 'Branch cleared' }] });
});

test('a merged copy counts but is never the spot; a sentence is not a street', () => {
  expect(troubles([c('m', { status: 'Merged', open: false })])).toHaveLength(0);
  const [spot] = troubles([c('m', { status: 'Merged', open: false }), c('x', { status: 'Resolved', open: false, street: '' })]);
  expect(spot).toMatchObject({ id: 'x', open: false, problems: [{ n: 2 }] });
  expect(troubles([c('s', { street: 'a large branch has fallen and needs to be removed as soon as possible' })])[0].street).toBe('');
  expect(troubles([c('a'), c('b', { lat: 41.831 })])).toHaveLength(2);
});

test("the city's form letter starts at what it did", () => {
  const note = (n: string) => troubles([c('x', { status: 'Resolved', open: false, note: n })])[0].problems[0].note;
  expect(note('Your request was forwarded to the Department of Public Works for review. The potholes were filled.')).toBe('… The potholes were filled.');
  expect(note('Your request was forwarded to the Department of Public Works for review.')).toBe('Your request was forwarded to the Department of Public Works for review.');
});
