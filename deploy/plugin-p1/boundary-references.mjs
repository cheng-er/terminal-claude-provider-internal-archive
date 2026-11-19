import {ts} from './scan.mjs';
import {importsOf} from './import-bindings.mjs';
import {symbols} from './source-model.mjs';
import {resourcePath} from './resource-paths.mjs';

const globals=new Set(['console','process','globalThis','global','self','Object','AsyncFunction','eval','Function','Worker','require','Reflect','module']);
export function references(source){
  const model=symbols(new Map([[source.fileName,{source}]]));
  const imports=importsOf(source);
  function unwrap(node){
    while(node && (ts.isParenthesizedExpression(node)||ts.isAsExpression(node)||ts.isNonNullExpression(node)))node=node.expression;
    return node;
  }
  function key(node){
    if(ts.isPropertyAccessExpression(node))return node.name.text;
    if(ts.isElementAccessExpression(node))return resourcePath(node.argumentExpression,model,imports);
  }
  function origins(node,seen=new Set()){
    node=unwrap(node);
    if(!node||seen.has(node))return new Set();
    seen.add(node);
    const result=new Set(imports.origin(node));
    if(ts.isIdentifier(node)){
      const decl=model.declaration(node);
      if(!decl && globals.has(node.text))result.add(node.text);
      if(decl?.initializer)for(const origin of origins(decl.initializer,seen))result.add(origin);
      if(decl && ts.isBindingElement(decl)){
        const owner=decl.parent.parent;
        for(const base of origins(owner.initializer,seen))result.add(base+'.'+(decl.propertyName??decl.name).text);
      }
    }
    if(ts.isPropertyAccessExpression(node)||ts.isElementAccessExpression(node)){
      for(const base of origins(node.expression,seen))result.add(base+'.'+key(node));
    }
    if(ts.isBinaryExpression(node)&&node.operatorToken.kind===ts.SyntaxKind.CommaToken)return origins(node.right,seen);
    return result;
  }
  function required(node){
    const refs=origins(node);
    return imports.requires(node)||['require','globalThis.require','module.require','globalThis.module.require'].some(name=>refs.has(name));
  }
  function requireArg(call){
    if(required(call.expression))return {arg:call.arguments[0]};
    const fn=unwrap(call.expression);
    if(!(ts.isPropertyAccessExpression(fn)||ts.isElementAccessExpression(fn)))return;
    const member=key(fn);
    if(member==='call' && required(fn.expression))return {arg:call.arguments[1]};
    const apply=member==='apply' && required(fn.expression)?call.arguments[1]:
      origins(fn).has('Reflect.apply') && call.arguments[0] && required(call.arguments[0])?call.arguments[2]:undefined;
    if(apply)return {arg:ts.isArrayLiteralExpression(apply)?apply.elements[0]:undefined};
  }
  function localMember(node){
    const decl=model.declaration(ts.isPropertyAccessExpression(node)?node.name:node);
    if(!decl||decl.getSourceFile()!==source)return false;
    if(ts.isMethodDeclaration(decl))return true;
    const value=decl.initializer;
    return !!value && (ts.isFunctionExpression(value)||ts.isArrowFunction(value)||ts.isLiteralExpression(value) ||
      value.kind===ts.SyntaxKind.TrueKeyword||value.kind===ts.SyntaxKind.FalseKeyword);
  }
  return {model,imports,key,origins,requireArg,localMember,path:node=>resourcePath(node,model,imports)};
}

export function valueReference(node){
  const p=node.parent;
  return !(ts.isPropertyAccessExpression(p)&&p.name===node || ts.isImportSpecifier(p) ||
    ts.isImportClause(p)||ts.isNamespaceImport(p)||ts.isExportSpecifier(p)&&p.name===node&&p.propertyName ||
    p.name===node&&!ts.isShorthandPropertyAssignment(p));
}
