import { mapDamlTriggerTypeToOcf } from '../../src/utils/typeConversions';

describe('mapDamlTriggerTypeToOcf', () => {
  test.each([
    { daml: 'OcfTriggerTypeTypeAutomaticOnDate', ocf: 'AUTOMATIC_ON_DATE' },
    { daml: 'OcfTriggerTypeTypeAutomaticOnCondition', ocf: 'AUTOMATIC_ON_CONDITION' },
    { daml: 'OcfTriggerTypeTypeElectiveInRange', ocf: 'ELECTIVE_IN_RANGE' },
    { daml: 'OcfTriggerTypeTypeElectiveOnCondition', ocf: 'ELECTIVE_ON_CONDITION' },
    { daml: 'OcfTriggerTypeTypeElectiveAtWill', ocf: 'ELECTIVE_AT_WILL' },
    { daml: 'OcfTriggerTypeTypeUnspecified', ocf: 'UNSPECIFIED' },
  ] as const)('maps $daml to $ocf', ({ daml, ocf }) => {
    expect(mapDamlTriggerTypeToOcf(daml)).toBe(ocf);
  });
});
