import {constants} from 'node:fs';
import {ts,visit} from './scan.mjs';
import {symbols,reachable} from './source-model.mjs';
import {issueNode} from './finding-site.mjs';
import {pluginGraph} from './plugin-graph.mjs';
import {importsOf} from './import-bindings.mjs';
import {resourcePath,keyOf,hostPath} from './resource-paths.mjs';

const mutate=/^node:fs(?:\/promises|\.promises)?\.(writeFile|appendFile|open|createWriteStream|rename|cp|copyFile|rm|unlink|rmdir|mkdir|truncate|symlink|link|utimes|chmod)(?:Sync)?$/;
const copy=new Set(['rename','cp','copyFile','symlink','link']);
const ENV=1, HOST=2;
const writeBits=constants.O_WRONLY|constants.O_RDWR|constants.O_CREAT|constants.O_TRUNC|constants.O_APPEND;
function writeFlag(node,model,imports,seen=new Set()){
  if(!node || seen.has(node))return undefined;
  seen.add(node);
  if(ts.isStringLiteralLike(node))return /[wa+]/.test(node.text);
  if(ts.isNumericLiteral(node))return (Number(node.text)&writeBits)!==0;
  if(ts.isIdentifier(node) && model.declaration(node)?.initializer)return writeFlag(model.declaration(node).initializer,model,imports,seen);
  if(ts.isBinaryExpression(node) && node.operatorToken.kind===ts.SyntaxKind.BarToken){
    const left=writeFlag(node.left,model,imports,new Set(seen)),right=writeFlag(node.right,model,imports,new Set(seen));
    return left||right||((left===undefined||right===undefined)?undefined:false);
  }
  for(const origin of imports.origin(node)){
    const key=/^node:fs\.constants\.(O_[A-Z]+)$/.exec(origin)?.[1];
    if(key && typeof constants[key]==='number')return (constants[key]&writeBits)!==0;
  }
}

export function a4({root,sources,cover,issue,uncertain}){
  const model=symbols(sources),values=new Map(),returns=new Map(),actions=[],writers=[];
  const graph=pluginGraph(root,sources),readers=new Set();
  for(const file of graph.reached)visit(graph.stage.get(file).source,node=>{
    if(!ts.isCallExpression(node))return;
    const kind=keyOf(node.expression);
    if(kind==='registerSettings'||kind==='handle'&&/^history[.]/.test(node.arguments[0]?.text??''))readers.add(file);
  });
  const readOnly=reachable(graph.stage,readers);
  let changed=false;
  function mark(table,key,bits){
    if(!key||!bits)return;
    const prior=table.get(key)??0;
    if((prior|bits)!==prior){table.set(key,prior|bits);changed=true;}
  }
  function fn(node,seen=new Set()){
    if(!node||seen.has(node))return;
    seen.add(node);
    if(ts.isFunctionLike(node))return node;
    const decl=model.declaration(node);
    return decl && (ts.isFunctionLike(decl)?decl:fn(decl.initializer,seen));
  }
  const pathCache=new WeakMap();
  function value(node,imports){
    if(!node)return 0;
    if(!pathCache.has(node))pathCache.set(node,hostPath(resourcePath(node,model,imports)));
    if(pathCache.get(node))return HOST;
    if(ts.isIdentifier(node))return values.get(model.symbol(node))??0;
    if(ts.isPropertyAccessExpression(node)||ts.isElementAccessExpression(node)){
      const base=node.expression,key=keyOf(node);
      if(ts.isIdentifier(base)&&base.text==='process'&&!model.declaration(base)&&key==='env')return ENV;
      if(key==='PASEO_HOME'&&(value(base,imports)&ENV))return HOST;
      return 0;
    }
    if(ts.isTemplateExpression(node))return node.templateSpans.reduce((bits,s)=>bits|value(s.expression,imports),0)&HOST;
    if(ts.isBinaryExpression(node))return value(node.left,imports)|value(node.right,imports);
    if(ts.isConditionalExpression(node))return value(node.whenTrue,imports)|value(node.whenFalse,imports);
    if(ts.isAwaitExpression(node)||ts.isParenthesizedExpression(node)||ts.isAsExpression(node))return value(node.expression,imports);
    if(ts.isCallExpression(node)){
      if([...imports.origin(node.expression)].some(name=>/^node:(?:path(?:\.(?:win32|posix))?\.(?:join|normalize|resolve|dirname)|fs\.realpathSync)$/.test(name)))
        return node.arguments.reduce((bits,arg)=>bits|value(arg,imports),0)&HOST;
      return returns.get(fn(node.expression))??0;
    }
    return 0;
  }
  function bind(name,bits){
    if(!name||!bits)return;
    if(ts.isIdentifier(name))mark(values,model.symbol(name),bits);
    if(ts.isObjectBindingPattern(name))for(const el of name.elements){
      if((bits&ENV)&&(el.propertyName??el.name).text==='PASEO_HOME')bind(el.name,HOST);
    }
  }
  for(const [file,{source}] of sources){
    cover(file);
    const imports=importsOf(source);
    const fail=(node,reason)=>issueNode(issue,file,source,node,reason);
    visit(source,node=>{
      if(ts.isVariableDeclaration(node)&&node.initializer)actions.push(()=>bind(node.name,value(node.initializer,imports)));
      if(ts.isBinaryExpression(node)&&node.operatorToken.kind===ts.SyntaxKind.EqualsToken)
        actions.push(()=>bind(node.left,value(node.right,imports)));
      if(ts.isReturnStatement(node)){
        const owner=ts.findAncestor(node,ts.isFunctionLike);
        if(owner)actions.push(()=>mark(returns,owner,value(node.expression,imports)));
      }
      if(ts.isArrowFunction(node)&&!ts.isBlock(node.body))actions.push(()=>mark(returns,node,value(node.body,imports)));
      if(ts.isElementAccessExpression(node)&&keyOf(node.expression)==='originalRegistry')fail(node.expression,'RESTORE_STALE_TREE');
      if(ts.isPropertyAssignment(node)&&node.name.text==='newPluginAgentsNotConverted'&&node.initializer.kind===ts.SyntaxKind.TrueKeyword)
        fail(node,'NEW_SESSIONS_NOT_PROJECTED');
      if(ts.isPropertyAssignment(node)&&node.name.text==='pluginProviderPersistence'){
        visit(node.initializer,part=>{if(keyOf(part)==='claudeSessionId')fail(node,'OWN_UUID_IN_HOST_HANDLE');});
      }
      if(!ts.isCallExpression(node))return;
      const target=fn(node.expression);
      if(target)actions.push(()=>node.arguments.forEach((arg,i)=>bind(target.parameters[i]?.name,value(arg,imports))));
      for(const origin of imports.origin(node.expression)){
        const api=mutate.exec(origin)?.[1];
        if(!api)continue;
        writers.push(()=>{
          if(!readOnly.has(file)&&!(value(node.arguments[0],imports)&HOST) && !(copy.has(api)&&(value(node.arguments[1],imports)&HOST)))return;
          if(api==='open'){
            const flag=writeFlag(node.arguments[1],model,imports);
            if(flag===false)return;
            if(flag===undefined){uncertain(file,node.getStart(source),'UNKNOWN_HOST_OPEN_FLAGS');return;}
          }
          fail(node,readOnly.has(file)?'READ_ONLY_WRITER':'HOST_INTERNAL_WRITE');
        });
      }
    });
  }
  do{changed=false;for(const action of actions)action();}while(changed);
  for(const check of writers)check();
}
