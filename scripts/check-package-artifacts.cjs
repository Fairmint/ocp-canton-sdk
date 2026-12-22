#!/usr/bin/env node

/**
 * Repeatable npm package boundary check for @open-captable-protocol/canton.
 *
 * Production surface: dist/** (compiled SDK + intentional dist/ocf-schema and dist/ocf-extension-schema JSON)
 * plus npm's auto-included package metadata. Aligns with package.json#files: ["dist"].
 * LocalNet tooling and libs/** submodules are CI-only and must not publish.
 */

const { spawnSync } = require('node:child_process');
const { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DEFAULT_MAX_UNPACKED_BYTES = 10 * 1024 * 1024;

/** Root metadata npm includes regardless of package.json#files. */
const ALLOWED_NPM_METADATA_FILES = new Set([
  'package.json',
  'LICENSE',
  'LICENCE',
  'LICENSE.md',
  'LICENCE.md',
  'LICENSE.txt',
  'LICENCE.txt',
  'NOTICE',
  'README',
  'README.md',
  'README.txt',
]);

const REQUIRED_RUNTIME_ENTRIES = ['dist/index.js', 'dist/index.d.ts', 'dist/replication.js', 'dist/replication.d.ts'];

function formatBytes(bytes) {
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function isAllowedPackagePath(packagePath) {
  if (ALLOWED_NPM_METADATA_FILES.has(packagePath)) return true;
  if (packagePath === 'dist' || packagePath.startsWith('dist/')) return true;
  return false;
}

function disallowedPackagePathReason(packagePath) {
  if (isAllowedPackagePath(packagePath)) return null;
  return 'outside allowlist (only dist/** and npm package metadata are permitted)';
}

/**
 * Validate npm pack metadata against the published SDK boundary.
 *
 * @param {{ name?: string, version?: string, unpackedSize?: number, files?: Array<{ path: string }> }} packResult
 * @param {{ maxUnpackedBytes?: number }} [options]
 * @returns {string[]} validation error messages (empty when valid)
 */
function validatePackageArtifacts(packResult, options = {}) {
  const maxUnpackedBytes = options.maxUnpackedBytes ?? DEFAULT_MAX_UNPACKED_BYTES;
  const errors = [];

  if (!packResult || typeof packResult !== 'object') {
    return ['npm pack returned no package metadata'];
  }

  if (!Number.isInteger(maxUnpackedBytes) || maxUnpackedBytes <= 0) {
    return ['MAX_PACKAGE_UNPACKED_BYTES must be a positive integer in bytes'];
  }

  const unpackedSize = packResult.unpackedSize;
  if (typeof unpackedSize === 'number' && unpackedSize > maxUnpackedBytes) {
    errors.push(`package unpacked size ${formatBytes(unpackedSize)} exceeds limit ${formatBytes(maxUnpackedBytes)}`);
  }

  const files = Array.isArray(packResult.files) ? packResult.files : [];
  const packagePaths = new Set(files.map((file) => file.path));

  for (const requiredPath of REQUIRED_RUNTIME_ENTRIES) {
    if (!packagePaths.has(requiredPath)) {
      errors.push(`package is missing required runtime entry ${requiredPath}`);
    }
  }

  const hasOcfSchema = [...packagePaths].some(
    (packagePath) => packagePath === 'dist/ocf-schema' || packagePath.startsWith('dist/ocf-schema/')
  );
  if (!hasOcfSchema) {
    errors.push('package is missing required runtime schemas under dist/ocf-schema');
  } else {
    const hasOcfSchemaObjects = [...packagePaths].some((packagePath) =>
      packagePath.startsWith('dist/ocf-schema/objects/')
    );
    if (!hasOcfSchemaObjects) {
      errors.push('package is missing required runtime schemas under dist/ocf-schema/objects');
    }
  }

  // The Fairmint OCF extension schemas (the hold pair) are validated at runtime like OCF's own.
  const hasExtensionSchemaObjects = [...packagePaths].some((packagePath) =>
    packagePath.startsWith('dist/ocf-extension-schema/objects/')
  );
  if (!hasExtensionSchemaObjects) {
    errors.push('package is missing required runtime schemas under dist/ocf-extension-schema/objects');
  }

  for (const file of files) {
    const reason = disallowedPackagePathReason(file.path);
    if (reason) {
      errors.push(`${file.path}: ${reason}`);
    }
  }

  return errors;
}

function throwIfFailed(label, result) {
  if (result.status === 0 && !result.signal && !result.error) return;
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.stdout) process.stderr.write(result.stdout);
  throw new Error(`${label} failed (status ${result.status ?? 'unknown'})`);
}

/** Node's switches that turn require(esm) off, newest spelling first. */
const REQUIRE_ESM_OFF_FLAGS = ['--no-require-module', '--no-experimental-require-module'];

/** The switch this Node knows that turns require(esm) off, or undefined. */
function requireEsmOffFlag(allowed = process.allowedNodeEnvironmentFlags) {
  return REQUIRE_ESM_OFF_FLAGS.find((flag) => allowed.has(flag));
}

/** The public specifiers of a package's `exports` map (every entry but `./package.json`). */
function publicSpecifiers(manifest) {
  return Object.keys(manifest.exports ?? {})
    .filter((subpath) => subpath !== './package.json')
    .map((subpath) => (subpath === '.' ? manifest.name : `${manifest.name}${subpath.slice(1)}`));
}

/**
 * Loads each public entry point the way consumers do, through `require` (CommonJS services such as the canton
 * workers) and `import` (ESM services such as ta-service), in a Node with require(esm) turned off. This package and
 * everything it loads at run time (its peer @fairmint/canton-node-sdk included) must be CommonJS-loadable: an ESM-only
 * dependency loads only through Node's require(esm), and with that off every cold start fails with ERR_REQUIRE_ESM
 * (canton-node-sdk 0.0.301, whose @fairmint/canton-protocol 0.1.0 was ESM only, took the ta-service DevNet API down that
 * way on Vercel, 30 November 2026). The child first proves the switch took effect: requiring an ES module must throw
 * ERR_REQUIRE_ESM. Returns the failures.
 */
function loadFailuresWithRequireEsmOff(specifiers, cwd = process.cwd()) {
  const flag = requireEsmOffFlag();
  if (flag === undefined) return [`Node ${process.version} has no switch to turn require(esm) off`];
  const scratch = mkdtempSync(path.join(realpathSync(os.tmpdir()), 'require-esm-canary-'));
  try {
    const canary = path.join(scratch, 'canary.mjs');
    writeFileSync(canary, 'export {};\n');
    const script = `
      (async () => {
        const failures = [];
        try {
          require(${JSON.stringify(canary)});
          failures.push('require() loaded an ES module: require(esm) is not off');
        } catch (error) {
          if (error.code !== 'ERR_REQUIRE_ESM') failures.push('require() of an ES module failed with ' + error.code);
        }
        for (const specifier of ${JSON.stringify(specifiers)}) {
          for (const [how, load] of [['require', () => require(specifier)], ['import', () => import(specifier)]]) {
            try {
              const api = await load();
              if (Object.keys(api).length === 0) failures.push(how + "('" + specifier + "') exports nothing");
            } catch (error) {
              failures.push(how + "('" + specifier + "') failed: " + (error.code || '') + ' ' + String(error.message).split('\\n')[0]);
            }
          }
        }
        process.stdout.write('\\n' + JSON.stringify(failures));
      })();
    `;
    // Template registration logs go to stdout first; the failures are the last line.
    const loaded = spawnSync(process.execPath, [flag, '-e', script], { cwd, encoding: 'utf8' });
    throwIfFailed(`node ${flag} -e require/import(exports)`, loaded);
    return JSON.parse(loaded.stdout.trim().split('\n').pop()).map(
      (failure) => `with require(esm) off (${flag}): ${failure}`
    );
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function main() {
  const maxUnpackedBytes = Number(process.env.MAX_PACKAGE_UNPACKED_BYTES || DEFAULT_MAX_UNPACKED_BYTES);
  if (!Number.isInteger(maxUnpackedBytes) || maxUnpackedBytes <= 0) {
    throw new Error('MAX_PACKAGE_UNPACKED_BYTES must be a positive integer in bytes');
  }

  if (!existsSync(path.join(process.cwd(), 'dist', 'index.js'))) {
    const build = spawnSync('npm', ['run', 'build'], { encoding: 'utf8' });
    throwIfFailed('npm run build', build);
  }

  const pack = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    encoding: 'utf8',
  });
  throwIfFailed('npm pack --dry-run', pack);

  const [result] = JSON.parse(pack.stdout);
  const errors = validatePackageArtifacts(result, { maxUnpackedBytes });
  const manifest = JSON.parse(readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'));
  const specifiers = publicSpecifiers(manifest);
  errors.push(...loadFailuresWithRequireEsmOff(specifiers));

  if (errors.length > 0) {
    const name = result?.name ?? 'package';
    const version = result?.version ?? 'unknown';
    console.error(`\n${name}@${version} package artifact check failed:\n`);
    for (const error of errors) {
      console.error(`  ✗ ${error}`);
    }
    process.exit(1);
  }

  console.log(
    `✓ ${result.name}@${result.version} package artifact is ${formatBytes(result.unpackedSize)} unpacked across ${result.files.length} files`
  );
  console.log(
    `✓ ${specifiers.join(', ')} load through require and import with require(esm) off (${requireEsmOffFlag()})`
  );
}

module.exports = {
  ALLOWED_NPM_METADATA_FILES,
  DEFAULT_MAX_UNPACKED_BYTES,
  REQUIRED_RUNTIME_ENTRIES,
  REQUIRE_ESM_OFF_FLAGS,
  disallowedPackagePathReason,
  formatBytes,
  isAllowedPackagePath,
  loadFailuresWithRequireEsmOff,
  publicSpecifiers,
  requireEsmOffFlag,
  validatePackageArtifacts,
};

if (require.main === module) {
  main();
}
