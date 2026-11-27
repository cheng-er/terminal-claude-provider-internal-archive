import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {ts} from '../../deploy/plugin-p1/scan.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const installPath = /(?:program files|program%20files)(?:[\\/]|%2f|%5c)+paseo(?=$|[\\/"'\s?#,;)\]}]|%2f|%5c)/i;
const prodRegistryPath = /['"]deploy(?:['"]\s*,\s*['"]|[/\\]+)reviewed-paseo(?:[/\\]|['"])/;
const readCall = /^(?:readFile(?:Sync)?|open(?:Sync)?|opendir(?:Sync)?|readdir(?:Sync)?|readlink(?:Sync)?|realpath(?:Sync)?|access(?:Sync)?|stat(?:Sync)?|lstat(?:Sync)?|existsSync|createReadStream|copyFile(?:Sync)?|cp(?:Sync)?|spawn(?:Sync)?|exec(?:Sync)?|execFile(?:Sync)?|fork)$/;
const registryLoader = /^(?:resolveReviewedHost|loadReviewedRegistry|listReviewedVersions|getReviewedVersion)$/;
const testCallNames = new Set(['test', 'it', 'describe', 'test.only', 'test.skip', 'it.only', 'it.skip']);

const officialInstallAllowlist = [
  {
    file: 'tests/m6/plugin-p1-cl-cli.test.mjs',
    test: 'exports PLUGIN_ID, DEFAULT_PASEO_INSTALL_ROOT, and TIMEOUTS constants',
    match: /^C:\\Program Files\\Paseo$/,
    reason: 'Asserts the exported DEFAULT_PASEO_INSTALL_ROOT string constant; no official install I/O.',
  },
  {
    file: 'deploy/switch-check-preview.test.mjs',
    test: 'helper:preview',
    usedBy: 'check-preview remove/keep tests',
    match: /^C:\\Program Files\\Paseo$/,
    reason: 'Static preview.json fixture field targets.runtime.paseoInstallRoot for check-preview schema validation; no official install I/O.',
  },
  {
    file: 'deploy/rework1.test.mjs',
    test: 'I-3 command paths normalize dot segments, slash, case and trailing separators',
    match: /^(?:C:\/Program Files\/Paseo|c:\/PROGRAM FILES\/paseo\/bin\/\.\.\/Paseo\.exe)$/,
    reason: 'Pure in-memory path normalization inputs passed to classifyProcesses; no official install I/O.',
  },
  {
    file: 'tests/m6/plugin-p1-reviewed-host-isolation.test.mjs',
    test: 'negative (a): rejects path.join with official install root string argument',
    match: /Program Files\/Paseo/,
    reason: 'Rejected input fixture verifying path.join official install detection.',
  },
  {
    file: 'tests/m6/plugin-p1-reviewed-host-isolation.test.mjs',
    test: 'negative (b): rejects official install root stored in constant or variable',
    match: /Program Files\/Paseo/,
    reason: 'Rejected input fixture verifying constant/variable official install detection.',
  },
  {
    file: 'tests/m6/plugin-p1-reviewed-host-isolation.test.mjs',
    test: 'negative (c): rejects promisify(execFile) targeting official install',
    match: /Program Files\/Paseo/,
    reason: 'Rejected input fixture verifying promisify(execFile) official install detection.',
  },
  {
    file: 'tests/m6/plugin-p1-reviewed-host-isolation.test.mjs',
    test: 'negative (d): rejects dynamic import and require with official install path',
    match: /Program Files\/Paseo/,
    reason: 'Rejected input fixture verifying dynamic import/require official install detection.',
  },
  {
    file: 'tests/m6/plugin-p1-reviewed-host-isolation.test.mjs',
    test: 'negative (e): rejects direct literal read of official install',
    match: /Program Files\/Paseo/,
    reason: 'Rejected input fixture verifying direct literal official install I/O detection.',
  },
  {
    file: 'tests/m6/plugin-p1-reviewed-host-isolation.test.mjs',
    test: 'negative (template): rejects template literal referencing official install',
    match: /Program Files\/Paseo/,
    reason: 'Rejected input fixture verifying template literal official install detection.',
  },
  {
    file: 'tests/m6/plugin-p1-reviewed-host-isolation.test.mjs',
    test: 'negative (allowlist): rejects unallowlisted test case even in an allowlisted file',
    match: /Program Files\/Paseo/,
    reason: 'Rejected input fixture verifying allowlist is scoped strictly to declared file + test name.',
  },
  {
    file: 'tests/m6/plugin-p1-reviewed-host-isolation.test.mjs',
    test: 'negative (allowlist-io): allowlist never exempts I/O or dynamic import/require',
    match: /Program Files[\\/]+Paseo/,
    reason: 'Rejected input fixture verifying allowlist does not permit I/O or import/require calls.',
  },
];

function normalizeRel(rel) {
  return rel.replaceAll('\\', '/');
}

function isAllowlistedLiteral(normRel, testName, text, usedAllowlist) {
  for (let i = 0; i < officialInstallAllowlist.length; i++) {
    const entry = officialInstallAllowlist[i];
    if (entry.file === normRel && entry.test === testName && entry.match.test(text)) {
      usedAllowlist?.add(i);
      return true;
    }
  }
  return false;
}

function unwrapParens(node) {
  let cur = node;
  while (cur && ts.isParenthesizedExpression(cur)) cur = cur.expression;
  return cur;
}

function calleeTail(expr, source) {
  const clean = unwrapParens(expr);
  if (!clean) return null;
  let text = clean.getText(source);
  if (text.endsWith('.native')) text = text.slice(0, -'.native'.length);
  return text.split('.').at(-1) ?? null;
}

function resolvePromisifiedTarget(expr, source) {
  const clean = unwrapParens(expr);
  if (!clean || !ts.isCallExpression(clean)) return null;
  if (calleeTail(clean.expression, source) !== 'promisify') return null;
  if (!clean.arguments[0]) return null;
  return calleeTail(clean.arguments[0], source);
}

function resolveReadCalleeName(expr, scope, source) {
  const clean = unwrapParens(expr);
  if (!clean) return null;
  const fromPromisify = resolvePromisifiedTarget(clean, source);
  if (fromPromisify) return fromPromisify;
  if (ts.isIdentifier(clean) && scope.promisified.has(clean.text)) {
    return scope.promisified.get(clean.text);
  }
  return calleeTail(clean, source);
}

function isCreateRequireCall(node, source) {
  const clean = unwrapParens(node);
  return Boolean(clean && ts.isCallExpression(clean) && calleeTail(clean.expression, source) === 'createRequire');
}

function isRequireCall(node, scope, source) {
  const expr = unwrapParens(node.expression);
  if (!expr) return false;
  if (isCreateRequireCall(expr, source)) return true;
  if (ts.isIdentifier(expr) && (expr.text === 'require' || scope.requireFns.has(expr.text))) return true;
  if (ts.isPropertyAccessExpression(expr)) {
    if (expr.name.text === 'require') return true;
    if (expr.name.text === 'resolve') {
      const target = unwrapParens(expr.expression);
      if (ts.isIdentifier(target) && (target.text === 'require' || scope.requireFns.has(target.text))) return true;
    }
  }
  if (calleeTail(expr, source) === 'createRequire') return true;
  return false;
}

function evalStaticString(node, bindings, source) {
  const clean = unwrapParens(node);
  if (!clean) return null;
  if (ts.isStringLiteralLike(clean)) return clean.text;
  if (ts.isTemplateExpression(clean)) {
    let out = clean.head.text;
    for (const span of clean.templateSpans) {
      const inner = evalStaticString(span.expression, bindings, source);
      out += (inner ?? '<dynamic>') + span.literal.text;
    }
    return out;
  }
  if (ts.isIdentifier(clean)) return bindings.get(clean.text) ?? null;
  if (ts.isBinaryExpression(clean) && clean.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = evalStaticString(clean.left, bindings, source);
    const right = evalStaticString(clean.right, bindings, source);
    if (left === null && right === null) return null;
    return (left ?? '<dynamic>') + (right ?? '<dynamic>');
  }
  if (ts.isPropertyAccessExpression(clean) && (clean.name.text === 'href' || clean.name.text === 'pathname')) {
    return evalStaticString(clean.expression, bindings, source);
  }
  if (ts.isCallExpression(clean)) {
    const name = calleeTail(clean.expression, source);
    if (name === 'join' || name === 'resolve') {
      const parts = clean.arguments.map(arg => evalStaticString(arg, bindings, source) ?? '<dynamic>');
      return parts.some(part => part !== '<dynamic>') ? parts.join('/') : null;
    }
    if (name === 'pathToFileURL' && clean.arguments[0]) {
      return evalStaticString(clean.arguments[0], bindings, source);
    }
  }
  if (ts.isNewExpression(clean) && clean.expression.getText(source) === 'URL' && clean.arguments?.[0]) {
    return evalStaticString(clean.arguments[0], bindings, source);
  }
  return null;
}

function hasDirectInstallLiteral(node) {
  let found = false;
  function walk(cur) {
    if (found) return;
    if (ts.isStringLiteralLike(cur) || ts.isTemplateHead(cur) || ts.isTemplateMiddle(cur) || ts.isTemplateTail(cur)) {
      if (installPath.test(cur.text)) {
        found = true;
        return;
      }
    }
    ts.forEachChild(cur, walk);
  }
  walk(node);
  return found;
}

function containsInstallPath(node, bindings, source) {
  const evaluated = evalStaticString(node, bindings, source);
  if (evaluated !== null && installPath.test(evaluated)) return true;
  let found = false;
  function walk(cur) {
    if (found) return;
    if (ts.isFunctionLike(cur)) return;
    if (ts.isStringLiteralLike(cur) || ts.isTemplateHead(cur) || ts.isTemplateMiddle(cur) || ts.isTemplateTail(cur)) {
      if (installPath.test(cur.text)) {
        found = true;
        return;
      }
    }
    if (ts.isIdentifier(cur)) {
      const bound = bindings.get(cur.text);
      if (bound && installPath.test(bound)) {
        found = true;
        return;
      }
    }
    ts.forEachChild(cur, walk);
  }
  walk(node);
  return found;
}

function scanSource(rel, code, usedAllowlist) {
  const normRel = normalizeRel(rel);
  const issues = [];
  const source = ts.createSourceFile(rel, code, ts.ScriptTarget.Latest, true);
  const flag = (node, kind) => issues.push(rel + ':' +
    (source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1) + ' ' + kind);

  const rootScope = {
    bindings: new Map(),
    requireFns: new Set(),
    promisified: new Map(),
    testName: null,
  };

  function childScope(scope, testName = scope.testName) {
    return {
      bindings: new Map(scope.bindings),
      requireFns: new Set(scope.requireFns),
      promisified: new Map(scope.promisified),
      testName,
    };
  }

  function visit(node, scope) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const name = node.name.text;
      if (isCreateRequireCall(node.initializer, source)) {
        scope.requireFns.add(name);
      } else {
        scope.requireFns.delete(name);
      }
      const promisified = resolvePromisifiedTarget(node.initializer, source);
      if (promisified) {
        scope.promisified.set(name, promisified);
      } else {
        scope.promisified.delete(name);
      }
      const val = evalStaticString(node.initializer, scope.bindings, source);
      if (val !== null) scope.bindings.set(name, val);
      else scope.bindings.delete(name);
    }

    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left)) {
      const name = node.left.text;
      const val = evalStaticString(node.right, scope.bindings, source);
      if (val !== null) scope.bindings.set(name, val);
      else scope.bindings.delete(name);
    }

    if (ts.isStringLiteralLike(node)) {
      if (/(?:^|[\\/])host-compat(?:[\\/]|$)/.test(node.text))
        flag(node, 'compatibility runner');
      if (installPath.test(node.text) && !isAllowlistedLiteral(normRel, scope.testName, node.text, usedAllowlist))
        flag(node, 'official install path');
    }

    if (ts.isTemplateExpression(node)) {
      const staticSpans = [node.head.text, ...node.templateSpans.map(span => span.literal.text)];
      const full = evalStaticString(node, scope.bindings, source) ?? '';
      if (staticSpans.some(span => /(?:^|[\\/])host-compat(?:[\\/]|$)/.test(span)) || /(?:^|[\\/])host-compat(?:[\\/]|$)/.test(full))
        flag(node, 'compatibility runner');
      const matched = installPath.test(full) ? full : staticSpans.find(span => installPath.test(span));
      if (matched && !isAllowlistedLiteral(normRel, scope.testName, matched, usedAllowlist))
        flag(node, 'official install path');
    }

    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      const evaluated = evalStaticString(node, scope.bindings, source);
      if (evaluated && installPath.test(evaluated) && !hasDirectInstallLiteral(node) && !isAllowlistedLiteral(normRel, scope.testName, evaluated, usedAllowlist)) {
        flag(node, 'official install path');
      }
    }

    if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier) && installPath.test(node.moduleSpecifier.text)) {
      flag(node, 'official install import/require');
    }

    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(source);
      const isDynImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isReq = isRequireCall(node, scope, source);
      if (isDynImport || isReq) {
        if (node.arguments.some(arg => containsInstallPath(arg, scope.bindings, source)))
          flag(node, 'official install import/require');
        if (node.arguments.some(arg => prodRegistryPath.test(arg.getText(source))))
          flag(node, 'direct production registry I/O');
      }

      const readName = resolveReadCalleeName(node.expression, scope, source);
      if (readName && readCall.test(readName)) {
        if (node.arguments.some(arg => containsInstallPath(arg, scope.bindings, source)))
          flag(node, 'official install I/O');
        if (node.arguments.some(arg => prodRegistryPath.test(arg.getText(source))))
          flag(node, 'direct production registry I/O');
      }

      const joinName = calleeTail(node.expression, source);
      if (joinName === 'join' || joinName === 'resolve') {
        const evaluated = evalStaticString(node, scope.bindings, source);
        if (evaluated && installPath.test(evaluated) && !hasDirectInstallLiteral(node) && !isAllowlistedLiteral(normRel, scope.testName, evaluated, usedAllowlist)) {
          flag(node, 'official install path');
        }
      }

      if (registryLoader.test(callee)) {
        const optionsIndex = ['listReviewedVersions', 'loadReviewedRegistry'].includes(callee) ? 0 : 1;
        if (!node.arguments[optionsIndex] || /^\{\s*\}$/.test(node.arguments[optionsIndex].getText(source)))
          flag(node, 'implicit production registry');
      }

      if (testCallNames.has(callee) && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) {
        const innerScope = childScope(scope, node.arguments[0].text);
        ts.forEachChild(node, child => visit(child, innerScope));
        return;
      }
    }

    if (ts.isFunctionDeclaration(node) && node.name && !scope.testName) {
      const innerScope = childScope(scope, 'helper:' + node.name.text);
      ts.forEachChild(node, child => visit(child, innerScope));
      return;
    }

    if (ts.isBlock(node) || ts.isFunctionLike(node) || ts.isForStatement(node) || ts.isForOfStatement(node) || ts.isForInStatement(node)) {
      const innerScope = childScope(scope);
      ts.forEachChild(node, child => visit(child, innerScope));
      return;
    }

    ts.forEachChild(node, child => visit(child, scope));
  }

  visit(source, rootScope);
  return issues;
}

