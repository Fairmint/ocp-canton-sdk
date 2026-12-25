import { checkUpdate, findUpdateViolations, OcpBookUpdateError } from '../../src/register/checks';
import type { UpdateOperation } from '../../src/types/register';
import { baseBook, financing, stakeholder, stockIssuance } from './bookFixtures';

const rulesOf = (operations: UpdateOperation[], book = baseBook()) =>
  findUpdateViolations(book.index(), operations).map(({ rule }) => rule);

describe('findUpdateViolations', () => {
  it('finds nothing in a good update, whatever is wrong with the book already', () => {
    // The base book has no issuer, which is an error of its own
    expect(rulesOf([{ kind: 'create', type: 'stakeholder', data: stakeholder('SH-C') }])).toEqual([]);
  });

  it('finds what a record, a stock event, an edit or a deletion makes wrong', () => {
    expect(rulesOf([{ kind: 'create', type: 'financing', data: financing('FIN', ['NONE']) }])).not.toEqual([]);
    expect(rulesOf([{ kind: 'delete', type: 'stakeholder', objectId: 'SH-A' }])).not.toEqual([]);
    expect(
      rulesOf([{ kind: 'edit', type: 'stockIssuance', data: stockIssuance({ stakeholder_id: 'NOBODY' }) }])
    ).not.toEqual([]);
  });

  it('finds an ID that is in use', () => {
    expect(rulesOf([{ kind: 'create', type: 'stakeholder', data: stakeholder('SH-A') }])).toEqual([
      'duplicate_object_id',
    ]);
  });

  it('leaves out an error that the book has already', () => {
    const wrong = financing('FIN', ['NONE']);
    expect(rulesOf([{ kind: 'create', type: 'financing', data: wrong }])).not.toEqual([]);
    const book = baseBook().record('financing', wrong);
    expect(rulesOf([{ kind: 'edit', type: 'financing', data: { ...wrong, name: 'Corrected' } }], book)).toEqual([]);
  });

  it('finds another record that names what is missing already', () => {
    const book = () => baseBook().record('financing', financing('FIN', ['NONE']));
    expect(rulesOf([{ kind: 'create', type: 'financing', data: financing('FIN-2', ['NONE']) }], book())).not.toEqual(
      []
    );
    expect(rulesOf([{ kind: 'delete', type: 'financing', objectId: 'FIN' }], book())).toEqual([]);
  });
});

describe('checkUpdate', () => {
  it('throws every error an update adds, and names the first', () => {
    const operations: UpdateOperation[] = [
      { kind: 'create', type: 'financing', data: financing('FIN-1', ['NONE-1']) },
      { kind: 'create', type: 'financing', data: financing('FIN-2', ['NONE-2']) },
    ];
    let thrown: unknown;
    try {
      checkUpdate(baseBook().index(), operations);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(OcpBookUpdateError);
    expect(thrown).toMatchObject({ classification: 'book_check_failed', message: expect.stringContaining('NONE-1') });
    expect((thrown as OcpBookUpdateError).violations).toHaveLength(2);
  });
});
