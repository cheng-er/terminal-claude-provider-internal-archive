import path from 'node:path';
import {ts,plugin} from './scan.mjs';
import {resolveLocal} from './source-model.mjs';

const dependencies=path.join(import.meta.dirname,'node_modules');
const sdk=path.join(dependencies,'@getpaseo/client/dist/daemon-client.d.ts');
const server=path.join(dependencies,'@getpaseo/plugin/dist/server/contracts.d.ts');
const cache=new WeakMap();
const normalize=file=>file.replaceAll('\\','/');
const erasedType=node=>node?.kind===ts.SyntaxKind.AnyKeyword || node?.kind===ts.SyntaxKind.UnknownKeyword;

export function protectedTypes(sources){
  const loaders=new Set([plugin+'sdk.mjs',plugin+'tools/plugin-files/sdk.mjs']);
  if(cache.has(sources))return cache.get(sources);
  const virtual=normalize(path.join(import.meta.dirname,'type-inputs'))+'/';
  const options={allowJs:true,checkJs:true,strict:true,skipLibCheck:true,noEmit:true,
    target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,moduleResolution:ts.ModuleResolutionKind.Bundler,
    jsx:ts.JsxEmit.Preserve,types:[],moduleDetection:ts.ModuleDetectionKind.Force};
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
      if(spec==='@getpaseo/plugin/server')return {resolvedFileName:normalize(server)};
      const local=resolveLocal(sources,importer,spec);
      if(local)return {resolvedFileName:virtual+local};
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
  const result={receiver,erased};
  cache.set(sources,result);
  return result;
}
