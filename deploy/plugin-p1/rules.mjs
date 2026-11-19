import fs from 'node:fs';
import path from 'node:path';
import {isBuiltin} from 'node:module';
import {ts,plugin,visit,dependencies,comments,filesIn,sha} from './scan.mjs';

const suffixes=['','.ts','.tsx','.mjs','.js','.cts','.mts','/index.ts','/index.tsx','/index.mjs','/index.js'];
function zone(file) {
  const name=file.slice(plugin.length);
  return /^index\.(client|server)\.[^.]+$/.exec(name)?.[1] ?? /^(shared|server|client)\//.exec(name)?.[1];
}
function a1({sources,cover,issue}) {
  const queue=[...sources.keys()].filter(file=>file.startsWith(plugin) && /^index\.(server|client)\./.test(file.slice(plugin.length))).map(file=>[file]);
  const connected=new Set(queue.map(chain=>chain[0]));
  const orphans=[...sources.keys()].filter(file=>file.startsWith(plugin)&&zone(file)&&!connected.has(file));
  const seen=new Set();
  for(let index=0;index<queue.length || orphans.length;index++) {
    if(index===queue.length){
      const orphan=orphans.shift();
      queue.push([orphan]);
    }
    const chain=queue[index],file=chain.at(-1);
    if(seen.has(file))continue;
    seen.add(file);cover(file);
    const source=sources.get(file).source,side=zone(file);
    for(const {node,spec} of dependencies(source)){
      const fail=reason=>issue(file,node.getStart(source),reason,chain);
      if(spec===null){fail('DYNAMIC_EDGE');continue;}
      if(spec.startsWith('.')){
        const base=path.posix.normalize(path.posix.join(path.posix.dirname(file),spec));
        const target=suffixes.map(suffix=>base+suffix).find(name=>sources.has(name)) ??
          (/\.js$/.test(base)?[base.slice(0,-3)+'.ts',base.slice(0,-3)+'.tsx'].find(name=>sources.has(name)):null);
        if(!target || !target.startsWith(plugin)){fail('UNRESOLVED_OR_EXTERNAL');continue;}
        if(!['shared',side].includes(zone(target))){issue(file,node.getStart(source),'BUNDLE_BOUNDARY',[...chain,target]);continue;}
        queue.push([...chain,target]);
      } else {
        const common=['zod','@getpaseo/plugin'],client=['react','react-native','@getpaseo/plugin/client'],server=['@getpaseo/plugin/server','@getpaseo/plugin/server/acp','@getpaseo/plugin/server/provider'];
        if(!common.includes(spec) && !(side==='server' && (isBuiltin(spec)||server.includes(spec))) && !(side==='client' && client.includes(spec)))fail('BUNDLE_EXTERNAL');
      }
    }
  }
}
function canonical(value){
  if(Array.isArray(value))return '['+value.map(canonical).join(',')+']';
  if(value && typeof value==='object')return '{'+Object.keys(value).sort().map(key=>JSON.stringify(key)+':'+canonical(value[key])).join(',')+'}';
  return JSON.stringify(value);
}
function gated(statement) {
  const call=stmt=>ts.isExpressionStatement(stmt) && ts.isCallExpression(stmt.expression) && stmt.expression.expression.getText()==='readSdkArtifact' && stmt.expression.arguments[0]?.properties?.some(prop=>ts.isShorthandPropertyAssignment(prop)&&prop.name.text==='root') && stmt.expression.arguments[0].properties.some(prop=>prop.name?.text==='fresh' && prop.initializer?.kind===ts.SyntaxKind.TrueKeyword);
  if(!statement)return false;
  if(call(statement))return true;
  return ts.isTryStatement(statement) && statement.tryBlock.statements.length===1 && call(statement.tryBlock.statements[0]) && statement.catchClause?.block.statements.length>0 &&
    !statement.finallyBlock && statement.catchClause?.block.statements.every(stmt=>!ts.isIfStatement(stmt)&&!ts.isReturnStatement(stmt)) &&
    ts.isThrowStatement(statement.catchClause.block.statements.at(-1));
}
function s1({root,sources,cover,issue}){
  const file=sources.has(plugin+'tools/plugin-files/sdk.mjs')?plugin+'tools/plugin-files/sdk.mjs':plugin+'sdk.mjs';
  if(!sources.has(file))return;
  cover(file);
  const source=sources.get(file).source;
  const imports=source.statements.filter(ts.isImportDeclaration);
  if(source.statements.some(stmt=>ts.isVariableStatement(stmt) && /process\.env(?:\.|\[)/.test(stmt.getText(source))))issue(file,0,'UNBOUND_SDK_ROOT');
  const trusted=imports.find(stmt=>['./sdk-artifact.mjs','./vendor-version.mjs'].includes(stmt.moduleSpecifier.text) && stmt.importClause?.namedBindings?.elements?.some(el=>el.name.text==='readSdkArtifact'&&!el.propertyName));
  const loads=[];
  visit(source,node=>{
    if(ts.isCallExpression(node) && node.expression.kind===ts.SyntaxKind.ImportKeyword)loads.push(node);
    if(ts.isImportDeclaration(node) && /(?:\/dist\/|\/node_modules\/)/.test(node.moduleSpecifier.text))issue(file,node.getStart(source),'EAGER_SDK');
  });
  if(!loads.length){issue(file,0,'NO_VERIFIED_LOADER');return;}
  for(const load of loads){
    let fn=load.parent;
    while(fn && !ts.isFunctionLike(fn))fn=fn.parent;
    if(!trusted || !fn?.body?.statements || fn.name?.getText()!=='loadSdkFrom' || !gated(fn.body.statements[0]) || !ts.isCallExpression(load.arguments[0]) || load.arguments[0].expression.getText()!=='entryUrl')issue(file,load.getStart(source),'LOAD_BEFORE_VERIFY');
  }
  const dir=path.join(root,plugin),manifestName=plugin+'sdk/manifest.json';
  if(!fs.existsSync(path.join(root,manifestName))){issue(file,0,'MISSING_SDK_MANIFEST');return;}
  const manifest=JSON.parse(fs.readFileSync(path.join(root,manifestName),'utf8'));
  const {generatedAt,...content}=manifest;
  const expected=Object.keys(manifest.files??{}).sort(),actual=[];
  filesIn(path.join(dir,'sdk'),'',name=>name==='manifest.json',actual);
  const verifier=trusted?sources.get(plugin+trusted.moduleSpecifier.text.slice(2))?.source:undefined;
  const lock=fs.readFileSync(path.join(dir,'package-lock.json'));
  const packages=JSON.parse(lock).packages;
  if(!verifier || !verifier.statements.some(stmt=>ts.isVariableStatement(stmt) && stmt.declarationList.declarations.some(decl=>decl.name.getText()==='ARTIFACT_MANIFEST_ANCHOR' && decl.initializer?.text===sha(canonical(content)))))issue(file,0,'SDK_ANCHOR');
  if(manifest.schema!==1 || manifest.kind!=='terminal-claude-sdk-artifact' || !expected.length||manifest.fileCount!==expected.length || JSON.stringify(expected)!==JSON.stringify(actual.sort())||!manifest.entries?.length||manifest.entries.some(key=>!expected.includes(key)))issue(file,0,'SDK_FILE_SET');
  if(manifest.lockfile?.sha256!==sha(lock) || manifest.clientVersion!==packages?.['node_modules/@getpaseo/client']?.version || !manifest.packages?.length || manifest.packages.some(pkg=>{const record=packages?.['node_modules/'+pkg.name];return !record||record.version!==pkg.version||record.integrity!==pkg.integrity;}))issue(file,0,'SDK_LOCK');
  if(actual.some(name=>manifest.files?.[name]!==sha(fs.readFileSync(path.join(dir,'sdk',name)))))issue(file,0,'SDK_BYTES');
}
function s3({sources,cover,issue}){
  for(const [file,{source}] of sources){
    if(!file.startsWith(plugin) || !/(?:^|\/)(?:host-settings|[^/]*diagnostic[^/]*)\.[cm]?[jt]sx?$/.test(file))continue;
    cover(file);
    const fail=(node,reason)=>issue(file,node.getStart(source),reason);
    const raw=node=>{
      if(!node)return false;
      return /\b(?:error|err|exception|process\.env|pendingValues|read\.values)\b/.test(node.getText(source));
    };
    visit(source,node=>{
      if(ts.isSpreadAssignment(node) && raw(node.expression))fail(node,'UNBOUNDED_OBJECT');
      if(ts.isReturnStatement(node)&&node.expression&&['error','err','exception','error.message','err.stack','process.env'].includes(node.expression.getText(source)))fail(node,'UNBOUNDED_RETURN');
      if(ts.isPropertyAssignment(node) && ['message','hint','reason','stack','diagnostics','errorClass'].includes(node.name.getText(source)) && raw(node.initializer) && !/^errorClassName\(error\)$/.test(node.initializer.getText(source)))fail(node,'UNBOUNDED_FIELD');
      if(ts.isCallExpression(node) && node.expression.getText()==='redactText' && /(?:\.error\b|describeError|\.message\b)/.test(node.arguments[0]?.getText()??''))fail(node,'FREE_TEXT_DIAGNOSTIC');
      if(ts.isPropertyAccessExpression(node)&&node.name.text==='name'&&node.expression.getText()==='error'){
        const parent=node.parent;
        if(!ts.isVariableDeclaration(parent) || parent.initializer!==node || !ts.isVariableDeclarationList(parent.parent) || !(parent.parent.flags&ts.NodeFlags.Const))fail(node,'UNTRUSTED_ERROR_NAME');
      }
      if(ts.isPropertyAccessExpression(node)&&['message','stack'].includes(node.name.text)&&/^(error|err|exception)$/.test(node.expression.getText()))fail(node,'RAW_EXCEPTION');
      if(ts.isCallExpression(node)&&/^console\.(error|warn|log|info|debug)$/.test(node.expression.getText())){
        let fn=node.parent;
        while(fn && !ts.isFunctionLike(fn))fn=fn.parent;
        if(fn?.name?.getText()!=='logSettingsFailure' || node.arguments.length!==2 || !ts.isStringLiteral(node.arguments[0]) || !/^JSON\.stringify\(\{\s*code,\s*field,\s*errorClass:\s*errorClassName\(error\)\s*\}\)$/.test(node.arguments[1].getText()))fail(node,'UNSEALED_LOG');
      }
    });
  }
}
function s4({sources,cover,issue}){
  const file='deploy/active-baseline.mjs',source=sources.get(file)?.source;
  if(!source)return;
  const fn=source.statements.find(stmt=>ts.isFunctionDeclaration(stmt)&&stmt.name?.text==='mappingProgress');
  if(!fn)return;
  cover(file);
  const flat=node=>node.getText(source).replace(/\s+/g,'');
  const binding=fn.body.statements.find(stmt=>ts.isVariableStatement(stmt)&&stmt.declarationList.declarations.some(decl=>decl.name.getText()==='resume' && /^Object\.hasOwn\(prior,['"]pendingStart['"]\)\?prior\.pendingStart:prior\.checkpoint$/.test(flat(decl.initializer))));
  const guard=fn.body.statements.find(stmt=>ts.isIfStatement(stmt)&&flat(stmt.thenStatement)==='returnfalse;' && flat(stmt.expression)==='!Number.isSafeInteger(resume)||resume<0||resume>prior.checkpoint||next.pendingStart<resume');
  if(!binding||!guard||guard.pos<binding.end||fn.body.statements.some(stmt=>stmt!==binding && stmt.pos<guard.pos && /returntrue;/.test(flat(stmt)) && flat(stmt)!=='if(original===null)returntrue;'))issue(file,fn.name.getStart(source),'OFFSET_REGRESSION_UNGUARDED');
}
function s5({sources,cover,issue}){
  for(const [file,{source}] of sources){
    cover(file);
    for(const pos of comments(source))issue(file,pos,'FIRST_PARTY_COMMENT');
  }
}
import {a2,a3,a4,a5,s2} from './boundaries.mjs';
export const implementations={A1:a1,A2:a2,A3:a3,A4:a4,A5:a5,S1:s1,S2:s2,S3:s3,S4:s4,S5:s5};
