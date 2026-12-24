// Dev Tools' `buildIntegrationTestClientConfig` defaults to OAuth2 unless a shared secret is set, and LocalNet runs in
// shared-secret mode.
process.env.FAIRMINT_TEST_SHARED_SECRET ??=
  process.env.OCP_TEST_SHARED_SECRET && process.env.OCP_TEST_SHARED_SECRET.length > 0
    ? process.env.OCP_TEST_SHARED_SECRET
    : 'unsafe';

// integrationTestHarness grants CanActAs only when this matches shared-secret mode.
process.env.OCP_TEST_AUTH_MODE ??= 'shared-secret';
