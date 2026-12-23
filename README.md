# ocp-canton-sdk

High-level TypeScript SDK for Open Cap Table Protocol contracts on Canton Network. Since 0.11.0 it
targets the **OpenCapTable-v36** register only. Use 0.10.x for cap tables on OpenCapTable-v34.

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

Peer dependencies: `@fairmint/canton-node-sdk` `>=0.0.275 <0.1.0` and
`@fairmint/open-captable-protocol-daml-js` `>=0.5.15 <0.6.0`.

**The bindings must be published first.** The contract that this SDK writes identifies an object by
its type and ID. `@fairmint/open-captable-protocol-daml-js` 0.5.13 and 0.5.14 are built from an
earlier OpenCapTable-v36, where an ID alone does, and do not type-check or decode here. Until 0.5.15
is on npm, `npm install` in this repository fails. Build the package in a checkout of
[open-captable-protocol-daml](https://github.com/Fairmint/open-captable-protocol-daml) that has "IDs
per object type", then install the tarball and the other dependencies with it:

```bash
npm install --no-save ../fairmint-open-captable-protocol-daml-js-<version>.tgz
```

## Set up a cap table

The parties are three distinct Canton parties: the issuer, `system_operator` and the issuer's
transfer agent.

```ts
import { Canton } from '@fairmint/canton-node-sdk';
import { OcpClient } from '@open-captable-protocol/canton';

const canton = new Canton({ network: 'localnet' });
const ocp = new OcpClient({
  ledger: canton.ledger,
  // A factory is named by its identity: each authorization consumes it and creates the next
  factory: { factoryId: 'acme', systemOperator },
});
const { setup, register } = ocp.OpenCapTable;

// Once per ledger that has no factory
await setup.createFactory();

// 1. system_operator authorizes the issuer and pins its transfer agent
const authorized = await setup.authorizeIssuer({ issuer, transferAgent });
// 2. The transfer agent accepts, once the authorization is the one it expects
const { authorization } = await setup.acceptAuthorization({
  authorizationContractId: authorized.authorizationContractId,
  transferAgent,
  expected: { issuer, capTableId: authorized.capTableId },
});
// 3. The issuer creates the cap table, with the authorization disclosed
const { command, disclosedContracts, actAs } = setup.buildCreateCapTable({
  authorization,
  transferAgent,
  issuerData,
});
await ocp.ledger.submitAndWaitForTransaction({ commands: [command], disclosedContracts, actAs });
```

The ledger needs two packages, uploaded in this order: `OpenCapTableApi-v01`, the interfaces that
readers use, then `OpenCapTable-v36`. `getOpenCapTableDarPaths()` from
`@fairmint/open-captable-protocol-daml-js/openCapTableDarPath` lists both.

## Read a book

```ts
const snapshot = await register.read({ readAs: transferAgent, capTableId: authorized.capTableId });
const [index] = snapshot.books;
if (index === undefined) throw new Error('The cap table is not on the ledger');

index.record('stakeholder', 'stakeholder-1')?.data; // as OCF
index.stateOf('security-1')?.state; // what the register keeps of an outstanding stock security
index.currentQuantity('security-1', '2026-01-31'); // with the splits up to that day
```

The reader admits only genuine v36 contracts, signed by exactly the three parties of the book. It
lists every other contract in `snapshot.rejected`, and `index.flags()` says what is wrong with a
book. Every OCF record is a contract of its own, so there is no limit on the size of a book.

## Write

The transfer agent writes through one writer per book:

```ts
const writer = register.writer({ index });
await writer.update([
  { kind: 'record', type: 'stakeholder', data: stakeholder },
  { kind: 'edit', type: 'stockClass', data: correctedClass },
  { kind: 'delete', type: 'document', objectId: 'document-1' },
]);
```

One update is one `CapTable_Update`: all of it is written or none. `UpdateOperation` lists what it
can do. An event that ends a stock security, such as a transfer, is one operation with the issuances
that it results in.

- **Checks.** The writer refuses an update that adds an error to the book, by the rules of
  [`validateOcfBook`](#validate-a-whole-book): the contract keeps the register consistent, but does
  not check authorized shares, plan pools or the terms of other instruments. Pass options of the
  validator as `checks`, or `false` to check nothing.
- **Turns.** The writer takes a lock on the book, and brings its index current before each write.
  The default lock covers one process: give writers in several processes a shared `locks`
  (`WriterLockProvider`).
- **Outcome.** The writer never submits a command twice. When the answer to a submission is lost, it
  looks for the completion of the command. If that does not show, the error has the code
  `OUTCOME_UNKNOWN`, and the book stays locked until `writer.reconcile()` settles it.
- **Empty texts.** An optional text that is empty is written as absent, and an empty comment is left
  out, so neither can be read back. A text that OCF requires, such as a `trigger_id`, is written as
  it is, also when it is empty. `computeReplicationDiff` takes empty and absent as the same.

**A batch** makes several updates visible together, for a change that is too large for one
transaction. By default a transaction may have 10 MiB, which is reached with 1.1 to 1.5 MB of
records as JSON. Until the batch ends, the ledger refuses every write that does not name it:

```ts
await writer.session(async (session) => {
  await session.beginBatch('correction-1');
  for (const operations of updates) {
    await session.update(operations, { batchId: 'correction-1', checks: false });
  }
  await session.endBatch('correction-1');
});
```

An update of a batch that is refused does not end the batch: correct it and go on, or delete what
the batch wrote, and then end it.

**A split** takes one update that freezes its class, records the split and unfreezes the class.
Stock records dated before the split need nothing else. Those dated on or after it that the book
already has are settled in the same update by the `splitUnits*` operations, which say whether each
primary issuance was `scaled` (stated in the units from before the split) or `stated` (already in
the new ones). A valuation effective on or after the split is settled by an edit of its price if
need be, and by its place in the `valuations` of the `unfreezeClass` operation. Write such an update
with `checks: false`.

`register.planSettlement(index, split, { scaled })` works out those operations, except the prices of
valuations. Name in `scaled` the issuances whose figures are in the units from before the split. It
also lists every problem that would stop the settlement, or leave a wrong quantity, which is step 2
of the procedure in the contracts' README. An ID in `scaled` that scales nothing is one too. Look at
them before you record the split: once anything is settled, it can no longer be withdrawn.

```ts
import { register as rules } from '@open-captable-protocol/canton';

const { operations, problems } = rules.planSettlement(index, split, { scaled: ['issuance-7'] });
if (problems.length > 0) throw new Error(JSON.stringify(problems));
const update = [
  { kind: 'freezeClass', stockClassId: split.stock_class_id },
  { kind: 'record', type: 'stockClassSplit', data: split },
  ...operations,
  { kind: 'unfreezeClass', stockClassId: split.stock_class_id },
];
rules.estimateRequestSize(index, update); // in bytes, good to about a fifth
```

An update above the request size of the synchronizer (10 MiB by default) writes nothing: divide the
settlement over the updates of a batch, in the order given. One event cannot be divided. One that
names thousands of lots, such as a large consolidation, may be too large to be written, corrected or
settled at all, and `planSettlement` lists it as `event_too_wide`.

An update that would unfreeze the class while anything is left unsettled is refused, with or without
`checks`: such a record would stay in the wrong units for good, and such a lot would refuse its next
event. `register.findUnsettled(index, operations)` lists what is left. The SDK does not settle it by
itself, as only you know the units of the source. While the split of a class is open,
`index.flags()` shows its unsettled lots as `stale_split_epoch`. On a book with contracts that the
SDK cannot read (`unreadable_contract` in `index.flags()`), it neither plans a settlement nor
unfreezes a class that a split left open, as anything there may be unsettled.

**A correction** is one update that leaves the book whole. With a stock event, delete the issuances
it wrote and end their states, and recreate the state of each lot it ended (`setState`, with a `seq`
above every one the security used), or delete that lot's issuance too. A correction that does not
hold together is refused before it is submitted (`register.findCorrectionProblems`). Say in
`derived_ids` whether the register ever chose an ID from the security's: if you do not know, `true`.

- **A chain of events** is taken back from its end, or collapsed from its start, one event an
  update.
- **A lot that several conversions or reissuances share** stays when one of them is deleted. Correct
  its quantity in the same update.
- **An acceleration or a vesting schedule** that is corrected does not change its lot by itself, and
  the ledger does not compare the two. End the update with a `setState` of
  `register.restateLotAfter(index, securityId, operations)`, the lot as its records give it after
  the operations before.
- **An event entered late**, dated before a split its lot has taken, follows a `setState` with
  `register.restateLotAt(index, securityId, date)` in the same update. A lot whose snapshot is as of
  a later date needs one as of that date or before it, or `null`, in the options.
- **An acceleration** is written with the operations of
  `register.accelerationOperations(index, acceleration)`. The ledger applies accelerations as they
  are written; when one comes late, these also correct the tranches to what date order gives. Give
  all the accelerations of an update in one call.

After a correction, compare the shares outstanding with the corrected records:
`register.compareClassTotals(index, ocfObjects)`.

**Warnings.** What the ledger accepts and OCF allows, but is worth another look, goes to the
`logger` of the writer and stops nothing: a class total that a correction changes, a lot shared
across classes that keeps the part of a deleted conversion, an issuance moved across a split with
the quantity it had, a late acceleration, a lot whose vesting is not what its corrected records
give, a split recorded after one of its day that comes later by ID, an update above the request size
(`maxRequestSize`), and the warnings of `validateOcfBook` about what is written.
`register.findUpdateWarnings(index, operations)` returns the register's own.

`ocp.OpenCapTable.capTable` builds single commands and reads their results, for callers that submit
on their own.

## Load a whole book

`register.planBook` turns the OCF objects of a company, in any order, into the updates that write
them to a new cap table, in date order, so that no split has anything to settle. `plan.unplanned`
lists what it cannot place, with the reason: for example an event with a split between its own date
and that of an issuance it results in, or a later one of the lot it is on; transfers that result in
the same security; and what needs any of these. It does not check quantities: run `validateOcfBook`
on the objects first.

```ts
import {
  assertValidOcfBook,
  mapOcfObjectTypeToEntityType,
  register as rules,
} from '@open-captable-protocol/canton';
import {
  buildCantonOcfDataMap,
  buildOcfManifest,
  computeReplicationDiff,
  normalizeObjectType,
} from '@open-captable-protocol/canton/replication';

// 1. Stop on a source that is not sound, or that cannot be written
assertValidOcfBook(ocfObjects);
const plan = rules.planBook(ocfObjects);
if (plan.unplanned.length > 0) throw new Error(JSON.stringify(plan.unplanned));

// 2. Set up the cap table with plan.issuer, read it, and write the rest in one batch
const writer = ocp.OpenCapTable.register.writer({ index });
await writer.session(async (session) => {
  await session.beginBatch('initial-load');
  for (const operations of plan.updates) {
    await session.update(operations, { batchId: 'initial-load', checks: false });
  }
  await session.endBatch('initial-load');
});

// 3. Compare what the ledger holds with the source
const source = ocfObjects.map((data) => {
  const entityType = mapOcfObjectTypeToEntityType(normalizeObjectType(data.object_type));
  if (!entityType) throw new Error(`Unknown object_type ${data.object_type}`);
  return { entityType, data };
});
const diff = computeReplicationDiff(source, writer.index.toRecordIndex(), {
  cantonOcfData: buildCantonOcfDataMap(buildOcfManifest(writer.index)),
});
if (diff.total > 0) throw new Error('The ledger differs from the source');
```

To find what is wrong with a refused update, plan with a small `maxUpdateBytes`: with 1, each
operation has its own update. For a book that is on the ledger already, `computeReplicationDiff`
gives the creates, edits and deletes. The SDK does not plan the updates that bring it up to date.

## Holds and settlement

The register places and draws stock holds itself, for at most 50 lots at a time.
`buildPlaceHoldsCommand` puts lots on a `REGISTER_SETTLEMENT` or `STOP_TRANSFER` hold,
`buildSettleCommand` draws the lots of a settlement and cancels the holds that it does not draw, and
`buildCancelHoldsCommand` releases whole holds. Holds are the `TX_STOCK_HOLD` and
`TX_STOCK_HOLD_CANCELLATION` records of the Fairmint OCF extension, which no update writes. The
`inputs` of these commands come from `register.resolvePlaceHoldsInputs`, `resolveSettleInputs` and
`resolveCancelHoldsInputs`. Submit the commands through `writer.submit`.

A settlement returns what it delivered:

```ts
import { findSettleResults, readSettleResult } from '@open-captable-protocol/canton';

// From the transfer agent's own submission
const terms = readSettleResult(response);
// Or from any ledger-effects transaction, also when another choice settled
const settlements = findSettleResults(transaction);
```

`register.planDraw` computes the same terms from the state of a lot. A split dated after a
settlement hold voids it: the hold can then only be released.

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
- **What the ledger would do:** objects that the writers refuse, and empty texts, most of which are
  [not kept](#write). An all-zero UUID in an optional reference is read as none, as the writers do.

An `error` contradicts the OCF schemas or explainers, or makes the holdings impossible. A `warning`
is legal OCF that a truthful history rarely contains, such as more shares outstanding than are
authorized, or numbers that only fit when a quantity is read in the units from before a split. A
limit of the current contract is a warning too, because the object is still valid OCF:
`not_writable` gives the reason of the writers. `OCF_BOOK_RULES` lists every rule with its severity,
its basis and a description.

**A book that passes can still be refused by the ledger.** `not_writable` looks at one object at a
time. The contract also checks what an update makes of the register, such as the references that it
uses and the quantities of stock events.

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

### To 0.11.0

0.11.0 writes and reads OpenCapTable-v36 only, and nothing of the v34 API remains. Methods are on
`ocp.OpenCapTable`:

| 0.10 (OpenCapTable-v34)                               | 0.11 (OpenCapTable-v36)                                                           |
| ----------------------------------------------------- | --------------------------------------------------------------------------------- |
| `capTable.update`, `CapTableBatch`                    | `register.writer(...).update`, or `capTable.update` to only build the command     |
| `issuer.buildCreate`, `buildCreateIssuerCommand`      | `setup.authorizeIssuer`, `setup.acceptAuthorization`, `setup.buildCreateCapTable` |
| `issuerAuthorization.authorize` and `.withdraw`       | `setup.authorizeIssuer` and `setup.withdrawAuthorization`                         |
| `capTable.classify`, `capTable.getState`              | `register.findCapTables` and `register.read`                                      |
| `capTable.archive`                                    | `capTable.buildBeginTeardown`, `.buildPurge` and `.buildClose`                    |
| `extractCantonOcfManifest(client, state)`             | `extractCantonOcfManifest(client, { readAs, capTableId })`                        |
| `planCapTableCreateBatches`, `assessCapTableCapacity` | `register.planBook`; a book has no size limit                                     |
| `factory: { contractId, templateId }`                 | `factory: { factoryId, systemOperator }`                                          |

- The transfer agent submits every write, no longer the issuer.
- Dates are written as the `YYYY-MM-DD` of the source, without a conversion to UTC.
- An ID is unique within its object type only. A security ID is unique among all instruments.
- `computeReplicationDiff` takes `index.toRecordIndex()` and always compares security IDs.
- v36 runs on DevNet. The SDK refuses MainNet.

### From 0.8.30 or earlier

Read also the upgrade notes in the README of 0.10.0. What they say of `computeReplicationDiff`
(`vestings` and `stock_class_id` are compared, texts and decimals exactly, `duplicates`, `conflicts`
and `issuerMismatch`), of the OCF that is accepted and of the types holds here too. What they say of
batches and of extraction does not.

## Repository setup and checks

```bash
git submodule update --init --recursive libs/Open-Cap-Format-OCF
npm install
npm run fix
npm run test:ci
npm run test:declarations
npm run build
```

Run `npm run localnet:verify` when ledger, DAML, conversion, or integration behavior changes. It
starts LocalNet with the shared-secret profile, whose ParticipantAdmin user the harness needs to
allocate the issuer, `system_operator` and transfer agent parties, then runs the integration suites
(`test:integration:ci`). The harness uploads both DARs, interfaces first: `OpenCapTableApi-v01`,
then `OpenCapTable-v36`. It takes them from the installed daml-js package or a sibling
`open-captable-protocol-daml` checkout, and `OPEN_CAP_TABLE_DAR_PATH` overrides the
`OpenCapTable-v36` DAR.

Vendored copies of the register's source files must be refreshed from
[Fairmint/open-captable-protocol-daml](https://github.com/Fairmint/open-captable-protocol-daml),
never edited here: `test/fixtures/register/v35-test-vectors.json` and `schemas/ocf-extension/`.
