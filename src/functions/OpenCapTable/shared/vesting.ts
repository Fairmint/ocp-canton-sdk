import { OcpErrorCodes, OcpValidationError } from '../../../errors';
import { dateStringToDAMLDate, isRecord, normalizeNumericString } from '../../../utils/typeConversions';

interface VestingInput {
  date: string;
  amount: string | number;
}

interface DamlVesting {
  date: string;
  amount: string;
}

/** Convert the vesting rows of an issuance. OCF allows any amount, so one of 0 or less is stored as given. */
export function vestingsToDaml(vestings: readonly VestingInput[] | null | undefined, basePath: string): DamlVesting[] {
  return (vestings ?? []).map((vesting, index) => {
    const vestingPath = `${basePath}[${index}]`;
    if (!isRecord(vesting)) {
      throw new OcpValidationError(vestingPath, 'Vesting must be an object', {
        code: OcpErrorCodes.INVALID_TYPE,
        expectedType: 'object',
        receivedValue: vesting,
      });
    }

    const amountPath = `${basePath}[${index}].amount`;
    const date = dateStringToDAMLDate(vesting.date, `${vestingPath}.date`);
    return { date, amount: normalizeNumericString(vesting.amount, amountPath) };
  });
}
