import {visit,ts,dependencies,plugin} from './scan.mjs';
import {sdkEdges,sdkLoader} from './sdk-edges.mjs';
import {privatePath,resourcePath} from './resource-paths.mjs';
import {importsOf} from './import-bindings.mjs';
import {symbols} from './source-model.mjs';
import {issueNode} from './finding-site.mjs';

const adapter=plugin+'runtime/paseo-private-adapter.mjs';
const allowedPaseo=new Set(['@getpaseo/plugin','@getpaseo/plugin/client','@getpaseo/plugin/client/ui','@getpaseo/plugin/server','@getpaseo/plugin/server/acp','@getpaseo/plugin/server/provider']);
const privateUse=new Set(['DaemonClient','createHostClient','respondToPermissionAndWait','captureNativeCliPin']);
function stageSources(context,inspect){
  for(const [file,{source}] of context.sources)if(file.startsWith(plugin)){context.cover(file);inspect(file,source);}
}
function nameOf(node) {
  return ts.isIdentifier(node)?node.text:ts.isPropertyAccessExpression(node)?node.name.text:ts.isElementAccessExpression(node)&&ts.isStringLiteralLike(node.argumentExpression)?node.argumentExpression.text:null;
}

function boundNames(source){
  const names=new Map();
  visit(source,node=>{
    if(ts.isImportSpecifier(node))names.set(node.name.text,(node.propertyName??node.name).text);
    if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.initializer){
      const name=nameOf(node.initializer);if(name)names.set(node.name.text,names.get(name)??name);
    }
    if(ts.isBindingElement(node)&&ts.isIdentifier(node.name) && node.propertyName)names.set(node.name.text,node.propertyName.text);
  });
  return node=>{const name=nameOf(node);return names.get(name)??name;};
}
function safeAdapter(source) {
  const fn=source.statements.find(stmt=>ts.isFunctionDeclaration(stmt)&&stmt.name?.text==='openPrivateAdapter');
  if(!fn?.body || !source.statements.every(stmt=>ts.isFunctionDeclaration(stmt)||ts.isImportDeclaration(stmt)||ts.isInterfaceDeclaration(stmt)||ts.isTypeAliasDeclaration(stmt)))return false;
  const steps=fn.body.statements;
  if(source.statements.filter(ts.isFunctionDeclaration).length!==1)return false;
  return ['verifyHostVersion','verifyReviewedAbi','verifyProcessIdentity'].every((guard,index)=>{
    const stmt=steps[index];return stmt && ts.isIfStatement(stmt)&&ts.isPrefixUnaryExpression(stmt.expression)&&stmt.expression.operator===ts.SyntaxKind.ExclamationToken && ts.isCallExpression(stmt.expression.operand)&&nameOf(stmt.expression.operand.expression)===guard && ts.isThrowStatement(stmt.thenStatement);
  });
}
export function a2(context){
  const model=symbols(context.sources);
  const loader=sdkLoader(context.sources);
  stageSources(context,(file,source)=>{
    const fail=(node,reason)=>issueNode(context.issue,file,source,node,reason);
    const privateFile=file===adapter;
    if(privateFile&&!safeAdapter(source))fail(source,'ADAPTER_GUARDS');
    const bound=boundNames(source);
    const imports=importsOf(source);
    if(file!==loader)sdkEdges(context.sources,file,source,fail);
    for(const {node,spec} of dependencies(source))if(spec && (/^@getpaseo\//.test(spec)&&!allowedPaseo.has(spec) || /(?:app\.asar|node_modules\/@getpaseo\/|@getpaseo\/[^/]+\/dist\/)/.test(spec))) {
      if(!privateFile)fail(node,'PRIVATE_SDK_EDGE');
    }
    visit(source,node=>{
      if(!privateFile && (ts.isStringLiteralLike(node)||ts.isCallExpression(node)||ts.isTemplateExpression(node)||ts.isBinaryExpression(node)) &&
           privatePath(resourcePath(node,model,imports))){
        fail(node,'PRIVATE_HOST_PATH');
      }
      if(ts.isCallExpression(node) && node.expression.kind===ts.SyntaxKind.ImportKeyword && !ts.isStringLiteralLike(node.arguments[0]) && !privateFile){
        if(file!==loader)fail(node,'UNKNOWN_DYNAMIC_IMPORT');
      }
      if(ts.isCallExpression(node)||ts.isNewExpression(node)){
        const name=bound(node.expression);
        if(name==='respondToPermissionAndWait')fail(node,'PRIVATE_APPROVAL');
        else if(!privateFile&&privateUse.has(name))fail(node,'PRIVATE_HOST_CALL');
      }
    });
  });
}
export {a3} from './listeners.mjs';
export {a4} from './filesystem-writes.mjs';
export {a5} from './settings-boundary.mjs';
export {s2} from './version-material.mjs';