test('ordinary suites use explicit reviewed fixtures and never invoke the compatibility runner', () => {
  const runner = fs.readFileSync(path.join(root, 'deploy/run-tests.mjs'), 'utf8');
  const k5 = [...runner.matchAll(/['"]([^'"\n]+\.test\.mjs)['"]/g)]
    .map(([, rel]) => path.resolve(root, 'deploy', rel));
  const files = new Set([
    ...fs.globSync('tests/m6/**/*.test.mjs', {cwd: root}).map(file => path.resolve(root, file)),
    ...k5,
    path.join(root, 'deploy/test-support.mjs')
  ]);
  const issues = [];
  const usedAllowlist = new Set();
  for (const file of files) {
    const rel = path.relative(root, file);
    issues.push(...scanSource(rel, fs.readFileSync(file, 'utf8'), usedAllowlist));
  }
  assert.deepEqual(issues, []);
  const staleAllowlist = officialInstallAllowlist
    .filter((_, index) => !usedAllowlist.has(index))
    .map(entry => `${entry.file} :: ${entry.test}`);
  assert.deepEqual(staleAllowlist, []);
});

test('negative (a): rejects path.join with official install root string argument', () => {
  const directJoin = scanSource(
    'tests/m6/neg-a.test.mjs',
    `fs.readFileSync(path.join('C:/Program Files/Paseo', 'resources', 'app.asar'));`
  );
  const splitJoin = scanSource(
    'tests/m6/neg-a-split.test.mjs',
    `const p = path.join('C:/Program Files', 'Paseo', 'resources', 'app.asar');`
  );
  assert.ok(directJoin.some(item => item.includes('official install path')), JSON.stringify(directJoin));
  assert.ok(directJoin.some(item => item.includes('official install I/O')), JSON.stringify(directJoin));
  assert.ok(splitJoin.some(item => item.includes('official install path')), JSON.stringify(splitJoin));
});

