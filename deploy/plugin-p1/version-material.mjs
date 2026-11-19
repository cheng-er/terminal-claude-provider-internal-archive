import fs from 'node:fs';
import path from 'node:path';
import {ts, visit, plugin} from './scan.mjs';
import {symbols} from './source-model.mjs';

const qualification = plugin + 'runtime/host-version-gate.mjs';
const sdkPackages = new Set(['@getpaseo/client', '@getpaseo/plugin', '@getpaseo/protocol']);
const sdkFields = new Set(['version', 'VERSION', 'SDK_VERSION', 'CLIENT_VERSION', 'clientVersion', 'sdkVersion']);
const infoCalls = new Set(['getLastServerInfoMessage', 'handshake', 'getServerInfo', 'getStatus', 'status']);
const INFO = 1, MANIFEST = 2, REQUIREMENTS = 4, SDK = 8, HOST_VERSION = 16, SDK_VERSION = 32, HOST_RANGE = 64;
const material = HOST_VERSION | SDK_VERSION | HOST_RANGE;

function property(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
}

function project(origin, key) {
  if (origin & INFO) {
    if (key === 'version') return HOST_VERSION;
    if (['serverInfo','server','daemon','status','handshake'].includes(key)) return INFO;
  }
  if (origin & MANIFEST && key === 'requirements') return REQUIREMENTS;
  if (origin & REQUIREMENTS && key === 'paseo') return HOST_RANGE;
  if (origin & SDK && sdkFields.has(key)) return SDK_VERSION;
  return 0;
}

function multiplePatchVersions(value) {
  if (typeof value !== 'string') return false;
  const parsed = ts.VersionRange.tryParse(value);
  if (!parsed) return false;
  const stable = new Set();
  for (const match of value.matchAll(/\b(\d+)\.(\d+)\.(\d+)\b/g)) {
    const [major, minor, patch] = match.slice(1).map(Number);
    for (const offset of [-2,-1,0,1,2]) {
      const candidate = patch + offset;
      if (!Number.isSafeInteger(candidate) || candidate < 0) continue;
      const ver = new ts.Version(major, minor, candidate);
      if (parsed.test(ver)) stable.add(ver.toString());
    }
  }
  return stable.size >= 2;
}

