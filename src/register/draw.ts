/**
 * The settlement arithmetic of one draw, computed off the ledger exactly as `CapTable_Settle` computes and checks it
 * (a port of `drawOne` in `Fairmint.OpenCapTable.Holds`): the IDs the draw derives, the buyer's and the balance's cost
 * bases, the balance's vesting, and the refusals the ledger would abort the settlement with.
 *
 * Source: https://github.com/Fairmint/open-captable-protocol-daml/blob/main/OpenCapTable-v36/daml/Fairmint/OpenCapTable/Holds.daml
 */

import { OcpErrorCodes, type OcpErrorCode } from '../errors/codes';
import { OcpValidationError } from '../errors/OcpValidationError';
import type { Monetary, Vesting } from '../types/native';
import type { DerivedRole, DrawLot, PlanDrawInput, PlannedDraw, StockLotState } from '../types/register';
import { requireDate } from './dates';
import { deriveId } from './ids';
import { divRatioHalfEven, floorMulDiv, fromUnits, mulHalfEven, showDaml, toUnits } from './numeric';
import { applySplits, findHold, isStopped, splitsDatedIn } from './splits';
import { drawTranches, trancheTotal, vestedAt, vestedBy } from './vesting';

function refuse(
  fieldPath: string,
  message: string,
  classification: string,
  code: OcpErrorCode = OcpErrorCodes.INVALID_FORMAT
): never {
  throw new OcpValidationError(fieldPath, message, { code, classification });
}

function requireText(value: unknown, fieldPath: string): string {
  if (typeof value !== 'string' || value === '') {
    throw new OcpValidationError(fieldPath, 'Required field is missing or empty', {
      code: OcpErrorCodes.REQUIRED_FIELD_MISSING,
      expectedType: 'non-empty string',
      receivedValue: value,
    });
  }
  return value;
}

function canonicalMonetary(value: Monetary, fieldPath: string): Monetary {
  return {
    amount: fromUnits(toUnits(value.amount, `${fieldPath}.amount`)),
    currency: requireText(value.currency, `${fieldPath}.currency`),
  };
}

function canonicalTranches(tranches: readonly Vesting[], fieldPath: string): Vesting[] {
  return tranches.map((tranche, index) => ({
    date: requireDate(tranche.date, `${fieldPath}[${index}].date`),
    amount: fromUnits(toUnits(tranche.amount, `${fieldPath}[${index}].amount`)),
  }));
}

// The balance's vesting as the ledger writes it, after checking the caller's tranches where the ledger checks them.
function balanceVestingsOf(
  source: StockLotState,
  date: string,
  quantity: bigint,
  remaining: bigint,
  given: readonly Vesting[]
): { lot: Vesting[]; balance: Vesting[] } {
  const hasBalance = remaining > 0n;
  switch (source.vesting.kind) {
    case 'none':
      if (given.length > 0) {
        refuse('balanceVestings', "a fully vested lot's balance carries no vesting", 'balance_vestings');
      }
      return { lot: [], balance: [] };
    case 'tranches':
      if (given.length > 0) {
        refuse('balanceVestings', "a tranche lot's balance vesting is the ledger's to compute", 'balance_vestings');
      }
      return { lot: [], balance: hasBalance ? drawTranches(fromUnits(quantity), source.vesting.tranches) : [] };
    case 'on_terms': {
      const tranches = canonicalTranches(given, 'balanceVestings');
      if (tranches.some((tranche) => toUnits(tranche.amount) < 0n)) {
        refuse('balanceVestings', "a balance's vestings are never negative", 'balance_vestings');
      }
      if (hasBalance) {
        if (toUnits(trancheTotal(tranches)) !== remaining) {
          refuse(
            'balanceVestings',
            `the balance's vestings must sum to its quantity ${showDaml(remaining)}`,
            'balance_vestings',
            OcpErrorCodes.OUT_OF_RANGE
          );
        }
        const keptVested = toUnits(vestedAt(source, date)) - quantity;
        if (toUnits(vestedBy(date, tranches)) !== keptVested) {
          refuse(
            'balanceVestings',
            `the balance's vestings dated on or before the draw must equal the vested ${showDaml(keptVested)} it keeps`,
            'balance_vestings',
            OcpErrorCodes.OUT_OF_RANGE
          );
        }
      } else if (tranches.length > 0) {
        refuse('balanceVestings', 'a full draw has no balance vestings', 'balance_vestings');
      }
      return { lot: tranches, balance: tranches };
    }
  }
}

