import {isBuiltin} from 'node:module';
import {ts,visit} from './scan.mjs';
import {symbols} from './source-model.mjs';

const cache = new WeakMap();
const normalize = spec => isBuiltin(spec) ? 'node:' + spec.replace(/^node:/,'') : spec;
const requireFunction = '#require';

export function importsOf(source) {
  if (cache.has(source)) return cache.get(source);
  const model = symbols(new Map([[source.fileName,{source}]]));
  const bindings = new Map();
  const actions = [];
  let changed = false;
  function put(node, origins) {
    const binding = model.symbol(node);
    if (!binding || !origins.size) return;
    if (!bindings.has(binding)) bindings.set(binding,new Set());
    const known = bindings.get(binding);
    for (const origin of origins) if (!known.has(origin)) {
      known.add(origin);
      changed = true;
    }
  }
  function fields(origins,key) {
    return new Set([...origins].filter(value => !value.endsWith('.' + key) && value.split('.').length < 8)
      .map(value => value + '.' + key));
  }
  function origin(node) {
    if (!node) return new Set();
    if (ts.isIdentifier(node)) {
      if (!model.declaration(node)) {
        if (node.text === 'require') return new Set([requireFunction]);
        if (node.text === 'module') return new Set(['node:module']);
      }
      return bindings.get(model.symbol(node)) ?? new Set();
    }
    if (ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node) || ts.isAsExpression(node)) return origin(node.expression);
    if (ts.isPropertyAccessExpression(node)) return fields(origin(node.expression),node.name.text);
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) return fields(origin(node.expression),node.argumentExpression.text);
    if (ts.isCallExpression(node)) {
      const callee = origin(node.expression);
      if (callee.has('node:module.createRequire')) return new Set([requireFunction]);
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword || callee.has(requireFunction) || callee.has('node:module.require')) {
        const spec = node.arguments[0];
        if (spec && ts.isStringLiteralLike(spec)) return new Set([normalize(spec.text)]);
      }
    }
    return new Set();
  }
  function bind(name, origins) {
    if (ts.isIdentifier(name)) return put(name,origins);
    if (ts.isObjectBindingPattern(name)) for (const element of name.elements) {
      const key=(element.propertyName ?? element.name).text;
      if (key) bind(element.name,fields(origins,key));
    }
  }
  visit(source,node => {
    if (ts.isImportDeclaration(node) && node.importClause) {
      const origins=new Set([normalize(node.moduleSpecifier.text)]);
      const clause=node.importClause;
      if (clause.name) bind(clause.name,origins);
      const list=clause.namedBindings;
      if (list && ts.isNamespaceImport(list)) bind(list.name,origins);
      if (list && ts.isNamedImports(list)) for (const element of list.elements)
        bind(element.name,fields(origins,(element.propertyName ?? element.name).text));
    }
    if ((ts.isVariableDeclaration(node) || ts.isBindingElement(node) || ts.isParameter(node)) && node.initializer)
      actions.push(() => bind(node.name,origin(node.initializer)));
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left))
      actions.push(() => bind(node.left,origin(node.right)));
  });
  do {
    changed=false;
    for (const action of actions) action();
  } while (changed);
  const api={origin,requires:node=>{
    const origins=origin(node);
    return origins.has(requireFunction) || origins.has('node:module.require');
  }};
  cache.set(source,api);
  return api;
}
