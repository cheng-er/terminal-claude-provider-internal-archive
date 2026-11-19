import {ts,plugin,visit} from './scan.mjs';
import {importsOf} from './import-bindings.mjs';
import {symbols} from './source-model.mjs';
import {resourcePath,sdkPath,keyOf} from './resource-paths.mjs';

export const sdkLoader=sources=>sources.has(plugin+'tools/plugin-files/sdk.mjs')?plugin+'tools/plugin-files/sdk.mjs':plugin+'sdk.mjs';

export function sdkEdges(sources,file,source,fail){
  const imports=importsOf(source),model=symbols(new Map([[file,{source}]]));
  function textFromArtifact(node,seen=new Set()){
    if(!node||seen.has(node))return false;
    seen.add(node);
    if(ts.isIdentifier(node))return textFromArtifact(model.declaration(node)?.initializer,seen);
    if(ts.isAwaitExpression(node)||ts.isParenthesizedExpression(node))return textFromArtifact(node.expression,seen);
    if(ts.isCallExpression(node)){
      const read=[...imports.origin(node.expression)].some(name=>/^node:fs(?:\/promises|\.promises)?\.readFile(?:Sync)?$/.test(name));
      if(read)return sdkPath(resourcePath(node.arguments[0],model,imports));
      if(keyOf(node.expression)==='toString')return textFromArtifact(node.expression.expression,seen);
    }
    return false;
  }
  visit(source,node=>{
    if(ts.isImportDeclaration(node)||ts.isExportDeclaration(node)){
      if(node.moduleSpecifier && sdkPath(node.moduleSpecifier.text.replaceAll('\\','/')))fail(node.moduleSpecifier,'UNVERIFIED_SDK_LOAD');
      return;
    }
    if(!ts.isCallExpression(node)&&!ts.isNewExpression(node))return;
    const args=node.arguments??[];
    const dynamic=node.expression.kind===ts.SyntaxKind.ImportKeyword;
    if(dynamic || imports.requires(node.expression)){
      const value=resourcePath(args[0],model,imports);
      if(sdkPath(value))fail(node,'UNVERIFIED_SDK_LOAD');
      else if(value.includes('*'))fail(node,'UNRESOLVED_LOAD_TARGET');
    }
    if(ts.isIdentifier(node.expression) && ['eval','Function'].includes(node.expression.text) && !model.declaration(node.expression) &&
        args.some(arg=>textFromArtifact(arg)))fail(node,'UNVERIFIED_EXECUTABLE_BYTES');
  });
}
