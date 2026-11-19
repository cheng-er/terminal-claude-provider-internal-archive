import fs from 'node:fs';
import path from 'node:path';
import {ts, plugin, dependencies, visit} from './scan.mjs';
import {importsOf} from './import-bindings.mjs';
import {resolveLocal, symbols} from './source-model.mjs';

const entries = ['bridge.mjs','coordinator.mjs','hook/register.mjs','tools/rollback-preflight.mjs',
  'tools/stage-plugin.mjs','vendor-sync.mjs','native-migration-cli.mjs','deploy.mjs','rollback.mjs'];
const builder = plugin + 'tools/stage-plugin.mjs';

function installMap(stage) {
  const source = stage.get(builder)?.source;
  const map = new Map();
  if (!source) return map;
  const imports = importsOf(source);
  const model = symbols(stage);
  visit(source,node => {
    if (!ts.isForOfStatement(node)) return;
    const items = model.declaration(node.expression)?.initializer;
    const loop = node.initializer.declarations?.[0]?.name;
    if (!items || !ts.isArrayLiteralExpression(items) || !loop) return;
    visit(node.statement,call => {
      if (!ts.isCallExpression(call) || !imports.origin(call.expression).has('node:fs.copyFileSync')) return;
      const [from,to] = call.arguments;
      const join = arg => arg && ts.isCallExpression(arg) && imports.origin(arg.expression).has('node:path.join');
      if (!join(from) || !join(to) || from.arguments.length!==3 || to.arguments.length!==2 ||
          !ts.isStringLiteralLike(from.arguments[1]) || model.symbol(from.arguments[2])!==model.symbol(loop) ||
          model.symbol(to.arguments[1])!==model.symbol(loop)) return;
      for(const item of items.elements) if(ts.isStringLiteralLike(item)) {
        const file=path.posix.join(plugin,from.arguments[1].text,item.text);
        if(stage.has(file)) map.set(plugin+item.text,file);
      }
    });
  });
  return map;
}

function commandTargets(source,logical,model,runtimeOnly) {
  const found=new Set();
  const imports=importsOf(source);
  function pathValue(node,seen=new Set()){
    if(!node||seen.has(node))return;
    seen.add(node);
    if(ts.isStringLiteralLike(node))return node.text.replaceAll('\\','/');
    if(ts.isIdentifier(node))return pathValue(model.declaration(node)?.initializer,seen);
    if(ts.isPropertyAccessExpression(node) && node.name.text==='dirname' && ts.isMetaProperty(node.expression))
      return path.posix.dirname(logical);
    if(ts.isCallExpression(node) && [...imports.origin(node.expression)].some(name=>['node:path.join','node:path.resolve'].includes(name))){
      const parts=node.arguments.map(arg=>pathValue(arg,new Set(seen)));
      if(parts.every(part=>typeof part==='string'))return path.posix.join(...parts);
    }
  }
  function addTarget(file){
    if(!file)return;
    found.add(file);
    if(runtimeOnly&&!file.startsWith(plugin))found.add(path.posix.join(plugin,file));
  }
  function args(array){
    if(!array || !ts.isArrayLiteralExpression(array))return;
    const file=pathValue(array.elements[0]);
    addTarget(file);
  }
  visit(source,node=>{
    if(!ts.isCallExpression(node))return;
    const origins=imports.origin(node.expression);
    if(runtimeOnly&&origins.has('node:child_process.fork'))addTarget(pathValue(node.arguments[0]));
    if([...origins].some(name=>/^node:child_process\.(spawn|spawnSync|execFile|execFileSync)$/.test(name)))
      args(node.arguments[1]);
    if(ts.isPropertyAccessExpression(node.expression) && node.expression.name.text==='createTerminal'){
      for(const arg of node.arguments)if(ts.isObjectLiteralExpression(arg)){
        const command=arg.properties.find(prop=>prop.name?.text==='command');
        if(command)args(arg.properties.find(prop=>prop.name?.text==='args')?.initializer);
      }
    }
  });
  return found;
}

const allGraphs=new WeakMap(),runtimeGraphs=new WeakMap();
export function pluginGraph(root,sources,{runtimeOnly=false}={}) {
  const graphs=runtimeOnly?runtimeGraphs:allGraphs;
  if(graphs.has(sources))return graphs.get(sources);
  const stage = new Map([...sources].filter(([file])=>file.startsWith(plugin)));
  const packageRoots = [plugin];
  if(fs.existsSync(path.join(root,plugin,'provider/paseo-plugin.json')))packageRoots.push(plugin+'provider/');
  const roots = new Set(runtimeOnly?[...stage.keys()].filter(file=>
    file===plugin+'bridge.mjs'||file===plugin+'coordinator.mjs'||file.startsWith(plugin+'hook/')):
    entries.map(file=>plugin+file).filter(file=>stage.has(file)));
  for(const base of packageRoots){
    for(const side of ['server','client']) for(const ext of ['ts','tsx','js','jsx','mjs','mts'])
      if(stage.has(base+'index.'+side+'.'+ext))roots.add(base+'index.'+side+'.'+ext);
    if(runtimeOnly)continue;
    const file=path.join(root,base,'package.json');
    if(!fs.existsSync(file))continue;
    const manifest=JSON.parse(fs.readFileSync(file));
    for(const command of Object.values(manifest.scripts??{})){
      const script=/^node\s+(?:\.\/)?([\w./-]+)(?:\s|$)/.exec(command)?.[1];
      if(script && stage.has(base+script))roots.add(base+script);
    }
    const bins=typeof manifest.bin==='string'?[manifest.bin]:Object.values(manifest.bin??{});
    for(const bin of bins)if(stage.has(path.posix.join(base,bin)))roots.add(path.posix.join(base,bin));
  }
  const overlays=installMap(stage);
  const model=symbols(stage);
  const reached=new Set();
  for(const installed of [false,true]){
    const queue=[...roots];
    const seen=new Set();
    for(const logical of queue){
      if(seen.has(logical))continue;
      seen.add(logical);
      const physical=installed && overlays.get(logical) || logical;
      const source=stage.get(physical)?.source;
      if(!source)continue;
      reached.add(physical);
      for(const {spec} of dependencies(source)){
        const target=resolveLocal(stage,logical,spec);
        if(target && !seen.has(target))queue.push(target);
      }
      for(const target of commandTargets(source,logical,model,runtimeOnly))if(stage.has(target)&&!seen.has(target))queue.push(target);
    }
  }
  const result={stage,roots,reached};
  graphs.set(sources,result);
  return result;
}

export function classify({root,sources,issue,cover}){
  const graph=pluginGraph(root,sources);
  for(const file of graph.stage.keys()){
    cover(file);
    if(!graph.reached.has(file))issue(file,null,'UNCLASSIFIED_MODULE');
  }
}
