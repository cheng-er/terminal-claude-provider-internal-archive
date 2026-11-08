import fs from 'node:fs';
import path from 'node:path';
export const upgradeNotice='Paseo 已升级，请运行 vendor-sync';
export function vendorVersion(){
 try{return JSON.parse(fs.readFileSync(path.join(import.meta.dirname,'vendor/VERSION.json'),'utf8')).paseoVersion;}
 catch(e){return undefined;}
}
export function compareVersions(client,log,notify){
 const vendor=vendorVersion(),daemon=client.getLastServerInfoMessage()?.version;
 const details={vendor:vendor??null,daemon:daemon??null,override:!!process.env.TERMINAL_CHAT_SDK_DIST};
 if(vendor&&daemon&&vendor!==daemon){log('vendor-version-mismatch',details);notify?.(upgradeNotice);return false;}
 log(vendor&&daemon?'vendor-version-match':'vendor-version-unavailable',details);return !!vendor&&!!daemon;
}
