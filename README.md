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
