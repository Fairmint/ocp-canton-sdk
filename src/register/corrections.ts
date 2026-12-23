/**
 * What a run of corrections must hold together, checked before the update is submitted.
 *
 * The ledger looks at a run of corrections when it ends: at the update's next operation of another kind, or at its last
 * one. A stock event is deleted whole there, with the lots it consumed back or gone too and the lots it wrote gone. The
 * ledger refuses the rest with one reason at a time and after a submission; this check names every problem with the
 * operation it is about. It also refuses two statements about a recreated state that the ledger cannot see are untrue,
 * and which would let the register choose one ID twice.
 *
 * Source: https://github.com/Fairmint/open-captable-protocol-daml/blob/main/OpenCapTable-v36/daml/Fairmint/OpenCapTable/Restate.daml
 */

import { OcpErrorCodes } from '../errors/codes';
import { OcpValidationError } from '../errors/OcpValidationError';
import { ENTITY_REGISTRY } from '../functions/OpenCapTable/capTable/batchTypes';
import type { OcfEntityType } from '../functions/OpenCapTable/capTable/entityTypes';
import type { OcfStockIssuance } from '../types/native';
import type { RegisterRecord, StateRestatement, UpdateOperation } from '../types/register';
import type { Claims } from './claims';
import { BookEvents } from './events';
import { encodeFields, isDerivedForm } from './ids';
import { consumedSecurities, createdRecords, namesAnyInstrument, resultingSecurities } from './references';
import type { RegisterIndex } from './registerIndex';

/** What a run of corrections leaves wrong. */
export interface CorrectionProblem {
  /**
   * - `source_left`: a deleted event's source has neither its state nor its issuance's deletion
   * - `output_left`: a lot that a deleted event wrote stays beside the lot its shares came from
   * - `output_permanent`: a deleted event wrote a lot that no correction can delete
   * - `issuance_permanent`: an issuance is deleted whose security was ever on hold
   * - `consumer_left`: an issuance is deleted while the event that consumed its lot stays
   * - `lot_left`: an issuance is deleted while its lot stays outstanding
   * - `seq_too_low`: a state is recreated with a `seq` its security used
   * - `hold_end_unknown`: a state once on hold is recreated with a `seq` or date other than those it ended with
   * - `derived_ids_understated`: a state is recreated as one that no ID was derived from, although one was
   * - `event_before_split`: an event ends a lot that has taken a split dated after the event
   * - `event_before_hold`: an event ends a lot that was put on hold, or taken off, after the event's date
   * - `acceleration_left`: an acceleration stays on a lot whose issuance is deleted
   */
  kind:
    | 'source_left'
    | 'output_left'
    | 'output_permanent'
    | 'issuance_permanent'
    | 'consumer_left'
    | 'lot_left'
    | 'seq_too_low'
    | 'hold_end_unknown'
    | 'derived_ids_understated'
    | 'event_before_split'
    | 'event_before_hold'
    | 'acceleration_left';
  /** An `error` is refused; a `warning` is left behind to be corrected later */
  severity: 'error' | 'warning';
  /** The operation it is about, by place */
  operationIndex: number;
  /** The security it is about */
  securityId: string;
  message: string;
}

const keyOf = (entityType: OcfEntityType, id: string): string => `${entityType}:${id}`;

/** A stock event a run deletes. */
interface DeletedEvent {
  record: RegisterRecord;
  operationIndex: number;
  consumed: ReadonlySet<string>;
  /** The lots it wrote, without those it consumed or only named */
  wrote: ReadonlySet<string>;
}

/** What an event on an outstanding lot is checked against. */
interface Lot {
  lastEventDate: string;
  issueDate: string;
  stockClassId: string;
}

