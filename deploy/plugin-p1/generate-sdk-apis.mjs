import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ts} from './scan.mjs';

const lock=JSON.parse(fs.readFileSync(new URL('../../stage/terminal-chat/package-lock.json',import.meta.url)));
const targetVersion=lock.packages[''].dependencies['@getpaseo/client'];
const root=path.resolve(process.argv[2]??'.');
for(const pkg of ['@getpaseo/client','@getpaseo/protocol']){
  const key='node_modules/'+pkg;
  const installed=JSON.parse(fs.readFileSync(path.join(root,key,'package.json')));
  if(installed.version!==lock.packages[key].version || installed.version!==targetVersion)throw Error('SDK_DECLARATION_VERSION: '+pkg);
}
const declaration=path.join(root,'node_modules/@getpaseo/client/dist/daemon-client.d.ts');
const program=ts.createProgram([declaration],{module:ts.ModuleKind.NodeNext,strict:true,skipLibCheck:true,noEmit:true});
const checker=program.getTypeChecker(),source=program.getSourceFile(declaration);
const client=source.statements.find(s=>ts.isClassDeclaration(s)&&s.name?.text==='DaemonClient');
function variants(t){return t?.isUnion()?t.types:t?[t]:[];}
function field(type,name){
  const prop=checker.getPropertyOfType(type,name);
  return prop&&checker.getTypeOfSymbolAtLocation(prop,client);
}
const infoMethod=client.members.find(m=>m.name?.getText()==='getLastServerInfoMessage');
const serverInfo=checker.getNonNullableType(checker.getReturnTypeOfSignature(checker.getSignatureFromDeclaration(infoMethod)));
function hostVersion(t){
  return variants(field(t,'version')).some(v=>v.flags & ts.TypeFlags.StringLike);
}
function versioned(type){
  return variants(type).some(variant=>hostVersion(variant) ||
    variants(field(variant,'payload')).some(payload=>hostVersion(payload) || (field(payload,'status') && checker.isTypeAssignableTo(serverInfo,payload))));
}
const methods=[],subscriptions=new Set();
for(const member of client.members){
  if(!ts.isMethodDeclaration(member)||member.modifiers?.some(m=>m.kind===ts.SyntaxKind.PrivateKeyword))continue;
  const sig=checker.getSignatureFromDeclaration(member);
  for(const parameter of sig.parameters){
    const type=checker.getTypeOfSymbolAtLocation(parameter,member);
    for(const callback of type.getCallSignatures()){
      const arg=callback.parameters[0];
      if(arg&&versioned(checker.getTypeOfSymbolAtLocation(arg,member)))subscriptions.add(member.name.getText());
    }
  }
  if(versioned(checker.getAwaitedType(checker.getReturnTypeOfSignature(sig))))methods.push(member.name.getText());
}
const outbound=source.statements.filter(ts.isImportDeclaration)
  .flatMap(s=>s.importClause?.namedBindings?.elements??[]).find(e=>e.name.text==='SessionOutboundMessage');
const messages=checker.getDeclaredTypeOfSymbol(checker.getAliasedSymbol(checker.getSymbolAtLocation(outbound.name)));
const events=variants(messages).filter(versioned).flatMap(type=>variants(field(type,'type')).map(t=>t.value)).filter(Boolean);
const list={version:lock.packages['node_modules/@getpaseo/client'].version,methods:[...new Set(methods)].sort(),events:[...new Set(events)].sort(),subscriptions:[...subscriptions].sort()};
if(!list.methods.includes('getDaemonStatus')||!list.methods.includes('getLastServerInfoMessage')||!list.events.includes('status'))
  throw Error('SDK_DECLARATIONS_INCOMPLETE: '+JSON.stringify(list));
const bytes=JSON.stringify(list,null,2)+'\n';
const out=fileURLToPath(new URL('./sdk-version-apis.json',import.meta.url));
if(process.argv.includes('--check')){if(fs.readFileSync(out,'utf8')!==bytes)throw Error('SDK_API_LIST_STALE');}
else fs.writeFileSync(out,bytes);
