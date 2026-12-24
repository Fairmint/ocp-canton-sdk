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

## Replicate a book

A first load of a cap table goes through these steps. An update differs in step 5. `ocfObjects` is
the company's OCF data and `issuerPartyId` its party on the ledger:

```ts
import {
  assertValidOcfBook,
  type CapTableBatch,
  mapOcfObjectTypeToEntityType,
  type OcfCreateOperation,
  type OcfIssuer,
} from '@open-captable-protocol/canton';
import {
  assertCapTableCapacity,
  assessCapTableCapacity,
  buildCantonOcfDataMap,
  computeReplicationDiff,
  extractCantonOcfManifest,
  normalizeObjectType,
  planCapTableCreateBatches,
} from '@open-captable-protocol/canton/replication';

// 1. Load the source, and extract what the ledger holds.
const capTable = ocp.OpenCapTable.capTable;
const state = await capTable.getState(issuerPartyId);
if (!state) throw new Error('Create the issuer first');
const manifest = await extractCantonOcfManifest(canton.ledger, state);

// 2. Stop on a source that is not sound.
assertValidOcfBook(ocfObjects);

// 3. See how much room the cap table has.
console.log(assessCapTableCapacity(state));

// 4. Compare the source with the ledger.
const source = ocfObjects.map((data) => {
  const entityType = mapOcfObjectTypeToEntityType(normalizeObjectType(data.object_type));
  if (!entityType) throw new Error(`Unknown object_type ${data.object_type}`);
  return { entityType, data };
});
const diff = computeReplicationDiff(source, state, {
  cantonOcfData: buildCantonOcfDataMap(manifest),
  securityIds: state.securityIds,
});
if (diff.issuerMismatch) throw new Error(diff.issuerMismatch.message);
const duplicate = diff.duplicates.find(({ identical }) => !identical);
if (duplicate) throw new Error(`The source has two versions of ${duplicate.id}`);
if (diff.conflicts[0]) throw new Error(diff.conflicts[0].message);

// 5. Plan the batches of a first load: only the issuer is there already.
if (diff.deletes.length > 0 || diff.edits.some(({ entityType }) => entityType !== 'issuer')) {
  throw new Error('This is an update: submit it as one batch');
}
const creates = diff.creates.map(
  ({ entityType, data }) => ({ type: entityType, data }) as OcfCreateOperation
);
const batches = planCapTableCreateBatches(creates);
assertCapTableCapacity(state, { creates: creates.length });

// 6. Write them, each on the cap table that the one before it left.
let { capTableContractId } = state;
const write = async (fill: (batch: CapTableBatch) => void) => {
  const commandId = `load-${capTableContractId}`;
  const batch = capTable.update({ capTableContractId, actAs: [issuerPartyId], commandId });
  fill(batch);
  capTableContractId = (await batch.execute()).updatedCapTableCid;
};
for (const { data } of diff.edits) await write((batch) => batch.edit('issuer', data as OcfIssuer));
for (const { operations } of batches) {
  await write((batch) => operations.forEach((operation) => batch.createOperation(operation)));
}
```

1. **Extract or load.** `extractCantonOcfManifest` reads several contracts at a time and throws when
   an object that the cap table lists is missing or unreadable. With `failOnReadErrors: false`,
   `extractCantonOcfManifestWithReport` lists what it skipped, and throws only when reads keep
   failing for a network reason. Do not compute a diff from a manifest that lacks objects.
