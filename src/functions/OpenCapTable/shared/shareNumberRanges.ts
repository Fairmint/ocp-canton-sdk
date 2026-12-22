import type { ShareNumberRange } from '../../../types/native';
import { compareDecimalStrings } from '../../../utils/numeric10';
import { normalizeNumericString } from '../../../utils/typeConversions';
import { v34CannotStore } from './v34Storability';

/**
 * Convert share number ranges, dropping the 0-0 rows some sources write for "no numbers". The v34 contract stores only
 * ranges that start above zero and do not run backwards, so any other row is refused by its source index.
 */
export function shareNumberRangesToDaml(
  ranges: readonly ShareNumberRange[] | null | undefined,
  basePath: string
): ShareNumberRange[] {
  return (ranges ?? []).flatMap((range, index) => {
    const startPath = `${basePath}[${index}].starting_share_number`;
    const endPath = `${basePath}[${index}].ending_share_number`;
    const start = normalizeNumericString(range.starting_share_number, startPath);
    const end = normalizeNumericString(range.ending_share_number, endPath);
    const startSign = compareDecimalStrings(start, '0');

    if (startSign === 0 && compareDecimalStrings(end, '0') === 0) return [];
    if (startSign <= 0) v34CannotStore(startPath, 'a share number range that starts at or below 0', start);
    if (compareDecimalStrings(end, start) < 0) {
      v34CannotStore(endPath, 'a share number range that ends before it starts', end);
    }
    return [{ starting_share_number: start, ending_share_number: end }];
  });
}
