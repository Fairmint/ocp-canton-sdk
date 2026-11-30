/** @type {import('jest').Config} */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  roots: ['<rootDir>/src', '<rootDir>/test'],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'json'],
  testMatch: ['**/test/integration/**/*.test.ts'],
  // Match `npm run localnet*` shared-secret profile for @fairmint/canton-dev-tools/testing.
  setupFiles: ['<rootDir>/test/integration/setupSharedSecretEnv.ts'],
  setupFilesAfterEnv: ['<rootDir>/test/setupTests.ts'],
  transform: {
    '^.+\\.(ts|tsx)$': ['ts-jest', { diagnostics: false }],
    // Node loads ESM-only dependencies through require(esm); Jest's CommonJS runtime cannot, so
    // compile them to CommonJS file by file.
    '^.+\\.js$': [
      'ts-jest',
      {
        diagnostics: false,
        tsconfig: {
          allowJs: true,
          esModuleInterop: true,
          isolatedModules: true,
          module: 'commonjs',
          skipLibCheck: true,
          target: 'ES2022',
        },
      },
    ],
  },
  // ESM-only: @fairmint/canton-protocol (via @fairmint/canton-node-sdk) and the @noble/hashes 2.x it pins.
  transformIgnorePatterns: ['/node_modules/(?!(@fairmint/canton-protocol|@noble/hashes)/)'],
  // Run integration tests serially to avoid DAR upload collisions
  maxWorkers: 1,
};
