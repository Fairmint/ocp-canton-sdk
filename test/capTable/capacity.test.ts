import { OcpErrorCodes } from '../../src/errors';
import {
  assertCapTableCapacity,
  assessCapTableCapacity,
  countCapTableObjects,
  V34_MAX_VIEW_BYTES,
} from '../../src/functions/OpenCapTable/capTable/capacity';
import type { OcfEntityType } from '../../src/functions/OpenCapTable/capTable/entityTypes';

const ids = (count: number): Set<string> => new Set(Array.from({ length: count }, (_, index) => `id-${index}`));
const stateOf = (stockIssuances: number) => ({
  entities: new Map<OcfEntityType, Set<string>>([
    ['issuer', ids(1)],
    ['stakeholder', ids(100)],
    ['stockIssuance', ids(stockIssuances - 100)],
  ]),
});

describe('cap table capacity', () => {
  it('counts every object but the issuer', () => {
    expect(countCapTableObjects(stateOf(7_000))).toBe(7_000);
    expect(countCapTableObjects({ entities: new Map() })).toBe(0);
  });

  it.each([
    [7_000, 100, 'ok'],
    [7_999, 0, 'ok'],
    [7_900, 100, 'approaching'],
    [9_900, 100, 'approaching'],
    [9_900, 101, 'exceeded'],
  ])('rates %d objects and %d creates as %s by default', (before, creates, status) => {
    expect(assessCapTableCapacity(stateOf(before), { creates })).toEqual({
      status,
      objectsBefore: before,
      objectsAfter: before + creates,
      objectsInView: before + creates,
    });
  });

  it('counts edited objects twice and does not count deletes as relief', () => {
    expect(assessCapTableCapacity(stateOf(9_900), { creates: 50, edits: 60, deletes: 5_000 })).toMatchObject({
      status: 'exceeded',
      objectsAfter: 4_950,
      objectsInView: 10_010,
    });
  });

  it.each([NaN, -1, 0.5, Infinity])('refuses %d as a number of operations', (count) => {
    for (const kind of ['creates', 'edits', 'deletes']) {
      expect(() => assertCapTableCapacity(stateOf(10_001), { [kind]: count })).toThrow(
        expect.objectContaining({ code: OcpErrorCodes.OUT_OF_RANGE, fieldPath: kind })
      );
    }
  });

  it('rates the estimated bytes too, which a book of large objects reaches first', () => {
    const averageObjectBytes = V34_MAX_VIEW_BYTES / 4_000;

    expect(assessCapTableCapacity(stateOf(3_000), {}, { averageObjectBytes }).status).toBe('ok');
    expect(assessCapTableCapacity(stateOf(3_200), {}, { averageObjectBytes })).toMatchObject({
      status: 'approaching',
      estimatedBytes: Math.ceil(V34_MAX_VIEW_BYTES * 0.8),
    });
    expect(assessCapTableCapacity(stateOf(4_000), {}, { averageObjectBytes }).status).toBe('approaching');
    expect(assessCapTableCapacity(stateOf(4_001), {}, { averageObjectBytes }).status).toBe('exceeded');
  });

  it('refuses a write over the limit only through the assertion, whose limit can be raised', () => {
    const state = stateOf(10_001);

    expect(() => assertCapTableCapacity(state)).toThrow(
      expect.objectContaining({
        code: OcpErrorCodes.OUT_OF_RANGE,
        classification: 'cap_table_capacity_exceeded',
        message:
          'A write of the whole cap table (10001 objects) is likely over the size limit of one ledger transaction.',
      })
    );
    expect(assertCapTableCapacity(state, {}, { maxObjects: 10_300 }).status).toBe('approaching');
    expect(assertCapTableCapacity(stateOf(200)).status).toBe('ok');
  });

  it.each(['warnAt', 'maxObjects', 'averageObjectBytes'])('refuses a %s that is not positive', (option) => {
    for (const value of [0, -1, Number.NaN]) {
      expect(() => assessCapTableCapacity(stateOf(200), {}, { [option]: value })).toThrow(
        expect.objectContaining({ code: OcpErrorCodes.OUT_OF_RANGE, fieldPath: option })
      );
    }
  });
});
