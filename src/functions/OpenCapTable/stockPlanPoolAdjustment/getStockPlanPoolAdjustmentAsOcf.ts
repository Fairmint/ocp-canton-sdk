import type { LedgerJsonApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import type { GetByContractIdParams } from '../../../types/common';
import type { OcfStockPlanPoolAdjustment } from '../../../types/native';
import {
  damlTimeToDateString,
  normalizeNumericString,
  optionalDamlTimeToDateString,
} from '../../../utils/typeConversions';
import { readSingleContract } from '../shared/singleContractRead';

export interface GetStockPlanPoolAdjustmentAsOcfParams extends GetByContractIdParams {}
export interface GetStockPlanPoolAdjustmentAsOcfResult {
  event: OcfStockPlanPoolAdjustment;
  contractId: string;
}

type StockPlanPoolAdjustmentCreateArgument = Fairmint.OpenCapTable.OCF.StockPlanPoolAdjustment.StockPlanPoolAdjustment;

type StockPlanPoolAdjustmentOcfData = Fairmint.OpenCapTable.OCF.StockPlanPoolAdjustment.StockPlanPoolAdjustmentOcfData;

export function damlStockPlanPoolAdjustmentDataToNative(
  data: StockPlanPoolAdjustmentOcfData
): OcfStockPlanPoolAdjustment {
  // DAML Numeric may arrive as a number at runtime.
  const sharesReserved = data.shares_reserved as string | number;
  const sharesReservedStr = typeof sharesReserved === 'number' ? sharesReserved.toString() : sharesReserved;
  const boardApprovalDate = optionalDamlTimeToDateString(
    data.board_approval_date,
    'stockPlanPoolAdjustment.board_approval_date'
  );
  const stockholderApprovalDate = optionalDamlTimeToDateString(
    data.stockholder_approval_date,
    'stockPlanPoolAdjustment.stockholder_approval_date'
  );

  return {
    object_type: 'TX_STOCK_PLAN_POOL_ADJUSTMENT',
    id: data.id,
    date: damlTimeToDateString(data.date, 'stockPlanPoolAdjustment.date'),
    stock_plan_id: data.stock_plan_id,
    shares_reserved: normalizeNumericString(sharesReservedStr),
    ...(boardApprovalDate !== undefined ? { board_approval_date: boardApprovalDate } : {}),
    ...(stockholderApprovalDate !== undefined ? { stockholder_approval_date: stockholderApprovalDate } : {}),
    ...(Array.isArray(data.comments) && data.comments.length ? { comments: data.comments } : {}),
  };
}

export async function getStockPlanPoolAdjustmentAsOcf(
  client: LedgerJsonApiClient,
  params: GetStockPlanPoolAdjustmentAsOcfParams
): Promise<GetStockPlanPoolAdjustmentAsOcfResult> {
  const { createArgument } = await readSingleContract(client, params, {
    operation: 'getStockPlanPoolAdjustmentAsOcf',
    expectedTemplateId: Fairmint.OpenCapTable.OCF.StockPlanPoolAdjustment.StockPlanPoolAdjustment.templateId,
  });
  const contract = createArgument as StockPlanPoolAdjustmentCreateArgument;

  const native = damlStockPlanPoolAdjustmentDataToNative(contract.adjustment_data);
  return { event: native, contractId: params.contractId };
}