export function s2({root,sources,cover,issue}) {
  const manifests = new Set([plugin + 'paseo-plugin.json', plugin + 'provider/paseo-plugin.json']);
  for (const file of manifests) {
    const target = path.join(root,file);
    if (!fs.existsSync(target)) continue;
    cover(file);
    if (!multiplePatchVersions(JSON.parse(fs.readFileSync(target)).requirements?.paseo)) issue(file,0,'HOST_RANGE_REQUIRED');
  }
  const stage = new Map([...sources].filter(([file]) => file.startsWith(plugin)));
  const model = symbols(stage);
  const values = new Map();
  const returns = new Map();
  const actions = [];
  let changed = false;
  function imported(file,spec) {
    if (typeof spec !== 'string') return 0;
    if (sdkPackages.has(spec)) return SDK;
    return spec.startsWith('.') && manifests.has(path.posix.join(path.posix.dirname(file),spec)) ? MANIFEST : 0;
  }
  function functionOf(node,seen=new Set()) {
    if (!node || seen.has(node)) return;
    seen.add(node);
    if (ts.isFunctionLike(node)) return node;
    const declaration=model.declaration(node);
    return declaration && (ts.isFunctionLike(declaration) ? declaration : functionOf(declaration.initializer,seen));
  }
  function accumulate(map, key, bits) {
    if (!key || !bits) return;
    const prior = map.get(key) ?? 0;
    if ((prior | bits) !== prior) {
      map.set(key, prior | bits);
      changed = true;
    }
  }
  function value(node) {
    if (!node) return 0;
    if (ts.isIdentifier(node)) return values.get(model.symbol(node)) ?? 0;
    if (ts.isAwaitExpression(node) || ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) ||
        ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) return value(node.expression);
    if (ts.isCallExpression(node)) {
      if (infoCalls.has(property(node.expression))) return INFO;
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          ts.isIdentifier(node.expression) && node.expression.text === 'require' && !model.declaration(node.expression))
        return imported(node.getSourceFile().fileName,node.arguments[0]?.text);
      return returns.get(functionOf(node.expression)) ?? 0;
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) return project(value(node.expression), property(node));
    if (ts.isConditionalExpression(node)) return value(node.whenTrue) | value(node.whenFalse);
    if (ts.isBinaryExpression(node) && [ts.SyntaxKind.BarBarToken,ts.SyntaxKind.QuestionQuestionToken].includes(node.operatorToken.kind))
      return value(node.left) | value(node.right);
    return 0;
  }
  function bind(pattern, bits, witness) {
    if (!bits || !pattern) return;
    if (ts.isIdentifier(pattern)) {
      accumulate(values, model.symbol(pattern), bits);
      return;
    }
    if (!ts.isObjectBindingPattern(pattern) && !ts.isObjectLiteralExpression(pattern)) return;
    for (const item of pattern.elements ?? pattern.properties) {
      const key = (item.propertyName ?? item.name)?.text;
      const projected = project(bits, key);
      if (projected & material) witness(item,'VERSION_MATERIAL_OUTSIDE_GATE');
      bind(item.initializer && ts.isPropertyAssignment(item) ? item.initializer : item.name, projected, witness);
    }
  }
  for (const [file,{source}] of stage) {
    cover(file);
    const witness = (node,reason) => {
      const owner = node.getSourceFile();
      if (owner.fileName !== qualification) issue(owner.fileName,node.getStart(owner),reason);
    };
    visit(source,node => {
      if (ts.isImportDeclaration(node) && node.importClause) {
        const spec = node.moduleSpecifier.text;
        const sdk = sdkPackages.has(spec);
        const config = spec.startsWith('.') && manifests.has(path.posix.join(path.posix.dirname(file),spec));
        const clause = node.importClause;
        if (clause.name) bind(clause.name, config ? MANIFEST : sdk ? SDK : 0, witness);
        const named = clause.namedBindings;
        if (named && ts.isNamespaceImport(named)) bind(named.name, sdk ? SDK : config ? MANIFEST : 0, witness);
        if (named && ts.isNamedImports(named)) for (const item of named.elements) {
          const field = (item.propertyName ?? item.name).text;
          if (sdk && sdkFields.has(field)) {
            bind(item.name, SDK_VERSION, witness);
            witness(item,'VERSION_MATERIAL_OUTSIDE_GATE');
          } else if (config) bind(item.name, project(MANIFEST,field), witness);
        }
      }
      if (ts.isVariableDeclaration(node) && node.initializer)
        actions.push(() => bind(node.name, value(node.initializer), witness));
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken)
        actions.push(() => bind(node.left,value(node.right),witness));
      if (ts.isCallExpression(node)) {
        const fn = functionOf(node.expression);
        if (fn && ts.isFunctionLike(fn)) actions.push(() => node.arguments.forEach((arg,i) =>
          bind(fn.parameters[i]?.name,value(arg),witness)));
      }
      if (ts.isReturnStatement(node)) {
        let fn = node.parent;
        while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
        if (fn) actions.push(() => accumulate(returns,fn,value(node.expression)));
      }
      if (ts.isArrowFunction(node) && !ts.isBlock(node.body))
        actions.push(() => accumulate(returns,node,value(node.body)));
      if (ts.isExportDeclaration(node) && node.moduleSpecifier && imported(file,node.moduleSpecifier.text) === SDK) {
        if (!node.exportClause || ts.isNamespaceExport(node.exportClause)) witness(node,'VERSION_MATERIAL_OUTSIDE_GATE');
        else for(const item of node.exportClause.elements) {
          if(sdkFields.has((item.propertyName??item.name).text)) witness(item,'VERSION_MATERIAL_OUTSIDE_GATE');
        }
      }
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
        actions.push(() => { if (value(node) & material) witness(node,'VERSION_MATERIAL_OUTSIDE_GATE'); });
      if (ts.isBinaryExpression(node) && [ts.SyntaxKind.EqualsEqualsEqualsToken,ts.SyntaxKind.EqualsEqualsToken,
        ts.SyntaxKind.ExclamationEqualsEqualsToken,ts.SyntaxKind.ExclamationEqualsToken].includes(node.operatorToken.kind))
        actions.push(() => {
          if ((value(node.left) | value(node.right)) & HOST_VERSION) witness(node,'EXACT_HOST_SDK_COUPLING');
        });
    });
  }
  do {
    changed = false;
    for (const action of actions) action();
  } while (changed);
}
