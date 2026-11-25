import {ts,plugin,visit} from './scan.mjs';
import {importsOf} from './import-bindings.mjs';
import {symbols} from './source-model.mjs';
import {resourcePath,sdkPath,keyOf} from './resource-paths.mjs';

export const sdkLoader=sources=>sources.has(plugin+'tools/plugin-files/sdk.mjs')?plugin+'tools/plugin-files/sdk.mjs':plugin+'sdk.mjs';

function cliPinTarget(node,model,imports) {
  function field(expr,seen=new Set()) {
    if(!expr || seen.has(expr))return;
    seen.add(expr);
    if(ts.isIdentifier(expr))return field(model.declaration(expr)?.initializer,seen);
    if(ts.isPropertyAccessExpression(expr)){
      if(expr.name.text==='href')return field(expr.expression,seen);
      const receiver=model.declaration(expr.expression);
      if(receiver && ts.isParameter(receiver))return {receiver,key:expr.name.text};
    }
    if(ts.isCallExpression(expr) && [...imports.origin(expr.expression)].some(key=>
      ['node:url.pathToFileURL','node:fs.realpathSync'].includes(key)))return field(expr.arguments[0],seen);
  }
  const target=field(node);
  if(!target || !['clientModule','hostModule'].includes(target.key))return false;
  let fn=node.parent;
  while(fn && !ts.isFunctionLike(fn))fn=fn.parent;
  if(!fn?.body || target.receiver.parent!==fn)return false;
  function fromCli(expr) {
    if(!ts.isCallExpression(expr) || !imports.origin(expr.expression).has('node:fs.realpathSync'))return false;
    const name=expr.arguments[0];
    const call=name && ts.isIdentifier(name)?model.declaration(name)?.initializer:name;
    if(!call || !ts.isCallExpression(call) || keyOf(call.expression)!=='resolve')return false;
    const factory=call.expression.expression;
    if(!ts.isCallExpression(factory) || !imports.origin(factory.expression).has('node:module.createRequire'))return false;
    const importer=field(factory.arguments[0]),specifier=field(call.arguments[0]);
    return importer?.receiver===target.receiver && importer.key==='cliClientModule' &&
      specifier?.receiver===target.receiver && specifier.key==='factorySpecifier';
  }
  const matches=(resolved,pinned)=>{
    const host=field(pinned);
    return host?.receiver===target.receiver && host.key==='hostModule' && fromCli(resolved);
  };
  let correlated=false;
  visit(fn.body,part=>{
    if(part.end>node.pos || !ts.isBinaryExpression(part) ||
        part.operatorToken.kind!==ts.SyntaxKind.EqualsEqualsEqualsToken)return;
    if(matches(part.left,part.right)||matches(part.right,part.left))correlated=true;
  });
  return correlated;
}

const packageTarget=value=>/(?:^|\/)@getpaseo\//.test(value);
const artifactTarget=value=>/(?:^|\/)(?:sdk(?:\/|$)|vendor\/node_modules(?:\/|$))/.test(value) || packageTarget(value);
const publicImports=new Set(['@getpaseo/plugin','@getpaseo/plugin/client','@getpaseo/plugin/client/ui','@getpaseo/plugin/server',
  '@getpaseo/plugin/server/acp','@getpaseo/plugin/server/provider']);

export function sdkEdges(sources,file,source,fail,{sdkOnly=false}={}){
  const imports=importsOf(source),model=symbols(new Map([[file,{source}]]));
  function textFromArtifact(node,seen=new Set()){
    if(!node||seen.has(node))return false;
    seen.add(node);
    if(ts.isIdentifier(node))return textFromArtifact(model.declaration(node)?.initializer,seen);
    if(ts.isAwaitExpression(node)||ts.isParenthesizedExpression(node))return textFromArtifact(node.expression,seen);
    if(ts.isCallExpression(node)){
      const read=[...imports.origin(node.expression)].some(name=>/^node:fs(?:\/promises|\.promises)?\.readFile(?:Sync)?$/.test(name));
      if(read)return (sdkOnly?artifactTarget:sdkPath)(resourcePath(node.arguments[0],model,imports));
      if(keyOf(node.expression)==='toString')return textFromArtifact(node.expression.expression,seen);
    }
    return false;
  }
  visit(source,node=>{
    if(ts.isImportDeclaration(node)||ts.isExportDeclaration(node)){
      if(node.moduleSpecifier){
        const value=node.moduleSpecifier.text.replaceAll('\\','/');
        if(sdkOnly?artifactTarget(value)&&!publicImports.has(value):sdkPath(value))fail(node.moduleSpecifier,'UNVERIFIED_SDK_LOAD');
      }
      return;
    }
    if(!ts.isCallExpression(node)&&!ts.isNewExpression(node))return;
    const args=node.arguments??[];
    const dynamic=node.expression.kind===ts.SyntaxKind.ImportKeyword;
    if(dynamic || imports.requires(node.expression)){
      const value=resourcePath(args[0],model,imports);
      const sdk=(sdkOnly?artifactTarget:sdkPath)(value);
      if(sdk)fail(node,'UNVERIFIED_SDK_LOAD');
      else if(value.includes('*') && (!sdkOnly || (!/^\.\.?\/[^*]+\//.test(value) && !cliPinTarget(args[0],model,imports))))fail(node,'UNRESOLVED_LOAD_TARGET');
    }
    if(ts.isIdentifier(node.expression) && ['eval','Function'].includes(node.expression.text) && !model.declaration(node.expression) &&
        args.some(arg=>textFromArtifact(arg)))fail(node,'UNVERIFIED_EXECUTABLE_BYTES');
  });
}
