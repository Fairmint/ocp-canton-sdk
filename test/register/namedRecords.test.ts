import { findOrphanedReferences } from '../../src/register/deletedReferences';
import { resolveUpdateInputs } from '../../src/register/inputs';
import { planBook } from '../../src/register/plan';
import type { OcfDocument, OcfWarrantRetraction } from '../../src/types/native';
import type { UpdateOperation } from '../../src/types/register';
import {
  baseBook,
  document,
  financing,
  nonStockSecurity,
  stakeholder,
  stockClass,
  stockIssuance,
  type TestBook,
  warrantIssuance,
} from './bookFixtures';

const ISSUER = {
  object_type: 'ISSUER',
  id: 'ISSUER-1',
  legal_name: 'Example, Inc.',
  formation_date: '2020-01-01',
  country_of_formation: 'US',
  tax_ids: [],
};
const DEFINITIONS = [ISSUER, stakeholder('SH-A'), stockClass('CLS-A'), stockIssuance()];

const relatedTo = (id: string, ...related: NonNullable<OcfDocument['related_objects']>): OcfDocument => ({
  ...document(id, []),
  related_objects: related,
});
const given = (operation: UpdateOperation, book = baseBook()): string[] =>
  resolveUpdateInputs(book.index(), [operation]).inputs.records.map(({ contractId }) => contractId);

describe('the objects a document or a financing names', () => {
  it('are given to the write', () => {
    const data = relatedTo(
      'DOC',
      { object_type: 'STAKEHOLDER', object_id: 'SH-A' },
      { object_type: 'TX_STOCK_ISSUANCE', object_id: 'ISS-A1' }
    );
    expect(given({ kind: 'create', type: 'document', data })).toEqual(['cid-SH-A', 'cid-ISS-A1']);
    expect(given({ kind: 'create', type: 'financing', data: financing('FIN', ['ISS-A1']) })).toEqual(['cid-ISS-A1']);
  });

  it('are given to an edit when it newly names them', () => {
    const book = baseBook()
      .record('financing', financing('FIN', ['ISS-A1']))
      .record('warrantIssuance', warrantIssuance('WAR', 'S-W'));
    const edit: UpdateOperation = { kind: 'edit', type: 'financing', data: financing('FIN', ['WAR', 'ISS-A1']) };
    expect(given(edit, book).sort()).toEqual(['cid-FIN', 'cid-WAR']);
  });

  it('are reported when neither the book nor the update has them', () => {
    const missing = (operation: UpdateOperation): string[] =>
      resolveUpdateInputs(baseBook().index(), [operation]).missing.map(({ id }) => id);
    expect(missing({ kind: 'create', type: 'financing', data: financing('FIN', ['SH-A']) })).toEqual(['SH-A']);
    const data = relatedTo('DOC', { object_type: 'FINANCING', object_id: 'SH-A' });
    expect(missing({ kind: 'create', type: 'document', data })).toEqual(['SH-A']);
  });

  it('are planned first, and a record without one of its objects is left out', () => {
    const plan = planBook([
      relatedTo(
        'DOC-A',
        { object_type: 'DOCUMENT', object_id: 'DOC-B' },
        { object_type: 'ISSUER', object_id: 'ISSUER-1' },
        { object_type: 'FINANCING', object_id: 'FIN' }
      ),
      relatedTo('DOC-B', { object_type: 'DOCUMENT', object_id: 'DOC-A' }),
      relatedTo('DOC-C', { object_type: 'VALUATION', object_id: 'NONE' }),
      financing('FIN', ['ISS-A1']),
      financing('FIN-B', ['CLS-A']),
      ...DEFINITIONS,
    ]);
    const order = plan.updates.flat().map((operation) => (operation.kind === 'create' ? operation.data.id : ''));
    expect(order.slice(0, 4)).toEqual(['SH-A', 'CLS-A', 'ISS-A1', 'FIN']);
    expect(order.slice(4).sort()).toEqual(['DOC-A', 'DOC-B']);
    expect(Object.fromEntries(plan.unplanned.map(({ objectId, reason }) => [objectId, reason]))).toEqual({
      'DOC-C': 'The source has no valuation NONE, which it names',
      'FIN-B': 'The source has no issuance CLS-A, which it names',
    });
  });

  it('are not deleted while named, unless a financing still finds an issuance with the ID', () => {
    const deletion: UpdateOperation = { kind: 'delete', type: 'warrantIssuance', objectId: 'WAR' };
    const book = () =>
      baseBook()
        .record('warrantIssuance', warrantIssuance('WAR', 'S-W'))
        .record('financing', financing('FIN', ['WAR']));
    const related = relatedTo('DOC', { object_type: 'TX_WARRANT_ISSUANCE', object_id: 'WAR' });
    const twin = stockIssuance({ id: 'WAR', security_id: 'S-TWIN' });
    const orphans = (left: TestBook): string[] =>
      findOrphanedReferences(left.index(), [deletion]).map(({ from }) => from.objectId);
    expect(orphans(book())).toEqual(['FIN']);
    expect(orphans(book().record('document', related)).sort()).toEqual(['DOC', 'FIN']);
    expect(orphans(book().record('document', related).record('stockIssuance', twin, 'cid-twin'))).toEqual(['DOC']);
  });

  it('come with the contract of a security when the date of a record that ends or acts on it changes', () => {
    const retraction = (date: string): OcfWarrantRetraction => ({
      object_type: 'TX_WARRANT_RETRACTION',
      id: 'RET',
      date,
      security_id: 'S-W',
      reason_text: 'Entered in error',
    });
    const inputs = (data: OcfWarrantRetraction): string[] =>
      resolveUpdateInputs(
        baseBook()
          .record('warrantIssuance', warrantIssuance('WAR', 'S-W'))
          .nonStock(nonStockSecurity({ security_id: 'S-W' }))
          .record('warrantRetraction', retraction('2024-05-01'))
          .index(),
        [{ kind: 'edit', type: 'warrantRetraction', data }]
      ).inputs.nonStock;
    expect(inputs(retraction('2024-06-01'))).toHaveLength(1);
    expect(inputs({ ...retraction('2024-05-01'), reason_text: 'Duplicate' })).toEqual([]);
  });
});
