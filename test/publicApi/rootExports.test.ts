import packageJson from '../../package.json';
import * as sdk from '../../src';

describe('package root exports', () => {
  it('exports the SDK root, the replication subpath, and package metadata', () => {
    expect(packageJson.exports).toEqual({
      '.': {
        types: './dist/index.d.ts',
        import: './dist/index.js',
        require: './dist/index.js',
        default: './dist/index.js',
      },
      './replication': {
        types: './dist/replication.d.ts',
        import: './dist/replication.js',
        require: './dist/replication.js',
        default: './dist/replication.js',
      },
      './package.json': './package.json',
    });
  });

  it('exposes only the curated high-level runtime surface', () => {
    expect(Object.keys(sdk).sort()).toEqual([
      'CUSTOM_PRESET',
      'CapTableBatch',
      'DEVNET_PRESET',
      'ENVIRONMENT_PRESETS',
      'LOCALNET_PRESET',
      'MAINNET_PRESET',
      'OCF_BOOK_RULES',
      'OCF_OBJECT_TYPE_TO_ENTITY_TYPE',
      'OcpBookValidationError',
      'OcpClient',
      'OcpContextManager',
      'OcpContractError',
      'OcpError',
      'OcpErrorCodes',
      'OcpNetworkError',
      'OcpParseError',
      'OcpValidationError',
      'SCRATCHNET_PRESET',
      'TESTNET_PRESET',
      'applyCommandContext',
      'assertValidOcfBook',
      'authorizeIssuer',
      'buildCreateIssuerCommand',
      'buildUpdateCapTableCommand',
      'createSharedSecretTokenGenerator',
      'detectEnvironment',
      'isContractId',
      'isOcfCreatableEntityType',
      'isOcfDeletableEntityType',
      'isOcfEditableEntityType',
      'isOcfEntityType',
      'isOcfId',
      'isOcfReadableObjectType',
      'isPartyId',
      'isSecurityId',
      'loadEnvironmentConfigFromEnv',
      'mapOcfObjectTypeToEntityType',
      'mergeCommandContext',
      'resolveEnvironmentConfig',
      'submitObservedTransaction',
      'toCantonConfig',
      'toCantonNetwork',
      'toContractId',
      'toOcfId',
      'toPartyId',
      'toResolvedCantonConfig',
      'toSecurityId',
      'unsafeToContractId',
      'unsafeToOcfId',
      'unsafeToPartyId',
      'unsafeToSecurityId',
      'validateConfig',
      'validateOcfBook',
      'withdrawAuthorization',
    ]);
  });
});
