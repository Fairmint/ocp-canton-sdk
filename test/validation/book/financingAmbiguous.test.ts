import { reviewUpdate } from '../../../src/register/checks';
import { baseBook, financing, warrantIssuance } from '../../register/bookFixtures';

const RULE = 'financing_issuance_ambiguous';

/** The fixture book has the stock issuance ISS-A1; this adds a warrant issuance with the same object ID. */
const withTwin = () => baseBook().record('warrantIssuance', warrantIssuance('ISS-A1', 'S-W'), 'cid-twin');
const rules = (book: ReturnType<typeof baseBook>, id: string): string[] =>
  reviewUpdate(book.index(), [{ kind: 'create', type: 'financing', data: financing('FIN', [id]) }]).warnings.map(
    ({ rule }) => rule
  );

test('warns when a financing names an ID that two issuances share', () => {
  expect(rules(withTwin(), 'ISS-A1')).toContain(RULE);
});

test('says nothing when the ID belongs to one issuance', () => {
  expect(rules(baseBook(), 'ISS-A1')).not.toContain(RULE);
});

test('warns when the second issuance comes after the financing', () => {
  const book = baseBook().record('financing', financing('FIN', ['ISS-A1']));
  const { warnings } = reviewUpdate(book.index(), [
    { kind: 'create', type: 'warrantIssuance', data: warrantIssuance('ISS-A1', 'S-W') },
  ]);
  expect(warnings.map(({ rule }) => rule)).toContain(RULE);
});
