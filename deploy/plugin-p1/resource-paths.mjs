import {ts} from './scan.mjs';

export function keyOf(node) {
  if(ts.isPropertyAccessExpression(node))return node.name.text;
  if(ts.isElementAccessExpression(node)&&ts.isStringLiteralLike(node.argumentExpression))return node.argumentExpression.text;
}

export function resourcePath(node,model,imports,seen=new Set()) {
  if(!node || seen.has(node))return '*';
  seen.add(node);
  const part=value=>resourcePath(value,model,imports,new Set(seen));
  if(ts.isStringLiteralLike(node))return node.text.replaceAll('\\','/');
  if(ts.isPropertyAccessExpression(node) && node.name.text==='dirname' &&
      ts.isMetaProperty(node.expression) && node.expression.keywordToken===ts.SyntaxKind.ImportKeyword)return '.';
  if(ts.isSpreadElement(node) && ts.isArrayLiteralExpression(node.expression))return node.expression.elements.map(part).join('/');
  if(ts.isIdentifier(node))return part(model.declaration(node)?.initializer);
  if(ts.isTemplateExpression(node))return (node.head.text+node.templateSpans.map(s=>part(s.expression)+s.literal.text).join('')).replaceAll('\\','/');
  if(ts.isBinaryExpression(node) && node.operatorToken.kind===ts.SyntaxKind.PlusToken)return part(node.left)+part(node.right);
  if(ts.isParenthesizedExpression(node)||ts.isAwaitExpression(node)||ts.isAsExpression(node))return part(node.expression);
  if(ts.isPropertyAccessExpression(node) && node.name.text==='href')return part(node.expression);
  if(ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text==='URL' && !model.declaration(node.expression))
    return part(node.arguments?.[0]);
  if(ts.isCallExpression(node)){
    const names=imports.origin(node.expression);
    if([...names].some(name=>/^node:path(?:\.(?:win32|posix))?\.(?:join|resolve)$/.test(name)))
      return node.arguments.map(part).join('/').replace(/\/{2,}/g,'/');
    if([...names].some(name=>['node:url.pathToFileURL','node:url.fileURLToPath','node:path.normalize','node:fs.realpathSync'].includes(name)))
      return part(node.arguments[0]);
  }
  return '*';
}

export const privatePath=value=>/(?:^|\/)app\.asar(?:[!/]|$)|(?:^|\/)node_modules\/@getpaseo\/[^/]+\/dist(?:\/|$)/i.test(value);
export const sdkPath=value=>privatePath(value) || /(?:^|\/)(?:sdk|vendor)\/node_modules(?:\/|$)|^@getpaseo\/(?:client|protocol)(?:\/|$)/.test(value);
export const hostPath=value=>/(?:^|\/)\.paseo(?:\/|$)|^agents\//i.test(value);
