import {inspectContract} from './export-contracts.mjs';
import {resolveLocal} from './source-model.mjs';
import {receivers} from './receiver-identity.mjs';
import path from 'node:path';
import {ts,plugin,visit} from './scan.mjs';
import {references,valueReference} from './boundary-references.mjs';

export const diagnosticExit=plugin+'server/diagnostic-outlet.ts';
export const classifier=plugin+'server/error-classification.ts';
const logModule=plugin+'logging.mjs';
const registration=new Set(['handle','registerSettings']);
const output=/^(?:globalThis\.)?(?:console(?:\.|$)|process\.(?:stdout|stderr|emitWarning|_rawDebug)(?:\.|$))|^node:(?:console(?:\.|$)|process\.(?:stdout|stderr|emitWarning|_rawDebug)(?:\.|$))/;

export function s3({root,sources,cover,issue,operatorCli}){
  const identities=receivers(sources);
  inspectContract(root,'classifier',issue);
  inspectContract(root,'outlet',issue,sources);
  for(const [file,{source}] of sources){
    if(!file.startsWith(plugin))continue;
    const cli=operatorCli?.(file);
    if(!cli)cover(file);
    if(file===diagnosticExit)continue;
    const ref=references(source);
    const fail=(node,reason)=>{
      if(!cli && (file!==logModule || reason==='REGISTRATION_OUTSIDE_OUTLET'))issue(file,node.getStart(source),reason);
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
        if(registration.has(member) && identities.receiver(node,'host'))fail(node,'REGISTRATION_OUTSIDE_OUTLET');
      }
      if(!ts.isCallExpression(node))return;
      const required=ref.requireArg(node);
      if(required||node.expression.kind===ts.SyntaxKind.ImportKeyword)checkModule(required?required.arg:node.arguments[0]);
      const names=[...ref.origins(node.expression)];
      const fsWrites=names.filter(name=>/^node:fs(?:\/promises|\.promises)?\.(?:appendFile|write(?:v|File)?|createWriteStream|open)(?:Sync)?$/.test(name));
      if(!fsWrites.length)return;
      if(fsWrites.every(name=>/\.open(?:Sync)?$/.test(name)) &&
          (!node.arguments[1] || (ts.isStringLiteralLike(node.arguments[1]) && ['r','rs','sr'].includes(node.arguments[1].text))))return;
      const [dest,opts]=node.arguments;
      const fd=n=>n&&ts.isNumericLiteral(n)&&['1','2'].includes(n.text);
      if(fd(dest) || (opts&&ts.isObjectLiteralExpression(opts)&&opts.properties.some(p=>p.name?.text==='fd'&&fd(p.initializer))))
        fail(node,'DIAGNOSTIC_SINK_OUTSIDE_OUTLET');
      if(identities.has(dest,'log'))fail(node,'LOG_FILE_OUTSIDE_OUTLET');
    });
  }
}
