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

## Replicating a book

`@open-captable-protocol/canton/replication` reads a book from the ledger and compares it with a
source:

- `extractCantonOcfManifest` reads several contracts at a time and throws when an object that the
  cap table lists is missing or unreadable. With `failOnReadErrors: false`,
  `extractCantonOcfManifestWithReport` lists what it skipped; do not compute a diff from such a
  manifest.
- `computeReplicationDiff` returns the creates, edits and deletes. Each edit names its
  `differences`; `duplicates` and `conflicts` list source items to look at before you submit.
- An OpenCapTable-v34 write loads the whole book, and the ledger refuses one above about 10,000
  objects. `assessCapTableCapacity` shows how close a write is, and `CapTableBatch` logs a warning
  when it is given `capacity`.
- `planCapTableCreateBatches` splits a first load into batches that can be submitted one after the
  other. The load is then not atomic, and the limit on the size of the book stays.

The writers refuse, naming the field, a valid OCF value that the v34 contract cannot store.

## Validate a whole book

`validateOcfBook` checks a company's complete OCF data and reports everything that is wrong with it.
It needs no ledger and no clock, knows no limit of any contract version, and reports bad data
instead of throwing. Its input is what `extractCantonOcfManifest` returns, or a list of OCF objects.

```ts
import { validateOcfBook } from '@open-captable-protocol/canton';

const report = validateOcfBook(ocfObjects, { asOf: '2025-01-01' });
for (const { severity, rule, subject, message, causedBy } of report.violations) {
  console.log(severity, rule, subject, message, causedBy);
}
```

It checks:

- **Objects and references:** the OCF schemas, unique ids, that every id names an object of the
  right kind, and values that the ledger does not keep, such as empty comments.
- **Order and quantities:** events before the issuance or after the end of a security, balances,
  transfers, consolidations and reissuances that do not add up, and stock splits.
- **Terms:** what balances, exercises and conversions take over from their source, conversion
  triggers, expirations, currencies and approval dates.
- **Vesting:** the graph of vesting conditions, vesting records against it, and explicit `vestings`
  against quantities, accelerations and exercises. The schedule of vesting terms is not evaluated.
- **Totals over the whole history:** authorized shares of each class and of the issuer, stock plan
  pools with their returns, and share numbers.

An `error` contradicts the OCF schemas or explainers, or makes the holdings impossible. A `warning`
is legal OCF that a truthful history rarely contains, such as more shares outstanding than are
authorized, or numbers that only fit when a quantity is read in the units from before a split.
`OCF_BOOK_RULES` lists every rule with its severity, its basis and a description.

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
      rule: 'partial_without_balance',
      subject: 'TX_STOCK_CANCELLATION:cancellation-1',
      reason: 'The source never recorded the remainder',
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