/** Follows the corrections of one update, run by run. */
class CorrectionRuns {
  readonly problems: CorrectionProblem[] = [];
  private readonly events: BookEvents;
  private readonly claims: Claims;
  /** The securities that events the update wrote so far result in without having written them */
  private readonly named = new Set<string>();
  /** The records the update deleted so far */
  private readonly deleted = new Set<string>();
  /** The stock securities whose issuance the update deleted (`false`) or wrote (`true`) */
  private readonly issued = new Map<string, boolean>();
  /** The stock securities whose state the update ended (`null`) or wrote, with its last event date */
  private readonly lots = new Map<string, Lot | null>();
  private readonly withdrawnSplits = new Set<string>();
  // Of the run that is open
  private undone: DeletedEvent[] = [];
  private issuances: Array<{ data: OcfStockIssuance; operationIndex: number }> = [];
  private readonly ended = new Set<string>();

  /** @param deletedInUpdate every record the update deletes, in any run */
  constructor(
    private readonly index: RegisterIndex,
    private readonly deletedInUpdate: ReadonlySet<string>
  ) {
    this.events = new BookEvents(index);
    this.claims = this.events.claims;
  }

  apply(operation: UpdateOperation, operationIndex: number): void {
    switch (operation.kind) {
      case 'edit':
      case 'splitUnitsIssuance':
      case 'splitUnitsEvent':
      case 'splitUnitsHold':
      case 'splitUnitsState':
        return;
      case 'delete':
        this.delete(operation.type, operation.objectId, operationIndex);
        return;
      case 'setState':
        this.setState(operation.state, operationIndex);
        return;
      case 'endState':
        this.lots.set(operation.securityId, null);
        this.ended.add(operation.securityId);
        return;
      case 'withdrawSplit': {
        this.endRun();
        const splitId = this.index.epochOf(operation.stockClassId)?.epoch.split_window?.split_id;
        if (splitId !== undefined) this.withdrawnSplits.add(splitId);
        return;
      }
      case 'record':
      case 'stockTransfer':
      case 'stockCancellation':
      case 'stockRepurchase':
      case 'stockConversion':
      case 'stockReissuance':
      case 'stockConsolidation':
      case 'vestingSnapshot':
      case 'preSplitShard':
      case 'freezeClass':
      case 'unfreezeClass':
        this.endRun();
        this.create(operation, operationIndex);
    }
  }

  private add(
    kind: CorrectionProblem['kind'],
    operationIndex: number,
    securityId: string,
    message: string,
    severity: CorrectionProblem['severity'] = 'error'
  ): void {
    this.problems.push({ kind, severity, operationIndex, securityId, message });
  }

  private data(record: RegisterRecord): object {
    // `findCorrectionProblems` reads only an index that holds the data
    return record.data ?? {};
  }

  /** The stock issuance of a security in the book as loaded. */
  private issuance(securityId: string): OcfStockIssuance | null {
    const record = this.index.issuanceOf(securityId);
    return record?.entityType === 'stockIssuance' ? (this.data(record) as OcfStockIssuance) : null;
  }

  private isIssued(securityId: string): boolean {
    return this.issued.get(securityId) ?? this.issuance(securityId) !== null;
  }

  private isOutstanding(securityId: string): boolean {
    const lot = this.lots.get(securityId);
    return lot === undefined ? this.index.stateOf(securityId) !== null : lot !== null;
  }

  private isDerived(id: string): boolean {
    return isDerivedForm(this.index.context.cap_table_id, id);
  }

  /** The event that ended a security in the book as loaded and still stands. */
  private consumerOf(securityId: string): RegisterRecord | undefined {
    return this.index
      .recordsNaming(securityId)
      .find(
        (record) =>
          !this.deleted.has(keyOf(record.entityType, record.objectId)) &&
          this.events.of(record).consumed.has(securityId)
      );
  }

  /**
   * Whether an event that stands results in a lot too, by the mark that says it did not write it: one of the book, or
   * one the update has written.
   */
  private isShared(securityId: string): boolean {
    return (
      this.named.has(securityId) ||
      this.index
        .recordsNaming(securityId)
        .some(
          (record) =>
            namesAnyInstrument(record.entityType) &&
            !this.deleted.has(keyOf(record.entityType, record.objectId)) &&
            this.events.of(record).namedOnly.has(securityId) &&
            resultingSecurities(record.entityType, this.data(record)).includes(securityId)
        )
    );
  }

