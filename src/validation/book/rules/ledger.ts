import { OcpValidationError } from '../../../errors/OcpValidationError';
import {
  isOcfEditableEntityType,
  mapOcfObjectTypeToEntityType,
  type OcfEditableEntityType,
} from '../../../functions/OpenCapTable/capTable/entityTypes';
import { convertToDaml } from '../../../functions/OpenCapTable/capTable/ocfToDaml';
import { isRecord } from '../../../utils/typeConversions';
import { isPlaceholderShareRange, optionalReferenceFields, ZERO_UUID } from '../../../utils/zeroUuidNormalization';
import type { Book } from '../book';
import { forEachObject, type BookRecord } from '../records';
import { indexPath, type Reporter } from '../report';

/**
 * What becomes of valid OCF when the SDK writes it: an object that the writers refuse, and empty texts, most of
 * which they leave out.
 *
 * The writers themselves are asked, so the limits of the current contract version are stated in one place only and this
 * check drops them when they do.
 */
export function checkLedger(book: Book, report: Reporter): void {
  for (const record of book.allRecords) {
    checkPlaceholders(record, report);
    const entityType = mapOcfObjectTypeToEntityType(record.type);
    if (!record.isValid || entityType === null || !isOcfEditableEntityType(entityType)) continue;
    const { ledgerData, refusal } = writeRecord(entityType, record);
    if (refusal !== undefined) {
      report.add('not_writable', {
        record,
        path: refusal.path,
        message: `The SDK does not write ${record.subject}: ${refusal.reason}`,
        details: { path: refusal.path },
      });
      continue;
    }
    const kept = new Set(emptyTexts(ledgerData).map(ocfPath));
    for (const path of emptyTexts(record.source)) {
      // The name of a financing may well be missing in the source.
      if (record.type === 'FINANCING' && path === 'name') continue;
      report.add('empty_text', {
        record,
        path,
        message: `${record.subject} has an empty text in ${path}${kept.has(path) ? '' : ', which the ledger does not keep'}`,
        details: { path },
      });
    }
  }
}

/** What a source database writes for an absent value: all-zero UUIDs, and share numbers from 0 to 0. */
function checkPlaceholders(record: BookRecord, report: Reporter): void {
  const optional = new Set([...optionalReferenceFields(record.type), 'converts_to_stock_class_id']);
  const found = new Set<string>();
  forEachObject(record.source, (object) => {
    for (const field of optional) if (object[field] === ZERO_UUID) found.add(field);
  });
  for (const field of found) {
    report.add('placeholder_reference', {
      record,
      path: field,
      message: `The ${field} of ${record.subject} is the all-zero UUID, which is read as no reference and left out`,
      details: { field },
    });
  }
  const ranges = record.type === 'TX_STOCK_ISSUANCE' ? record.source.share_numbers_issued : undefined;
  if (Array.isArray(ranges) && ranges.some(isPlaceholderShareRange)) {
    report.add('placeholder_share_range', {
      record,
      path: 'share_numbers_issued',
      message: `${record.subject} has the share numbers 0-0, which name no share and are left out`,
    });
  }
}

function writeRecord(
  entityType: OcfEditableEntityType,
  { source }: BookRecord
): { ledgerData?: unknown; refusal?: { path: string; reason: string } } {
  try {
    return { ledgerData: convertToDaml(entityType, source as never).value };
  } catch (error) {
    // `ocfObject` stands for the whole object.
    const path = error instanceof OcpValidationError && error.fieldPath !== 'ocfObject' ? error.fieldPath : '';
    return {
      refusal: {
        path: path.startsWith(`${entityType}.`) ? path.slice(entityType.length + 1) : path,
        reason: error instanceof Error ? error.message : 'unknown failure',
      },
    };
  }
}

/** The place in OCF of a place in ledger data, where a variant holds its fields in `value`. */
const ocfPath = (ledgerPath: string): string => ledgerPath.replace(/\.value(?=\.)/g, '');

/** The places that hold an empty text, those in one list as one place: `comments[0,2]`. */
function emptyTexts(source: unknown): string[] {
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
    } else if (value === '') {
      places.push(path);
    }
  }
  return places;
}
