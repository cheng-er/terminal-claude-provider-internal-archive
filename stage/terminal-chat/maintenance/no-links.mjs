import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

export const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

export function noLinks(file){
  let at=path.resolve(file);
  while(true){
    try{
      const stat=fs.lstatSync(at);
      if(stat.isSymbolicLink()||stat.isFile()&&stat.nlink!==1){
        throw Object.assign(Error('LINK_FORBIDDEN'),{code:'LINK_FORBIDDEN'});
      }
    }catch(error){
      if(error?.code!=='ENOENT')throw error;
    }
    const parent=path.dirname(at);
    if(parent===at)break;
    at=parent;
  }
}
