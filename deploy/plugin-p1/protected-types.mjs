import fs from 'node:fs';
import path from 'node:path';
import {ts,plugin} from './scan.mjs';
import {resolveLocal} from './source-model.mjs';

const dependencies=path.join(import.meta.dirname,'node_modules');
const normalizedDeps=dependencies.replaceAll('\\','/').toLowerCase()+'/';
const sdk=path.join(dependencies,'@getpaseo/client/dist/daemon-client.d.ts');
const server=path.join(dependencies,'@getpaseo/plugin/dist/server/contracts.d.ts');
const RACY_NS=100_000_000n;
const nowNs=()=>BigInt(Date.now())*1_000_000n;
const statMatch=(a,b)=>Boolean(a&&b)&&b.ino!==0n&&!b.isSymbolicLink()&&
  a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs&&a.nlink===b.nlink&&
  a.cachedAtNs-(b.mtimeNs>b.ctimeNs?b.mtimeNs:b.ctimeNs)>=RACY_NS;
let cache=new WeakMap();
const libSourceCache=new Map();
const libExistsCache=new Map();
const libDirCache=new Map();
const libRealpathCache=new Map();
const depStats=new Map();
const depMissing=new Set();
let lastProgram;
function resetDepCache(){
  cache=new WeakMap();
  libSourceCache.clear();
  libExistsCache.clear();
  libDirCache.clear();
  libRealpathCache.clear();
  depStats.clear();
  depMissing.clear();
  lastProgram=undefined;
}
function validateDepCache(){
  for(const [key,entry] of depStats){
    const st=fs.lstatSync(entry.file,{bigint:true,throwIfNoEntry:false});
    if(!st||!statMatch(entry,st)){resetDepCache();return;}
  }
  for(const file of depMissing){
    if(fs.lstatSync(file,{throwIfNoEntry:false})!==undefined){resetDepCache();return;}
  }
}
function recordDepStat(key,file,st){
  if(!st||st.ino===0n||st.isSymbolicLink())return false;
  depStats.set(key,{file,dev:st.dev,ino:st.ino,size:st.size,mtimeNs:st.mtimeNs,ctimeNs:st.ctimeNs,nlink:st.nlink,cachedAtNs:nowNs()});
  return true;
}
const normalize=file=>file.replaceAll('\\','/');
const inDeps=file=>normalize(file).toLowerCase().startsWith(normalizedDeps);
const erasedType=node=>node?.kind===ts.SyntaxKind.AnyKeyword || node?.kind===ts.SyntaxKind.UnknownKeyword;
const nonProtectedKinds=new Set([
  ts.SyntaxKind.StringLiteral,ts.SyntaxKind.NoSubstitutionTemplateLiteral,ts.SyntaxKind.NumericLiteral,
  ts.SyntaxKind.BigIntLiteral,ts.SyntaxKind.RegularExpressionLiteral,ts.SyntaxKind.TrueKeyword,
  ts.SyntaxKind.FalseKeyword,ts.SyntaxKind.NullKeyword,ts.SyntaxKind.TemplateExpression,
  ts.SyntaxKind.ArrowFunction,ts.SyntaxKind.FunctionExpression,ts.SyntaxKind.ArrayLiteralExpression,
  ts.SyntaxKind.PrefixUnaryExpression,ts.SyntaxKind.VoidExpression,ts.SyntaxKind.TypeOfExpression,
  ts.SyntaxKind.DeleteExpression
]);
const nonProtectedBinaryOps=new Set([
  ts.SyntaxKind.PlusToken,ts.SyntaxKind.MinusToken,ts.SyntaxKind.AsteriskToken,ts.SyntaxKind.SlashToken,
  ts.SyntaxKind.PercentToken,ts.SyntaxKind.AsteriskAsteriskToken,ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.GreaterThanToken,ts.SyntaxKind.LessThanEqualsToken,ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.EqualsEqualsToken,ts.SyntaxKind.ExclamationEqualsToken,ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,ts.SyntaxKind.InKeyword,ts.SyntaxKind.InstanceOfKeyword,
  ts.SyntaxKind.AmpersandToken,ts.SyntaxKind.BarToken,ts.SyntaxKind.CaretToken,
  ts.SyntaxKind.LessThanLessThanToken,ts.SyntaxKind.GreaterThanGreaterThanToken,ts.SyntaxKind.GreaterThanGreaterThanGreaterThanToken
]);
function canBeProtectedArg(node){
  if(!node||nonProtectedKinds.has(node.kind))return false;
  if(ts.isBinaryExpression(node)&&nonProtectedBinaryOps.has(node.operatorToken.kind))return false;
  if(ts.isIdentifier(node)&&node.text==='undefined')return false;
  return true;
}

