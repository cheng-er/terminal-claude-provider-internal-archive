import fs from 'node:fs';
import path from 'node:path';
import {isBuiltin} from 'node:module';
import {ts,plugin,visit,dependencies,comments,filesIn,sha} from './scan.mjs';
import {sdkEdges} from './sdk-edges.mjs';
import {references,valueReference} from './boundary-references.mjs';
import {resolveLocal,symbols} from './source-model.mjs';
import {resourceOrigins} from './resource-origins.mjs';
import {restricted} from './restricted-primitives.mjs';
import {earlyVerifierReturns,loaderProof} from './verified-loader.mjs';
import {issueNode} from './finding-site.mjs';

const suffixes=['','.ts','.tsx','.mjs','.js','.cts','.mts','/index.ts','/index.tsx','/index.mjs','/index.js'];
function zone(file,bundle) {
  const name=file.slice(bundle.length);
  return /^index\.(client|server)\.[^.]+$/.exec(name)?.[1] ?? /^(shared|server|client)\//.exec(name)?.[1];
}
function a1({root,sources,cover,issue,approved}){
  const roots=new Map();
  const resource=resourceOrigins(sources);
  function bundle(file){
    let dir=path.posix.dirname(file);
    while((dir+'/').startsWith(plugin) && dir+'/'!==plugin){
      if(!roots.has(dir))roots.set(dir,Boolean(root && fs.existsSync(path.join(root,dir,'paseo-plugin.json'))));
      if(roots.get(dir))return dir+'/';
      dir=path.posix.dirname(dir);
    }
    return plugin;
  }
  const zoneOf=file=>zone(file,bundle(file));
  const queue=[...sources.keys()].filter(file=>file.startsWith(plugin) && /^index\.(server|client)\./.test(file.slice(bundle(file).length))).map(file=>[file]);
  if(root&&fs.existsSync(path.join(root,'deploy/candidate-manifest.json'))){
    for(const [file,{source}] of sources){
      if(!file.startsWith(plugin))continue;
      for(const {spec} of dependencies(source)){
        if(!spec?.startsWith('.'))continue;
        const base=path.posix.join(path.posix.dirname(file),spec);
        if(!base.startsWith(plugin))continue;
        const options=suffixes.map(ext=>base+ext);
        if(base.endsWith('.js'))options.push(base.slice(0,-3)+'.ts',base.slice(0,-3)+'.tsx');
        if(options.some(name=>sources.has(name)||fs.existsSync(path.join(root,name))))continue;
        const deleted=options.find(name=>approved?.(name));
        if(deleted){cover(file);issue(deleted,0,'MISSING_DEPENDENCY',[file,deleted]);}
      }
    }
  }
  const connected=new Set(queue.map(chain=>chain[0]));
  const orphans=[...sources.keys()].filter(file=>file.startsWith(plugin)&&zoneOf(file)&&!connected.has(file));
  const seen=new Set();
  for(let index=0;index<queue.length || orphans.length;index++) {
    if(index===queue.length){
      const orphan=orphans.shift();
      queue.push([orphan]);
    }
    const chain=queue[index],file=chain.at(-1);
    if(seen.has(file))continue;
    seen.add(file);cover(file);
    const source=sources.get(file).source,side=zoneOf(file);
    const edges=dependencies(source);
    const ref=references(source);
    visit(source,node=>{
      if(ts.isCallExpression(node)){
        const arg=ref.requireArg(node)?.arg??(resource.has(node.expression,'require')?node.arguments[0]:null);
        if(arg && ts.isStringLiteralLike(arg))edges.push({node:arg,spec:arg.text});
      }
      for(const doc of node.jsDoc??[])visit(doc,type=>{
        if(ts.isImportTypeNode(type) && ts.isStringLiteralLike(type.argument.literal))edges.push({node:type,spec:type.argument.literal.text});
      });
    });
    for(const entry of source.referencedFiles)edges.push({node:{getStart:()=>entry.pos},spec:entry.fileName});
    for(const {node,spec} of edges){
      const fail=reason=>issue(file,node.getStart(source),reason,chain,node.getEnd?.());
      if(spec===null)continue;
      if(spec.startsWith('.')){
        const base=path.posix.normalize(path.posix.join(path.posix.dirname(file),spec));
        const target=suffixes.map(suffix=>base+suffix).find(name=>sources.has(name)) ??
          (/\.js$/.test(base)?[base.slice(0,-3)+'.ts',base.slice(0,-3)+'.tsx'].find(name=>sources.has(name)):null);
        if(!target || !target.startsWith(plugin)){
          const deleted=suffixes.map(suffix=>base+suffix).find(name=>approved?.(name));
          if(deleted)issue(deleted,0,'MISSING_DEPENDENCY',[...chain,deleted]);
          else fail('UNRESOLVED_OR_EXTERNAL');
          continue;
        }
        if(bundle(file)!==bundle(target)||!['shared',side].includes(zoneOf(target))){issue(file,node.getStart(source),'BUNDLE_BOUNDARY',[...chain,target],node.getEnd?.());continue;}
        queue.push([...chain,target]);
      } else {
        const common=['zod','@getpaseo/plugin'],client=['react','react-native','@getpaseo/plugin/client','@getpaseo/plugin/client/ui'],server=['@getpaseo/plugin/server','@getpaseo/plugin/server/acp','@getpaseo/plugin/server/provider'];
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
const fixedLoader=plugin+'tools/plugin-files/sdk.mjs';
const cliLoader=plugin+'native-cli-admission.mjs';
const sdkVerifier=source=>source?.statements.find(stmt=>ts.isFunctionDeclaration(stmt)&&
  stmt.name?.text==='readSdkArtifact'&&stmt.modifiers?.some(modifier=>modifier.kind===ts.SyntaxKind.ExportKeyword));
function s1({root,sources,cover,issue,uncertain,historical,operatorCli}){
  const file=historical?plugin+'sdk.mjs':fixedLoader;
  const model=symbols(sources);
  const rootSymbols=new Set();
  const rootFiles=[fixedLoader,plugin+'sdk.mjs',plugin+'sdk-artifact.mjs',plugin+'tools/plugin-files/sdk-artifact.mjs'];
  for(const file of rootFiles){
    const source=sources.get(file)?.source;
    const module=source && model.checker.getSymbolAtLocation(source);
    for(const exported of module?model.checker.getExportsOfModule(module):[]){
      if(['artifactRoot','manifestFile','artifactManifest'].includes(exported.name)){
        rootSymbols.add(exported.flags&ts.SymbolFlags.Alias?model.checker.getAliasedSymbol(exported):exported);
      }
    }
  }
  const reverseImports=new Map();
  if(rootSymbols.size){
    for(const [name,{source}] of sources){
      for(const {spec} of dependencies(source)){
        const target=resolveLocal(sources,name,spec);
        if(!target)continue;
        if(!reverseImports.has(target))reverseImports.set(target,[]);
        reverseImports.get(target).push(name);
      }
    }
  }
  const rootUsers=new Set(rootFiles);
  const queue=[...rootFiles];
  while(queue.length){
    const current=queue.pop();
    for(const importer of reverseImports.get(current)??[]){
      if(!rootUsers.has(importer)){rootUsers.add(importer);queue.push(importer);}
    }
  }
  const dynamicOriginRe=/\b(?:eval|Worker|Function|globalThis|vm|worker_threads)\b|\\u/;
  const requireRe=/\b(?:require|createRequire|module|globalThis|Reflect)\b|\\u/;
  const fsPathRe=/\b(?:fs|path)\b|\\u/;
  for(const [name,{source}] of sources)if(name.startsWith(plugin)){
    if(!historical && operatorCli?.(name))continue;
    cover(name);
    if(name===file)continue;
    const fail=(node,reason)=>issueNode(issue,name,source,node,reason);
    if(historical){sdkEdges(sources,name,source,fail,{sdkOnly:true});continue;}
    if(name===plugin+'sdk-artifact.mjs')for(const bypass of earlyVerifierReturns(sdkVerifier(source)))fail(bypass,'SDK_VERIFIER_EARLY_RETURN');
    if(name===cliLoader)continue;
    sdkEdges(sources,name,source,fail,{sdkOnly:true});
    const ref=references(source);
    const text=source.text;
    const checkDynamic=dynamicOriginRe.test(text);
    const checkRequire=requireRe.test(text);
    const checkFsPath=fsPathRe.test(text);
    const checkRoots=rootSymbols.size>0 && rootUsers.has(name);
    visit(source,node=>{
      if(restricted(node,ref))fail(node,'RESTRICTED_PRIMITIVE');
      if(ts.isImportDeclaration(node)||ts.isExportDeclaration(node)){
        const spec=node.moduleSpecifier?.text;
        if(['vm','node:vm'].includes(spec))fail(node,'DYNAMIC_LOAD_CAPABILITY');
        if(['worker_threads','node:worker_threads'].includes(spec) &&
           (node.importClause?.namedBindings?.elements??node.exportClause?.elements??[]).some(el=>(el.propertyName??el.name).text==='Worker'))fail(node,'DYNAMIC_LOAD_CAPABILITY');
        if(spec && [fixedLoader,plugin+'sdk.mjs'].includes(path.posix.normalize(path.posix.join(path.posix.dirname(name),spec))) &&
           (node.importClause?.namedBindings?.elements??node.exportClause?.elements??[]).some(el=>(el.propertyName??el.name).text==='loadSdkFrom'||(el.propertyName??el.name).text==='artifactRoot'))fail(node,'UNBOUND_SDK_ROOT');
      }
      if(checkDynamic && (ts.isIdentifier(node) && valueReference(node) || ts.isPropertyAccessExpression(node)||ts.isElementAccessExpression(node))){
        if([...ref.origins(node)].some(origin=>/^(?:(?:globalThis\.)?(?:eval|Worker|Function)|node:vm(?:\..*)?|node:worker_threads\.Worker)$/.test(origin)))fail(node,'DYNAMIC_LOAD_CAPABILITY');
      }
      if(checkRoots){
        if(ts.isIdentifier(node) && (valueReference(node)||ts.isImportSpecifier(node.parent)||ts.isExportSpecifier(node.parent)) &&
            rootSymbols.has(model.symbol(node)))fail(node,'SDK_ROOT_OUTSIDE_LOADER');
        if((ts.isPropertyAccessExpression(node)||ts.isElementAccessExpression(node)) &&
            rootSymbols.has(model.symbol(ts.isPropertyAccessExpression(node)?node.name:node.argumentExpression)))fail(node,'SDK_ROOT_OUTSIDE_LOADER');
      }
      let paths=[];
      if(ts.isImportDeclaration(node)||ts.isExportDeclaration(node))paths=[node.moduleSpecifier];
      if(ts.isCallExpression(node)){
        const callee=node.expression;
        if(checkRequire){
          if((ts.isPropertyAccessExpression(callee)&&callee.name.text==='bind' && ref.imports.requires(callee.expression)) ||
             (ts.isPropertyAccessExpression(callee)&&node.arguments.some(a=>ref.imports.requires(a)) && !ref.model.declaration(callee)))
            fail(node,'UNRESOLVED_LOAD_TARGET');
        }
        const required=checkRequire?ref.requireArg(node):undefined;
        const arg=required?required.arg:node.arguments[0];
        if((required||callee.kind===ts.SyntaxKind.ImportKeyword) && (!arg || !ts.isStringLiteralLike(arg)))fail(node,'UNRESOLVED_LOAD_TARGET');
        if(required && arg && ts.isStringLiteralLike(arg) && /^(?:@getpaseo\/|(?:node:)?vm$)/.test(arg.text))fail(node,'DYNAMIC_LOAD_CAPABILITY');
        if(callee.kind===ts.SyntaxKind.ImportKeyword)paths=[node.arguments[0]];
        if(required)paths=[required.arg];
        if(checkFsPath){
          const names=[...ref.origins(callee)];
          if(names.some(n=>/^node:fs(?:[./]|$)/.test(n)))paths=[node.arguments[0]];
          if(names.some(n=>/^node:path(?:[./]|$)/.test(n)))paths=[...node.arguments];
        }
      }
      if(ts.isNewExpression(node) && node.expression.getText(source)==='URL' && !ref.model.declaration(node.expression))
        paths=[node.arguments?.[0]];
      if(paths.some(arg=>arg && /(?:^|\/)(?:sdk(?:\/|$)|vendor\/node_modules(?:\/|$))/.test(ref.path(arg))))
        fail(node,'SDK_ROOT_OUTSIDE_LOADER');
    });
  }
  if(!sources.has(file)){uncertain(file,0,'MISSING_SDK_LOADER');return;}
  cover(file);
  const source=sources.get(file).source;
  const imports=source.statements.filter(ts.isImportDeclaration);
  const trusted=imports.find(stmt=>['./sdk-artifact.mjs','./vendor-version.mjs'].includes(stmt.moduleSpecifier.text) && stmt.importClause?.namedBindings?.elements?.some(el=>(el.propertyName??el.name).text==='readSdkArtifact'));
  const loads=[];
  visit(source,node=>{
    if(ts.isCallExpression(node) && node.expression.kind===ts.SyntaxKind.ImportKeyword)loads.push(node);
    if(ts.isImportDeclaration(node) && /(?:\/dist\/|\/node_modules\/)/.test(node.moduleSpecifier.text))issue(file,node.getStart(source),'EAGER_SDK');
  });
  if(!loads.length){issue(file,null,'NO_VERIFIED_LOADER');return;}
  const dir=path.join(root,plugin),manifestName=plugin+'sdk/manifest.json';
  if(!fs.existsSync(path.join(root,manifestName))){for(const load of loads)issueNode(issue,file,source,load,'LOAD_BEFORE_VERIFY');issue(manifestName,0,'MISSING_SDK_MANIFEST');return;}
  const manifest=JSON.parse(fs.readFileSync(path.join(root,manifestName),'utf8'));
  const inspect=loaderProof(source,trusted,Array.isArray(manifest.entries)?manifest.entries:[]);
  for(const load of loads){
    const proof=inspect(load);
    if(!proof.verified)issueNode(issue,file,source,load,'LOAD_BEFORE_VERIFY');
    if(proof.fromEnvironment)issueNode(issue,file,source,load,'UNBOUND_SDK_ROOT');
  }
  const {generatedAt,...content}=manifest;
  const expected=Object.keys(manifest.files??{}).sort(),actual=[];
  filesIn(path.join(dir,'sdk'),'',name=>name==='manifest.json',actual);
  const verifierFile=trusted && plugin+trusted.moduleSpecifier.text.slice(2);
  const verifier=sources.get(verifierFile)?.source;
  const lock=fs.readFileSync(path.join(dir,'package-lock.json'));
  const packages=JSON.parse(lock).packages;
  const verification=sdkVerifier(verifier);
  const anchor=sha(canonical(content));
  const anchored=verifier?.statements.some(stmt=>ts.isVariableStatement(stmt) &&
    stmt.declarationList.declarations.some(decl=>decl.name.text==='ARTIFACT_MANIFEST_ANCHOR' && decl.initializer?.text===anchor));
  if(!verification || !anchored){
    issue(manifestName,null,'SDK_ANCHOR');
    issue(verifierFile??file,null,'SDK_ANCHOR');
  }
  const listed=new Set(expected),present=new Set(actual);
  if(manifest.schema!==1 || manifest.kind!=='terminal-claude-sdk-artifact' || !expected.length ||
      manifest.fileCount!==expected.length || expected.length!==present.size || expected.some(name=>!present.has(name)) ||
      !Array.isArray(manifest.entries) || !manifest.entries.length || manifest.entries.some(key=>!listed.has(key))){
    issue(manifestName,null,'SDK_FILE_SET');
    for(const name of new Set([...actual,...expected])){
      if(listed.has(name)!==present.has(name) && !name.split('/').some(p=>!p||p==='.'||p==='..') &&
          !/[:\\\\]/.test(name))issue(plugin+'sdk/'+name,null,'SDK_FILE_SET');
    }
  }
  const locked=pkg=>{
    const record=packages?.['node_modules/'+pkg.name];
    return record && record.version===pkg.version && record.integrity===pkg.integrity;
  };
  if(manifest.lockfile?.sha256!==sha(lock) || manifest.clientVersion!==packages?.['node_modules/@getpaseo/client']?.version ||
      !manifest.packages?.length || !manifest.packages.every(locked)){
    issue(plugin+'package-lock.json',null,'SDK_LOCK');
    issue(manifestName,null,'SDK_LOCK');
  }
  for(const name of actual){
    if(manifest.files?.[name]===sha(fs.readFileSync(path.join(dir,'sdk',name))))continue;
    issue(plugin+'sdk/'+name,null,'SDK_BYTES');
    issue(manifestName,null,'SDK_BYTES');
  }
}
import {s3} from './diagnostic-boundary.mjs';
function s5({root,sources,cover,issue}){
  const vendor=plugin+'vendor/';
  const manifest=path.join(root,vendor,'VERSION.json');
  const files=fs.existsSync(manifest)?JSON.parse(fs.readFileSync(manifest,'utf8')).files:undefined;
  for(const [file,{source}] of sources){
    cover(file);
    if(file.startsWith(vendor)){
      const digest=files?.[file.slice(vendor.length)];
      if(typeof digest==='string' && sha(fs.readFileSync(path.join(root,file)))===digest)continue;
    }
    if(!source.text.includes('//')&&!source.text.includes('/*')&&!source.text.startsWith('#!'))continue;
    for(const pos of comments(source))issue(file,pos,'FIRST_PARTY_COMMENT');
  }
}
import {a2,a3,a4,a5,s2} from './boundaries.mjs';
import {classify} from './plugin-graph.mjs';
import {checkImplicitAny} from './protected-types.mjs';
export const implementations={A1:a1,A2:a2,A3:a3,A4:a4,A5:a5,S1:s1,S2:s2,S3:s3,S5:s5,IMPLICIT_ANY:checkImplicitAny,UNCLASSIFIED_MODULE:classify};
