import {
  damlEmailTypeToNative,
  damlPhoneTypeToNative,
  damlStakeholderRelationshipToNative,
  damlStakeholderStatusToNative,
  damlStakeholderTypeToNative,
  damlStockClassTypeToNative,
  emailTypeToDaml,
  phoneTypeToDaml,
  stakeholderRelationshipTypeToDaml,
  stakeholderStatusToDaml,
  stakeholderTypeToDaml,
  stockClassTypeToDaml,
  type DamlStakeholderRelationshipType,
} from '../../src/utils/enumConversions';

describe('enumConversions', () => {
  test.each([
    ['PERSONAL', 'OcfEmailTypePersonal'],
    ['BUSINESS', 'OcfEmailTypeBusiness'],
    ['OTHER', 'OcfEmailTypeOther'],
  ] as const)('maps email type %s to and from %s', (native, daml) => {
    expect(emailTypeToDaml(native)).toBe(daml);
    expect(damlEmailTypeToNative(daml)).toBe(native);
  });

  test.each([
    ['HOME', 'OcfPhoneHome'],
    ['MOBILE', 'OcfPhoneMobile'],
    ['BUSINESS', 'OcfPhoneBusiness'],
    ['OTHER', 'OcfPhoneOther'],
  ] as const)('maps phone type %s to and from %s', (native, daml) => {
    expect(phoneTypeToDaml(native)).toBe(daml);
    expect(damlPhoneTypeToNative(daml)).toBe(native);
  });

  test.each([
    ['INDIVIDUAL', 'OcfStakeholderTypeIndividual'],
    ['INSTITUTION', 'OcfStakeholderTypeInstitution'],
  ] as const)('maps stakeholder type %s to and from %s', (native, daml) => {
    expect(stakeholderTypeToDaml(native)).toBe(daml);
    expect(damlStakeholderTypeToNative(daml)).toBe(native);
  });

  test.each([
    ['COMMON', 'OcfStockClassTypeCommon'],
    ['PREFERRED', 'OcfStockClassTypePreferred'],
  ] as const)('maps stock class type %s to and from %s', (native, daml) => {
    expect(stockClassTypeToDaml(native)).toBe(daml);
    expect(damlStockClassTypeToNative(daml)).toBe(native);
  });

  test.each([
    ['EMPLOYEE', 'OcfRelEmployee'],
    ['ADVISOR', 'OcfRelAdvisor'],
    ['INVESTOR', 'OcfRelInvestor'],
    ['FOUNDER', 'OcfRelFounder'],
    ['BOARD_MEMBER', 'OcfRelBoardMember'],
    ['OFFICER', 'OcfRelOfficer'],
    ['OTHER', 'OcfRelOther'],
    ['CONSULTANT', 'OcfRelConsultant'],
    ['EX_ADVISOR', 'OcfRelExAdvisor'],
    ['EX_CONSULTANT', 'OcfRelExConsultant'],
    ['EX_EMPLOYEE', 'OcfRelExEmployee'],
    ['EXECUTIVE', 'OcfRelExecutive'],
    ['NON_US_EMPLOYEE', 'OcfRelNonUsEmployee'],
  ] as const)('maps stakeholder relationship %s to and from %s', (native, daml) => {
    expect(stakeholderRelationshipTypeToDaml(native)).toBe(daml);
    expect(damlStakeholderRelationshipToNative(daml)).toBe(native);
  });

  test.each([
    ['ACTIVE', 'OcfStakeholderStatusActive'],
    ['LEAVE_OF_ABSENCE', 'OcfStakeholderStatusLeaveOfAbsence'],
    ['TERMINATION_VOLUNTARY_OTHER', 'OcfStakeholderStatusTerminationVoluntaryOther'],
    ['TERMINATION_VOLUNTARY_GOOD_CAUSE', 'OcfStakeholderStatusTerminationVoluntaryGoodCause'],
    ['TERMINATION_VOLUNTARY_RETIREMENT', 'OcfStakeholderStatusTerminationVoluntaryRetirement'],
    ['TERMINATION_INVOLUNTARY_OTHER', 'OcfStakeholderStatusTerminationInvoluntaryOther'],
    ['TERMINATION_INVOLUNTARY_DEATH', 'OcfStakeholderStatusTerminationInvoluntaryDeath'],
    ['TERMINATION_INVOLUNTARY_DISABILITY', 'OcfStakeholderStatusTerminationInvoluntaryDisability'],
    ['TERMINATION_INVOLUNTARY_WITH_CAUSE', 'OcfStakeholderStatusTerminationInvoluntaryWithCause'],
  ] as const)('maps stakeholder status %s to and from %s', (native, daml) => {
    expect(stakeholderStatusToDaml(native)).toBe(daml);
    expect(damlStakeholderStatusToNative(daml)).toBe(native);
  });

  describe('error handling', () => {
    test('emailTypeToDaml throws for invalid email type', () => {
      // @ts-expect-error Testing runtime behavior with invalid input
      expect(() => emailTypeToDaml('INVALID')).toThrow('Unknown email type: INVALID');
    });

    test('damlEmailTypeToNative throws for invalid DAML email type', () => {
      // @ts-expect-error Testing runtime behavior with invalid input
      expect(() => damlEmailTypeToNative('InvalidDamlType')).toThrow('Unknown DAML email type: InvalidDamlType');
    });

    test('phoneTypeToDaml throws for invalid phone type', () => {
      // @ts-expect-error Testing runtime behavior with invalid input
      expect(() => phoneTypeToDaml('INVALID')).toThrow('Unknown phone type: INVALID');
    });

    test('damlPhoneTypeToNative throws for invalid DAML phone type', () => {
      // @ts-expect-error Testing runtime behavior with invalid input
      expect(() => damlPhoneTypeToNative('InvalidDamlType')).toThrow('Unknown DAML phone type: InvalidDamlType');
    });

    test('stakeholderTypeToDaml throws for invalid stakeholder type', () => {
      // @ts-expect-error Testing runtime behavior with invalid input
      expect(() => stakeholderTypeToDaml('INVALID')).toThrow('Unknown stakeholder type: INVALID');
    });

    test('damlStakeholderTypeToNative throws for invalid DAML stakeholder type', () => {
      // @ts-expect-error Testing runtime behavior with invalid input
      expect(() => damlStakeholderTypeToNative('InvalidDamlType')).toThrow(
        'Unknown DAML stakeholder type: InvalidDamlType'
      );
    });

    test('stockClassTypeToDaml throws for invalid stock class type', () => {
      // @ts-expect-error Testing runtime behavior with invalid input
      expect(() => stockClassTypeToDaml('INVALID')).toThrow('Unknown stock class type: INVALID');
    });

    test('stakeholderStatusToDaml throws for invalid status', () => {
      // @ts-expect-error Testing runtime behavior with invalid input
      expect(() => stakeholderStatusToDaml('INVALID')).toThrow('Unknown stakeholder status: INVALID');
    });

    test('stakeholderRelationshipTypeToDaml throws for invalid relationship', () => {
      // @ts-expect-error Testing runtime behavior with invalid input
      expect(() => stakeholderRelationshipTypeToDaml('UNKNOWN')).toThrow();
    });

    test('damlStakeholderRelationshipToNative throws for invalid DAML relationship', () => {
      expect(() =>
        damlStakeholderRelationshipToNative('UnknownRelationship' as DamlStakeholderRelationshipType)
      ).toThrow('Unknown DAML stakeholder relationship type');
    });

    test('damlStakeholderStatusToNative throws for invalid DAML status', () => {
      // @ts-expect-error Testing runtime behavior with invalid input
      expect(() => damlStakeholderStatusToNative('UnknownStatus')).toThrow(
        'Unknown DAML stakeholder status: UnknownStatus'
      );
    });

    test('damlStockClassTypeToNative throws for invalid DAML stock class type', () => {
      expect(() => damlStockClassTypeToNative('InvalidType')).toThrow('Unknown DAML stock class type: InvalidType');
    });
  });
});
