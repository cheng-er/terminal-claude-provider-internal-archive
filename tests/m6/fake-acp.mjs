import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import {randomUUID} from 'node:crypto';
let cwd, sessionId, sequence = 0, pendingPrompt;
const generation = process.env.TERMINAL_CHAT_LIFECYCLE_GENERATION??randomUUID();
const send = message => process.stdout.write(JSON.stringify({jsonrpc: '2.0', ...message}) + '\n');
const result = (id, value) => send({id, result: value});
const lifecycle = event => send({method: '_terminal_chat/turn', params: {...event, generation, sequence: ++sequence}});
const timer = setInterval(() => {
  if (!cwd || !process.env.PASEO_AGENT_ID) return;
  const file = path.join(cwd, 'event.json');
  if (!fs.existsSync(file)) return;
  const event = JSON.parse(fs.readFileSync(file, 'utf8'));
  fs.unlinkSync(file);
  if (event.type === 'session.turn') {
    fs.appendFileSync(path.join(cwd, 'emitted.ndjson'), JSON.stringify({event, pid: process.pid}) + '\n');
    lifecycle(event);
  } else if (event.type === 'session.permission') {
    send({id: event.request.id, method: 'session/request_permission', params: {sessionId, toolCall: {toolCallId: 'tool-1', title: 'Synthetic permission', kind: 'other', status: 'pending', rawInput: {}}, options: [{optionId: 'allow', name: 'Allow', kind: 'allow_once'}]}});
  }
}, 30);
readline.createInterface({input: process.stdin}).on('line', line => {
  const message = JSON.parse(line), p = message.params ?? {};
  if(cwd)fs.appendFileSync(path.join(cwd,'received.ndjson'),JSON.stringify(message)+'\n');
  if (message.method === 'initialize') result(message.id, {protocolVersion: 1, agentCapabilities: {loadSession: true}});
  else if (message.method === 'session/new' || message.method === 'session/load') {
    cwd = p.cwd;sessionId = p.sessionId ?? randomUUID();
    fs.appendFileSync(path.join(cwd, 'opens.ndjson'), JSON.stringify({sessionId, env: {PASEO_AGENT_ID: process.env.PASEO_AGENT_ID}, persistence: message.method === 'session/load' ? {version: 1, data: {sessionId}} : undefined}) + '\n');
    result(message.id, {sessionId});
  } else if (message.method === 'session/prompt') {
    pendingPrompt = message.id;
    setTimeout(() => {if(pendingPrompt === message.id){result(message.id, {stopReason: 'end_turn'});pendingPrompt=null;}}, 500);
  } else if (message.method === 'session/cancel') {
    fs.appendFileSync(path.join(cwd, 'interrupts.ndjson'), JSON.stringify(message) + '\n');
    if(pendingPrompt){result(pendingPrompt,{stopReason:'cancelled'});pendingPrompt=null;}
  } else if (message.method === 'session/close') {result(message.id, {});}
});
process.stdin.on('end', () => {clearInterval(timer);process.exit(0);});
