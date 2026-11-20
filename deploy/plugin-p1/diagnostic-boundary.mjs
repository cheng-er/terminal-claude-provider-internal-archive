import {inspectContract} from './export-contracts.mjs';
import {resolveLocal,protectedTypes} from './source-model.mjs';
import {resourceOrigins} from './resource-origins.mjs';
import path from 'node:path';
import {ts,plugin,visit} from './scan.mjs';
import {references,valueReference} from './boundary-references.mjs';
import {issueNode} from './finding-site.mjs';

export const diagnosticExit=plugin+'server/diagnostic-outlet.ts';
export const classifier=plugin+'server/error-classification.ts';
const logModule=plugin+'logging.mjs';
const registration=new Set(['handle','registerSettings']);
const protocolWriter=plugin+'bridge.mjs';
const output=/^(?:globalThis\.)?(?:console(?:\.|$)|process\.(?:stderr|emitWarning|_rawDebug)(?:\.|$))|^node:(?:console(?:\.|$)|process\.(?:stderr|emitWarning|_rawDebug)(?:\.|$))/;

export function s3({root,sources,cover,issue,operatorCli}){
  const identities=protectedTypes(sources,root),resources=resourceOrigins(sources);
  inspectContract(root,'classifier',issue);
  for(const [file,{source}] of sources){
    if(!file.startsWith(plugin))continue;
    const cli=operatorCli?.(file);
    if(!cli)cover(file);
    if(file===diagnosticExit)continue;
    const ref=references(source);
    const fail=(node,reason)=>{
      const implementsSink=file===logModule && ['DIAGNOSTIC_SINK_OUTSIDE_OUTLET','LOG_FILE_OUTSIDE_OUTLET'].includes(reason);
      if(!cli && !implementsSink)issueNode(issue,file,source,node,reason);
    };
    function checkModule(node){
      if(!node||!ts.isStringLiteralLike(node))return;
      const spec=node.text;
      const bare=spec.split(/[?#]/,1)[0];
      if(bare.startsWith('.') && (path.posix.join(path.posix.dirname(file),bare)===logModule || resolveLocal(sources,file,bare)===logModule))
        issue(file,node.getStart(source),'DIAGNOSTIC_SINK_OUTSIDE_OUTLET');
      if(['console','node:console'].includes(spec))
        fail(node,'DIAGNOSTIC_SINK_OUTSIDE_OUTLET');
    }
    visit(source,node=>{
      if(file!==plugin+'runtime/host-version-gate.ts' && identities.erased(node,'host'))fail(node,'PROTECTED_TYPE_ERASED');
      if(ts.isImportDeclaration(node)||ts.isExportDeclaration(node))checkModule(node.moduleSpecifier);
      if(ts.isExportSpecifier(node) && (node.propertyName??node.name).text==='stderr' &&
          /^(?:node:)?process$/.test(node.parent.parent.moduleSpecifier?.text))fail(node,'DIAGNOSTIC_SINK_OUTSIDE_OUTLET');
      if(ts.isBindingElement(node) && [...ref.origins(node.name)].some(key=>output.test(key)))fail(node,'DIAGNOSTIC_SINK_OUTSIDE_OUTLET');
      if(ts.isImportSpecifier(node) && (node.propertyName??node.name).text==='stderr' &&
          /^(?:node:)?process$/.test(node.parent.parent.parent.moduleSpecifier.text))fail(node,'DIAGNOSTIC_SINK_OUTSIDE_OUTLET');
      if((ts.isIdentifier(node)&&valueReference(node) || ts.isPropertyAccessExpression(node)||ts.isElementAccessExpression(node)) &&
          [...ref.origins(node)].some(key=>output.test(key)))fail(node,'DIAGNOSTIC_SINK_OUTSIDE_OUTLET');
      if(ts.isBindingElement(node)||ts.isPropertyAccessExpression(node)||ts.isElementAccessExpression(node)){
        const member=ts.isBindingElement(node)?(node.propertyName??node.name).text:ref.key(node);
        if(registration.has(member) && identities.receiver(node,'host'))fail(node,'REGISTRATION_OUTSIDE_OUTLET');
      }
      if(!ts.isCallExpression(node))return;
      const required=ref.requireArg(node);
      if(required||node.expression.kind===ts.SyntaxKind.ImportKeyword)checkModule(required?required.arg:node.arguments[0]);
      const names=[...ref.origins(node.expression)];
      if(file!==protocolWriter && names.some(n=>/^(?:(?:globalThis\.)?process|node:process)\.stdout\.(?:write|end)$/.test(n)))
        fail(node,'STDOUT_OUTSIDE_PROTOCOL_WRITER');
      const fsWrites=names.filter(name=>/^node:fs(?:\/promises|\.promises)?\.(?:appendFile|write(?:v|File)?|createWriteStream|open)(?:Sync)?$/.test(name));
      if(!fsWrites.length)return;
      if(fsWrites.every(name=>/\.open(?:Sync)?$/.test(name)) &&
          (!node.arguments[1] || (ts.isStringLiteralLike(node.arguments[1]) && ['r','rs','sr'].includes(node.arguments[1].text))))return;
      const [dest,opts]=node.arguments;
      const fd=ts.isObjectLiteralExpression(opts??source)?opts.properties.find(p=>p.name?.text==='fd')?.initializer:undefined;
      for(const target of [dest,fd]){
        if(!target||!ts.isNumericLiteral(target))continue;
        if(target.text==='2')fail(node,'DIAGNOSTIC_SINK_OUTSIDE_OUTLET');
        if(target.text==='1' && file!==protocolWriter)fail(node,'STDOUT_OUTSIDE_PROTOCOL_WRITER');
      }
      if(resources.has(dest,'log'))fail(node,'LOG_FILE_OUTSIDE_OUTLET');
    });
  }
}
