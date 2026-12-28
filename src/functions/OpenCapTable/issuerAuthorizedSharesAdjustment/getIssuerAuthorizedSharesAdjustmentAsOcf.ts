import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import type { GetByContractIdParams } from '../../../types/common';
import type { OcfIssuerAuthorizedSharesAdjustment } from '../../../types/native';
import {
  damlDateToDateString,
  normalizeNumericString,
  optionalDamlDateToDateString,
} from '../../../utils/typeConversions';
import { readSingleContract } from '../shared/singleContractRead';

export interface GetIssuerAuthorizedSharesAdjustmentAsOcfParams extends GetByContractIdParams {}
export interface GetIssuerAuthorizedSharesAdjustmentAsOcfResult {
  event: OcfIssuerAuthorizedSharesAdjustment;
  contractId: string;
}

export function damlIssuerAuthorizedSharesAdjustmentDataToNative(
  d: Record<string, unknown>
): OcfIssuerAuthorizedSharesAdjustment {
  if (!d.id || typeof d.id !== 'string')
    throw new OcpValidationError('issuerAuthorizedSharesAdjustment.id', 'Missing or invalid id', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: d.id,
    });
  if (!d.issuer_id || typeof d.issuer_id !== 'string')
    throw new OcpValidationError('issuerAuthorizedSharesAdjustment.issuer_id', 'Missing or invalid issuer_id', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      receivedValue: d.issuer_id,
    });
  if (d.new_shares_authorized === undefined || d.new_shares_authorized === null)
    throw new OcpValidationError(
      'issuerAuthorizedSharesAdjustment.new_shares_authorized',
      'Missing new_shares_authorized',
      { code: OcpErrorCodes.REQUIRED_FIELD_MISSING }
    );
  if (typeof d.new_shares_authorized !== 'string' && typeof d.new_shares_authorized !== 'number')
    throw new OcpValidationError(
      'issuerAuthorizedSharesAdjustment.new_shares_authorized',
      `Must be string or number, got ${typeof d.new_shares_authorized}`,
      { code: OcpErrorCodes.INVALID_TYPE, expectedType: 'string | number', receivedValue: d.new_shares_authorized }
    );
  const boardApprovalDate = optionalDamlDateToDateString(
    d.board_approval_date,
    'issuerAuthorizedSharesAdjustment.board_approval_date'
  );
  const stockholderApprovalDate = optionalDamlDateToDateString(
    d.stockholder_approval_date,
    'issuerAuthorizedSharesAdjustment.stockholder_approval_date'
  );

  return {
    object_type: 'TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT',
    id: d.id,
    date: damlDateToDateString(d.date, 'issuerAuthorizedSharesAdjustment.date'),
    issuer_id: d.issuer_id,
    new_shares_authorized: normalizeNumericString(
      typeof d.new_shares_authorized === 'number' ? String(d.new_shares_authorized) : d.new_shares_authorized
    ),
    ...(boardApprovalDate !== undefined ? { board_approval_date: boardApprovalDate } : {}),
    ...(stockholderApprovalDate !== undefined ? { stockholder_approval_date: stockholderApprovalDate } : {}),
    ...(Array.isArray(d.comments) && d.comments.length ? { comments: d.comments } : {}),
  };
}

export async function getIssuerAuthorizedSharesAdjustmentAsOcf(
  client: LedgerJsonApiClient,
  params: GetIssuerAuthorizedSharesAdjustmentAsOcfParams
): Promise<GetIssuerAuthorizedSharesAdjustmentAsOcfResult> {
  const { createArgument: arg } = await readSingleContract(client, params, {
    operation: 'getIssuerAuthorizedSharesAdjustmentAsOcf',
    expectedTemplateId:
      Fairmint.OpenCapTable.OCF.IssuerAuthorizedSharesAdjustment.IssuerAuthorizedSharesAdjustment.templateId,
  });
  const d = (arg.ocf_data ?? arg) as Record<string, unknown>;

  const native = damlIssuerAuthorizedSharesAdjustmentDataToNative(d);
  return { event: native, contractId: params.contractId };
}