/**
 * Plan one draw of a settlement: the `DrawLot` to pass to `CapTable_Settle` (or to the trade desk's settle, which
 * calls it) and the delivered terms its result will carry for the lot.
 *
 * As the ledger does, it brings the lot to the settlement's date (refusing a date before its last event or a hold event
 * and applying the class's splits), refuses an ended or stopped lot, a hold that is not open, not a
 * `REGISTER_SETTLEMENT` hold under the settlement or void, a quantity that is not positive or exceeds the hold or the
 * lot, and an issuance that is not the lot's; then it derives the transfer, buyer issuance, buyer security, balance
 * issuance and balance security IDs from the lot's `seq`. The buyer's cost basis is the share price times the quantity,
 * rounded half-even at scale 10, in the share price's currency; the balance keeps the issuance's cost basis times
 * remaining / quantity, floored, or none. A fully vested or tranche lot's balance vesting is the ledger's to compute
 * (`balance_vestings` empty); a lot on vesting terms needs the caller's tranches, which must sum to the balance and vest
 * by the date exactly the vested shares it keeps.
 *
 * The ledger also requires the date to be its own, which is not known here.
 *
 * @throws OcpValidationError with the ledger's message (and a `classification`: `security_ended`,
 * `event_before_last_event`, `event_before_hold_event`, `negative_price`, `split_application`, `stopped_lot`,
 * `hold_not_open`, `not_settlement_hold`, `void_hold`, `draw_quantity`, `issuance_mismatch`, `negative_cost_basis`,
 * `balance_vestings`) when the ledger would refuse the draw, or for malformed input
 */
