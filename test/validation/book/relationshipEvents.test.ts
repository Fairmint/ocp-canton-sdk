import { validateOcfBook } from '../../../src/validation/book';
const issuer = {
  object_type: 'ISSUER',
  id: 'I',
  legal_name: 'Example',
  formation_date: '2020-01-01',
  country_of_formation: 'US',
};
const holder = (id: string) => ({
  object_type: 'STAKEHOLDER',
  id,
  name: { legal_name: 'A' },
  stakeholder_type: 'INDIVIDUAL',
});
const e = (
  id: string,
  date: string,
  relationship_started?: string,
  relationship_ended?: string,
  stakeholder_id = 'S1'
) => ({
  object_type: 'CE_STAKEHOLDER_RELATIONSHIP',
  id,
  date,
  stakeholder_id,
  ...(relationship_started ? { relationship_started } : {}),
  ...(relationship_ended ? { relationship_ended } : {}),
});
const found = (...events: object[]) =>
  validateOcfBook([issuer, holder('S1'), holder('S2'), ...events] as never, { asOf: '2026-01-01' })
    .violations.filter(({ rule }) => rule === ('relationship_unchanged' as never))
    .map(({ recordIds }) => recordIds);
const E = 'EMPLOYEE';
test.each<[string, object[], string[][]]>([
  ['started twice', [e('A', '2024-01-01', E), e('B', '2024-06-01', E)], [['B', 'A']]],
  ['ended twice', [e('A', '2024-01-01', undefined, E), e('B', '2024-06-01', undefined, E)], [['A', 'B'].reverse()]],
  ['started and ended the same', [e('A', '2024-01-01', E, E)], [['A']]],
  ['given out of order', [e('C', '2024-09-01', E), e('A', '2024-01-01', E), e('B', '2024-06-01', undefined, E)], []],
  [
    'rehired',
    [e('A', '2024-01-01', E), e('B', '2024-06-01', 'EX_EMPLOYEE', E), e('C', '2025-01-01', E, 'EX_EMPLOYEE')],
    [],
  ],
  ['ended, never started (as in the OCF samples)', [e('A', '2024-01-01', undefined, E)], []],
  ['two relationships at once', [e('A', '2024-01-01', E), e('B', '2024-02-01', 'INVESTOR')], []],
  ['two holders', [e('A', '2024-01-01', E), e('B', '2024-02-01', E, undefined, 'S2')], []],
  [
    'ended and restarted on one day',
    [e('A', '2024-01-01', E), e('B', '2024-02-01', undefined, E), e('C', '2024-02-01', E), e('D', '2024-03-01', E)],
    [],
  ],
])('%s', (_, events, expected) => expect(found(...events)).toEqual(expected));
