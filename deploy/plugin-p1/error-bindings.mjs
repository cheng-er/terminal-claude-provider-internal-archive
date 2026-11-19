import {ts, visit, plugin} from './scan.mjs';
import {reachable, symbols} from './source-model.mjs';

const classifier = plugin + 'server/error-classification.ts';
const errorConstructors = new Set(['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError',
  'EvalError', 'URIError', 'AggregateError']);

function callable(expression, model, seen = new Set()) {
  if (!expression || seen.has(expression)) return;
  seen.add(expression);
  if (ts.isFunctionLike(expression)) return expression;
  const decl = model.declaration(expression);
  if (!decl) return;
  if (ts.isFunctionLike(decl)) return decl;
  return decl.initializer && callable(decl.initializer, model, seen);
}

function member(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
}

function globalError(node, model) {
  if (!node) return false;
  const key = ts.isIdentifier(node) ? node.text : member(node);
  if (!errorConstructors.has(key)) return false;
  if (ts.isIdentifier(node)) return !model.declaration(node);
  return ts.isIdentifier(node.expression) && node.expression.text === 'globalThis' && !model.declaration(node.expression);
}

function reference(node) {
  const parent = node.parent;
  if (ts.isBindingElement(parent) || ts.isImportSpecifier(parent) || ts.isTypeNode(parent)) return false;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (parent.name === node && !ts.isShorthandPropertyAssignment(parent)) return false;
  return true;
}

export function s3({sources, cover, issue}) {
  const stage = new Map([...sources].filter(([name]) => name.startsWith(plugin)));
  const roots = [...stage.keys()].filter(name => /^stage\/terminal-chat\/index\.(server|client)\.[cm]?[jt]sx?$/.test(name));
  const files = reachable(stage, roots);
  const model = symbols(stage);
  const raw = new Set();
  const catches = new Set();
  const declarations = [];
  const calls = [];
  const uses = [];
  const allowedFunction = stage.get(classifier)?.source;
  const moduleSymbol = allowedFunction && model.symbol(allowedFunction);
  const approved = moduleSymbol && model.checker.getExportsOfModule(moduleSymbol).find(item => item.name === 'classifyError');
  const validator = approved?.valueDeclaration;
  const mark = (name, target) => {
    if (!name) return;
    if (ts.isIdentifier(name)) {
      const value = model.symbol(name);
      if (value) target.add(value);
    } else {
      for (const element of name.elements ?? []) mark(element.name, target);
    }
  };
  const instance = node => node && (ts.isNewExpression(node) || ts.isCallExpression(node)) && globalError(node.expression, model);
  const rawValue = node => node && (instance(node) || ts.isIdentifier(node) && raw.has(model.symbol(node)));
  for (const file of files) {
    cover(file);
    const source = stage.get(file).source;
    const fail = (node, reason) => issue(file, node.getStart(source), reason);
    visit(source, node => {
      if (validator && node.pos >= validator.pos && node.end <= validator.end && source === allowedFunction) return;
      if (ts.isCatchClause(node) && node.variableDeclaration) {
        const name = node.variableDeclaration.name;
        mark(name, raw);
        mark(name, catches);
        if (!ts.isIdentifier(name)) fail(name, 'RAW_EXCEPTION_DESTRUCTURED');
      }
      if (ts.isParameter(node) && node.type && ts.isTypeReferenceNode(node.type) && globalError(node.type.typeName, model)) mark(node.name, raw);
      if (ts.isVariableDeclaration(node) && node.initializer) declarations.push([node.name, node.initializer]);
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isIdentifier(node.left))
        declarations.push([node.left, node.right]);
      if (ts.isCallExpression(node)) {
        const target = callable(node.expression, model);
        if (target && target !== validator) calls.push([node, target]);
        const method = member(node.expression);
        const callback = method === 'catch' ? node.arguments[0] : method === 'then' ? node.arguments[1] : undefined;
        const parameter = callable(callback, model)?.parameters[0];
        if (parameter) {
          mark(parameter.name, raw);
          if (!ts.isIdentifier(parameter.name)) fail(parameter.name, 'RAW_EXCEPTION_DESTRUCTURED');
        }
      }
      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword && globalError(node.right, model) && ts.isIdentifier(node.left))
        mark(node.left, raw);
      if (instance(node) || ts.isIdentifier(node) && reference(node)) uses.push([node, fail]);
      if (ts.isSpreadAssignment(node) && member(node.expression) === 'env' && node.expression.expression?.text === 'process' &&
          !model.declaration(node.expression.expression)) fail(node, 'UNBOUNDED_OBJECT');
    });
  }
  let size;
  do {
    size = raw.size;
    for (const [name, value] of declarations) if (rawValue(value)) mark(name, raw);
    for (const [call, target] of calls) call.arguments.forEach((argument, index) => {
      if (rawValue(argument)) mark(target.parameters[index]?.name, raw);
    });
  } while (raw.size !== size);
  for (const [node, fail] of uses) {
    if (!rawValue(node)) continue;
    const parent = node.parent;
    if (ts.isThrowStatement(parent) && parent.expression === node && catches.has(model.symbol(node))) continue;
    if (ts.isCallExpression(parent) && parent.arguments.length === 1 && parent.arguments[0] === node &&
        validator && callable(parent.expression, model) === validator) continue;
    const key = parent.expression === node ? member(parent) : undefined;
    fail(node, key === 'name' ? 'UNTRUSTED_ERROR_NAME' : 'RAW_EXCEPTION');
  }
}
