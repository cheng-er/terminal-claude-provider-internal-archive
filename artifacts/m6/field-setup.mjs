import fs from 'node:fs';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
const root=path.resolve(import.meta.dirname),work=path.join(root,'persistence-fields','case-'+randomUUID()),cwd=path.join(work,'workspace');fs.mkdirSync(cwd,{recursive:true});
const id=randomUUID(),sid='terminal-fields-'+randomUUID(),at='2026-11-11T00:00:00.000Z';
const raw={id,provider:'terminal-claude',cwd,createdAt:at,updatedAt:at,lastActivityAt:at,lastUserMessageAt:null,title:'M6 field original',labels:{'m6.synthetic':'field-pair'},metadata:{nested:{keep:true}},lastStatus:'idle',resumeOnStartup:false,lastModeId:'default',config:{model:'claude-opus-5-5',thinkingOptionId:'medium',providerOptions:{mode:'default'}},launchEnv:{M6_FIELD_MARKER:'synthetic-only'},runtimeInfo:{provider:'terminal-claude',sessionId:sid,model:'claude-opus-5-5',modeId:'default'},controls:[],persistence:{provider:'terminal-claude',sessionId:sid,nativeHandle:sid,metadata:{cwd,title:'M6 field original',custom:{keep:true}}},requiresAttention:false,attentionReason:null,attentionTimestamp:null,internal:false,unknownFutureField:{keep:'explicit-blocker'}};
const bytes=Buffer.from(JSON.stringify(raw,null,2)+'\n');fs.writeFileSync(path.join(work,'original.json'),bytes);
const groups=[];
for(const name of ['legacy','converted']){
 const arm=path.join(work,name),home=path.join(arm,'home'),project=cwd.replace(/[:\\/]+/g,'-').replace(/^-+|-+$/g,''),file=path.join(home,'agents',project,id+'.json');fs.mkdirSync(path.dirname(file),{recursive:true});
 const record=structuredClone(raw);
 if(name==='converted'){const persistence={version:1,data:{sessionId:sid}};record.persistence.sessionId='plugin:'+JSON.stringify(persistence);record.persistence.metadata.pluginProviderPersistence=persistence;}
 fs.writeFileSync(file,JSON.stringify(record,null,2)+'\n');
 const providers=Object.fromEntries(['claude','codex','copilot','cursor','opencode','pi','omp','kimi','kiro','trae','mock','mock-slow'].map(id=>[id,{enabled:false}]));
 providers['terminal-claude']={label:'M6 synthetic fields',command:['C:/Program Files/nodejs/node.exe',path.join(root,'field-acp.mjs')],env:{M6_FIELD_ARM:arm},...(name==='legacy'?{extends:'acp'}:{})};
 const config={daemon:{listen:'127.0.0.1:19660',usage:{enabled:false},relay:{enabled:false},mcp:{enabled:false,injectIntoAgents:false}},agents:{providers},pluginsEnabled:name==='converted',plugins:name==='converted'?{'terminal-claude-provider':{source:'directory',path:path.resolve(root,'../../stage/terminal-chat/provider'),enabled:true}}:{},features:{dictation:{enabled:false},voiceMode:{enabled:false}}};
 fs.writeFileSync(path.join(home,'config.json'),JSON.stringify(config,null,2));groups.push({name,arm,home,file,id,sid});
}
const spec={kind:'m6-owned-field-pair',version:JSON.parse(fs.readFileSync(path.resolve(root,'../../stage/terminal-chat/vendor/VERSION.json'))).paseoVersion,originalSHA256:createHash('sha256').update(bytes).digest('hex'),work,groups};fs.writeFileSync(path.join(work,'pair.json'),JSON.stringify(spec,null,2));fs.writeFileSync(path.join(root,'field-pair-current.json'),JSON.stringify(spec,null,2));console.log(work);
