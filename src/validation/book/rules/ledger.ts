import { OcpValidationError } from '../../../errors/OcpValidationError';
import type { OcfEntityArguments } from '../../../functions/OpenCapTable/capTable/batchTypes';
import { mapOcfObjectTypeToEntityType, type OcfEntityType } from '../../../functions/OpenCapTable/capTable/entityTypes';
import { convertToDaml } from '../../../functions/OpenCapTable/capTable/ocfToDaml';
import { isRecord } from '../../../utils/typeConversions';
import type { Book } from '../book';
import { type BookRecord } from '../records';
import { indexPath, type Reporter } from '../report';

/**
 * What becomes of valid OCF when the SDK writes it: an object that the writers refuse, and texts that they leave out.
 *
 * The writers themselves are asked, so the limits of the current contract version are stated in one place only and this
 * check drops them when they do.
 */
export function checkLedger(book: Book, report: Reporter): void {
  for (const record of book.allRecords) {
    const entityType = mapOcfObjectTypeToEntityType(record.type);
    if (!record.isValid || entityType === null) continue;
    const refusal = refusalOf(entityType, record);
    if (refusal !== undefined) {
      report.add('not_writable', {
        record,
        path: refusal.path,
        message: `The SDK does not write ${record.subject}: ${refusal.reason}`,
        details: { path: refusal.path },
      });
      continue;
    }
    // The contract refuses an empty text, so one that the writers accept is one that they leave out.
    for (const path of emptyTexts(record)) {
      report.add('empty_text', {
        record,
        path,
        message: `${record.subject} has an empty text in ${path}, which the ledger does not keep`,
        details: { path },
      });
    }
  }
}

function refusalOf(entityType: OcfEntityType, { source }: BookRecord): { path: string; reason: string } | undefined {
  try {
    convertToDaml(...([entityType, source] as unknown as OcfEntityArguments));
    return undefined;
  } catch (error) {
    // `ocfObject` stands for the whole object.
    const path = error instanceof OcpValidationError && error.fieldPath !== 'ocfObject' ? error.fieldPath : '';
    return {
      path: path.startsWith(`${entityType}.`) ? path.slice(entityType.length + 1) : path,
      reason: error instanceof Error ? error.message : 'unknown failure',
    };
  }
}

/** The places of a record that hold an empty text, those in one list as one place: `comments[0,2]`. */
function emptyTexts({ type, source }: BookRecord): string[] {
  const places: string[] = [];
  const pending: Array<{ path: string; value: unknown }> = [{ path: '', value: source }];
  // The list grows while it is read.
  for (const { path, value } of pending) {
    if (Array.isArray(value)) {
      const empty: number[] = [];
      value.forEach((item: unknown, index) => {
        if (item === '') empty.push(index);
        else pending.push({ path: `${path}[${index}]`, value: item });
      });
      if (empty.length > 0) places.push(indexPath(path, empty));
    } else if (isRecord(value)) {
      for (const [name, item] of Object.entries(value)) {
        pending.push({ path: path === '' ? name : `${path}.${name}`, value: item });
      }
    } else if (value === '' && !(type === 'FINANCING' && path === 'name')) {
      // The name of a financing is the one text that the contract stores empty.
      places.push(path);
    }
  }
  return places;
}
