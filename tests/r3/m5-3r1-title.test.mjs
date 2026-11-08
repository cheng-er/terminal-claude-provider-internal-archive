import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import path from 'node:path';
import {TranscriptReader} from '../../stage/terminal-chat/plugin/server/reader.mjs';
test('ai-title passes reader validation and maps once to ACP session title',async()=>{
 const directory=fs.mkdtempSync(path.join(import.meta.dirname,'tmp/m5-3r1-title-')),file=directory+'/record.jsonl',r={type:'ai-title',sessionId:'s',aiTitle:'Generated title'};fs.writeFileSync(file,JSON.stringify(r)+'\n');
 const reader=new TranscriptReader();try{const p=await reader.poll({transcriptPath:file,sessionId:'s'});assert.equal(p.records.length,1);assert.deepEqual(reader.extras.observe(p.records[0]),[{sessionUpdate:'session_info_update',title:'Generated title'}]);assert.deepEqual(reader.extras.observe(r),[]);}finally{await reader.close();}
});
