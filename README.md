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

- **Objects and references:** the OCF schemas, unique ids, and that every id names an object of the
  right kind.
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
authorized. `OCF_BOOK_RULES` lists every rule with its severity, its basis and a description.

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
of its violation, with a reason. It stays in the report but no longer fails the book, and any other
defect still does. `unusedAcknowledgements` lists entries that match nothing, so that they can be
removed once the data is fixed.

Use `scope: 'partial'` for data that is only part of a book. References to objects outside it are
then not reported, and neither is anything that needs the whole history, such as authorized shares
and pools.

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
