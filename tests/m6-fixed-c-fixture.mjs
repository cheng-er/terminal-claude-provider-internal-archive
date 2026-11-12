import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';

export const FIXED_C_COMMIT='bf3732e';
export const FIXED_C_SHA256='aa1868a29c3f64e2c402084cb951bab5eb84084e1a8bff8872a2336d244b8180';
export function fixedCSource(){
 const supplied=process.env.M6_FIXED_C_MODULE;let source;
 if(supplied){if(!path.isAbsolute(supplied))throw Error('FIXED_C_PATH_INVALID: M6_FIXED_C_MODULE must be absolute');source=fs.readFileSync(supplied);}
 else source=execFileSync('git',['show',FIXED_C_COMMIT+':stage/terminal-chat/native-mcp-transport.mjs'],{cwd:fileURLToPath(new URL('../',import.meta.url))});
 if(createHash('sha256').update(source).digest('hex')!==FIXED_C_SHA256)throw Error('FIXED_C_HASH_MISMATCH: expected reviewed '+FIXED_C_COMMIT);
 return source;
}
export function exportFixedC(target){
 if(!path.isAbsolute(target))throw Error('FIXED_C_PATH_INVALID: export target must be absolute');
 const source=fixedCSource();fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,source);return target;
}
export function loadFixedC(directory){return import(pathToFileURL(exportFixedC(path.join(directory,'C-'+FIXED_C_COMMIT+'.mjs'))).href);}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 if(process.argv[2]!=='--export'||!process.argv[3])throw Error('Usage: node tests/m6-fixed-c-fixture.mjs --export <absolute target>');
 console.log(exportFixedC(process.argv[3])+' SHA256='+FIXED_C_SHA256);
}
