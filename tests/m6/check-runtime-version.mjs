// Read-only preflight: never start a new daemon against an unreviewed runtime.
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url);
const {extractFile}=require('D:/CCSwitch/RemoteAgent/shell-0.5.3/node_modules/@electron/asar/lib/asar.js');
const root=path.resolve(import.meta.dirname,'../..');
const expected=JSON.parse(fs.readFileSync(path.join(root,'stage/terminal-chat/vendor/VERSION.json'),'utf8')).paseoVersion;
const asar='C:/Program Files/Paseo/resources/app.asar';
for(const name of ['package.json',...['server','client','cli','plugin'].map(name=>'node_modules\\@getpaseo\\'+name+'\\package.json')]){
 const actual=JSON.parse(extractFile(asar,name)).version;
 if(actual!==expected)throw Error(`M6_RUNTIME_VERSION_MISMATCH ${name}: reviewed=${expected} installed=${actual}`);
}
console.log('M6 reviewed runtime '+expected);
