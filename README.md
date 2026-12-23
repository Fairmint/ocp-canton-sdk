# ocp-canton-sdk

High-level TypeScript SDK for Open Cap Table Protocol contracts on Canton Network.

## Developer documentation

The public [GitHub wiki](https://github.com/Fairmint/ocp-canton-sdk/wiki) is the canonical guide for
getting started, cap-table operations, architecture, environments, observability, and accepted
decisions. [`src/index.ts`](src/index.ts) defines the supported package boundary; use current
source, declaration tests, and integration tests for exact types and behavior.

## Install

```bash
npm install @open-captable-protocol/canton \
  @fairmint/canton-node-sdk \
  @fairmint/open-captable-protocol-daml-js
```

```ts
import { Canton } from '@fairmint/canton-node-sdk';
import { OcpClient } from '@open-captable-protocol/canton';

const canton = new Canton({ network: 'localnet' });
const ocp = new OcpClient({
  ledger: canton.ledger,
  validator: canton.validator,
});
```

## Upgrading

### From 0.8.30 or earlier to 0.10.0

0.10.0 still writes OpenCapTable-v34, like 0.8.x. The 0.9.x releases target OpenCapTable-v35, which
is not deployed; do not move to them.

**Look at the first diff before you submit it.** `computeReplicationDiff` can return edits for data
that has not changed, because some values that were changed or lost are now written as given: the
all-zero UUID in a text, the exit multiple of a convertible note, and a `current_relationship` that
`current_relationships` lacks, an empty list included. A record stored without them gets one edit.

Text that looks like a decimal (`1.10` became `1.1`) and comments of spaces are now written as given
too, but the comparison still takes both forms for equal. A record that already holds the changed
text keeps it until something else on the record is edited. An `id` is the exception: a source
object `10.10` that was stored as `10.1` appears as a delete and a create, and records that refer to
it may need the new id too.

An omitted `type` or `discount` of a conversion right now equals the stored default and is no longer
an edit.

**Some errors come earlier, or look different.**

- `create` and `edit` of a batch, `buildUpdateCapTableCommand` and `buildCreateIssuerCommand` throw
  an `OcpValidationError` with the classification `v34_contract_limit` for a value that the contract
  refuses, such as a cancellation of 0 shares, an unknown country code, an empty required text,
  vestings above the quantity, or a number with more than 28 digits before the decimal point.
  Before, the ledger refused the whole batch on submission. Expect the error where you build an
  operation. There is no way back, as the ledger does not store the value.
- A stakeholder's `contact_info` with neither a phone number nor an email, which the ledger refused
  too, is now written as absent. A `primary_contact` with neither is still refused, because its name
  would be lost.
- A bad number is reported at its own field path, no longer at `numericString`. The all-zero UUID in
  a required reference is reported as a placeholder, no longer as a missing or mistyped value.

**More OCF is accepted.** If you relied on the SDK to refuse one of these, check for it yourself:
numbers such as `+100` and percentages such as `.2`, properties set to `undefined`, the
`TX_PLAN_SECURITY_*` types and a stock plan's `stock_class_id` in the writers of a batch, conversion
rights without a `type`, convertible rights on a warrant, and vesting triggers relative to a
condition on another branch. The TypeScript types describe only the canonical form, so typed code
passes the older spellings through `parseOcfEntityInput` (from the `/replication` entry) first.
`parseOcfObject` and `normalizeOcfData` return decimals as given, so `1.00` stays `1.00`.

**A type that changed.** `WarrantTriggerConversionRight` includes `ConvertibleConversionRight`. Code
that takes every right but a warrant right for a stock class right has to check `type`, in plain
JavaScript too.

## Repository setup and checks

```bash
git submodule update --init --recursive libs/Open-Cap-Format-OCF
npm install
npm run fix
npm run test:ci
npm run test:declarations
npm run build
```

Run `npm run localnet:verify` when ledger, DAML, conversion, or integration behavior changes.
