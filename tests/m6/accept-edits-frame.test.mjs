import test from 'node:test';
import assert from 'node:assert/strict';
import {terminalState} from '../../stage/terminal-chat/delivery.mjs';

const border='─'.repeat(80);
const box=(status,transcript=[])=>[' ▐▛███▛█   Claude Code v2.1.326','▝▜██████▀  Opus 5.5 with medium effort · API Usage Billing',...transcript,'',border,'❯',border,'  '+status];

test('real 2.1.326 acceptEdits status bar is an empty ready prompt, not a menu',()=>{
 const frame=box('⏵⏵ accept edits on (shift+tab to cycle)',[
  '❯ REV_HOLD_MODE','','  No result recorded for 1 call','  ⎿  paseo - list_agents (MCP)','  ⎿  Interrupted · What should Claude do instead?','','                                                            ◐ medium · /effort']);
 assert.deepEqual(terminalState({lines:frame}),{ready:true,reason:'ready',box:true,busy:false});
});

test('plan mode and bypass permissions status bars are ready prompts too',()=>{
 for(const status of ['⏵⏵ plan mode on (shift+tab to cycle)','⏵⏵ bypass permissions on · 1 shell','⏵⏵ auto mode on (shift+tab to cycle)']){
  assert.deepEqual(terminalState({lines:box(status)}),{ready:true,reason:'ready',box:true,busy:false},status);
 }
});

test('a real 2.1.326 permission panel is still a menu',()=>{
 const lines=[
  '  Needs approval','  ⎿  $ echo perm > perm.txt','─'.repeat(150),' Bash command',' Tip: auto mode handles these prompts for you — choose "switch to auto mode" below',' needs approval','╌'.repeat(150),' echo perm > perm.txt','╌'.repeat(150),' Do you want to proceed?',' ❯ 1. Yes','   2. Yes, and always allow access to D:\\work from this project','   3. Yes, and switch to auto mode · auto mode handles these prompts for you','   4. No',' Esc to cancel · Tab to amend','  '];
 assert.deepEqual(terminalState({lines}),{ready:false,reason:'menu'});
});

test('plan approval options that mention accept edits remain menus',()=>{
 for(const lines of [
  ['Would you like to proceed?','  1. Yes, and auto-accept edits','  2. Yes, and manually approve edits','  3. No, keep planning'],
  ['Would you like to proceed?','1. Yes, and accept edits','2. No'],
  ['Choose an answer','❯ 1. yes','  2. no','Enter to select · Esc to cancel']]){
  assert.deepEqual(terminalState({lines}),{ready:false,reason:'menu'});
 }
});