  private delete(entityType: OcfEntityType, id: string, operationIndex: number): void {
    const record = this.index.record(entityType, id) as RegisterRecord | null;
    if (record === null) return;
    this.deleted.add(keyOf(entityType, id));
    if (entityType === 'stockIssuance') {
      const issuance = this.data(record) as OcfStockIssuance;
      this.issued.set(issuance.security_id, false);
      this.issuances.push({ data: issuance, operationIndex });
      return;
    }
    const { consumed, wrote } = this.events.of(record);
    if (consumed.size > 0) this.undone.push({ record, operationIndex, consumed, wrote });
  }

  private setState(state: StateRestatement, operationIndex: number): void {
    const {
      security_id: securityId,
      last_event_date: lastEventDate,
      stock_class_id: stockClassId,
      issue_date: issueDate,
      seq,
    } = state;
    this.lots.set(securityId, { lastEventDate, stockClassId, issueDate });
    if (seq === undefined || seq === null) return;
    const wasHeld = this.claims.has('hold_history', securityId);
    // Only an active state takes a hold, which raises its `seq` by one, and the event that ended it had one more
    const known = this.index.recordsNaming(securityId).filter(({ entityType }) => entityType === 'stockHold').length;
    if (seq <= known) {
      this.add(
        'seq_too_low',
        operationIndex,
        securityId,
        `security ${securityId} is recreated with seq ${seq}, which it used: give one above the ended state's, read from the ledger`
      );
    } else if (wasHeld) {
      const through = state.hold_events_through ?? null;
      if (through === null || !this.claims.has('hold_history_end', encodeFields([securityId, String(seq), through]))) {
        this.add(
          'hold_end_unknown',
          operationIndex,
          securityId,
          `security ${securityId} was on hold and did not end at seq ${seq - 1} with hold events through ${through ?? 'none'}: give the ended state's seq plus one and its hold_events_through`
        );
      }
    }
    if (state.derived_ids || wasHeld) return;
    const derived = this.derivedFrom(securityId);
    if (derived !== undefined) {
      this.add(
        'derived_ids_understated',
        operationIndex,
        securityId,
        `security ${securityId} is recreated with derived_ids false, but the register derived ${derived} from it: give true, and a new security ID to the lot that replaces it`
      );
    }
  }

  /** An ID the register derived from a security, as far as the book's records show. */
  private derivedFrom(securityId: string): string | undefined {
    for (const record of this.index.recordsNaming(securityId)) {
      const { entityType, objectId } = record;
      if (entityType === 'stockIssuance') continue;
      const { consumed, outputs, namedOnly } = this.events.of(record);
      const isSource = consumed.has(securityId);
      // The IDs around an event the security came from are derived from that event's own source
      if (!isSource && outputs.has(securityId)) continue;
      if (this.isDerived(objectId)) return `${ENTITY_REGISTRY[entityType].objectType} ${objectId}`;
      if (!isSource) continue;
      const output = [...outputs].find(
        (id) => !namedOnly.has(id) && (this.isDerived(id) || this.isDerived(this.issuance(id)?.id ?? ''))
      );
      if (output !== undefined) return `an ID of security ${output}`;
    }
    return undefined;
  }

