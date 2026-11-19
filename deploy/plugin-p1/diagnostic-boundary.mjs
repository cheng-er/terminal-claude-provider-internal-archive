import {inspectContract} from './export-contracts.mjs';
import path from 'node:path';
import {ts,plugin,visit} from './scan.mjs';
import {references,valueReference} from './boundary-references.mjs';

export const diagnosticExit=plugin+'server/diagnostic-outlet.ts';
export const classifier=plugin+'server/error-classification.ts';
const logModule=plugin+'logging.mjs';
const registration=new Set(['handle','registerSettings']);
const output=/^(?:globalThis\.)?(?:console(?:\.|$)|process\.(?:stdout|stderr)(?:\.|$))|^node:(?:console(?:\.|$)|process\.(?:stdout|stderr)(?:\.|$))/;

export function s3({root,sources,cover,issue}){
  inspectContract(root,'classifier',issue);
  inspectContract(root,'outlet',issue,sources);
  for(const [file,{source}] of sources){
    if(!file.startsWith(plugin))continue;
    cover(file);
    if(file===diagnosticExit)continue;
    const ref=references(source);
    const fail=(node,reason)=>issue(file,node.getStart(source),reason);
    function checkModule(node){
      if(!node||!ts.isStringLiteralLike(node))return;
      const spec=node.text;
      if(path.posix.join(path.posix.dirname(file),spec)===logModule || ['console','node:console'].includes(spec))
        fail(node,'DIAGNOSTIC_SINK_OUTSIDE_OUTLET');
    }
    visit(source,node=>{
      if(ts.isImportDeclaration(node)||ts.isExportDeclaration(node))checkModule(node.moduleSpecifier);
      if(ts.isExportSpecifier(node) && ['stdout','stderr'].includes((node.propertyName??node.name).text) &&
          /^(?:node:)?process$/.test(node.parent.parent.moduleSpecifier?.text))fail(node,'DIAGNOSTIC_SINK_OUTSIDE_OUTLET');
      if(ts.isBindingElement(node) && [...ref.origins(node.name)].some(key=>output.test(key)))fail(node,'DIAGNOSTIC_SINK_OUTSIDE_OUTLET');
      if(ts.isImportSpecifier(node) && ['stdout','stderr'].includes((node.propertyName??node.name).text) &&
          /^(?:node:)?process$/.test(node.parent.parent.parent.moduleSpecifier.text))fail(node,'DIAGNOSTIC_SINK_OUTSIDE_OUTLET');
      if((ts.isIdentifier(node)&&valueReference(node) || ts.isPropertyAccessExpression(node)||ts.isElementAccessExpression(node)) &&
          [...ref.origins(node)].some(key=>output.test(key)))fail(node,'DIAGNOSTIC_SINK_OUTSIDE_OUTLET');
      if(ts.isBindingElement(node)||ts.isPropertyAccessExpression(node)||ts.isElementAccessExpression(node)){
        const member=ts.isBindingElement(node)?(node.propertyName??node.name).text:ref.key(node);
        if(registration.has(member) && !ref.localMember(node))fail(node,'REGISTRATION_OUTSIDE_OUTLET');
      }
      if(!ts.isCallExpression(node))return;
      const required=ref.requireArg(node);
      if(required||node.expression.kind===ts.SyntaxKind.ImportKeyword)checkModule(required?required.arg:node.arguments[0]);
      if([...ref.origins(node.expression)].some(name=>/^node:fs(?:\/promises|\.promises)?\.(?:appendFile|writeFile|createWriteStream|open)(?:Sync)?$/.test(name)) &&
          /(?:^|\/)(?:logs?\/|[^/]*\.(?:log|ndjson)(?:\.|$))/i.test(ref.path(node.arguments[0])))fail(node,'LOG_FILE_OUTSIDE_OUTLET');
    });
  }
}
