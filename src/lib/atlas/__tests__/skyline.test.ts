/* @jest-environment node */
import { SKYLINE, cellAt, cellOrigin, columnsFor, heightTier, medianOf, rowsFor, skylineHeight } from '../skyline';

const STEP = SKYLINE.cell + SKYLINE.gap;
const ROW = SKYLINE.rowHeight + SKYLINE.rowGap;

describe('medianOf', () => {
  it('handles odd, even and empty lists', () => {
    expect(medianOf([3, 1, 2])).toBe(2);
    expect(medianOf([4, 1, 3, 2])).toBe(2.5);
    expect(medianOf([])).toBe(0);
  });
});

describe('heightTier', () => {
  it('buckets chapters into short / normal / long around the median', () => {
    expect(heightTier(500, 1000)).toBe(0);
    expect(heightTier(1000, 1000)).toBe(1);
    expect(heightTier(600, 1000)).toBe(1);
    expect(heightTier(1600, 1000)).toBe(1);
    expect(heightTier(1700, 1000)).toBe(2);
  });

  it('falls back to the middle tier without a usable median', () => {
    expect(heightTier(500, 0)).toBe(1);
  });
});

describe('grid geometry', () => {
  it('fits as many columns as the width allows, never fewer than one', () => {
    expect(columnsFor(SKYLINE.cell)).toBe(1);
    expect(columnsFor(3 * STEP - SKYLINE.gap)).toBe(3);
    expect(columnsFor(3 * STEP - SKYLINE.gap - 1)).toBe(2);
    expect(columnsFor(0)).toBe(1);
  });

  it('computes rows and total height', () => {
    expect(rowsFor(0, 10)).toBe(0);
    expect(rowsFor(10, 10)).toBe(1);
    expect(rowsFor(11, 10)).toBe(2);
    expect(skylineHeight(0, 10)).toBe(0);
    expect(skylineHeight(10, 10)).toBe(SKYLINE.rowHeight);
    expect(skylineHeight(25, 10)).toBe(3 * SKYLINE.rowHeight + 2 * SKYLINE.rowGap);
  });

  it('places cells left to right, top to bottom', () => {
    expect(cellOrigin(0, 10)).toEqual({ x: 0, y: 0 });
    expect(cellOrigin(9, 10)).toEqual({ x: 9 * STEP, y: 0 });
    expect(cellOrigin(10, 10)).toEqual({ x: 0, y: ROW });
  });
});

describe('cellAt', () => {
  it('maps a touch point to the chapter under it', () => {
    expect(cellAt(0, 0, 25, 10)).toBe(0);
    expect(cellAt(STEP * 3 + 2, 5, 25, 10)).toBe(3);
    expect(cellAt(2, ROW + 1, 25, 10)).toBe(10);
    expect(cellAt(STEP * 4 + 1, ROW * 2 + 3, 25, 10)).toBe(24);
  });

  it('gives the gap to the cell on its left and the row gap to the row above', () => {
    expect(cellAt(SKYLINE.cell + 1, 0, 25, 10)).toBe(0);
    expect(cellAt(0, SKYLINE.rowHeight + 2, 25, 10)).toBe(0);
  });

  it('clamps touches that slide past the edges', () => {
    expect(cellAt(-20, -20, 25, 10)).toBe(0);
    expect(cellAt(9999, 0, 25, 10)).toBe(9);
    expect(cellAt(0, 9999, 25, 10)).toBe(20);
  });

  it('returns null on the empty tail of the last row and for an empty section', () => {
    expect(cellAt(STEP * 7, ROW * 2, 25, 10)).toBeNull();
    expect(cellAt(0, 0, 0, 10)).toBeNull();
  });

  it('round-trips with cellOrigin for every cell', () => {
    for (let i = 0; i < 53; i++) {
      const o = cellOrigin(i, 12);
      expect(cellAt(o.x + 1, o.y + 1, 53, 12)).toBe(i);
    }
  });
});
