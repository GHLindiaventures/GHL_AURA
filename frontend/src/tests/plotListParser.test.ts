import { describe, it, expect } from 'vitest';
import { parsePlotList } from '../utils/plotListParser';

describe('parsePlotList', () => {
  it('reads an Excel paste with headings in any order', () => {
    const r = parsePlotList('Facing\tSite no\tArea sq.m\tTotal price\nEast\t1\t100\t₹18,00,000\nNorth\t2\t120.5\t21,00,000');
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({ plotNumber: '1', facing: 'East', areaSqM: 100, price: 1800000 });
    expect(r.rows[1]).toMatchObject({ plotNumber: '2', areaSqM: 120.5, price: 2100000 });
  });

  it('uses the default column order when there is no header', () => {
    const r = parsePlotList('1\t1200\t30 x 40\tEast\t1800000\n2\t1500\t30 x 50\tNorth\t2250000');
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({ plotNumber: '1', areaSqFt: 1200, dimensions: '30 x 40', facing: 'East', price: 1800000 });
    expect(r.warnings.join(' ')).toMatch(/No header row/);
  });

  it('reads CSV with quoted values and a rate column', () => {
    const r = parsePlotList('Plot,Area (sq.ft),Rate per sq.ft,Notes\nPlot 7,"1,461",975,"corner, park facing"');
    expect(r.rows[0]).toMatchObject({ plotNumber: '7', areaSqFt: 1461, pricePerSqft: 975, notes: 'corner, park facing' });
  });

  it('ignores blank plot numbers and flags duplicates', () => {
    const r = parsePlotList('Plot no\tArea sq.ft\n1\t1000\n\t900\n1\t1100\n2\t1200');
    expect(r.rows.map(x => x.plotNumber)).toEqual(['1', '2']);
    expect(r.rows[0].areaSqFt).toBe(1000);
    expect(r.warnings.join(' ')).toMatch(/more than once/);
  });

  it('returns nothing for empty input', () => {
    expect(parsePlotList('  \n ').rows).toHaveLength(0);
  });
});