export function planDraw(input: PlanDrawInput): PlannedDraw {
  const date = requireDate(input.date, 'date');
  const capTableId = requireText(input.capTableId, 'capTableId');
  const settlementId = requireText(input.settlementId, 'settlementId');
  const holdId = requireText(input.holdId, 'holdId');
  const customId = requireText(input.customId, 'customId');
  const issuanceContractId = requireText(input.issuance.contractId, 'issuance.contractId');
  const issuance = input.issuance.data;
  const sharePrice = canonicalMonetary(input.sharePrice, 'sharePrice');
  const quantity = toUnits(input.quantity, 'quantity');
  const securityId = input.lot.security_id;

  if (input.lot.ended !== null) {
    const { objectType, objectId } = input.lot.ended.ended_by;
    refuse('lot', `security ${securityId} was ended by ${objectType} ${objectId}`, 'security_ended');
  }
  if (date < input.lot.last_event_date) {
    refuse(
      'date',
      `event dated ${date} precedes the last event on security ${securityId} (${input.lot.last_event_date})`,
      'event_before_last_event'
    );
  }
  if (input.lot.hold_events_through !== null && date < input.lot.hold_events_through) {
    refuse(
      'date',
      `event dated ${date} precedes a hold event on security ${securityId} (dated ${input.lot.hold_events_through})`,
      'event_before_hold_event'
    );
  }
  const applied = applySplits(input.splits, date, input.lot);
  if (!applied.ok) refuse('lot', applied.message, 'split_application');
  const source = applied.value;
  if (isStopped(source)) refuse('lot', `security ${securityId} is stopped`, 'stopped_lot');
  const hold = findHold(holdId, source);
  if (hold === null) refuse('holdId', `hold ${holdId} is not open on security ${securityId}`, 'hold_not_open');
  if (hold.hold_type !== 'REGISTER_SETTLEMENT' || hold.reference !== settlementId) {
    refuse('holdId', `hold ${holdId} is not a settlement hold under ${settlementId}`, 'not_settlement_hold');
  }
  if (hold.void) {
    refuse(
      'holdId',
      `hold ${holdId} is void: a split or a correction changed its lot; cancel it and place another`,
      'void_hold'
    );
  }
  const lotQuantity = toUnits(source.quantity, 'lot.quantity');
  const holdQuantity = hold.quantity === null ? null : toUnits(hold.quantity, 'hold.quantity');
  if (!(quantity > 0n && holdQuantity !== null && quantity <= holdQuantity && quantity <= lotQuantity)) {
    refuse(
      'quantity',
      `draw of ${showDaml(quantity)} must be positive and at most hold ${holdId}'s quantity`,
      'draw_quantity',
      OcpErrorCodes.OUT_OF_RANGE
    );
  }
  if (issuance.id !== source.issuance_id) {
    refuse('issuance', `issuance ${issuance.id} is not security ${securityId}'s`, 'issuance_mismatch');
  }
  if (toUnits(sharePrice.amount) < 0n) {
    refuse('sharePrice', `draw on security ${securityId} has a negative share price`, 'negative_price');
  }

  const derive = (role: DerivedRole): string => deriveId({ capTableId, securityId, seq: source.seq, role });
  const remaining = lotQuantity - quantity;
  const hasBalance = remaining > 0n;
  const drawn = fromUnits(quantity);
  const buyerCostBasis: Monetary = { amount: mulHalfEven(sharePrice.amount, drawn), currency: sharePrice.currency };
  const sourceBasis =
    issuance.cost_basis === undefined ? null : canonicalMonetary(issuance.cost_basis, 'issuance.data.cost_basis');
  if (hasBalance && sourceBasis !== null && toUnits(sourceBasis.amount) < 0n) {
    refuse(
      'issuance.data.cost_basis',
      `issuance ${issuance.id} has a negative cost basis, which a settlement cannot pro-rate`,
      'negative_cost_basis'
    );
  }
  const balanceCostBasis: Monetary | null =
    hasBalance && sourceBasis !== null
      ? {
          amount: floorMulDiv(sourceBasis.amount, fromUnits(remaining), source.quantity),
          currency: sourceBasis.currency,
        }
      : null;
  // The balance is dated on the draw, so its price is in the units of every split since the issuance.
  const balancePrice = {
    amount: splitsDatedIn(input.splits, issuance.date, date).reduce(
      (price, split) => divRatioHalfEven(split.ratio, price),
      issuance.share_price.amount
    ),
    currency: issuance.share_price.currency,
  };
  const vestings = balanceVestingsOf(source, date, quantity, remaining, input.balanceVestings ?? []);

  const lot: DrawLot = {
    security_id: securityId,
    hold_id: holdId,
    quantity: drawn,
    custom_id: customId,
    share_price: sharePrice,
    buyer_cost_basis: buyerCostBasis,
    balance_cost_basis: balanceCostBasis,
    balance_vestings: vestings.lot,
    issuance_cid: issuanceContractId,
  };
  return {
    lot,
    delivered: {
      kind: 'draw',
      security_id: securityId,
      hold_id: holdId,
      quantity: drawn,
      share_price: sharePrice,
      transfer_id: derive('transfer'),
      buyer_issuance_id: derive('resulting_issuance'),
      buyer_security_id: derive('resulting_security'),
      balance_issuance_id: hasBalance ? derive('balance_issuance') : null,
      balance_security_id: hasBalance ? derive('balance_security') : null,
      stock_legend_ids: [...issuance.stock_legend_ids],
      security_law_exemptions: issuance.security_law_exemptions.map((exemption) => ({
        description: exemption.description,
        jurisdiction: exemption.jurisdiction,
      })),
    },
    seller_stakeholder_id: source.stakeholder_id,
    stock_class_id: source.stock_class_id,
    balance: hasBalance
      ? {
          quantity: fromUnits(remaining),
          share_price: canonicalMonetary(balancePrice, 'issuance.data.share_price'),
          cost_basis: balanceCostBasis,
          vestings: vestings.balance,
        }
      : null,
  };
}