  private create(operation: UpdateOperation, operationIndex: number): void {
    const [event, ...outputs] = createdRecords(operation);
    if (event === undefined) return;
    const { date, id } = event.data as { date?: string; id: string };
    for (const securityId of consumedSecurities(event.entityType, event.data)) {
      // A retraction carries no quantity, so its date reads no units
      if (date !== undefined && event.entityType !== 'stockRetraction') {
        this.checkEventDate(securityId, date, id, operationIndex);
      }
      this.lots.set(securityId, null);
    }
    if (namesAnyInstrument(event.entityType)) {
      const written = new Set(outputs.map(({ data }) => (data as OcfStockIssuance).security_id));
      for (const securityId of resultingSecurities(event.entityType, event.data)) {
        if (!written.has(securityId)) this.named.add(securityId);
      }
    }
    for (const { entityType, data } of [event, ...outputs]) {
      if (entityType !== 'stockIssuance') continue;
      const issuance = data as OcfStockIssuance;
      this.issued.set(issuance.security_id, true);
      this.lots.set(issuance.security_id, {
        lastEventDate: issuance.date,
        issueDate: issuance.date,
        stockClassId: issuance.stock_class_id,
      });
    }
  }

  private checkEventDate(securityId: string, date: string, id: string, operationIndex: number): void {
    const state = this.index.stateOf(securityId)?.state;
    const held = this.lots.get(securityId) === null ? null : (state?.hold_events_through ?? null);
    if (held !== null && date < held) {
      this.add(
        'event_before_hold',
        operationIndex,
        securityId,
        `event ${id} of ${date} ends security ${securityId}, whose shares were put on hold or taken off it on ${held}: date it on that day or later`
      );
      return;
    }
    const loaded =
      state === undefined
        ? null
        : { lastEventDate: state.last_event_date, stockClassId: state.stock_class_id, issueDate: state.issue_date };
    const changed = this.lots.get(securityId);
    const lot = changed === undefined ? loaded : changed;
    if (lot === null || date >= lot.lastEventDate) return;
    const split = this.index
      .epochOf(lot.stockClassId)
      ?.epoch.splits.find(
        (taken) => taken.date > date && taken.date <= lot.lastEventDate && !this.withdrawnSplits.has(taken.split_id)
      );
    if (split === undefined) return;
    this.add(
      'event_before_split',
      operationIndex,
      securityId,
      `event ${id} of ${date} ends security ${securityId}, which has taken split ${split.split_id} of ${split.date}: ${
        split.date <= lot.issueDate
          ? `its issuance is dated ${lot.issueDate}, on or after the split, so correct one of the dates first`
          : 'set its state back to a date before the split, in the units of that date, earlier in the update (`setState`)'
      }`
    );
  }

  /** What the ledger checks when a run of corrections ends. */
  endRun(): void {
    if (this.undone.length > 0 || this.issuances.length > 0) this.checkRun();
    this.undone = [];
    this.issuances = [];
    this.ended.clear();
  }

  private checkRun(): void {
    const consumed = new Set(this.undone.flatMap((event) => [...event.consumed]));
    const wrote = new Set(this.undone.flatMap((event) => [...event.wrote]));
    for (const event of this.undone) this.checkEvent(event, wrote);
    for (const { data, operationIndex } of this.issuances) this.checkIssuance(data, operationIndex, consumed);
  }

  private checkEvent({ record, operationIndex, consumed, wrote }: DeletedEvent, runWrote: ReadonlySet<string>): void {
    const event = `${ENTITY_REGISTRY[record.entityType].objectType} ${record.objectId}`;
    for (const securityId of consumed) {
      if (!this.isIssued(securityId) || this.isOutstanding(securityId)) continue;
      this.add(
        'source_left',
        operationIndex,
        securityId,
        `${event} consumed security ${securityId}: with its deletion recreate the security's state (setState with a seq), or delete its stock issuance`
      );
    }
    const isGone = (securityId: string): boolean =>
      !this.isIssued(securityId) && !runWrote.has(securityId) && !this.ended.has(securityId);
    const stands = ![...consumed].every(isGone);
    const inChain = [...consumed].some((securityId) => !this.isIssued(securityId) && runWrote.has(securityId));
    for (const securityId of wrote) {
      const isRegisters = this.isDerived(this.issuance(securityId)?.id ?? '');
      if (isRegisters || (stands && !this.isShared(securityId) && this.claims.has('hold_history', securityId))) {
        this.add(
          'output_permanent',
          operationIndex,
          securityId,
          `${event} wrote security ${securityId}, whose issuance is never deleted because ${
            isRegisters ? 'the register chose its ID' : 'the security was on hold'
          }: keep the event and correct it with new records`
        );
      } else if (stands && this.isIssued(securityId) && !this.isShared(securityId)) {
        this.add(
          'output_left',
          operationIndex,
          securityId,
          `${event} wrote security ${securityId}: with its deletion delete the security's stock issuance too${
            inChain
              ? ', or collapse the chain of events from its start, one event an update'
              : ', and issue the shares again if they stand'
          }`
        );
      }
    }
  }