test('negative (b): rejects official install root stored in constant or variable', () => {
  const issues = scanSource(
    'tests/m6/neg-b.test.mjs',
    `const installRoot = 'C:/Program Files/Paseo';\nfs.readFileSync(path.join(installRoot, 'resources', 'app.asar'));`
  );
  assert.ok(issues.some(item => item.includes(':1 official install path')), JSON.stringify(issues));
  assert.ok(issues.some(item => item.includes(':2 official install I/O')), JSON.stringify(issues));
});

test('negative (c): rejects promisify(execFile) targeting official install', () => {
  const inlinePromisify = scanSource(
    'tests/m6/neg-c.test.mjs',
    `await promisify(execFile)('C:/Program Files/Paseo/Paseo.exe', ['--version']);`
  );
  const boundPromisify = scanSource(
    'tests/m6/neg-c-bound.test.mjs',
    `const execFileAsync = util.promisify(execFile);\nconst bin = 'C:/Program Files/Paseo/Paseo.exe';\nawait execFileAsync(bin, ['--version']);`
  );
  assert.ok(inlinePromisify.some(item => item.includes('official install I/O')), JSON.stringify(inlinePromisify));
  assert.ok(inlinePromisify.some(item => item.includes('official install path')), JSON.stringify(inlinePromisify));
  assert.ok(boundPromisify.some(item => item.includes(':3 official install I/O')), JSON.stringify(boundPromisify));
});

