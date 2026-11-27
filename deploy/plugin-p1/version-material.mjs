import fs from 'node:fs';
import path from 'node:path';
import {ts, visit, plugin,filesIn} from './scan.mjs';
import {protectedTypes} from './source-model.mjs';
import api from './sdk-version-apis.json' with {type:'json'};
import {references} from './boundary-references.mjs';
import {issueNode} from './finding-site.mjs';

const qualification = plugin + 'runtime/host-version-gate.ts';
const sdkPackages = new Set(['@getpaseo/client', '@getpaseo/plugin', '@getpaseo/protocol']);
const sdkFields = new Set(['version', 'VERSION', 'SDK_VERSION', 'CLIENT_VERSION', 'clientVersion', 'sdkVersion']);
const infoCalls=new Set(api.methods);
const events=new Set(api.events);
function multiplePatchVersions(value) {
  if (typeof value !== 'string') return false;
  const parsed = ts.VersionRange.tryParse(value);
  if (!parsed) return false;
  const stable = new Set();
  for (const match of value.matchAll(/\b(\d+)\.(\d+)\.(\d+)\b/g)) {
    const [major, minor, patch] = match.slice(1).map(Number);
    for (const offset of [-2,-1,0,1,2]) {
      const candidate = patch + offset;
      if (!Number.isSafeInteger(candidate) || candidate < 0) continue;
      const ver = new ts.Version(major, minor, candidate);
      if (parsed.test(ver)) stable.add(ver.toString());
    }
  }
  return stable.size >= 2;
}

function hostRangePosition(file,text) {
  const json=ts.parseJsonText(file,text);
  const lookup=(node,key)=>node&&ts.isObjectLiteralExpression(node)?node.properties.findLast(property=>
    ts.isPropertyAssignment(property)&&ts.isStringLiteral(property.name)&&property.name.text===key)?.initializer:undefined;
  const requirements=lookup(json.statements[0]?.expression,'requirements');
  return lookup(requirements,'paseo')?.getStart(json)??null;
}

export function s2({root,sources,cover,issue}) {
  const identities=protectedTypes(sources,root);
  const stage=new Map([...sources].filter(([file])=>file.startsWith(plugin)));
  const files=[];
  filesIn(path.join(root,plugin),plugin,name=>name.split('/').includes('node_modules'),files);
  const manifests=new Set(files.filter(file=>file.endsWith('/paseo-plugin.json')));
  if(stage.has(qualification) && !manifests.has(plugin+'paseo-plugin.json')) {
    issue(plugin+'paseo-plugin.json',null,'MISSING_PLUGIN_MANIFEST');
  }
  for(const file of manifests){
    const target=path.join(root,file);
    if(!fs.existsSync(target))continue;
    cover(file);
    const text=fs.readFileSync(target,'utf8');
    if(!multiplePatchVersions(JSON.parse(text).requirements?.paseo))issue(file,hostRangePosition(file,text),'HOST_RANGE_REQUIRED');
  }
  for(const [file,{source}] of stage){
    cover(file);
    if(file===qualification)continue;
    const ref=references(source);
    const fail=node=>issueNode(issue,file,source,node,'VERSION_MATERIAL_OUTSIDE_GATE');
    const rawSpec=(spec,field)=>{
      if(!spec)return false;
      const target=/\*[^/]*\/\.\.(?:\/|$)/.test(spec)?undefined:path.posix.join(path.posix.dirname(file),spec);
      return manifests.has(target) || manifests.has(target+'.json') ||
        [plugin+'package.json',plugin+'package-lock.json'].includes(target) || /^@getpaseo\/(?:client|protocol|plugin)\/package\.json$/.test(spec) ||
        sdkPackages.has(spec) && sdkFields.has(field) ||
        [plugin+'vendor-version.mjs',plugin+'sdk-artifact.mjs',plugin+'tools/plugin-files/vendor-version.mjs',plugin+'tools/plugin-files/sdk-artifact.mjs'].includes(target) && ['readSdkArtifact','compareVersions'].includes(field) &&
        !(field==='readSdkArtifact' && [plugin+'sdk.mjs',plugin+'tools/plugin-files/sdk.mjs'].includes(file));
    };
    const readers=new Map();
    const readsFile=node=>[...ref.origins(node.expression)].some(name=>/^node:fs(?:\/promises|\.promises)?\.(?:readFile|open|createReadStream)(?:Sync)?$/.test(name));
    visit(source,node=>{
      if(!ts.isCallExpression(node)||!readsFile(node)||!node.arguments.length)return;
      const parameter=ref.model.declaration(node.arguments[0]);
      if(!parameter || !ts.isParameter(parameter))return;
      const owner=parameter.parent;
      const binding=owner.name??(ts.isVariableDeclaration(owner.parent)?owner.parent.name:undefined);
      if(!binding)return;
      const symbol=ref.model.symbol(binding);
      if(!readers.has(symbol))readers.set(symbol,new Set());
      readers.get(symbol).add(owner.parameters.indexOf(parameter));
    });
    visit(source,node=>{
      if(file!==plugin+'server/diagnostic-outlet.ts' && identities.erased(node,'client'))issueNode(issue,file,source,node,'PROTECTED_TYPE_ERASED');
      if(ts.isImportDeclaration(node)||ts.isExportDeclaration(node)){
        const spec=node.moduleSpecifier?.text;
        if(rawSpec(spec))fail(node);
        const elements=node.importClause?.namedBindings?.elements??node.exportClause?.elements??[];
        if(elements.some(el=>rawSpec(spec,(el.propertyName??el.name).text)))fail(node);
        if(ts.isExportDeclaration(node)&&sdkPackages.has(spec)&&!node.exportClause)fail(node);
      }
      if(ts.isPropertyAccessExpression(node)||ts.isElementAccessExpression(node)||ts.isBindingElement(node)){
        const key=ts.isBindingElement(node)?(node.propertyName??node.name).text:ref.key(node);
        if(infoCalls.has(key) && identities.receiver(node,'client'))fail(node);
        if(api.subscriptions.includes(key)&&ts.isCallExpression(node.parent)&&node.parent.arguments.length===1&&identities.receiver(node,'client'))fail(node);
        if(key==='on' && ts.isCallExpression(node.parent) && ts.isStringLiteralLike(node.parent.arguments[0]??source) && events.has(node.parent.arguments[0].text) && identities.receiver(node,'client'))fail(node);
        if([...ref.origins(ts.isBindingElement(node)?node.name:node)].some(origin=>[...sdkPackages].some(pkg=>origin===pkg+'.'+key && sdkFields.has(key))))fail(node);
      }
      if(!ts.isCallExpression(node))return;
      const required=ref.requireArg(node);
      if((required || node.expression.kind===ts.SyntaxKind.ImportKeyword) && rawSpec(ref.path(required?required.arg:node.arguments[0])))fail(node);
      const inputs=readsFile(node)?[0]:readers.get(ref.model.symbol(node.expression))??[];
      for(const index of inputs)if(rawSpec(ref.path(node.arguments[index])))fail(node);
    });
  }
}
