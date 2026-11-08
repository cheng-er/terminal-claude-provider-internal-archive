import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
export function manifest(root) {
  root = path.resolve(root);
  const filesList = [];
  function walk(dir) {
    for (const e of fs.readdirSync(dir, {withFileTypes:true})) {
      const file = path.join(dir,e.name);
      if(e.isSymbolicLink()) throw Error('Snapshot contains link: '+file);
      if(e.isDirectory()) walk(file);
      else if(e.isFile()) filesList.push({path:path.relative(root,file).replaceAll('\\','/'),bytes:fs.statSync(file).size,sha256:sha256(fs.readFileSync(file))});
      else throw Error('Non-regular snapshot entry: '+file);
    }
  }
  walk(root);
  filesList.sort((a,b)=>a.path.localeCompare(b.path));
  return {root,files:filesList.length,treeHash:sha256(filesList.map(r=>r.path+':'+r.sha256).join('\n')),filesList};
}
export const inside = (base,file) => {const rel=path.relative(path.resolve(base),path.resolve(file));return rel!==''&&!rel.startsWith('..'+path.sep)&&rel!=='..'&&!path.isAbsolute(rel);};
export const readJson = file => JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));
