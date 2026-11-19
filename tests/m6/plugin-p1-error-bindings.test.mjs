import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {run} from '../../deploy/plugin-p1/check.mjs';

const cases = [
  ['返工3-裁定1 改期望 review2 S3-e-message', 'export function probe(f){try{f()}catch(e){return {code:"PROBE_FAILED",detail:`probe ${e.message}`};}}',0],
  ['返工3-裁定1 改期望 review2 S3-err-message', 'export function probe(f){try{f()}catch(err){return {code:"PROBE_FAILED",detail:`probe ${err.message}`};}}',0],
  ['返工3-裁定1 改期望 review2 S3-cause-stack', 'export function report(cause: Error){return {code:"X",trace:cause.stack};}',0],
  ['自加 S3 rejection handler', 'export const act = p => p.catch(problem => console.warn(problem));',1],
  ['返工3-裁定1 改期望 自加 S3 named rejection callback', 'function failed(status){return JSON.stringify(status);} export const act=p=>p.then(undefined,failed);',0],
  ['返工3-裁定1 改期望 自加 S3 cause', 'export function work(f){try{f()}catch(token){throw new Error("failed",{cause:token});}}',0],
  ['返工3-裁定1 改期望 自加 S3 wrapped', 'export function work(f){try{f()}catch(token){throw new Error(String(token));}}',0],
  ['自加 S3 rethrow', 'export function work(f){try{f()}catch(token){throw token;}}',0],
  ['返工3-裁定1 改期望 自加 S3 lexical shadow', 'export function work(f){try{f()}catch(token){{const token=42;console.log(token);}throw token;}}',1],
  ['自加 S3 unique classifier alias', "import {classifyError as code} from './error-classification'; export const work=p=>p.catch(x=>code(x));",0],
  ['返工3-裁定1 改期望 自加 S3 unrelated classifier', 'function classifyError(x){return "Other"} export const work=p=>p.catch(x=>classifyError(x));',0],
  ['返工3-裁定1 改期望 自加 S3 error object', 'export function work(){const value=new TypeError("synthetic");return value;}',0],
];

for (const [name, body, expected] of cases) {
  test(name, t => {
    const parent = path.resolve(process.env.PLUGIN_P1_TEST_ROOT ?? path.join(import.meta.dirname, '../../../runs/rework2/fixtures'));
    fs.mkdirSync(parent, {recursive: true});
    const root = fs.mkdtempSync(path.join(parent, 'bind-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    const plugin = path.join(root, 'stage/terminal-chat');
    fs.mkdirSync(path.join(plugin, 'server'), {recursive: true});
    fs.writeFileSync(path.join(plugin, 'index.server.ts'), "export * from './server/sample';");
    fs.writeFileSync(path.join(plugin, 'server/sample.ts'), body);
    fs.writeFileSync(path.join(plugin, 'server/error-classification.ts'), 'export function classifyError(x: unknown):"PROBE_FAILED"{return "PROBE_FAILED";}');
    const result = run(root, 'S3');
    assert.equal(result.exit, expected, JSON.stringify(result));
    if (expected) assert.ok(result.findings.some(hit => hit.file.endsWith('/server/sample.ts') && hit.rule === 'S3'));
  });
}
