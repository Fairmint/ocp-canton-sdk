/** Finds the OpenCapTable DAR packaged in daml-js or built in a sibling `open-captable-protocol-daml` checkout. */
import * as path from 'path';

import { resolveOpenCapTableDarPath } from '@fairmint/open-captable-protocol-daml-js/openCapTableDarPath';

export function resolveOpenCapTableDarForOcpSdkRepo(): string {
  const repoRoot = path.resolve(__dirname, '..', '..');
  return resolveOpenCapTableDarPath({ siblingSearchFrom: repoRoot });
}
