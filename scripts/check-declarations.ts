import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const projectRoot = process.cwd();
const configPath = path.join(projectRoot, 'tsconfig.json');
const declarationEntryPoint = path.join(projectRoot, 'dist', 'index.d.ts');
const strictConsumerEntryPoint = path.join(projectRoot, 'test', 'declarations', 'publicApi.types.ts');
const replicationDeclarationEntryPoint = path.join(projectRoot, 'dist', 'replication.d.ts');
const replicationConsumerEntryPoint = path.join(projectRoot, 'test', 'declarations', 'replication.types.ts');
const declarationRoot = `${path.dirname(declarationEntryPoint)}${path.sep}`;
const generatedDamlPackage = '@fairmint/open-captable-protocol-daml-js';
// Shipped code must not import `build/` or `dist/` subpaths: they break when a package narrows its `exports` map.
const fairmintDeepImport = /@fairmint\/[a-z0-9._-]+\/(?:build|dist)(?=[/'"`])/;
const diagnosticHost: ts.FormatDiagnosticsHost = {
  getCanonicalFileName: (fileName) => fileName,
  getCurrentDirectory: () => projectRoot,
  getNewLine: () => ts.sys.newLine,
};

if (!fs.existsSync(declarationEntryPoint)) {
  throw new Error(`Declaration entry point not found: ${declarationEntryPoint}. Run npm run build first.`);
}
if (!fs.existsSync(replicationDeclarationEntryPoint)) {
  throw new Error(
    `Replication declaration entry point not found: ${replicationDeclarationEntryPoint}. Run npm run build first.`
  );
}

function listShippedCodeFiles(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return listShippedCodeFiles(entryPath);
    return /\.(?:c|m)?js$|\.d\.(?:c|m)?ts$/.test(entry.name) ? [entryPath] : [];
  });
}

const deepImportLeaks = listShippedCodeFiles(declarationRoot).flatMap((file) =>
  fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .flatMap((line, index) =>
      fairmintDeepImport.test(line) ? [`- ${path.relative(projectRoot, file)}:${index + 1}: ${line.trim()}`] : []
    )
);

if (deepImportLeaks.length > 0) {
  throw new Error(
    `Shipped files import a Fairmint package's build/ or dist/ internals; use its public entry points:\n${deepImportLeaks.join('\n')}`
  );
}

const configFile = ts.readConfigFile(configPath, (fileName) => ts.sys.readFile(fileName));
if (configFile.error) {
  throw new Error(ts.formatDiagnostic(configFile.error, diagnosticHost));
}

const parsedConfig = ts.parseJsonConfigFileContent(configFile.config, ts.sys, projectRoot, {
  noEmit: true,
  skipLibCheck: false,
});
if (parsedConfig.errors.length > 0) {
  throw new Error(ts.formatDiagnosticsWithColorAndContext(parsedConfig.errors, diagnosticHost));
}

// The root declaration graph must not reference generated DAML packages.
const rootProgram = ts.createProgram({
  rootNames: [declarationEntryPoint, strictConsumerEntryPoint],
  options: { ...parsedConfig.options, rootDir: projectRoot },
});

const rootDiagnostics = ts.getPreEmitDiagnostics(rootProgram);
if (rootDiagnostics.length > 0) {
  throw new Error(
    `Strict consumer declaration validation failed:\n${ts.formatDiagnosticsWithColorAndContext(rootDiagnostics, diagnosticHost)}`
  );
}

const generatedDamlLeaks = rootProgram
  .getSourceFiles()
  .filter((sourceFile) => sourceFile.fileName.startsWith(declarationRoot))
  .filter((sourceFile) => sourceFile.text.includes(generatedDamlPackage))
  .map((sourceFile) => path.relative(projectRoot, sourceFile.fileName));

if (generatedDamlLeaks.length > 0) {
  throw new Error(
    `Public declaration graph references ${generatedDamlPackage}:\n${generatedDamlLeaks.map((file) => `- ${file}`).join('\n')}`
  );
}

// `dist/replication.d.ts` is an opt-in subpath for DAML-aware consumers, so it may reference daml-js declarations through
// batchTypes.d.ts. It must still compile, and every expected symbol must be importable. skipLibCheck hides unrelated
// errors in daml-js's own Splice/* declarations.
const replicationProgram = ts.createProgram({
  rootNames: [replicationDeclarationEntryPoint, replicationConsumerEntryPoint],
  options: { ...parsedConfig.options, rootDir: projectRoot, skipLibCheck: true },
});

const replicationDiagnostics = ts.getPreEmitDiagnostics(replicationProgram);
if (replicationDiagnostics.length > 0) {
  throw new Error(
    `Replication subpath declaration validation failed:\n${ts.formatDiagnosticsWithColorAndContext(replicationDiagnostics, diagnosticHost)}`
  );
}
