import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';
import {fixedRegistryDir} from '../../deploy/test-support.mjs';

const repo = path.resolve(import.meta.dirname, '../..');
const baseCommit = '3eafa3b';
const heading = /^##(?:\s+\d+\.)?\s*插件第一期：迁移、更新、回退和维护处置\s*$/m;
const docs = ['deploy/README.md', 'M6-切换手册.md'];
const read = file => fs.readFileSync(path.join(repo, file), 'utf8');
const buffers = Object.fromEntries(docs.map(file => [file, fs.readFileSync(path.join(repo, file))]));

function newSection(file) {
  const text = buffers[file].toString('utf8');
  const match = heading.exec(text);
  return match ? text.slice(match.index) : '';
}

const sections = Object.fromEntries(docs.map(file => [file, newSection(file)]));

test('T1 documented terminal-chat-deploy.ps1 phases and parameters exist', () => {
  const ps1 = read('deploy/terminal-chat-deploy.ps1');
  const paramText = ps1.slice(ps1.indexOf('param('), ps1.indexOf('$ErrorActionPreference'));
  const params = new Set([...paramText.matchAll(/\$([A-Za-z_]\w*)/g)].map(match => match[1].toLowerCase()));
  const validate = /\[ValidateSet\(([^)]*)\)\]/.exec(paramText);
  assert.ok(validate, 'ps1 缺少 ValidateSet');
  const phases = new Set([...validate[1].matchAll(/'([^']+)'/g)].map(match => match[1]));
  const commands = new Map(docs.map(file => [file, []]));
  for (const [file, section] of Object.entries(sections)) {
    for (const line of section.split(/\r?\n/)) if (/^\s*&.*terminal-chat-deploy\.ps1/.test(line)) commands.get(file).push(line);
  }
  for (const file of docs) assert.ok(commands.get(file).length > 0, `${file} 新增节没有调用 terminal-chat-deploy.ps1 的命令`);
  for (const [file, lines] of commands) {
    for (const line of lines) {
      const phase = /-Phase\s+(\S+)/.exec(line);
      assert.ok(phase, `${file} 命令缺少 -Phase：${line}`);
      assert.ok(phases.has(phase[1]), `${file} 出现未知 -Phase ${phase[1]}`);
      for (const match of line.matchAll(/(?:^|\s)-([A-Za-z][A-Za-z0-9]*)/g)) {
        assert.ok(params.has(match[1].toLowerCase()), `${file} 出现未知参数 -${match[1]}`);
      }
    }
  }
});

test('T2 documented operation values are accepted by migration entry', () => {
  const source = read('deploy/plugin-migration.mjs');
  const acceptedMatch = /const\s+migrate\s*=\s*'([^']+)'\s*,\s*update\s*=\s*'([^']+)'/.exec(source);
  assert.ok(acceptedMatch, 'plugin-migration.mjs 缺少 operation 白名单');
  const accepted = new Set([acceptedMatch[1], acceptedMatch[2]]);
  const contract = read('deploy/plugin-migration-rollback-contract.mjs');
  const forward = /const\s+FORWARD_STEPS\s*=\s*Object\.freeze\(\{([\s\S]*?)\n\}\);/.exec(contract);
  assert.ok(forward, 'rollback-contract.mjs 缺少 FORWARD_STEPS');
  const steps = new Set([...forward[1].matchAll(/'([^']+)'/g)].map(match => match[1]));
  steps.delete(acceptedMatch[1]);
  steps.delete(acceptedMatch[2]);
  const found = new Set();
  const consider = value => { if (!steps.has(value)) found.add(value); };
  for (const section of Object.values(sections)) {
    for (const match of section.matchAll(/"operation"\s*:\s*"([^"]+)"/g)) found.add(match[1]);
    for (const match of section.matchAll(/`([a-z][a-z0-9-]*-plugin)`/g)) consider(match[1]);
    for (const match of section.matchAll(/\boperation\b[^.\n]{0,60}?\b([a-z][a-z0-9]*-plugin)\b/g)) consider(match[1]);
  }
  assert.ok(found.size > 0, '新增节没有写 operation 取值');
  for (const value of found) assert.ok(accepted.has(value), `未知 operation：${value}`);
});

test('T3 engine version gate uses reviewed host registry and docs have no range string', async () => {
  const engine = read('deploy/engine.mjs');
  assert.equal(/const\s+PASEO_VERSION\b/.test(engine), false, 'deploy/engine.mjs 不应再写死 PASEO_VERSION');
  assert.match(engine, /from\s+'\.\/reviewed-paseo\.mjs'/);
  const {listReviewedVersions} = await import('../../deploy/reviewed-paseo.mjs');
  const versions = listReviewedVersions({registryDir: fixedRegistryDir});
  assert.ok(versions.includes('0.16.2') && versions.includes('0.17.4'));
  for (const [file, section] of Object.entries(sections)) {
    assert.doesNotMatch(section, />=\d+\.\d+\.\d+/, `${file} 新增节出现了版本范围字串`);
  }
});

test('T4 documented error codes exist in deploy or stage sources', () => {
  const codes = new Set();
  for (const section of Object.values(sections)) {
    for (const match of section.matchAll(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g)) codes.add(match[0]);
  }
  assert.ok(codes.size > 0, '新增节没有错误码');
  for (const code of codes) {
    const result = spawnSync('git', ['grep', '-l', '-F', '-w', code, '--', 'deploy', 'stage'], {cwd: repo, encoding: 'utf8', windowsHide: true});
    const files = (result.stdout ?? '').split(/\r?\n/).filter(Boolean).filter(file => !file.endsWith('.md'));
    assert.ok(result.status === 0 && files.length > 0, `源码中找不到错误码 ${code}`);
  }
});

test('T5 original parts of both documents match base commit 3eafa3b byte for byte', () => {
  for (const file of docs) {
    const base = execFileSync('git', ['show', `${baseCommit}:${file}`], {cwd: repo, windowsHide: true});
    const current = buffers[file];
    assert.ok(current.subarray(0, base.length).equals(base), `${file} 新增节之前的内容与 ${baseCommit} 不一致`);
  }
});

test('T6 documented dispose actionOrder classes appear in README section', () => {
  const source = read('deploy/maintenance/dispose.mjs');
  const actionOrder = /const\s+actionOrder\s*=\s*\[([\s\S]*?)\];/.exec(source);
  assert.ok(actionOrder, 'dispose.mjs 缺少 actionOrder');
  const classes = [...actionOrder[1].matchAll(/'([A-Z][A-Z0-9_]*)'/g)].map(match => match[1]);
  assert.ok(classes.length > 0, 'actionOrder 没有解析出类名');
  const section = sections['deploy/README.md'];
  for (const name of classes) assert.ok(section.includes(name), `README 新增节缺少 dispose 处理类 ${name}`);
});
