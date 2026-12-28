import { findings } from './bookFindings';
import { option, stock, stockPlan, tx, type OcfJson } from './bookFixtures';

const plan = stockPlan('small', { initial_shares_reserved: '100', default_cancellation_behavior: 'RETURN_TO_POOL' });
const grant = (id: string, fields: OcfJson = {}): OcfJson => option(id, { stock_plan_id: 'small', ...fields });
const retraction = tx('TX_EQUITY_COMPENSATION_RETRACTION', 'r', { security_id: 'g', reason_text: 'Entered in error' });
const exercised = (quantity: string): OcfJson[] => [
  stock('s', { date: '2020-06-01', quantity }),
  tx('TX_EQUITY_COMPENSATION_EXERCISE', 'x', {
    security_id: 'g',
    date: '2020-06-01',
    quantity,
    resulting_security_ids: ['s'],
  }),
];
const regrant = (quantity: string): OcfJson => grant('h', { date: '2021-02-01', quantity });

it('a replacement may keep the custom_id and date of the grant that was retracted', () => {
  const [wrong, right] = [grant('g', { custom_id: 'OP-1', quantity: '90' }), grant('h', { custom_id: 'OP-1' })];
  expect(findings([plan, wrong, retraction, right])).toEqual([]);
  expect(findings([wrong, right])).toContain('duplicate_custom_id?');
});

it('shares exercised before a retraction stay out of the pool', () => {
  expect(findings([plan, grant('g'), retraction, regrant('100')])).toEqual([]);
  for (const quantity of ['100', '40'])
    expect(findings([plan, grant('g'), ...exercised(quantity), retraction, regrant('100')])).toContain(
      'plan_over_reserved?'
    );
  expect(findings([plan, grant('g'), ...exercised('40'), retraction, regrant('60')])).not.toContain(
    'plan_over_reserved?'
  );
});
