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
`@fairmint/open-captable-protocol-daml-js` `>=0.6.0 <0.7.0`.

**The bindings must be published first.** `@fairmint/open-captable-protocol-daml-js` 0.5.x is not
built from this OpenCapTable-v36. Until 0.6.0 is on npm, `npm install` in this repository fails.
Build the package in a checkout of
[open-captable-protocol-daml](https://github.com/Fairmint/open-captable-protocol-daml) that has the
`StockLot` template, then install the tarball and the other dependencies with it:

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
index.lotOf('security-1')?.lot; // a stock security: its shares, vesting, holds and what ended it
index.nonStockOf('security-2')?.security; // a convertible, warrant or grant: its holder and what ended it
index.currentQuantity('security-1', '2026-01-31'); // of a lot, with the splits up to that day
```

The reader admits only genuine v36 contracts, signed by exactly the three parties of the book. It
lists every other contract in `snapshot.rejected`, and `index.flags()` says what is wrong with a
book. Every OCF record is a contract of its own, so there is no limit on the size of a book.

## Write

The transfer agent writes through one writer per book:

```ts
const writer = register.writer({ index });
await writer.update([
  { kind: 'create', type: 'stakeholder', data: stakeholder },
  { kind: 'create', type: 'stockTransfer', data: transfer, outputs: [buyerIssuance, balance] },
  { kind: 'edit', type: 'stockClass', data: correctedClass },
  { kind: 'delete', type: 'document', objectId: 'document-1' },
]);
```

One update is one `CapTable_Update`: all of it is written or none. `UpdateOperation` lists what it
can do. An event that ends a stock security takes the issuances that it writes as `outputs`: its
resulting ones, and its balance if shares remain. Several transfers, conversions or reissuances may
result in one lot: one of them writes it and the others only name it. The ledger adds up transfers
that share a lot, so write those in one update; `register.planBook` does.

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
- **Deletes.** A command built with the key index refuses a delete of a stakeholder, class, plan,
  legend, split or vesting terms that another record still names. The ledger cannot see that.
- **Empty texts.** OCF allows them, so they are written and read as they are. Only an optional ID
  that is empty is left out, as is an all-zero UUID, because both name nothing.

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

**A split** is a record like any other. A lot keeps its quantity until its next event, which applies
the split first. A split that is recorded late has two more effects:

- **Records dated on or after it** may state shares or prices from before it, and only you know
  which ones do. `register.recordsToReviewForSplit(index, stockClassId, date)` lists them. Correct
  those in the same update: the lots follow their issuances.
- **Lots whose last event is dated on or after it** are stated again. The ledger refuses their next
  event until then.

`register.withLotCorrections` adds what those lots need to any update:

```ts
import { register as rules } from '@open-captable-protocol/canton';

const update = rules.withLotCorrections(index, [
  { kind: 'create', type: 'stockClassSplit', data: split },
  { kind: 'edit', type: 'stockIssuance', data: { ...issuance, quantity: '3000' } },
]);
```

**A correction** is one update that leaves the book whole, in any order. Delete a stock event with
the issuances that it wrote: the lots that it ended are outstanding again. The ledger refuses a
correction that does not hold together.

- **A lot that several events share** stays when one of them is deleted. Correct the quantity of its
  issuance in the same update. An event that joins them later comes with that correction too.
- **An acceleration or a vesting schedule** that is corrected, or an acceleration that is written
  after a later one, needs its lot stated again. `withLotCorrections` does it, from the records as
  the update leaves them. A lot on vesting terms may need a new vesting snapshot: give it in the
  third argument.
- **An event entered late**, dated before a split that its lot has taken, follows
  `register.correctLotAfter(index, securityId, [], { date })` in the same update, with the date of
  the event.

After a correction, compare the shares outstanding with the corrected records:
`register.compareClassTotals(index, ocfObjects)`.

**Warnings.** What is worth another look goes to the `logger` of the writer and stops nothing: a lot
that needs to be stated again, a split recorded behind records that the update leaves as they are, a
shared lot that keeps the part of a deleted event, an issuance moved across a split with the
quantity it had, an acceleration dated past a split still to come, a vesting start or event that is
corrected or deleted under a vested snapshot that may count it, a snapshot of more than the vesting
terms and the records give (often because a start or event is not on record), an update above the
request size (`maxRequestSize`), and the warnings of `validateOcfBook` about what is written.
`register.findUpdateWarnings(index, operations)` returns the register's own.
`register.estimateRequestSize(index, operations)` gives the size in bytes, good to about a fifth. A
consolidation of thousands of lots may be too large for the synchronizer, and cannot be divided.

`ocp.OpenCapTable.capTable` builds single commands and reads their results, for callers that submit
on their own.

## Load a whole book

`register.planBook` turns the OCF objects of a company, in any order, into the updates that write
them to a new cap table, in date order, so that no split lands behind a lot. `plan.unplanned` lists
what it cannot place, with the reason: for example an event with a split between its own date and
that of an issuance it results in, or a later one of the lot it is on; a stock event that takes part
of a lot when no balance holds exactly the rest, also when a split leaves a fraction that the source
rounded away; and what needs any of these. It checks nothing else of the book: run `validateOcfBook`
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

`register.planDraw` computes the same terms from a lot. A split dated after a settlement hold voids
it: the hold can then only be released.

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
  transfers, consolidations and reissuances that do not add up, and stock splits. A stock event that
  takes part of a security needs a balance, as the ledger does. On other securities one without a
  balance is only a warning, because `balance_security_id` is optional in OCF: a cancellation leaves
  the remainder in the same security, and later events can take that much and no more.
- **Unusual but valid data:** negative amounts, events dated before the issuance, and currency and
  country codes that the ISO standards do not have are warnings.
- **Terms:** what balances, exercises and conversions take over from their source, conversion
  triggers, expirations, currencies and approval dates.
- **Vesting:** the graph of vesting conditions, vesting records against it, and explicit `vestings`
  against quantities, accelerations and exercises. Vesting terms give an upper bound of what has
  vested, and an exercise above it is a warning.
- **Totals over the whole history:** authorized shares of each class and of the issuer, stock plan
  pools with their returns, and share numbers.
- **What the ledger would do:** objects that the writers refuse, and empty texts. An all-zero UUID
  in an optional reference is read as none, as the writers do, with a warning.

An `error` contradicts the OCF schemas or explainers, or makes the holdings impossible. A `warning`
is legal OCF that a truthful history rarely contains, such as more shares outstanding than are
authorized, or numbers that only fit when a quantity is read in the units from before a split. A
limit of the current contract is a warning too, because the object is still valid OCF:
`not_writable` gives the reason of the writers. `OCF_BOOK_RULES` lists every rule with its severity,
its basis and a description.

**A book that passes can still be refused by the ledger.** `not_writable` looks at one object at a
time. The contract also checks what an update makes of the register, such as the references that it
uses and the quantities of stock events.

**A document's `uri` can have any scheme**, `javascript:` included, because OCF allows it and the
ledger stores it as given. Check the scheme before an app makes the link clickable, and check a
`path` before it reads a file.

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
| `capTable.archive`                                    | `capTable.buildBeginTeardown`, `.buildPurge`, `.buildClose`, `.buildRemove`       |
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
never edited here: `test/fixtures/register/v36-test-vectors.json` and `schemas/ocf-extension/`.