test('negative (d): rejects dynamic import and require with official install path', () => {
  const dynamicImport = scanSource(
    'tests/m6/neg-d-import.test.mjs',
    `await import('C:/Program Files/Paseo/resources/app.asar/index.js');`
  );
  const urlImport = scanSource(
    'tests/m6/neg-d-url-import.test.mjs',
    `const base = 'C:/Program Files/Paseo/resources/app.asar/plugins';\nawait import(pathToFileURL(path.join(base, 'compiler-build.js')));`
  );
  const concatUrlImport = scanSource(
    'tests/m6/neg-d-concat-import.test.mjs',
    `const base = 'C:/Program Files/Paseo/resources/app.asar/plugins/';\nawait import(pathToFileURL(base + 'compiler-build.js'));`
  );
  const req = scanSource(
    'tests/m6/neg-d-require.test.mjs',
    `require('C:/Program Files/Paseo/resources/app.asar/index.js');`
  );
  const createReq = scanSource(
    'tests/m6/neg-d-create-require.test.mjs',
    `const req = createRequire(import.meta.url);\nreq('C:/Program Files/Paseo/resources/app.asar/index.js');`
  );
  assert.ok(dynamicImport.some(item => item.includes('official install import/require')), JSON.stringify(dynamicImport));
  assert.ok(urlImport.some(item => item.includes(':2 official install import/require')), JSON.stringify(urlImport));
  assert.ok(concatUrlImport.some(item => item.includes(':2 official install import/require')), JSON.stringify(concatUrlImport));
  assert.ok(req.some(item => item.includes('official install import/require')), JSON.stringify(req));
  assert.ok(createReq.some(item => item.includes(':2 official install import/require')), JSON.stringify(createReq));
});

