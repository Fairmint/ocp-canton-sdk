/**
 * The offsets a split's unit settlement works with (a port of the arithmetic of `Fairmint.OpenCapTable.SplitUnits`).
 *
 * A split may be recorded after records dated on or after it. Their quantities are then brought into the split's
 * units: each piece of a lot that follows `o` shares of its lineage's root takes f(o + x) - f(o), so the pieces sum to
 * the scaled whole. An offset is kept modulo the split's denominator, the only part of it the scaling reads.
 */

import type { OcfEntityType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { SplitRatio } from '../types/register';
import { addOffsetMod, showDaml, toUnits } from './numeric';
import { consumedSecurities, namedBalance, resultingSecurities } from './references';

/** An offset reduced modulo a split's denominator, as the ledger marks it. */
export function splitOffset(ratio: SplitRatio, offset: string): string {
  return addOffsetMod(ratio.denominator, offset, '0', 'splitOffset');
}

/** An offset as the ledger writes it in a mark's claim. */
export function showOffset(offset: string): string {
  return showDaml(toUnits(offset, 'offset'), 'offset');
}

/** Whether the results of a stock event divide its source, one after the other, so that a balance follows them all. */
export function partitionsSource(entityType: OcfEntityType, data: object): boolean {
  return (
    entityType === 'stockTransfer' ||
    entityType === 'stockReissuance' ||
    (entityType === 'stockConsolidation' && consumedSecurities(entityType, data).length === 1)
  );
}

/** The stock issuance an event wrote, with its quantity in the lineage's class (0 for one of another class). */
export interface EventOutput {
  id: string;
  quantity: string;
}

/**
 * The offset of each output issuance of a stock event from its lineage's root, by issuance ID: legs that partition the
 * source follow one another from the source's offset, other resulting legs stand on their own, and a balance follows
 * what the event took.
 *
 * @param outputOf the issuance the event wrote for a security it names, or `null` for one it only named
 */
export function outputOffsets(
  ratio: SplitRatio,
  event: { entityType: OcfEntityType; data: object },
  base: string,
  outputOf: (securityId: string) => EventOutput | null
): ReadonlyMap<string, string> {
  const { entityType, data } = event;
  const balanceId = namedBalance(entityType, data);
  const balance = balanceId === null ? null : outputOf(balanceId);
  const legs = resultingSecurities(entityType, data).flatMap((securityId) => {
    if (balance !== null && securityId === balanceId) return [];
    const output = outputOf(securityId);
    return output === null ? [] : [output];
  });
  const partitioned = partitionsSource(entityType, data);
  const add = (offset: string, quantity: string): string =>
    addOffsetMod(ratio.denominator, offset, quantity, 'outputOffsets');

  const offsets = new Map<string, string>();
  let running = splitOffset(ratio, base);
  for (const leg of legs) {
    offsets.set(leg.id, partitioned ? running : '0');
    if (partitioned) running = add(running, leg.quantity);
  }
  if (balance !== null) {
    const { quantity, quantity_converted: converted } = data as { quantity?: string; quantity_converted?: string };
    offsets.set(balance.id, partitioned ? running : add(running, converted ?? quantity ?? '0'));
  }
  return offsets;
}
