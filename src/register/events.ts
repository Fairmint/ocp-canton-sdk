/**
 * What each stock event of a book consumed, wrote and only named.
 *
 * One event can name thousands of lots, and whatever looks at a lot asks about the events around it. So each event is
 * worked out once, and a question about one of its lots does not read them all again.
 */

import { ENTITY_REGISTRY } from '../functions/OpenCapTable/capTable/batchTypes';
import type { OcfObjectKey, RegisterRecord } from '../types/register';
import { Claims } from './claims';
import { encodeFields, objectClaimId } from './ids';
import { consumedSecurities, namedBalance, namesAnyInstrument, resultingSecurities } from './references';
import type { RegisterIndex } from './registerIndex';

/** The securities of a stock event; empty for any other record. */
export interface EventSecurities {
  consumed: ReadonlySet<string>;
  /** Every security it names as an output, in its order: its results, then its balance */
  outputs: ReadonlySet<string>;
  /** The outputs that the register marked as not written by the event: another record's lot, or none */
  namedOnly: ReadonlySet<string>;
  /** The outputs it wrote: neither a source of it nor only named */
  wrote: ReadonlySet<string>;
}

const NOTHING: ReadonlySet<string> = new Set();
const NO_EVENT: EventSecurities = { consumed: NOTHING, outputs: NOTHING, namedOnly: NOTHING, wrote: NOTHING };

/** The stock events of one book. The index must not change while it is in use. */
export class BookEvents {
  readonly claims: Claims;
  private readonly known = new Map<string, EventSecurities>();

  constructor(index: RegisterIndex) {
    this.claims = new Claims(index);
  }

  /** What an event of the book did. A record without data shows nothing. */
  of(record: RegisterRecord): EventSecurities {
    const known = this.known.get(record.contractId);
    if (known !== undefined) return known;
    const found = this.read(record);
    this.known.set(record.contractId, found);
    return found;
  }

  private read({ entityType, objectId, data }: RegisterRecord): EventSecurities {
    if (data === null) return NO_EVENT;
    const consumed = new Set(consumedSecurities(entityType, data));
    const results = resultingSecurities(entityType, data);
    const balance = namedBalance(entityType, data);
    if (consumed.size === 0 && results.length === 0 && balance === null) return NO_EVENT;
    const key: OcfObjectKey = { objectType: ENTITY_REGISTRY[entityType].objectType, objectId };
    const namedOnly = new Set(
      namesAnyInstrument(entityType)
        ? results.filter((id) => this.claims.has('unwritten_output', encodeFields([key.objectType, key.objectId, id])))
        : []
    );
    const outputs = new Set(results);
    // A security that is a result and the balance is marked as a result
    if (balance !== null && !outputs.has(balance)) {
      outputs.add(balance);
      if (this.claims.has('unwritten_balance', objectClaimId(key))) namedOnly.add(balance);
    }
    const wrote = new Set([...outputs].filter((id) => !consumed.has(id) && !namedOnly.has(id)));
    return { consumed, outputs, namedOnly, wrote };
  }
}
