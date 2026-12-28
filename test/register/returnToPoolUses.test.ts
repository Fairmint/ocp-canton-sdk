import { resolveUpdateInputs } from '../../src/register/inputs';
import type { UpdateOperation } from '../../src/types/register';
import { baseBook, nonStockSecurity, warrantIssuance } from './bookFixtures';

const giveBack = (securityId: string): UpdateOperation => ({
  kind: 'create',
  type: 'stockPlanReturnToPool',
  data: {
    object_type: 'TX_STOCK_PLAN_RETURN_TO_POOL',
    id: `RET-${securityId}`,
    date: '2024-04-01',
    security_id: securityId,
    stock_plan_id: 'PLAN',
    quantity: '1',
    reason_text: 'Cancelled',
  },
});

it('gives a return to pool the contract of its security, whatever its instrument', () => {
  const index = baseBook()
    .record('warrantIssuance', warrantIssuance('WAR', 'S-W1'))
    .nonStock(nonStockSecurity())
    .index();
  expect(resolveUpdateInputs(index, [giveBack('S-A1')]).inputs).toMatchObject({ lots: ['lot-S-A1'], nonStock: [] });
  expect(resolveUpdateInputs(index, [giveBack('S-W1')]).inputs).toMatchObject({
    lots: [],
    nonStock: ['non-stock-S-W1'],
  });
  expect(JSON.stringify(resolveUpdateInputs(index, [giveBack('S-X')]).missing)).toContain('S-X');
});
