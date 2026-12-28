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

  it('finds an issuance edited to hold shares when an event on a whole lot names it as its balance', () => {
    // The ledger does not check the event again when only the issuance is edited
    const issuance = (quantity: string) => stockIssuance({ id: 'ISS-B', security_id: 'S-B', custom_id: 'B', quantity });
    const book = () =>
      baseBook().record('stockIssuance', issuance('0')).record('stockCancellation', {
        object_type: 'TX_STOCK_CANCELLATION',
        id: 'CX',
        date: stockIssuance().date,
        security_id: stockIssuance().security_id,
        quantity: stockIssuance().quantity,
        balance_security_id: 'S-B',
        reason_text: 'Returned',
      });
    expect(rulesOf([{ kind: 'edit', type: 'stockIssuance', data: issuance('0.0') }], book())).toEqual([]);
    expect(rulesOf([{ kind: 'edit', type: 'stockIssuance', data: issuance('500') }], book())).toEqual([
      'balance_quantity',
    ]);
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
