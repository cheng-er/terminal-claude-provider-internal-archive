import path from 'node:path';
import {ts,visit,plugin} from './scan.mjs';
import {symbols} from './source-model.mjs';
import {importsOf} from './import-bindings.mjs';

const cache=new WeakMap();
export function receivers(sources){
  if(cache.has(sources))return cache.get(sources);
  const model=symbols(sources), inputs=new Map(), seeds=new Map();
  const loaders=new Set([plugin+'tools/plugin-files/sdk.mjs']);
  function add(map,key,value){
    if(!key||!value)return;
    if(!map.has(key))map.set(key,new Set());
    map.get(key).add(value);
  }
  function fn(node){
    if(!node)return;
    const d=model.declaration(node);
    if(d && ts.isClassDeclaration(d))return d.members.find(ts.isConstructorDeclaration);
    if(d && ts.isFunctionLike(d))return d;
    if(d?.initializer && ts.isFunctionLike(d.initializer))return d.initializer;
  }
  for(const [file,{source}] of sources){
    if(!file.startsWith(plugin))continue;
    visit(source,node=>{
      if(ts.isFunctionLike(node)&&node.parameters?.length && /\/index\.server\.[^/]+$/.test(file)){
        const exported=node.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword);
        const root=exported&&(node.name?.text==='register'||node.modifiers.some(m=>m.kind===ts.SyntaxKind.DefaultKeyword)) ||
          ts.isExportAssignment(node.parent) || (ts.isVariableDeclaration(node.parent)&&node.parent.name.text==='register' &&
            node.parent.parent.parent.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword));
        if(root)add(seeds,node.parameters[0],'host');
      }
      if(ts.isBinaryExpression(node)&&node.operatorToken.kind===ts.SyntaxKind.EqualsToken)add(inputs,model.declaration(node.left),node.right);
      if(!ts.isCallExpression(node)&&!ts.isNewExpression(node))return;
      const target=fn(node.expression);
      target?.parameters.forEach((p,i)=>add(inputs,p,node.arguments?.[i]));
    });
  }
  function has(node,kind,field='',seen=new Set()){
    if(!node||seen.has(node))return false;
    seen=new Set(seen).add(node);
    const next=(n,k=kind,f=field)=>has(n,k,f,seen);
    const file=node.getSourceFile().fileName;
    if(ts.isParenthesizedExpression(node)||ts.isAwaitExpression(node)||ts.isAsExpression(node)||ts.isNonNullExpression(node))return next(node.expression);
    if(kind==='ctor' && !field){
      const d=model.declaration(node);
      if(d && loaders.has(d.getSourceFile().fileName)&&d.name?.getText()==='DaemonClient')return true;
      for(const origin of importsOf(node.getSourceFile()).origin(node)){
        if(origin.endsWith('.DaemonClient')&&loaders.has(path.posix.join(path.posix.dirname(file),origin.slice(0,-13))))return true;
      }
    }
    if(kind==='client'&&!field&&ts.isNewExpression(node))return next(node.expression,'ctor','');
    if(kind==='log'&&!field){
      if(ts.isPropertyAccessExpression(node) && ['TERMINAL_CHAT_LOG_DIR','TERMINAL_CHAT_LOG'].includes(node.name.text) &&
          node.expression.getText()==='process.env' && !model.declaration(node.expression.expression))return true;
      if(ts.isBinaryExpression(node)&&node.operatorToken.kind===ts.SyntaxKind.PlusToken)return next(node.left)||next(node.right);
      if(ts.isTemplateExpression(node))return node.templateSpans.some(span=>next(span.expression));
      if(ts.isCallExpression(node)){
        const names=importsOf(node.getSourceFile()).origin(node.expression);
        for(const name of names){
          if(name.endsWith('.processLogFile')&&path.posix.join(path.posix.dirname(file),name.slice(0,-15))===plugin+'logging.mjs')return true;
          if(/^node:path(?:\.(?:win32|posix))?\.(?:join|resolve|dirname)$/.test(name))return node.arguments.some(a=>next(a));
        }
      }
    }
    if(kind==='require'&&!field&&importsOf(node.getSourceFile()).requires(node))return true;
    if(ts.isPropertyAccessExpression(node))return next(node.expression,kind,[node.name.text,field].filter(Boolean).join('.'));
    if(ts.isObjectLiteralExpression(node)&&field){
      const [first,...rest]=field.split('.');
      const p=node.properties.find(p=>p.name?.text===first);
      return next(p?.initializer??p?.name,kind,rest.join('.'));
    }
    if(!ts.isIdentifier(node))return false;
    const d=model.declaration(node);
    if(!d)return false;
    if(!field&&seeds.get(d)?.has(kind))return true;
    if(next(d.initializer))return true;
    if(ts.isBindingElement(d)){
      const owner=d.parent.parent;
      const key=[(d.propertyName??d.name).text,field].filter(Boolean).join('.');
      if(next(owner.initializer,kind,key))return true;
      for(const a of inputs.get(owner)??[])if(next(a,kind,key))return true;
    }
    for(const a of inputs.get(d)??[])if(next(a))return true;
    return false;
  }
  function receiver(node,kind){
    if(ts.isBindingElement(node)){
      const owner=node.parent.parent;
      return has(owner.initializer,kind)||[...(inputs.get(owner)??[])].some(n=>has(n,kind));
    }
    return has(node.expression,kind);
  }
  const result={has,receiver};
  cache.set(sources,result);
  return result;
}
