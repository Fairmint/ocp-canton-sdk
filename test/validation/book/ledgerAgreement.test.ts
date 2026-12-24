/** The book validator and the writers must agree about objects on their own: the fixtures, and ones made at random. */

import { OCF_BOOK_RULES, validateOcfBook, type OcfBookViolation } from '../../../src';
import {
  mapOcfObjectTypeToEntityType,
  type OcfEntityType,
} from '../../../src/functions/OpenCapTable/capTable/entityTypes';
import { findVestingGraphIssues } from '../../../src/functions/OpenCapTable/vestingTerms/vestingGraphValidation';
import type { VestingCondition } from '../../../src/types/native';
import { canonicalizeOcfNumeric10 } from '../../../src/utils/numeric10';
import { getOcfSchema, OCF_OBJECT_SCHEMA_PATHS } from '../../../src/utils/ocfZodSchemas';
import { normalizeObjectType } from '../../../src/utils/planSecurityAliases';
import { isRecord } from '../../../src/utils/typeConversions';
import { normalizeZeroUuidReferences } from '../../../src/utils/zeroUuidNormalization';
import { loadFixtureRecords, tryWriteToLedgerData, type OcfRecord } from '../../utils/fixtureRecords';
import { readFromLedgerData } from '../../utils/ledgerRoundTrip';
import { RandomOcfObjects } from '../../utils/randomOcfObject';
import { condition, monthsAfter, ON_EVENT, vestingTerms, type OcfJson } from './bookFixtures';
import { Random } from './randomBook';

const OBJECTS_PER_TYPE = 60;
const OBJECT_TYPES = Object.keys(OCF_OBJECT_SCHEMA_PATHS) as Array<keyof typeof OCF_OBJECT_SCHEMA_PATHS>;

const entityTypeOf = (objectType: string): OcfEntityType => {
  const entityType = mapOcfObjectTypeToEntityType(normalizeObjectType(objectType));
  if (entityType === null) throw new Error(`No entity type for ${objectType}`);
  return entityType;
};
/** What the validator says about one object, without the references that it cannot resolve. */
const violationsOf = (object: OcfRecord): readonly OcfBookViolation[] =>
  validateOcfBook([object], { scope: 'partial' }).violations;

/** The rules that tell of a value that the ledger does not keep. */
const LOSSES: ReadonlySet<string> = new Set([
  'empty_text',
  'option_grant_type_conflict',
  'placeholder_share_range',
  'zero_vesting_amount',
]);

/** Another way to write the same: a number, an empty list, or a default. */
function isSameValue(written: unknown, read: unknown): boolean {
  if (written === read) return true;
  if (typeof written === 'string' && typeof read === 'string') {
    const [a, b] = [written, read].map((text) => canonicalizeOcfNumeric10(text.replace(/^\./, '0.')));
    return a?.ok === true && b?.ok === true && a.value === b.value;
  }
  if (Array.isArray(written) && Array.isArray(read)) {
    return written.length === read.length && written.every((item, index) => isSameValue(item, read[index]));
  }
  if (isRecord(written) && isRecord(read)) {
    return [...new Set([...Object.keys(written), ...Object.keys(read)])].every((field) => {
      const [a, b] = [written[field], read[field]];
      if (a !== undefined) return isSameValue(a, b) || (Array.isArray(a) && a.length === 0 && b === undefined);
      // A reader may fill in what an absent field means.
      return (Array.isArray(b) && b.length === 0) || b === false || field === 'type';
    });
  }
  return false;
}

/**
 * The object in the spelling that the readers use, where OCF has two for one thing. Written out here instead of taken
 * from `normalizeOcfData`, so that a change it makes by mistake is seen.
 */