export function protectedTypes(sources,root){
  const loaders=new Set([plugin+'sdk.mjs',plugin+'tools/plugin-files/sdk.mjs']);
  validateDepCache();
  if(cache.has(sources))return cache.get(sources);
  const virtual=normalize(path.join(import.meta.dirname,'type-inputs'))+'/';
  const options={allowJs:true,checkJs:true,strict:true,noImplicitAny:true,resolveJsonModule:true,skipLibCheck:true,noEmit:true,
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,moduleResolution:ts.ModuleResolutionKind.Bundler,
    jsx:ts.JsxEmit.ReactJSX,types:['node'],typeRoots:[path.join(dependencies,'@types')],moduleDetection:ts.ModuleDetectionKind.Force};
  const host=ts.createCompilerHost(options);
  const original=host.getSourceFile.bind(host);
  const origFileExists=host.fileExists.bind(host);
  const origDirExists=host.directoryExists?.bind(host);
  const origRealpath=host.realpath?.bind(host);
  let cacheable=true;
  host.fileExists=file=>{
    if(inDeps(file)){
      const key=normalize(file).toLowerCase();
      if(libExistsCache.has(key))return libExistsCache.get(key);
      const exists=origFileExists(file);
      if(exists){
        const st=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
        if(st&&recordDepStat('e:'+key,file,st))libExistsCache.set(key,true);
        else cacheable=false;
      }else{
        depMissing.add(file);
        libExistsCache.set(key,false);
      }
      return exists;
    }
    return origFileExists(file);
  };
  if(origDirExists)host.directoryExists=dir=>{
    if(inDeps(dir)){
      const key=normalize(dir).toLowerCase();
      if(libDirCache.has(key))return libDirCache.get(key);
      const exists=origDirExists(dir);
      if(exists){
        const st=fs.lstatSync(dir,{bigint:true,throwIfNoEntry:false});
        if(st&&recordDepStat('d:'+key,dir,st))libDirCache.set(key,true);
        else cacheable=false;
      }else{
        depMissing.add(dir);
        libDirCache.set(key,false);
      }
      return exists;
    }
    return origDirExists(dir);
  };
  if(origRealpath)host.realpath=file=>{
    if(inDeps(file)){
      const key=normalize(file).toLowerCase();
      if(libRealpathCache.has(key))return libRealpathCache.get(key);
      const real=origRealpath(file);
      const st=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
      if(st&&recordDepStat('r:'+key,file,st))libRealpathCache.set(key,real);
      else cacheable=false;
      return real;
    }
    return origRealpath(file);
  };
  host.getSourceFile=(file,...args)=>{
    const norm=normalize(file);
    if(norm.startsWith(virtual)){
      const source=sources.get(norm.slice(virtual.length))?.source;
      if(source)return ts.createSourceFile(file,source.text,options.target,true);
    }
    if(inDeps(norm)){
      const key=norm.toLowerCase();
      const before=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
      const cached=libSourceCache.get(key);
      if(cached&&before&&statMatch(cached,before))return cached.sf;
      const sf=original(file,...args);
      const after=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
      if(sf&&before&&after&&!before.isSymbolicLink()&&before.isFile()&&
         before.dev===after.dev&&before.ino===after.ino&&before.size===after.size&&
         before.mtimeNs===after.mtimeNs&&before.ctimeNs===after.ctimeNs&&before.nlink===after.nlink){
        const meta={file,dev:after.dev,ino:after.ino,size:after.size,mtimeNs:after.mtimeNs,ctimeNs:after.ctimeNs,nlink:after.nlink,cachedAtNs:nowNs()};
        depStats.set('s:'+key,meta);
        libSourceCache.set(key,{...meta,sf});
      }else{
        cacheable=false;
      }
      return sf;
    }
    const before=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
    const sf=original(file,...args);
    const after=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
    if(sf&&before&&after&&!before.isSymbolicLink()&&before.isFile()&&
       before.dev===after.dev&&before.ino===after.ino&&before.size===after.size&&
       before.mtimeNs===after.mtimeNs&&before.ctimeNs===after.ctimeNs&&before.nlink===after.nlink){
      depStats.set('x:'+norm.toLowerCase(),{file,dev:after.dev,ino:after.ino,size:after.size,mtimeNs:after.mtimeNs,ctimeNs:after.ctimeNs,nlink:after.nlink,cachedAtNs:nowNs()});
    }else if(sf){
      cacheable=false;
    }
    return sf;
  };
  const resolutions=ts.createModuleResolutionCache(import.meta.dirname,host.getCanonicalFileName,options);
  host.resolveModuleNames=(specs,file)=>specs.map(spec=>{
    const name=normalize(file);
    if(name.startsWith(virtual)){
      const importer=name.slice(virtual.length);
      const target=path.posix.join(path.posix.dirname(importer),spec);
      if(spec==='@getpaseo/client' || (spec.startsWith('.') && loaders.has(target)))return {resolvedFileName:normalize(sdk)};
      if(spec==='@getpaseo/plugin/server')return {resolvedFileName:normalize(path.join(path.dirname(server),'index.d.ts'))};
      const local=resolveLocal(sources,importer,spec);
      if(local)return {resolvedFileName:virtual+local};
      if(root && spec.startsWith('.') && target.startsWith(plugin) && target.endsWith('.json')){
        const json=normalize(path.resolve(root,target));
        if(ts.sys.fileExists(json))return {resolvedFileName:json,extension:ts.Extension.Json};
      }
      if(spec.startsWith('.'))return undefined;
    }
    return ts.resolveModuleName(spec,file,options,host,resolutions).resolvedModule;
  });
  const roots=[...sources.keys()].filter(n=>n.startsWith(plugin)).map(n=>virtual+n);
  const program=ts.createProgram([...roots,sdk,server],options,host,lastProgram),checker=program.getTypeChecker();
  lastProgram=cacheable?program:undefined;
  function declared(file,name){
    const source=program.getSourceFile(file);
    const module=source && checker.getSymbolAtLocation(source);
    const symbol=module && checker.getExportsOfModule(module).find(s=>s.name===name);
    if(!symbol)throw Error('missing protected type: '+name);
    return checker.getDeclaredTypeOfSymbol(symbol);
  }
  const targets={client:declared(sdk,'DaemonClient'),host:declared(server,'PluginServerContext')};
  const sourceMap=new WeakMap();
  const signatureErasedParams=new WeakMap();
  const callErasedCache=new WeakMap();
  function typedSource(sf){
    if(sourceMap.has(sf))return sourceMap.get(sf);
    const found=program.getSourceFile(virtual+sf.fileName)??null;
    sourceMap.set(sf,found);
    return found;
  }
  function typed(node){
    if(!node)return;
    const source=typedSource(node.getSourceFile());
    if(!source)return;
    const start=node.getStart(),end=node.end;
    for(let n=ts.getTokenAtPosition(source,start);n && n.end<=end;n=n.parent){
      if(n.kind===node.kind && n.end===end && n.getStart()===start)return n;
    }
  }
  function isProtected(node,kind){
    if(!node)return false;
    const type=checker.getNonNullableType(checker.getTypeAtLocation(node));
    if(type.flags&(ts.TypeFlags.Any|ts.TypeFlags.Unknown|ts.TypeFlags.Never))return false;
    return checker.isTypeAssignableTo(type,targets[kind]);
  }
  function receiver(node,kind){
    const n=typed(node);
    if(!n)return false;
    return isProtected(ts.isBindingElement(n)?n.parent:n.expression,kind);
  }
  function erased(node,kind){
    if(ts.isAsExpression(node)||ts.isTypeAssertionExpression(node)){
      if(!erasedType(node.type)||!canBeProtectedArg(node.expression))return false;
      const n=typed(node);
      return Boolean(n && isProtected(n.expression,kind));
    }
    if(ts.isVariableDeclaration(node)){
      if(!node.type || !node.initializer || !erasedType(node.type) || !canBeProtectedArg(node.initializer))return false;
      const n=typed(node);
      return Boolean(n && isProtected(n.initializer,kind));
    }
    if(ts.isBinaryExpression(node)){
      if(node.operatorToken.kind!==ts.SyntaxKind.EqualsToken || !canBeProtectedArg(node.right))return false;
      const n=typed(node);
      if(!n)return false;
      const symbol=checker.getSymbolAtLocation(n.left);
      return erasedType(symbol?.valueDeclaration?.type) && isProtected(n.right,kind);
    }
    if(ts.isCallExpression(node)||ts.isNewExpression(node)){
      if(!node.arguments?.length)return false;
      let cached=callErasedCache.get(node);
      if(cached===undefined){
        if(!node.arguments.some(canBeProtectedArg)){
          callErasedCache.set(node,null);
          return false;
        }
        const n=typed(node);
        if(!n){
          callErasedCache.set(node,null);
          return false;
        }
        const signature=checker.getResolvedSignature(n);
        if(!signature){
          callErasedCache.set(node,null);
          return false;
        }
        let indices=signatureErasedParams.get(signature);
        if(indices===undefined){
          indices=[];
          const params=signature.parameters;
          for(let i=0;i<params.length;i++)if(erasedType(params[i]?.valueDeclaration?.type))indices.push(i);
          signatureErasedParams.set(signature,indices);
        }
        cached=indices.length?{n,indices}:null;
        callErasedCache.set(node,cached);
      }
      if(!cached)return false;
      for(const i of cached.indices){
        if(i<cached.n.arguments.length && canBeProtectedArg(node.arguments[i]) && isProtected(cached.n.arguments[i],kind))return true;
      }
      return false;
    }
    return false;
  }
  function implicitAny(file){
    const source=program.getSourceFile(virtual+file);
    return program.getSemanticDiagnostics(source).filter(diagnostic=>implicitAnyCodes.has(diagnostic.code));
  }
  const result={receiver,erased,implicitAny};
  if(cacheable)cache.set(sources,result);
  return result;
}

const implicitAnyCodes=new Set([
  2602,7005,7006,7008,7009,7010,7011,7012,7013,7014,7015,7016,7017,7018,7019,
  7020,7022,7023,7024,7025,7026,7031,7032,7033,7034,7039,7052,7053,7055,7057
]);

export function checkImplicitAny({root,sources,cover,issue,unchanged}){
  for(const file of sources.keys()){
    if(!file.startsWith(plugin))continue;
    cover(file);
    if(!/\.tsx?$/.test(file)||unchanged(file))continue;
    for(const diagnostic of protectedTypes(sources,root).implicitAny(file)){
      issue(file,diagnostic.start,'IMPLICIT_ANY');
    }
  }
}
