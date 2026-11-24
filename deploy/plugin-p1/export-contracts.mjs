import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ts,dependencies,visit} from './scan.mjs';
import {resolveLocal} from './source-model.mjs';

const contract=fileURLToPath(new URL('./outlet-contract.ts',import.meta.url)).replaceAll('\\','/');
const expectations={
  version:{file:'runtime/host-version-gate.ts',values:['qualifyHost'],checks:[
    'const v:(client:QualificationClient)=>Promise<VersionDecision>=impl.qualifyHost;',
    'type P=Parameters<typeof impl.qualifyHost>;',
    'type N=Assert<P extends [QualificationClient]?([QualificationClient] extends P?true:false):false>;',
    'type Input=Assert<Closed<P[0],QualificationClient>>;',
    'type K=Assert<keyof typeof impl.qualifyHost extends never?true:false>;',
    'type A=Assert<Closed<Awaited<ReturnType<typeof impl.qualifyHost>>,VersionDecision>>;']},
  classifier:{file:'server/error-classification.ts',values:['classifyError'],checks:[
    'const c:(input:unknown)=>DiagnosticCode=impl.classifyError;',
    'type A=Assert<Closed<ReturnType<typeof impl.classifyError>,DiagnosticCode>>;']},
  outlet:{file:'server/diagnostic-outlet.ts',values:['emitDiagnostic','registerDiagnostic','registerReadModel'],checks:[
    'const m:RegisterReadModel=impl.registerReadModel;',
    'const r:RegisterDiagnostic=impl.registerDiagnostic;',
    'const e:(code:DiagnosticCode)=>void=impl.emitDiagnostic;',
    'type A=Assert<Closed<Parameters<typeof impl.emitDiagnostic>[0],DiagnosticCode>>;',
    'type Handler=Parameters<typeof impl.registerDiagnostic>[2];',
    'type D=Awaited<ReturnType<Handler>>;',
    'type B=Assert<Closed<D,DiagnosticDto>>;',
    'type C=Assert<Exclude<keyof D,keyof DiagnosticDto> extends never?true:false>;']}
};
export const requiredContracts={
  S2:{kind:'version',file:'stage/terminal-chat/'+expectations.version.file,fixture:'version.ts',reason:'REQUIRED_VERSION_CONTRACT'},
  S3:{kind:'outlet',file:'stage/terminal-chat/'+expectations.outlet.file,fixture:'outlet.ts',reason:'REQUIRED_OUTLET_CONTRACT'}
};
export function inspectContract(root,kind,issue,sources=new Map(),override){
  const {file,values,checks}=expectations[kind];
  const target=path.resolve(override??path.join(root,'stage/terminal-chat',file)).replaceAll('\\','/');
  if(!ts.sys.fileExists(target)){
    if(kind==='classifier')return;
    throw Error('missing required contract');
  }
  const name=target+'.contract-check.ts';
  const options={allowJs:true,checkJs:true,strict:true,noEmit:true,skipLibCheck:true,resolveJsonModule:true,
    paths:{'@getpaseo/plugin/server':[path.join(import.meta.dirname,'node_modules/@getpaseo/plugin/dist/server/index.d.ts')]},
    types:['node'],typeRoots:[path.join(import.meta.dirname,'node_modules/@types')],
    allowImportingTsExtensions:true,target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,moduleResolution:ts.ModuleResolutionKind.Bundler};
  const host=ts.createCompilerHost(options);
  const source=[
    'import type {DiagnosticCode,DiagnosticDto,QualificationClient,VersionDecision,RegisterDiagnostic,RegisterReadModel} from '+JSON.stringify(contract)+';',
    'import * as impl from '+JSON.stringify('./'+path.posix.basename(target))+';',
    'type Assert<T extends true>=T;',
    'type Closed<T,Allowed>=0 extends (1&T)?false:[T] extends [never]?false:[T] extends [Allowed]?true:false;',
    ...checks].join('\n');
  const original=host.getSourceFile.bind(host);
  host.getSourceFile=(n,...args)=>n===name?ts.createSourceFile(name,source,options.target,true):original(n,...args);
  const consumers=new Set();
  if(kind==='outlet' && !override){
    const reached=new Set(['stage/terminal-chat/'+file]);
    const edges=new Map([...sources].filter(([f])=>f.startsWith('stage/terminal-chat/')).map(([f,{source}])=>[f,
      dependencies(source).map(({spec})=>resolveLocal(sources,f,spec)).filter(Boolean)]));
    let size;
    do{
      size=reached.size;
      for(const [f,targets] of edges)if(!reached.has(f) && targets.some(t=>reached.has(t))){
        reached.add(f);consumers.add(path.resolve(root,f).replaceAll('\\','/'));
      }
    }while(size!==reached.size);
  }
  const program=ts.createProgram([name,target,contract,...consumers],options,host);
  const checker=program.getTypeChecker(),module=checker.getSymbolAtLocation(program.getSourceFile(target));
  const exports=module?checker.getExportsOfModule(module).filter(sym=>{
    const target=sym.flags&ts.SymbolFlags.Alias?checker.getAliasedSymbol(sym):sym;
    return kind==='version'||(target.flags&ts.SymbolFlags.Value);
  }).map(s=>s.name).sort():[];
  const register=module && checker.getExportsOfModule(module).find(sym=>sym.name==='registerDiagnostic');
  if(kind==='outlet' && register){
    const signature=checker.getTypeOfSymbolAtLocation(register,program.getSourceFile(target)).getCallSignatures()[0];
    for(const name of consumers){
      const source=program.getSourceFile(name);
      visit(source,node=>{
        if(!ts.isCallExpression(node)||!signature||checker.getResolvedSignature(node)?.declaration!==signature.declaration)return;
        const handler=node.arguments[2];
        if(!handler)return;
        const signatures=checker.getTypeAtLocation(handler).getCallSignatures();
        const invalid=!signatures.length || signatures.some(sig=>{
          const result=checker.getAwaitedType(checker.getReturnTypeOfSignature(sig));
          return !result || (result.isUnion()?result.types:[result]).some(type=>
            !(type.flags&ts.TypeFlags.Never) && ((type.flags&(ts.TypeFlags.Any|ts.TypeFlags.Unknown)) ||
            type.getProperties().some(prop=>!['code','message'].includes(prop.name) ||
              (checker.getTypeOfSymbolAtLocation(prop,handler).flags&(ts.TypeFlags.Any|ts.TypeFlags.Unknown)))));
        });
        if(invalid)issue(path.relative(root,name).split(path.sep).join('/'),handler.getStart(source),'INVALID_HANDLER_DTO');
      });
    }
  }
  const diagnostics=ts.getPreEmitDiagnostics(program);
  const exportedDeclarations=new Set((module?checker.getExportsOfModule(module):[]).flatMap(symbol=>
    checker.getTypeOfSymbolAtLocation(symbol,program.getSourceFile(target)).getCallSignatures().map(sig=>sig.declaration)));
  for(const diagnostic of diagnostics){
    const f=diagnostic.file?.fileName;
    if(!consumers.has(f)||diagnostic.start===undefined)continue;
    for(let node=ts.getTokenAtPosition(diagnostic.file,diagnostic.start);node;node=node.parent){
      if(!ts.isCallExpression(node))continue;
      const declaration=checker.getResolvedSignature(node)?.declaration;
      if(declaration && exportedDeclarations.has(declaration)){
        issue(path.relative(root,f).split(path.sep).join('/'),diagnostic.start,'INVALID_HANDLER_DTO');
        break;
      }
    }
  }
  const contractDiagnostics=consumers.size
    ?ts.getPreEmitDiagnostics(ts.createProgram([name,target,contract],options,host,program))
    :diagnostics;
  if(exports.join(',')!==[...values].sort().join(',') || contractDiagnostics.length)
    issue('stage/terminal-chat/'+file,0,'INVALID_'+kind.toUpperCase()+'_CONTRACT');
}