function inCurrentSpelling(object: OcfRecord): OcfRecord {
  const objectType = normalizeObjectType(object.object_type as string);
  const result: OcfRecord = { ...normalizeZeroUuidReferences(object), object_type: objectType };
  if (objectType === 'STOCK_PLAN' && 'stock_class_id' in result) {
    result.stock_class_ids = [result.stock_class_id];
    delete result.stock_class_id;
  }
  if ('current_relationship' in result) {
    const listed = (result.current_relationships ?? []) as unknown[];
    const isListed = listed.includes(result.current_relationship);
    result.current_relationships = isListed ? listed : [...listed, result.current_relationship];
    delete result.current_relationship;
  }
  delete result.option_grant_type;
  // Contact details with only empty lists say as much as none.
  const contact = result.contact_info;
  if (isRecord(contact) && Object.values(contact).every((list) => Array.isArray(list) && list.length === 0)) {
    delete result.contact_info;
  }
  if (objectType === 'TX_WARRANT_ISSUANCE') {
    if ('quantity' in result) result.quantity_source ??= 'UNSPECIFIED';
    else if (result.quantity_source === 'UNSPECIFIED') delete result.quantity_source;
  }
  return result;
}

/** How the validator and the writers disagree about an object, if they do. */
function disagreement(object: OcfRecord): string | undefined {
  const objectType = object.object_type as string;
  const entityType = entityTypeOf(objectType);
  const ledgerData = tryWriteToLedgerData(entityType, object);
  const violations = violationsOf(object);
  const rules = violations.map(({ rule }) => rule);
  const describe = (what: string): string => `${what} (${rules.join(', ')}): ${JSON.stringify(object)}`;

  if ((ledgerData === undefined) !== rules.includes('not_writable')) return describe('Refusals differ');
  if (ledgerData === undefined) return undefined;
  const isKept = isSameValue(inCurrentSpelling(object), readFromLedgerData(entityType, ledgerData));
  return isKept || rules.some((rule) => LOSSES.has(rule)) ? undefined : describe('A change goes unseen');
}

describe('the book validator and the writers agree', () => {
  it('about every fixture that can be written', () => {
    const records = [...loadFixtureRecords().values()].flat();
    expect(records.length).toBeGreaterThan(50);
    expect(records.flatMap(({ name, record }) => disagreement(record)?.concat(` in ${name}`) ?? [])).toEqual([]);
  });

  it.each([
    ['plain', 0],
    ['a few odd', 0.04],
    ['many odd', 0.3],
  ])('about objects made at random from the schemas, with %s values', (_name, oddity) => {
    const objects = new RandomOcfObjects(new Random(1), oddity);
    let refused = 0;
    for (const objectType of OBJECT_TYPES) {
      for (let count = 0; count < OBJECTS_PER_TYPE; count += 1) {
        const object = objects.make(objectType);
        expect(getOcfSchema(objectType).safeParse(object).success).toBe(true);
        expect(disagreement(object)).toBeUndefined();
        if (tryWriteToLedgerData(entityTypeOf(objectType), object) === undefined) refused += 1;
      }
    }
    // Neither side of the comparison may be empty.
    expect(refused).toBeGreaterThan(0);
    expect(refused).toBeLessThan(OBJECT_TYPES.length * OBJECTS_PER_TYPE);
  });

  it('about which vesting graphs are broken', () => {
    const random = new Random(2);
    const ids = ['a', 'b', 'c', 'd', 'e'];
    const outcomes = { sound: 0, broken: 0 };
    for (let count = 0; count < 2_000; count += 1) {
      const conditions = ids.slice(0, random.between(1, 5)).map((id): OcfJson => {
        const next = ids.filter(() => random.chance(0.15));
        const trigger = random.chance(0.4) ? monthsAfter(random.pick(ids) ?? '') : ON_EVENT;
        return condition(random.chance(0.05) ? 'a' : id, trigger, next);
      });
      const isBroken = findVestingGraphIssues(conditions as unknown as VestingCondition[]).length > 0;
      const errors = violationsOf(vestingTerms('v', conditions)).filter(
        ({ rule }) => OCF_BOOK_RULES[rule].severity === 'error'
      );
      expect({ conditions, isBroken: errors.length > 0 }).toEqual({ conditions, isBroken });
      outcomes[isBroken ? 'broken' : 'sound'] += 1;
    }
    expect(Math.min(outcomes.sound, outcomes.broken)).toBeGreaterThan(200);
  });
});
