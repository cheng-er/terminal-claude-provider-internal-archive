import path from 'node:path';
import {ts,plugin} from './scan.mjs';
import {resolveLocal} from './source-model.mjs';

const dependencies=path.join(import.meta.dirname,'node_modules');
const sdk=path.join(dependencies,'@getpaseo/client/dist/daemon-client.d.ts');
const server=path.join(dependencies,'@getpaseo/plugin/dist/server/contracts.d.ts');
const cache=new WeakMap();
const normalize=file=>file.replaceAll('\\','/');
const erasedType=node=>node?.kind===ts.SyntaxKind.AnyKeyword || node?.kind===ts.SyntaxKind.UnknownKeyword;

export function protectedTypes(sources,root){
  const loaders=new Set([plugin+'sdk.mjs',plugin+'tools/plugin-files/sdk.mjs']);
  if(cache.has(sources))return cache.get(sources);
  const virtual=normalize(path.join(import.meta.dirname,'type-inputs'))+'/';
  const options={allowJs:true,checkJs:true,strict:true,noImplicitAny:true,resolveJsonModule:true,skipLibCheck:true,noEmit:true,
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,moduleResolution:ts.ModuleResolutionKind.Bundler,
    jsx:ts.JsxEmit.ReactJSX,types:['node'],typeRoots:[path.join(dependencies,'@types')],moduleDetection:ts.ModuleDetectionKind.Force};
  const host=ts.createCompilerHost(options);
  const original=host.getSourceFile.bind(host);
  host.getSourceFile=(file,...args)=>{
    const source=sources.get(normalize(file).slice(virtual.length))?.source;
    if(normalize(file).startsWith(virtual) && source)return ts.createSourceFile(file,source.text,options.target,true);
    return original(file,...args);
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
  const program=ts.createProgram([...roots,sdk,server],options,host),checker=program.getTypeChecker();
  function declared(file,name){
    const source=program.getSourceFile(file);
    const module=source && checker.getSymbolAtLocation(source);
    const symbol=module && checker.getExportsOfModule(module).find(s=>s.name===name);
    if(!symbol)throw Error('missing protected type: '+name);
    return checker.getDeclaredTypeOfSymbol(symbol);
  }
  const targets={client:declared(sdk,'DaemonClient'),host:declared(server,'PluginServerContext')};
  function typed(node){
    if(!node)return;
    const source=program.getSourceFile(virtual+node.getSourceFile().fileName);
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
    if(!(ts.isAsExpression(node)||ts.isTypeAssertionExpression(node)||ts.isVariableDeclaration(node)||
        ts.isCallExpression(node)||ts.isNewExpression(node)||ts.isBinaryExpression(node)))return false;
    const n=typed(node);
    if(!n)return false;
    if(ts.isAsExpression(n)||ts.isTypeAssertionExpression(n))return erasedType(n.type) && isProtected(n.expression,kind);
    if(ts.isVariableDeclaration(n))return erasedType(n.type) && isProtected(n.initializer,kind);
    if(ts.isBinaryExpression(n)){
      if(n.operatorToken.kind!==ts.SyntaxKind.EqualsToken)return false;
      const symbol=checker.getSymbolAtLocation(n.left);
      return erasedType(symbol?.valueDeclaration?.type) && isProtected(n.right,kind);
    }
    const signature=checker.getResolvedSignature(n);
    return n.arguments?.some((arg,i)=>erasedType(signature?.parameters[i]?.valueDeclaration?.type) && isProtected(arg,kind))??false;
  }
  function implicitAny(file){
    const source=program.getSourceFile(virtual+file);
    return program.getSemanticDiagnostics(source).filter(diagnostic=>implicitAnyCodes.has(diagnostic.code));
  }
  const result={receiver,erased,implicitAny};
  cache.set(sources,result);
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
