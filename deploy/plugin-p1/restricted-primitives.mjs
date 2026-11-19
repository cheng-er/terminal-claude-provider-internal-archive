import {ts} from './scan.mjs';
import {valueReference} from './boundary-references.mjs';

const forbidden=new Set(['eval','Function','AsyncFunction','process.getBuiltinModule','process.binding','process.dlopen',
  'Reflect.get','Reflect.apply','Reflect.construct','node:module.register','node:module.Module.register',
  'node:module._load','node:module.Module._load','node:module.prototype.require','node:module.Module.prototype.require']);
const globalObjects=new Set(['global','globalThis','self']);
const packages=/^(?:node:)?(?:vm|inspector(?:\/promises)?|worker_threads)$/;
function functionObject(node,ref){
  while(node&&ts.isParenthesizedExpression(node))node=node.expression;
  if(!node)return false;
  if(ts.isFunctionLike(node))return true;
  if(ts.isCallExpression(node)&&ref.origins(node.expression).has('Object.getPrototypeOf'))return functionObject(node.arguments[0],ref);
  const d=ts.isIdentifier(node)&&ref.model.declaration(node);
  return !!d && (ts.isFunctionDeclaration(d)||ts.isFunctionExpression(d.initializer??node)||ts.isArrowFunction(d.initializer??node));
}
export function restricted(node,ref){
  const spec=(ts.isImportDeclaration(node)||ts.isExportDeclaration(node))?node.moduleSpecifier:
    ts.isCallExpression(node)?(ref.requireArg(node)?.arg??(node.expression.kind===ts.SyntaxKind.ImportKeyword?node.arguments[0]:null)):null;
  if(spec && ts.isStringLiteralLike(spec) && (packages.test(spec.text)||/^(?:data|blob):|\?/.test(spec.text)))return true;
  if(ts.isPropertyAccessExpression(node)||ts.isElementAccessExpression(node)){
    const key=ref.key(node);
    if(key==='constructor'&&functionObject(node.expression,ref))return true;
    if([...ref.origins(node.expression)].some(x=>globalObjects.has(x)) &&
      (ts.isElementAccessExpression(node)||['console','eval','require','process','Function','AsyncFunction'].includes(key)))return true;
  }else if(!ts.isIdentifier(node)||!valueReference(node))return false;
  return [...ref.origins(node)].some(id=>forbidden.has(id.replace(/^node:process\./,'process.'))||/^(?:node:)?(?:vm|inspector(?:\/promises)?|worker_threads)(?:\.|$)/.test(id));
}
