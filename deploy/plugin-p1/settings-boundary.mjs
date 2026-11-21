import {ts,plugin,visit} from './scan.mjs';
import {importsOf} from './import-bindings.mjs';
import {pluginGraph} from './plugin-graph.mjs';
import {symbols,reachable} from './source-model.mjs';

const fsWrite=/^node:fs(?:\/promises|\.promises)?\.(?:writeFile|appendFile|createWriteStream|rename|cp|copyFile|rm|unlink|rmdir|mkdir|truncate|symlink|link|utimes|chmod)(?:Sync)?$/;

export function a5({root,sources,cover,issue}){
  const {stage,roots,reached}=pluginGraph(root,sources);
  const model=symbols(stage);
  const registrars=new Set();
  const modules=new Set();
  for(const file of roots)cover(file);
  for(const file of reached){
    const source=stage.get(file).source;
    visit(source,node=>{
      if(!ts.isCallExpression(node)||!ts.isPropertyAccessExpression(node.expression)||
          node.expression.name.text!=='registerSettings')return;
      modules.add(file);
      let fn=node.parent;
      while(fn && !ts.isFunctionLike(fn))fn=fn.parent;
      if(fn)registrars.add(fn);
    });
  }
  const settings=reachable(stage,modules);
  for(const file of reached){
    const source=stage.get(file).source;
    if(settings.has(file))cover(file);
    const imports=importsOf(source);
    visit(source,node=>{
      if(!ts.isCallExpression(node))return;
      const options=node.arguments[1];
      const protectedRoots=options && ts.isObjectLiteralExpression(options) &&
        options.properties.find(prop=>prop.name?.text==='protectedRoots');
      const fn=model.declaration(node.expression);
      const registration=registrars.has(fn);
      if(registration || protectedRoots){
        cover(file);
        const value=protectedRoots?.initializer;
        const origin=value && ts.isPropertyAccessExpression(value) && value.name.text==='protectedRoots' &&
          model.declaration(value.expression)?.getSourceFile().fileName;
        if(origin!==plugin+'server/trusted-bootstrap.ts')issue(file,node.getStart(source),'MISSING_TRUSTED_ROOTS',undefined,node.expression.getEnd(),node);
      }
      if(settings.has(file) && [...imports.origin(node.expression)].some(origin=>fsWrite.test(origin)))
        issue(file,node.getStart(source),'SETTINGS_ACTIVATION_WRITE',undefined,node.expression.getEnd(),node);
    });
  }
}