  private checkIssuance(
    { id, security_id: securityId }: OcfStockIssuance,
    operationIndex: number,
    runConsumed: ReadonlySet<string>
  ): void {
    const issuance = `stock issuance ${id} of security ${securityId}`;
    if (this.claims.has('hold_history', securityId)) {
      this.add(
        'issuance_permanent',
        operationIndex,
        securityId,
        `${issuance} is never deleted: hold records name the security. Retire its shares with a new record`
      );
      return;
    }
    const consumer = this.consumerOf(securityId);
    if (consumer !== undefined) {
      this.add(
        'consumer_left',
        operationIndex,
        securityId,
        `${issuance} is deleted only together with ${ENTITY_REGISTRY[consumer.entityType].objectType} ${consumer.objectId}, which consumed it`
      );
    } else if (this.isOutstanding(securityId) || !(this.ended.has(securityId) || runConsumed.has(securityId))) {
      this.add(
        'lot_left',
        operationIndex,
        securityId,
        `${issuance} is deleted only with the end of the security's state (endState)`
      );
    }
    for (const record of this.index.recordsNaming(securityId)) {
      if (record.entityType !== 'vestingAcceleration') continue;
      if (this.deletedInUpdate.has(keyOf(record.entityType, record.objectId))) continue;
      this.add(
        'acceleration_left',
        operationIndex,
        securityId,
        `TX_VESTING_ACCELERATION ${record.objectId} stays on security ${securityId}, whose issuance is deleted: delete it in the same update`,
        'warning'
      );
    }
  }
}

/**
 * What the corrections of an update would leave wrong, given the book as it stands before the update, in the order the
 * ledger would come to it. An index without record data (`retainPayloads: false`) shows none of it.
 */
export function findCorrectionProblems(
  index: RegisterIndex,
  operations: readonly UpdateOperation[]
): CorrectionProblem[] {
  if (!index.retainsPayloads) return [];
  const deletedInUpdate = operations.flatMap((operation) =>
    operation.kind === 'delete' ? [keyOf(operation.type, operation.objectId)] : []
  );
  const runs = new CorrectionRuns(index, new Set(deletedInUpdate));
  operations.forEach((operation, place) => runs.apply(operation, place));
  runs.endRun();
  return runs.problems;
}

const LISTED_PROBLEMS = 8;

/**
 * Refuse an update whose corrections do not hold together.
 *
 * @throws OcpValidationError with the classification `correction_incomplete`, which names the first few problems
 */
export function assertCorrections(index: RegisterIndex, operations: readonly UpdateOperation[]): void {
  const problems = findCorrectionProblems(index, operations).filter(({ severity }) => severity === 'error');
  const [first] = problems;
  if (first === undefined) return;
  const named = problems.slice(0, LISTED_PROBLEMS);
  const more = problems.length > named.length ? `; and ${problems.length - named.length} more` : '';
  throw new OcpValidationError(
    `operations[${first.operationIndex}]`,
    `The ledger would refuse the correction, or the book would be wrong after it: ${named
      .map(({ message }) => message)
      .join('; ')}${more}`,
    {
      code: OcpErrorCodes.INVALID_FORMAT,
      classification: 'correction_incomplete',
      receivedValue: named.map(({ kind, operationIndex, securityId }) => ({ kind, operationIndex, securityId })),
      context: { problems: problems.length },
    }
  );
}
