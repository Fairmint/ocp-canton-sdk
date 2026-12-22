import { OcpErrorCodes, OcpParseError } from '../errors';
import type {
  EmailType,
  PhoneType,
  StakeholderRelationshipType,
  StakeholderStatus,
  StakeholderType,
  StockClassType,
} from '../types/native';

// Keep public utility declarations structural so generated DAML codecs remain
// an implementation detail of the ledger boundary.
type DamlEmailType = 'OcfEmailTypeBusiness' | 'OcfEmailTypePersonal' | 'OcfEmailTypeOther';
type DamlPhoneType = 'OcfPhoneHome' | 'OcfPhoneMobile' | 'OcfPhoneBusiness' | 'OcfPhoneOther';
type DamlStakeholderType = 'OcfStakeholderTypeIndividual' | 'OcfStakeholderTypeInstitution';

export function emailTypeToDaml(emailType: EmailType): DamlEmailType {
  switch (emailType) {
    case 'PERSONAL':
      return 'OcfEmailTypePersonal';
    case 'BUSINESS':
      return 'OcfEmailTypeBusiness';
    case 'OTHER':
      return 'OcfEmailTypeOther';
    default: {
      const exhaustiveCheck: never = emailType;
      throw new OcpParseError(`Unknown email type: ${exhaustiveCheck as string}`, {
        source: 'emailType',
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
    }
  }
}

export function damlEmailTypeToNative(damlType: DamlEmailType): EmailType {
  switch (damlType) {
    case 'OcfEmailTypePersonal':
      return 'PERSONAL';
    case 'OcfEmailTypeBusiness':
      return 'BUSINESS';
    case 'OcfEmailTypeOther':
      return 'OTHER';
    default: {
      const exhaustiveCheck: never = damlType;
      throw new OcpParseError(`Unknown DAML email type: ${exhaustiveCheck as string}`, {
        source: 'damlEmailType',
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
    }
  }
}

export function phoneTypeToDaml(phoneType: PhoneType): DamlPhoneType {
  switch (phoneType) {
    case 'HOME':
      return 'OcfPhoneHome';
    case 'MOBILE':
      return 'OcfPhoneMobile';
    case 'BUSINESS':
      return 'OcfPhoneBusiness';
    case 'OTHER':
      return 'OcfPhoneOther';
    default: {
      const exhaustiveCheck: never = phoneType;
      throw new OcpParseError(`Unknown phone type: ${exhaustiveCheck as string}`, {
        source: 'phoneType',
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
    }
  }
}

export function damlPhoneTypeToNative(damlType: DamlPhoneType): PhoneType {
  switch (damlType) {
    case 'OcfPhoneHome':
      return 'HOME';
    case 'OcfPhoneMobile':
      return 'MOBILE';
    case 'OcfPhoneBusiness':
      return 'BUSINESS';
    case 'OcfPhoneOther':
      return 'OTHER';
    default: {
      const exhaustiveCheck: never = damlType;
      throw new OcpParseError(`Unknown DAML phone type: ${exhaustiveCheck as string}`, {
        source: 'damlPhoneType',
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
    }
  }
}

export function stakeholderTypeToDaml(stakeholderType: StakeholderType): DamlStakeholderType {
  switch (stakeholderType) {
    case 'INDIVIDUAL':
      return 'OcfStakeholderTypeIndividual';
    case 'INSTITUTION':
      return 'OcfStakeholderTypeInstitution';
    default: {
      const exhaustiveCheck: never = stakeholderType;
      throw new OcpParseError(`Unknown stakeholder type: ${exhaustiveCheck as string}`, {
        source: 'stakeholderType',
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
    }
  }
}

export function damlStakeholderTypeToNative(damlType: DamlStakeholderType): StakeholderType {
  switch (damlType) {
    case 'OcfStakeholderTypeIndividual':
      return 'INDIVIDUAL';
    case 'OcfStakeholderTypeInstitution':
      return 'INSTITUTION';
    default: {
      const exhaustiveCheck: never = damlType;
      throw new OcpParseError(`Unknown DAML stakeholder type: ${exhaustiveCheck as string}`, {
        source: 'damlStakeholderType',
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
    }
  }
}

export function stockClassTypeToDaml(
  stockClassType: StockClassType
): 'OcfStockClassTypePreferred' | 'OcfStockClassTypeCommon' {
  switch (stockClassType) {
    case 'PREFERRED':
      return 'OcfStockClassTypePreferred';
    case 'COMMON':
      return 'OcfStockClassTypeCommon';
    default: {
      const exhaustiveCheck: never = stockClassType;
      throw new OcpParseError(`Unknown stock class type: ${exhaustiveCheck as string}`, {
        source: 'stockClassType',
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
    }
  }
}

export function damlStockClassTypeToNative(damlType: string): StockClassType {
  switch (damlType) {
    case 'OcfStockClassTypePreferred':
      return 'PREFERRED';
    case 'OcfStockClassTypeCommon':
      return 'COMMON';
    default:
      throw new OcpParseError(`Unknown DAML stock class type: ${damlType}`, {
        source: 'damlStockClassType',
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
  }
}

export type DamlStakeholderRelationshipType =
  | 'OcfRelAdvisor'
  | 'OcfRelBoardMember'
  | 'OcfRelConsultant'
  | 'OcfRelEmployee'
  | 'OcfRelExAdvisor'
  | 'OcfRelExConsultant'
  | 'OcfRelExEmployee'
  | 'OcfRelExecutive'
  | 'OcfRelFounder'
  | 'OcfRelInvestor'
  | 'OcfRelNonUsEmployee'
  | 'OcfRelOfficer'
  | 'OcfRelOther';

/** Single source for relationship validation and encoding; `satisfies` forces every OCF value to have a DAML tag. */
export const STAKEHOLDER_RELATIONSHIP_TYPE_TO_DAML = {
  ADVISOR: 'OcfRelAdvisor',
  BOARD_MEMBER: 'OcfRelBoardMember',
  CONSULTANT: 'OcfRelConsultant',
  EMPLOYEE: 'OcfRelEmployee',
  EX_ADVISOR: 'OcfRelExAdvisor',
  EX_CONSULTANT: 'OcfRelExConsultant',
  EX_EMPLOYEE: 'OcfRelExEmployee',
  EXECUTIVE: 'OcfRelExecutive',
  FOUNDER: 'OcfRelFounder',
  INVESTOR: 'OcfRelInvestor',
  NON_US_EMPLOYEE: 'OcfRelNonUsEmployee',
  OFFICER: 'OcfRelOfficer',
  OTHER: 'OcfRelOther',
} as const satisfies Record<StakeholderRelationshipType, DamlStakeholderRelationshipType>;

export const STAKEHOLDER_RELATIONSHIP_TYPES = Object.freeze(
  Object.keys(STAKEHOLDER_RELATIONSHIP_TYPE_TO_DAML) as StakeholderRelationshipType[]
);

const STAKEHOLDER_RELATIONSHIP_TYPE_SET: ReadonlySet<string> = new Set(STAKEHOLDER_RELATIONSHIP_TYPES);

export function isStakeholderRelationshipType(value: unknown): value is StakeholderRelationshipType {
  return typeof value === 'string' && STAKEHOLDER_RELATIONSHIP_TYPE_SET.has(value);
}

export function stakeholderRelationshipTypeToDaml(
  relationship: StakeholderRelationshipType
): DamlStakeholderRelationshipType {
  if (isStakeholderRelationshipType(relationship)) {
    return STAKEHOLDER_RELATIONSHIP_TYPE_TO_DAML[relationship];
  }

  throw new OcpParseError(`Unknown stakeholder relationship type: ${String(relationship)}`, {
    source: 'stakeholderRelationshipType',
    code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
  });
}

export function damlStakeholderRelationshipToNative(
  damlType: DamlStakeholderRelationshipType
): StakeholderRelationshipType {
  switch (damlType) {
    case 'OcfRelEmployee':
      return 'EMPLOYEE';
    case 'OcfRelExEmployee':
      return 'EX_EMPLOYEE';
    case 'OcfRelNonUsEmployee':
      return 'NON_US_EMPLOYEE';
    case 'OcfRelAdvisor':
      return 'ADVISOR';
    case 'OcfRelExAdvisor':
      return 'EX_ADVISOR';
    case 'OcfRelInvestor':
      return 'INVESTOR';
    case 'OcfRelFounder':
      return 'FOUNDER';
    case 'OcfRelBoardMember':
      return 'BOARD_MEMBER';
    case 'OcfRelOfficer':
      return 'OFFICER';
    case 'OcfRelExecutive':
      return 'EXECUTIVE';
    case 'OcfRelConsultant':
      return 'CONSULTANT';
    case 'OcfRelExConsultant':
      return 'EX_CONSULTANT';
    case 'OcfRelOther':
      return 'OTHER';
    default: {
      const exhaustiveCheck: never = damlType;
      throw new OcpParseError(`Unknown DAML stakeholder relationship type: ${exhaustiveCheck as string}`, {
        source: 'damlStakeholderRelationshipType',
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
    }
  }
}

export type DamlStakeholderStatus =
  | 'OcfStakeholderStatusActive'
  | 'OcfStakeholderStatusLeaveOfAbsence'
  | 'OcfStakeholderStatusTerminationVoluntaryOther'
  | 'OcfStakeholderStatusTerminationVoluntaryGoodCause'
  | 'OcfStakeholderStatusTerminationVoluntaryRetirement'
  | 'OcfStakeholderStatusTerminationInvoluntaryOther'
  | 'OcfStakeholderStatusTerminationInvoluntaryDeath'
  | 'OcfStakeholderStatusTerminationInvoluntaryDisability'
  | 'OcfStakeholderStatusTerminationInvoluntaryWithCause';

export function stakeholderStatusToDaml(status: StakeholderStatus): DamlStakeholderStatus {
  switch (status) {
    case 'ACTIVE':
      return 'OcfStakeholderStatusActive';
    case 'LEAVE_OF_ABSENCE':
      return 'OcfStakeholderStatusLeaveOfAbsence';
    case 'TERMINATION_VOLUNTARY_OTHER':
      return 'OcfStakeholderStatusTerminationVoluntaryOther';
    case 'TERMINATION_VOLUNTARY_GOOD_CAUSE':
      return 'OcfStakeholderStatusTerminationVoluntaryGoodCause';
    case 'TERMINATION_VOLUNTARY_RETIREMENT':
      return 'OcfStakeholderStatusTerminationVoluntaryRetirement';
    case 'TERMINATION_INVOLUNTARY_OTHER':
      return 'OcfStakeholderStatusTerminationInvoluntaryOther';
    case 'TERMINATION_INVOLUNTARY_DEATH':
      return 'OcfStakeholderStatusTerminationInvoluntaryDeath';
    case 'TERMINATION_INVOLUNTARY_DISABILITY':
      return 'OcfStakeholderStatusTerminationInvoluntaryDisability';
    case 'TERMINATION_INVOLUNTARY_WITH_CAUSE':
      return 'OcfStakeholderStatusTerminationInvoluntaryWithCause';
    default: {
      const exhaustiveCheck: never = status;
      throw new OcpParseError(`Unknown stakeholder status: ${exhaustiveCheck as string}`, {
        source: 'stakeholderStatus',
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
    }
  }
}

export function damlStakeholderStatusToNative(
  damlStatus: DamlStakeholderStatus,
  source = 'damlStakeholderStatus'
): StakeholderStatus {
  switch (damlStatus) {
    case 'OcfStakeholderStatusActive':
      return 'ACTIVE';
    case 'OcfStakeholderStatusLeaveOfAbsence':
      return 'LEAVE_OF_ABSENCE';
    case 'OcfStakeholderStatusTerminationVoluntaryOther':
      return 'TERMINATION_VOLUNTARY_OTHER';
    case 'OcfStakeholderStatusTerminationVoluntaryGoodCause':
      return 'TERMINATION_VOLUNTARY_GOOD_CAUSE';
    case 'OcfStakeholderStatusTerminationVoluntaryRetirement':
      return 'TERMINATION_VOLUNTARY_RETIREMENT';
    case 'OcfStakeholderStatusTerminationInvoluntaryOther':
      return 'TERMINATION_INVOLUNTARY_OTHER';
    case 'OcfStakeholderStatusTerminationInvoluntaryDeath':
      return 'TERMINATION_INVOLUNTARY_DEATH';
    case 'OcfStakeholderStatusTerminationInvoluntaryDisability':
      return 'TERMINATION_INVOLUNTARY_DISABILITY';
    case 'OcfStakeholderStatusTerminationInvoluntaryWithCause':
      return 'TERMINATION_INVOLUNTARY_WITH_CAUSE';
    default: {
      const exhaustiveCheck: never = damlStatus;
      throw new OcpParseError(`Unknown DAML stakeholder status: ${exhaustiveCheck as string}`, {
        source,
        code: OcpErrorCodes.UNKNOWN_ENUM_VALUE,
      });
    }
  }
}
