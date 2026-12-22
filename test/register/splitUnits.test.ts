import { outputOffsets, showOffset, splitOffset, type EventOutput } from '../../src/register/splitUnits';
import { stockTransfer } from './bookFixtures';

const RATIO = { numerator: '1', denominator: '3' };
const OUTPUTS: Record<string, EventOutput> = {
  'S-B1': { id: 'ISS-B1', quantity: '100' },
  'S-B2': { id: 'ISS-B2', quantity: '100' },
  'S-A2': { id: 'ISS-A2', quantity: '400' },
};
const outputOf = (securityId: string): EventOutput | null => OUTPUTS[securityId] ?? null;

describe('split unit offsets', () => {
  test('an offset is kept modulo the denominator, in the ledger’s show form', () => {
    expect(splitOffset(RATIO, '100')).toBe('1');
    expect(showOffset('1')).toBe('1.0');
  });

  test('the legs of a transfer and its balance follow one another from the source’s offset', () => {
    const data = stockTransfer({
      quantity: '200',
      resulting_security_ids: ['S-B1', 'S-B2'],
      balance_security_id: 'S-A2',
    });
    const offsets = outputOffsets(RATIO, { entityType: 'stockTransfer', data }, '100', outputOf);
    // 100, 200 and 300 shares follow the lineage's root: 1, 2 and 0 modulo 3.
    expect([...offsets]).toEqual([
      ['ISS-B1', '1'],
      ['ISS-B2', '2'],
      ['ISS-A2', '0'],
    ]);
  });

  test('a cancellation’s balance follows the shares it took', () => {
    const data = { id: 'CX-1', security_id: 'S-A1', quantity: '200', balance_security_id: 'S-A2' };
    expect([...outputOffsets(RATIO, { entityType: 'stockCancellation', data }, '0', outputOf)]).toEqual([
      ['ISS-A2', '2'],
    ]);
  });

  test('a conversion’s results stand on their own; its balance follows what was converted', () => {
    const data = {
      id: 'CV-1',
      security_id: 'S-A1',
      quantity_converted: '100',
      resulting_security_ids: ['S-B1'],
      balance_security_id: 'S-A2',
    };
    expect([...outputOffsets(RATIO, { entityType: 'stockConversion', data }, '0', outputOf)]).toEqual([
      ['ISS-B1', '0'],
      ['ISS-A2', '1'],
    ]);
  });

  test('skips a security the event only named', () => {
    const data = stockTransfer({ resulting_security_ids: ['S-ELSEWHERE'], balance_security_id: 'S-A2' });
    const offsets = outputOffsets(RATIO, { entityType: 'stockTransfer', data }, '0', outputOf);
    expect([...offsets.keys()]).toEqual(['ISS-A2']);
  });
});
