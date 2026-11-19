import path from 'node:path';
import {ts, dependencies} from './scan.mjs';

const suffixes = ['', '.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.jsx',
  '/index.ts', '/index.tsx', '/index.js', '/index.mjs', '/index.cjs'];

export function resolveLocal(files, importer, spec) {
  if (!spec?.startsWith('.')) return;
  const name = path.posix.join(path.posix.dirname(importer), spec.replaceAll('\\', '/'));
  return [...suffixes.map(ext => name + ext),
    name.replace(/\.js$/, '.ts'), name.replace(/\.js$/, '.tsx'),
    name.replace(/\.mjs$/, '.mts'), name.replace(/\.cjs$/, '.cts')].find(file => files.has(file));
}

export function reachable(sources, roots) {
  const result = new Set();
  const queue = [...roots];
  for (const file of queue) {
    if (result.has(file) || !sources.has(file)) continue;
    result.add(file);
    for (const {spec} of dependencies(sources.get(file).source)) {
      const target = resolveLocal(sources, file, spec);
      if (target && !result.has(target)) queue.push(target);
    }
  }
  return result;
}

export function symbols(sources) {
  const options = {
    target: ts.ScriptTarget.Latest, module: ts.ModuleKind.ESNext, allowJs: true,
    checkJs: true, noLib: true, noEmit: true, types: [], jsx: ts.JsxEmit.Preserve,
    moduleDetection: ts.ModuleDetectionKind.Force
  };
  const host = {
    getSourceFile: file => sources.get(file)?.source,
    fileExists: file => sources.has(file),
    readFile: file => sources.get(file)?.source.text,
    getCanonicalFileName: file => file,
    getCurrentDirectory: () => '',
    getDefaultLibFileName: () => '',
    getDirectories: () => [],
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    writeFile: () => { throw Error('analysis is read-only'); },
    resolveModuleNames: (names, file) => names.map(spec => {
      const resolvedFileName = resolveLocal(sources, file, spec);
      return resolvedFileName ? {resolvedFileName} : undefined;
    })
  };
  const program = ts.createProgram([...sources.keys()], options, host);
  const checker = program.getTypeChecker();
  function symbol(node) {
    if (!node) return;
    let value = node.parent && ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
      ? checker.getShorthandAssignmentValueSymbol(node.parent) : checker.getSymbolAtLocation(node);
    if (value?.flags & ts.SymbolFlags.Alias) {
      const target = checker.getAliasedSymbol(value);
      if (target.declarations?.length) value = target;
    }
    return value;
  }
  function declaration(node) {
    const value = symbol(node);
    return value?.valueDeclaration ?? value?.declarations?.[0];
  }
  return {symbol, declaration, checker};
}

export {protectedTypes} from './protected-types.mjs';
