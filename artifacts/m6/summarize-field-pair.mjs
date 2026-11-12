import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
const pair=JSON.parse(fs.readFileSync(new URL('./field-pair-current.json',import.meta.url))),original=JSON.parse(fs.readFileSync(path.join(pair.work,'original.json')));
const hash=v=>v===undefined?null:createHash('sha256').update(JSON.stringify(v)).digest('hex');
const leaves=(value,prefix='',out={})=>{if(value!==null&&typeof value==='object'&&Object.keys(value).length){for(const [k,v]of Object.entries(value))leaves(v,prefix+'/'+k.replace(/~/g,'~0').replace(/\//g,'~1'),out);}else out[prefix]=hash(value);return out;};
const originals=leaves(original);
const rows=pair.groups.map(group=>({arm:group.name,stages:['cold','ready','title','config','turn','stopped'].map(stage=>{
 const record=JSON.parse(fs.readFileSync(path.join(group.arm,stage+'.json'),'utf8').replace(/^\uFEFF/,'')),after=leaves(record);
 return {stage,idPreserved:record.id===original.id,nativeHandlePreserved:hash(record.persistence?.nativeHandle)===hash(original.persistence.nativeHandle),customPersistenceMetadataPreserved:hash(record.persistence?.metadata?.custom)===hash(original.persistence.metadata.custom),labelsPreserved:hash(record.labels)===hash(original.labels),metadataPreserved:hash(record.metadata)===hash(original.metadata),launchEnvPreserved:hash(record.launchEnv)===hash(original.launchEnv),unknownPreserved:hash(record.unknownFutureField)===hash(original.unknownFutureField),persistenceKeys:Object.keys(record.persistence??{}),persistenceMetadataKeys:Object.keys(record.persistence?.metadata??{}),allPaths:[...new Set([...Object.keys(originals),...Object.keys(after)])].sort().map(p=>({path:p,beforeHash:originals[p]??null,afterHash:after[p]??null}))};
})}));
const out={version:pair.version,originalSHA256:pair.originalSHA256,productionReady:false,migrationBlockedBy:['PLUGIN_HANDLE_NATIVE_HANDLE_LOSS','PLUGIN_HANDLE_CUSTOM_METADATA_LOSS','UNKNOWN_FIELD_LOSS'],rows};
fs.writeFileSync(path.join(pair.work,'field-summary.json'),JSON.stringify(out,null,2));console.log(JSON.stringify({version:out.version,productionReady:out.productionReady,migrationBlockedBy:out.migrationBlockedBy}));
