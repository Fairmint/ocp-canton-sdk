import { findings } from './bookFindings';
import { poolReturn, tx, usd, type OcfJson } from './bookFixtures';

const grant = tx('TX_EQUITY_COMPENSATION_ISSUANCE', 'iss-o', {
  date: '2020-01-01',
  security_id: 'o',
  custom_id: 'OPT-1',
  stakeholder_id: 'alice',
  stock_plan_id: 'plan',
  stock_class_id: 'common',
  security_law_exemptions: [],
  quantity: '100',
  compensation_type: 'OPTION_ISO',
  exercise_price: usd('1'),
  expiration_date: null,
  termination_exercise_windows: [],
});
const cancelled = tx('TX_EQUITY_COMPENSATION_CANCELLATION', 'x', {
  security_id: 'o',
  quantity: '100',
  reason_text: 'Left',
});
const warrant = tx('TX_WARRANT_ISSUANCE', 'iss-w', {
  date: '2020-01-01',
  security_id: 'w',
  custom_id: 'W-1',
  stakeholder_id: 'alice',
  security_law_exemptions: [],
  quantity: '100',
  purchase_price: usd('1'),
  exercise_triggers: [],
});
const errors = (records: OcfJson[]): string[] => findings(records).filter((finding) => !finding.endsWith('?'));

// OCF: "Identifier for the security (stock, plan security, warrant, or convertible)"
it('lets a return name a warrant', () => {
  expect(errors([warrant, poolReturn('r', 'w', '100')])).toEqual([]);
  expect(findings([warrant, poolReturn('r', 'w', '100')])).toContain('return_of_planless_security?');
});

it('does not refuse a return that a negative one corrects', () => {
  expect(errors([grant, cancelled, poolReturn('r', 'o', '110'), poolReturn('r2', 'o', '-10')])).toEqual([]);
});

it('still refuses returning more than the grant held', () => {
  expect(errors([grant, cancelled, poolReturn('r', 'o', '101')])).toEqual(['return_exceeds_released']);
});