test('negative (e): rejects direct literal read of official install', () => {
  const issues = scanSource(
    'tests/m6/neg-e.test.mjs',
    `fs.readFileSync('C:/Program Files/Paseo/resources/app.asar');`
  );
  assert.ok(issues.some(item => item.includes('official install I/O')), JSON.stringify(issues));
  assert.ok(issues.some(item => item.includes('official install path')), JSON.stringify(issues));
});

test('negative (template): rejects template literal referencing official install', () => {
  const issues = scanSource(
    'tests/m6/neg-template.test.mjs',
    'const target = `C:/Program Files/Paseo/${sub}/app.asar`;'
  );
  assert.ok(issues.some(item => item.includes('official install path')), JSON.stringify(issues));
});

test('negative (allowlist): rejects unallowlisted test case even in an allowlisted file', () => {
  const issues = scanSource(
    'tests/m6/plugin-p1-cl-cli.test.mjs',
    `test('some other unallowlisted case', () => { const p = 'C:/Program Files/Paseo'; });`
  );
  assert.ok(issues.some(item => item.includes('official install path')), JSON.stringify(issues));
});

test('negative (allowlist-io): allowlist never exempts I/O or dynamic import/require', () => {
  const ioIssues = scanSource(
    'tests/m6/plugin-p1-cl-cli.test.mjs',
    `test('exports PLUGIN_ID, DEFAULT_PASEO_INSTALL_ROOT, and TIMEOUTS constants', () => {\n  fs.readFileSync('C:\\\\Program Files\\\\Paseo');\n});`
  );
  const importIssues = scanSource(
    'tests/m6/plugin-p1-cl-cli.test.mjs',
    `test('exports PLUGIN_ID, DEFAULT_PASEO_INSTALL_ROOT, and TIMEOUTS constants', async () => {\n  await import('C:\\\\Program Files\\\\Paseo');\n});`
  );
  assert.ok(ioIssues.some(item => item.includes('official install I/O')), JSON.stringify(ioIssues));
  assert.ok(importIssues.some(item => item.includes('official install import/require')), JSON.stringify(importIssues));
});
