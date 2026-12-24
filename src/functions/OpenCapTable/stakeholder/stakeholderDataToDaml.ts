import { type Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import type { ContactInfo, ContactInfoWithoutName, EmailType, Name, OcfStakeholder, PhoneType } from '../../../types';
import {
  emailTypeToDaml,
  phoneTypeToDaml,
  stakeholderRelationshipTypeToDaml,
  stakeholderStatusToDaml,
  stakeholderTypeToDaml,
} from '../../../utils/enumConversions';
import { assertSafeOcfJson } from '../../../utils/ocfJsonValidation';
import { parseOcfEntityInput } from '../../../utils/ocfZodSchemas';
import { mergeStakeholderRelationships } from '../../../utils/stakeholderRelationships';
import { addressToDaml, cleanComments, optionalString } from '../../../utils/typeConversions';

function emailToDaml(email: {
  email_type: EmailType;
  email_address: string;
}): Fairmint.OpenCapTable.Types.Contact.OcfEmail {
  return {
    email_type: emailTypeToDaml(email.email_type),
    email_address: email.email_address,
  };
}

function phoneToDaml(phone: {
  phone_type: PhoneType;
  phone_number: string;
}): Fairmint.OpenCapTable.Types.Contact.OcfPhone {
  return {
    phone_type: phoneTypeToDaml(phone.phone_type),
    phone_number: phone.phone_number,
  };
}

function nameToDaml(n: Name | undefined, fieldPath: string): Fairmint.OpenCapTable.OCF.Stakeholder.OcfName {
  if (!n) {
    throw new OcpValidationError(fieldPath, 'Required field is missing', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      expectedType: 'Name',
      receivedValue: n,
    });
  }
  return {
    legal_name: n.legal_name,
    first_name: optionalString(n.first_name),
    last_name: optionalString(n.last_name),
  };
}

function contactInfoToDaml(info: ContactInfo): Fairmint.OpenCapTable.OCF.Stakeholder.OcfContactInfo {
  return {
    name: nameToDaml(info.name, 'stakeholder.primary_contact.name'),
    phone_numbers: (info.phone_numbers ?? []).map(phoneToDaml),
    emails: (info.emails ?? []).map(emailToDaml),
  };
}

/**
 * OCF allows both lists to be empty and the v34 contract does not. Such contact details say nothing, so they are
 * written as absent. A primary contact without either still has a name to lose, so the v34 check refuses that one.
 */
function contactInfoWithoutNameToDaml(
  info: ContactInfoWithoutName
): Fairmint.OpenCapTable.OCF.Stakeholder.OcfContactInfoWithoutName | null {
  const phones = (info.phone_numbers ?? []).map(phoneToDaml);
  const emails = (info.emails ?? []).map(emailToDaml);
  if (phones.length === 0 && emails.length === 0) return null;

  return {
    phone_numbers: phones,
    emails,
  };
}

export function stakeholderDataToDaml(data: OcfStakeholder): Fairmint.OpenCapTable.OCF.Stakeholder.StakeholderOcfData {
  assertSafeOcfJson(data, 'stakeholder');

  if (!data.id) {
    throw new OcpValidationError('stakeholder.id', 'Required field is missing or empty', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
    });
  }

  const payload: Fairmint.OpenCapTable.OCF.Stakeholder.StakeholderOcfData = {
    id: data.id,
    name: nameToDaml(data.name, 'stakeholder.name'),
    stakeholder_type: stakeholderTypeToDaml(data.stakeholder_type),
    issuer_assigned_id: optionalString(data.issuer_assigned_id),
    primary_contact: data.primary_contact ? contactInfoToDaml(data.primary_contact) : null,
    contact_info: data.contact_info ? contactInfoWithoutNameToDaml(data.contact_info) : null,
    addresses: (data.addresses ?? []).map(addressToDaml),
    tax_ids: data.tax_ids ?? [],
    comments: cleanComments(data.comments),
    current_relationships: mergeStakeholderRelationships(data.current_relationships, data.current_relationship).map(
      stakeholderRelationshipTypeToDaml
    ),
    current_status: data.current_status ? stakeholderStatusToDaml(data.current_status) : null,
  };

  parseOcfEntityInput('stakeholder', data);
  return payload;
}
