import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const sourceRoot = path.resolve(__dirname, '../../../src');
const bookRoot = path.join(sourceRoot, 'validation', 'book');

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.ES2020, true);
}

/** The modules a file loads at run time: type-only imports and exports are erased. */
function runtimeImports(file: string): string[] {
  return parse(file).statements.flatMap((statement) => {
    if (ts.isImportDeclaration(statement)) {
      const clause = statement.importClause;
      const bindings = clause?.namedBindings;
      const onlyTypes =
        clause !== undefined &&
        (clause.isTypeOnly ||
          (clause.name === undefined &&
            bindings !== undefined &&
            ts.isNamedImports(bindings) &&
            bindings.elements.every(({ isTypeOnly }) => isTypeOnly)));
      return onlyTypes ? [] : [(statement.moduleSpecifier as ts.StringLiteral).text];
    }
    if (ts.isExportDeclaration(statement) && statement.moduleSpecifier !== undefined && !statement.isTypeOnly) {
      return [(statement.moduleSpecifier as ts.StringLiteral).text];
    }
    return [];
  });
}

function resolveSource(from: string, specifier: string): string {
  const target = path.resolve(path.dirname(from), specifier);
  const found = [`${target}.ts`, path.join(target, 'index.ts')].find((candidate) => fs.existsSync(candidate));
  if (found === undefined) throw new Error(`Cannot resolve ${specifier} from ${from}`);
  return found;
}

describe('the book validator', () => {
  it('loads no ledger client and no contract bindings', () => {
    const visited = new Set<string>();
    const packages = new Set<string>();
    const pending = [path.join(bookRoot, 'index.ts')];
    for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
      if (visited.has(file)) continue;
      visited.add(file);
      for (const specifier of runtimeImports(file)) {
        if (specifier.startsWith('.')) pending.push(resolveSource(file, specifier));
        else packages.add(specifier);
      }
    }
    expect(visited.size).toBeGreaterThan(15);
    expect([...packages].filter((name) => /^@(?:fairmint|daml)\//.test(name))).toEqual([]);
  });

  it('reads no clock, no environment and no randomness', () => {
    const files = fs
      .readdirSync(bookRoot, { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.ts'))
      .map((name) => path.join(bookRoot, name));
    const impure: string[] = [];
    const visit = (node: ts.Node): void => {
      if (ts.isIdentifier(node) && ['Date', 'performance', 'process', 'fetch'].includes(node.text)) {
        impure.push(`${path.basename(node.getSourceFile().fileName)}: ${node.text}`);
      }
      if (ts.isPropertyAccessExpression(node) && node.getText() === 'Math.random') impure.push('Math.random');
      ts.forEachChild(node, visit);
    };
    for (const file of files) visit(parse(file));
    expect(files.length).toBeGreaterThan(15);
    expect(impure).toEqual([]);
  });
});
