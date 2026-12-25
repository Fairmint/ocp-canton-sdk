import type { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import type { OcfStakeholderStatusChangeEvent } from '../../../types';
import { damlStakeholderStatusToNative } from '../../../utils/enumConversions';
import {
  assertSafeGeneratedDamlJson,
  rejectUnknownGeneratedFields,
  requireGeneratedRecord,
  requireGeneratedString,
  requireGeneratedStringArray,
} from '../../../utils/generatedDamlValidation';
import { damlDateToDateString } from '../../../utils/typeConversions';

export type DamlStakeholderStatusChangeData =
  Fairmint.OpenCapTable.OCF.StakeholderStatusChangeEvent.StakeholderStatusChangeEventOcfData;

export function damlStakeholderStatusChangeEventToNative(
  d: DamlStakeholderStatusChangeData,
  source = 'stakeholderStatusChangeEvent'
): OcfStakeholderStatusChangeEvent {
  assertSafeGeneratedDamlJson(d, source);
  const data = requireGeneratedRecord(d, source);
  rejectUnknownGeneratedFields(data, source, ['id', 'date', 'stakeholder_id', 'new_status', 'comments']);
  const id = requireGeneratedString(data.id, `${source}.id`);
  const date = requireGeneratedString(data.date, `${source}.date`);
  const stakeholderId = requireGeneratedString(data.stakeholder_id, `${source}.stakeholder_id`);
  const newStatus = requireGeneratedString(data.new_status, `${source}.new_status`);
  const comments = requireGeneratedStringArray(data.comments, `${source}.comments`);

  return {
    object_type: 'CE_STAKEHOLDER_STATUS',
    id,
    date: damlDateToDateString(date, `${source}.date`),
    stakeholder_id: stakeholderId,
    new_status: damlStakeholderStatusToNative(
      newStatus as Fairmint.OpenCapTable.OCF.Stakeholder.OcfStakeholderStatusType,
      `${source}.new_status`
    ),
    ...(comments.length > 0 ? { comments } : {}),
  };
}