2. **Validate the book**, as the [next section](#validate-a-whole-book) describes. The same check
   takes the extracted manifest.
3. **Look at the capacity.** An OpenCapTable-v34 write loads the whole book, and the ledger refuses
   one above about 10,000 objects. `assessCapTableCapacity` shows how full the cap table is and,
   given the numbers of creates, edits and deletes, how close a write comes. The last batch of a
   load is written on a book that holds all the others, so the example gives the total of the
   creates to `assertCapTableCapacity`, which throws before the first write when that is too many.
   `CapTableBatch` logs a warning when it is given `capacity` and a `logger`, or refuses the write
   with `enforce: true`.
4. **Diff.** `computeReplicationDiff` returns the creates, edits and deletes and submits nothing.
   Each edit names its `differences`; `duplicates` and `conflicts` list source items to look at
   before you go on. The diff never creates or deletes the issuer, because the contract cannot.
   `issuerMismatch` is set when the source has no issuer or another one, or when the ledger did not
   return the issuer.
5. **Plan batches.** For a first load, `planCapTableCreateBatches` splits the creates into batches
   that can be submitted one after the other. The load is then not atomic, and the limit on the size
   of the book stays. An update goes into one batch instead: call `create`, `edit` and `delete` on
   the same `capTable.update(...)`. The contract applies the deletes, then the edits, then the
   creates, and checks all references at the end. Split into one batch for each kind, a valid update
   can be refused whichever goes first. An example is a new class, an edit that adds it to a plan,
   and a grant of it from that plan.
6. **Write.** The writers refuse, naming the field, a valid OCF value that the v34 contract cannot
   store. Step 2 has already reported each of them as `not_writable`. The contract also checks the
   objects of the cap table against each other, and can still refuse a book that passed step 2.

## Validate a whole book

`validateOcfBook` checks a company's complete OCF data and reports everything that is wrong with it.
It needs no ledger and no clock, and reports bad data instead of throwing. Its input is what
`extractCantonOcfManifest` returns, or a list of OCF objects.

```ts
import { validateOcfBook } from '@open-captable-protocol/canton';

const report = validateOcfBook(ocfObjects, { asOf: '2025-01-01' });
for (const { severity, rule, subject, message, causedBy } of report.violations) {
  console.log(severity, rule, subject, message, causedBy);
}
```

It checks:

- **Objects and references:** the OCF schemas, unique ids, that every id names an object of the
  right kind.
- **Order and quantities:** events before the issuance or after the end of a security, balances,
  transfers, consolidations and reissuances that do not add up, and stock splits. An event that
  takes part of a security and names no balance security is only a warning, because
  `balance_security_id` is optional in OCF. The remainder then stays in the same security, and later
  events can take that much and no more.
- **Terms:** what balances, exercises and conversions take over from their source, conversion
  triggers, expirations, currencies and approval dates.
- **Vesting:** the graph of vesting conditions, vesting records against it, and explicit `vestings`
  against quantities, accelerations and exercises. The schedule of vesting terms is not evaluated.
- **Totals over the whole history:** authorized shares of each class and of the issuer, stock plan
  pools with their returns, and share numbers.
- **What the ledger would do:** objects that the writers refuse, and values that they leave out,
  such as empty texts and vestings of zero. An all-zero UUID in an optional reference is read as
  none, as the writers do.

An `error` contradicts the OCF schemas or explainers, or makes the holdings impossible. A `warning`
is legal OCF that a truthful history rarely contains, such as more shares outstanding than are
authorized, or numbers that only fit when a quantity is read in the units from before a split. A
limit of the current contract is a warning too, because the object is still valid OCF:
`not_writable` gives the reason of the writers. `OCF_BOOK_RULES` lists every rule with its severity,
its basis and a description.

**A book that passes can still be refused by the ledger.** `not_writable` looks at one object at a
time. After each batch, the contract also checks the objects of the cap table against each other,
and it is stricter there than OCF. For example, it refuses a grant of a class that its stock plan
does not list, which is only the warning `plan_excludes_class` here.

**In a report**, show every violation, and start with those that have no `causedBy`: the others
follow from them. `counts.byRule` gives an overview. Pass the date of the data as `asOf` to also
find later transactions and expired securities that nothing ends.

**Before replication**, stop on a book that is not sound. `assertValidOcfBook` takes the same
options and throws `OcpBookValidationError`, with the report, when there is an error, and in
`strict` mode also when there is a warning:

```ts
import { assertValidOcfBook } from '@open-captable-protocol/canton';

assertValidOcfBook(ocfObjects, {
  strict: true,
  acknowledged: [
    {
      rule: 'balance_quantity',
      subject: 'TX_STOCK_CANCELLATION:cancellation-1',
      reason: 'The paper certificate of the balance has a typing error',
    },
  ],
});
```

**A known historical defect** that cannot be corrected is acknowledged by the `rule` and `subject`
of its violation, copied from the report, with a reason. It stays in the report but no longer fails
the book, and any other defect still does. No two violations share both: where one object can have
several faults, the `subject` also names the part, as in `TX_STOCK_ISSUANCE:id/vestings[2]`. A
violation that sums up many records, such as the cancellations of a plan without a return to its
pool, is acknowledged as a whole. `unusedAcknowledgements` lists entries that match nothing, so that
they can be removed once the data is fixed.

Use `scope: 'partial'` for data that is only part of a book. References to objects outside it are
then not reported, and neither is anything that needs the whole history, such as authorized shares
and pools. Quantities of different dates that do not match are only a warning, because the part may
lack a stock split.

## Upgrading

### From 0.8.30 or earlier to 0.10.0

0.10.0 still writes OpenCapTable-v34, like 0.8.x. The 0.9.x releases target OpenCapTable-v35, which
is not deployed; do not move to them.

**Look at the first diff before you submit it.** `computeReplicationDiff` can return edits for data
that has not changed, because it now sees differences that it used to miss:

- **`vestings` are compared.** If your source computes them instead of recording them, pass
  `ignoredFields: ['vestings']`. `DEFAULT_INTERNAL_FIELDS` no longer has the field, so
  `stripInternalFields` keeps it. An edit that another field causes still writes the vestings of the
  source: put the ones on the ledger into it first if those are the record.
- **`stock_class_id` is compared** on every type but a stock plan. The way back is
  `ignoredFields: ['stock_class_id']`.
- **Text and decimals are compared exactly**, in `ocfCompare`, `ocfDeepEqual` and `diffOcfObjects`
  too. A trailing space, or `007` against `7`, is a difference. There is no switch: correct the
  source, or clean it before the diff.
- **Some values that were changed or lost are now written as given:** text that looks like a decimal
  (`1.10` became `1.1`), comments of spaces, the all-zero UUID in a text, the exit multiple of a
  convertible note, and a `current_relationship` that `current_relationships` lacks, an empty list
  included. A record stored without them gets one edit. An object whose own `id` was changed that
  way is a delete and a create instead: submit them together with the edits of the records that
  refer to it.

An omitted `type` or `discount` of a conversion right now equals the stored default and is no longer
an edit.

**`conflicts` lists more.** It now has security ids that two source items share, with or without the
`securityIds` option, and ids that issuances of different types share. The contract refuses a clash
within one type, where `heldBy.entityType` equals `entityType`. It accepts one between types, but
then refuses vesting transactions on an id that two of a stock, a warrant and an equity compensation
issuance share. A job that stops on any conflict can therefore let only a clash between a
convertible and another type pass. A create that replaces an issuance deleted in the same diff is no
longer a conflict. `duplicates` lists repeated source items, which were dropped without a word.

**The diff no longer creates or deletes the issuer.** The batch always refused both. When the source
has no issuer or another one, or the state has none, the diff now sets `issuerMismatch`, so check
that field where you relied on the error.

**Extraction is stricter and parallel.**

- A listed object that the ledger does not return, the issuer included, makes
  `extractCantonOcfManifest` throw `CONTRACT_NOT_FOUND`. It used to be left out.
  `failOnReadErrors: false` leaves it out again, but also every object that cannot be read for
  another reason.
- With `failOnReadErrors: false` it now also throws when reads keep failing for a network reason, by
  default after three times `concurrency` failures in a row. Raise `maxConsecutiveNetworkFailures`
  to go on for longer. It always throws when every listed object fails that way.
- It reads 10 contracts at a time. `concurrency: 1` reads one after the other, as before.
- An error thrown by `logger` is ignored.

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
- An object too large to check has the code `OUT_OF_RANGE` and the classification
  `json_budget_exceeded`, not `invalid_ocf_json`. A write that the ledger refuses for its size has
  the classification `cap_table_capacity_exceeded`, not `contract_error`.

**More OCF is accepted.** If you relied on the SDK to refuse one of these, check for it yourself:
numbers such as `+100` and percentages such as `.2`, properties set to `undefined`, the
`TX_PLAN_SECURITY_*` types and a stock plan's `stock_class_id` in the writers of a batch, conversion
rights without a `type`, convertible rights on a warrant, and vesting triggers relative to a
condition on another branch. The TypeScript types describe only the canonical form, so typed code
passes the older spellings through `parseOcfEntityInput` (from the `/replication` entry) first.
`parseOcfObject` and `normalizeOcfData` return decimals as given, so `1.00` stays `1.00`.

**Types that changed.**

- `ReplicationDiff.duplicates` and `SecurityIdConflict.origin` are required. Code that builds these
  objects, such as a test, adds `duplicates: []` and `origin: 'canton'`.
- `WarrantTriggerConversionRight` includes `ConvertibleConversionRight`. Code that takes every right
  but a warrant right for a stock class right has to check `type`, in plain JavaScript too.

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
