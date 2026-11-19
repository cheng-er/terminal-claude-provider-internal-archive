import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {blobId} from './git-authority.mjs';
import ts from './parser.mjs';
import {importsOf} from './import-bindings.mjs';

export {ts};
export const plugin = 'stage/terminal-chat/';
const sourceExtension = /\.[cm]?[jt]sx?$/;
const sdkPackages=JSON.parse(fs.readFileSync(new URL('./sdk-type-packages.json',import.meta.url),'utf8'));
const parserSources = JSON.parse(fs.readFileSync(new URL('./parser-sources.json', import.meta.url), 'utf8'));
export const sha = bytes => createHash('sha256').update(bytes).digest('hex');
export const slash = value => value.split(path.sep).join('/');
export function visit(node, work) {
  work(node);
  ts.forEachChild(node, child => { visit(child, work); });
}
export function filesIn(dir, prefix, skip, files) {
  for (const ent of fs.readdirSync(dir, {withFileTypes:true}).sort((left,right) => left.name.localeCompare(right.name,'en'))) {
    const relative = prefix + ent.name;
    if (skip(relative)) continue;
    if (ent.isSymbolicLink()) throw Error('link');
    if (ent.isDirectory()) filesIn(path.join(dir,ent.name),relative+'/',skip,files);
    else if (ent.isFile()) files.push(relative);
    else throw Error('not a file');
  }
}
export function inventory(root,onMissing,onFile) {
  const files = [];
  const excluded = new Set(['sdk/node_modules','vendor/node_modules']);
  const directory=path.join(root,plugin);
  if(fs.realpathSync(directory)!==path.join(fs.realpathSync(root),'stage','terminal-chat'))throw Error('linked source root');
  filesIn(directory, '', name => excluded.has(name), files);
  for(const name of files)onFile?.(plugin+name);
  const local = files.filter(name => sourceExtension.test(name)).map(name => plugin+name);
  const manifestFile=path.join(root,'deploy/candidate-manifest.json');
  if(fs.existsSync(manifestFile)){
    const catalog=JSON.parse(fs.readFileSync(manifestFile,'utf8')).files;
    if(!catalog||Array.isArray(catalog)||typeof catalog!=='object')throw Error('candidate inventory');
    for(const name of Object.keys(catalog)){
      if(!/\.(?:[cm]?[jt]sx?)$/.test(name)||[...excluded].some(base=>name.startsWith(base+'/')))continue;
      if(!files.includes(name)){
        if(!onMissing)throw Error('missing candidate source');
        onMissing(plugin+name);
      }
    }
  }
  const deploy = path.join(root,'deploy');
  if (fs.existsSync(deploy)) {
    const maintenance = [];
    filesIn(deploy, 'deploy/', () => false, maintenance);
    const thirdParty=new Map();
    for (const name of maintenance.filter(file => sourceExtension.test(file))) {
      const relative=name.slice('deploy/plugin-p1/'.length);
      const pkg=name.startsWith('deploy/plugin-p1/node_modules/') && relative.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\/(.+)$/);
      if(pkg && Object.hasOwn(sdkPackages,pkg[1])){
        if(!thirdParty.has(pkg[1]))thirdParty.set(pkg[1],[]);
        thirdParty.get(pkg[1]).push(pkg[2]+' '+sha(fs.readFileSync(path.join(root,name))));
      }else if (Object.hasOwn(parserSources, name)) {
        if (sha(fs.readFileSync(path.join(root, name))) !== parserSources[name]) throw Error('changed third-party source');
      } else {
        local.push(name);
      }
    }
    for(const [pkg,digests] of thirdParty){
      if(sha(digests.sort().join('\n'))!==sdkPackages[pkg])throw Error('changed third-party source: '+pkg);
    }
  }
  return new Map(local.sort().map(name => {
    const file = path.join(root,name);
    const bytes = fs.readFileSync(file);
    const source = ts.createSourceFile(name,new TextDecoder('utf-8',{fatal:true}).decode(bytes),ts.ScriptTarget.Latest,true);
    if (source.parseDiagnostics.length) throw Error('syntax');
    return [name,{source,blob:blobId(bytes)}];
  }));
}
export function dependencies(source) {
  const edges = [];
  visit(source,node => {
    let spec;
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) spec = node.moduleSpecifier;
    else if (ts.isImportTypeNode(node)) spec = node.argument.literal;
    else if (ts.isExternalModuleReference(node)) spec = node.expression;
    else if (ts.isCallExpression(node) && (node.expression.kind===ts.SyntaxKind.ImportKeyword || importsOf(source).requires(node.expression))) spec = node.arguments[0] ?? node;
    if (spec) edges.push({node:spec,spec:ts.isStringLiteralLike(spec)?spec.text:null});
  });
  return edges;
}
export function comments(source) {
  const starts = new Set();
  function walk(node) {
    const children=node.getChildren(source);
    if (children.length) children.forEach(walk);
    else {
      const pos=node.getFullStart(), start=node.getStart(source);
      for(const range of [...ts.getLeadingCommentRanges(source.text,pos)??[], ...ts.getTrailingCommentRanges(source.text,pos)??[]]) {
        if(range.pos>=pos && range.end<=start) starts.add(range.pos);
      }
    }
  }
  walk(source);
  return [...starts].sort((left,right)=>left-right);
}
