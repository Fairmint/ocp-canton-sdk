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

`validateOcfBook` checks a company's complete OCF data and reports everything that is wrong with it:
schema violations, references to missing objects, events out of order, and quantities that do not
add up. It needs no ledger and no clock, knows no limit of any contract version, and reports bad
data instead of throwing. Its input is what `extractCantonOcfManifest` returns, or a list of OCF
objects.

```ts
import { assertValidOcfBook, validateOcfBook } from '@open-captable-protocol/canton';

const report = validateOcfBook(ocfObjects);
for (const { severity, rule, subject, message, causedBy } of report.violations) {
  console.log(severity, rule, subject, message, causedBy);
}

// Throws OcpBookValidationError, with the report, unless every finding is acknowledged.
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

An `error` contradicts the OCF schemas or explainers, or makes the holdings impossible. A `warning`
is legal OCF that a truthful history rarely contains; it fails the book only in `strict` mode. Fix
findings without a `causedBy` first. Use `scope: 'partial'` for data that is only part of a book.
`OCF_BOOK_RULES` lists every rule with its severity, its basis and a description.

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
