import test from 'node:test';
import assert from 'node:assert/strict';
import {PromptBinding} from '../../stage/terminal-chat/provider/server/prompt-binding.mjs';
test('per-session admission binds actual RPC and preserves content',async()=>{
 const a=new PromptBinding(),b=new PromptBinding();
 const content=[{type:'text',text:'同一文本'},{type:'image',data:'preserved',mimeType:'image/png'}];
 const packet={id:7,method:'session/prompt',params:{sessionId:'native-a',prompt:content}};
 const first=a.admit('message-a',async()=>{await new Promise(resolve=>setTimeout(resolve,5));const value=a.serialize(packet);assert.equal(value.params.messageId,'message-a');assert.deepEqual(value.params.prompt,content);});
 const second=a.admit('message-b',async()=>{const value=a.serialize({...packet,id:8});assert.equal(value.params.messageId,'message-b');});
 const other=b.admit('message-a',async()=>{const value=b.serialize({...packet,id:7});assert.equal(value.params.messageId,'message-a');});
 await Promise.all([first,second,other]);a.close();b.close();
});
test('missing admission and mismatched ids fail explicitly',async()=>{
 const binding=new PromptBinding();assert.throws(()=>binding.serialize({method:'session/prompt',id:1,params:{}}),/no admitted/);
 await assert.rejects(binding.admit('a',async()=>binding.serialize({method:'session/prompt',id:1,params:{messageId:'b'}})),/conflicts/);binding.close();
});
