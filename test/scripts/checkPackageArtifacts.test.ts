import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const {
  REQUIRE_ESM_OFF_FLAGS,
  disallowedPackagePathReason,
  isAllowedPackagePath,
  loadFailuresWithRequireEsmOff,
  publicSpecifiers,
  requireEsmOffFlag,
  validatePackageArtifacts,
} = require('../../scripts/check-package-artifacts.cjs');

const REQUIRED_DIST_FILES = [
  'dist/index.js',
  'dist/index.d.ts',
  'dist/replication.js',
  'dist/replication.d.ts',
  'dist/ocf-schema/objects/Issuer.schema.json',
];

function packResult(paths: string[], overrides: { unpackedSize?: number } = {}) {
  return {
    name: '@open-captable-protocol/canton',
    version: '0.0.0-test',
    unpackedSize: overrides.unpackedSize ?? 1024,
    files: paths.map((packagePath) => ({ path: packagePath })),
  };
}

describe('isAllowedPackagePath', () => {
  test.each([
    ['package.json', true],
    ['LICENSE', true],
    ['NOTICE', true],
    ['README.md', true],
    ['dist/index.js', true],
    ['dist/ocf-schema/objects/Issuer.schema.json', true],
    ['src/index.ts', false],
    ['docs/internal.md', false],
    ['examples/demo.ts', false],
    ['libs/Open-Cap-Format-OCF/schema/objects/Issuer.schema.json', false],
    ['bin/canton-localnet', false],
    ['scripts/check-package-artifacts.cjs', false],
    ['test/setupTests.ts', false],
    ['fixtures/sample.json', false],
    ['artifact.dar', false],
    ['CHANGELOG.md', false],
  ])('%s → %s', (packagePath, allowed) => {
    expect(isAllowedPackagePath(packagePath)).toBe(allowed);
    expect(disallowedPackagePathReason(packagePath) === null).toBe(allowed);
  });
});

describe('validatePackageArtifacts', () => {
  test('accepts the intended dist + npm metadata surface', () => {
    expect(
      validatePackageArtifacts(packResult(['package.json', 'LICENSE', 'README.md', ...REQUIRED_DIST_FILES]))
    ).toEqual([]);
  });

  test.each([
    {
      name: 'rejects paths outside the allowlist',
      paths: [...REQUIRED_DIST_FILES, 'package.json', 'src/index.ts'],
      expectedSubstring: 'src/index.ts',
    },
    {
      name: 'rejects missing runtime entry',
      paths: [
        'package.json',
        'dist/index.js',
        'dist/index.d.ts',
        'dist/replication.js',
        'dist/ocf-schema/objects/Issuer.schema.json',
      ],
      expectedSubstring: 'dist/replication.d.ts',
    },
    {
      name: 'rejects missing dist/ocf-schema tree',
      paths: ['package.json', 'dist/index.js', 'dist/index.d.ts', 'dist/replication.js', 'dist/replication.d.ts'],
      expectedSubstring: 'dist/ocf-schema',
    },
    {
      name: 'rejects dist/ocf-schema without objects/',
      paths: [
        'package.json',
        'dist/index.js',
        'dist/index.d.ts',
        'dist/replication.js',
        'dist/replication.d.ts',
        'dist/ocf-schema/README.md',
      ],
      expectedSubstring: 'dist/ocf-schema/objects',
    },
  ])('$name', ({ paths, expectedSubstring }) => {
    const errors = validatePackageArtifacts(packResult(paths));
    expect(errors.length).toBeGreaterThan(0);
    expect(errors.some((error: string) => error.includes(expectedSubstring))).toBe(true);
  });

  test('rejects oversized packages', () => {
    const errors = validatePackageArtifacts(
      packResult(['package.json', ...REQUIRED_DIST_FILES], { unpackedSize: 100 }),
      { maxUnpackedBytes: 50 }
    );
    expect(errors.some((error: string) => error.includes('exceeds limit'))).toBe(true);
  });
});

describe('loading with require(esm) off', () => {
  test('lists every exports entry but package.json as a specifier', () => {
    expect(
      publicSpecifiers({
        name: '@open-captable-protocol/canton',
        exports: {
          '.': './dist/index.js',
          './replication': './dist/replication.js',
          './package.json': './package.json',
        },
      })
    ).toEqual(['@open-captable-protocol/canton', '@open-captable-protocol/canton/replication']);
  });

  test('picks the newest switch Node knows, or none', () => {
    expect(REQUIRE_ESM_OFF_FLAGS).toContain(requireEsmOffFlag());
    expect(requireEsmOffFlag(new Set(['--no-experimental-require-module']))).toBe('--no-experimental-require-module');
    expect(requireEsmOffFlag(new Set())).toBeUndefined();
  });

  test('passes a CommonJS package and fails one that requires an ES module (canton-node-sdk 0.0.301)', () => {
    const root = mkdtempSync(join(tmpdir(), 'ocp-require-esm-'));
    try {
      const good = join(root, 'node_modules', 'good');
      mkdirSync(good, { recursive: true });
      writeFileSync(join(good, 'package.json'), JSON.stringify({ name: 'good', main: 'index.js' }));
      writeFileSync(join(good, 'index.js'), 'exports.value = 1;\n');
      const bad = join(root, 'node_modules', 'bad');
      mkdirSync(bad, { recursive: true });
      writeFileSync(join(bad, 'package.json'), JSON.stringify({ name: 'bad', main: 'index.js' }));
      writeFileSync(join(bad, 'index.js'), "module.exports = require('./esm.mjs');\n");
      writeFileSync(join(bad, 'esm.mjs'), 'export const value = 1;\n');

      expect(loadFailuresWithRequireEsmOff(['good'], root)).toEqual([]);
      const failures: string[] = loadFailuresWithRequireEsmOff(['bad'], root);
      expect(failures).toHaveLength(2);
      expect(failures[0]).toContain("require('bad') failed: ERR_REQUIRE_ESM");
      expect(failures[1]).toContain("import('bad') failed: ERR_REQUIRE_ESM");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
