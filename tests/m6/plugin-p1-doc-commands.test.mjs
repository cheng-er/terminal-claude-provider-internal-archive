import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync, spawnSync} from 'node:child_process';

const repo = path.resolve(import.meta.dirname, '../..');
const baseCommit = '3eafa3b';
const marker = '## 插件第一期：迁移、更新、回退和维护处置';
const docs = ['deploy/README.md', 'M6-切换手册.md'];
const read = file => fs.readFileSync(path.join(repo, file), 'utf8');
const buffers = Object.fromEntries(docs.map(file => [file, fs.readFileSync(path.join(repo, file))]));

function newSection(file) {
  const text = buffers[file].toString('utf8');
  const at = text.lastIndexOf(marker);
  return at === -1 ? '' : text.slice(at);
}

const sections = Object.fromEntries(docs.map(file => [file, newSection(file)]));

test('T1 documented terminal-chat-deploy.ps1 phases and parameters exist', () => {
  const ps1 = read('deploy/terminal-chat-deploy.ps1');
  const paramText = ps1.slice(ps1.indexOf('param('), ps1.indexOf('$ErrorActionPreference'));
  const params = new Set([...paramText.matchAll(/\$([A-Za-z_]\w*)/g)].map(match => match[1].toLowerCase()));
  const validate = /\[ValidateSet\(([^)]*)\)\]/.exec(paramText);
  assert.ok(validate, 'ps1 缺少 ValidateSet');
  const phases = new Set([...validate[1].matchAll(/'([^']+)'/g)].map(match => match[1]));
  const commands = [];
  for (const [file, section] of Object.entries(sections)) {
    for (const line of section.split(/\r?\n/)) if (line.includes('terminal-chat-deploy.ps1')) commands.push({file, line});
  }
  assert.ok(commands.length > 0, '新增节没有调用 terminal-chat-deploy.ps1 的命令');
  for (const {file, line} of commands) {
    const phase = /-Phase\s+(\S+)/.exec(line);
    assert.ok(phase, `${file} 命令缺少 -Phase：${line}`);
    assert.ok(phases.has(phase[1]), `${file} 出现未知 -Phase ${phase[1]}`);
    for (const match of line.matchAll(/(?:^|\s)-([A-Za-z][A-Za-z0-9]*)/g)) {
      assert.ok(params.has(match[1].toLowerCase()), `${file} 出现未知参数 -${match[1]}`);
    }
  }
});

test('T2 documented operation values are accepted by migration entry', () => {
  const source = read('deploy/plugin-migration.mjs');
  const acceptedMatch = /const\s+migrate\s*=\s*'([^']+)'\s*,\s*update\s*=\s*'([^']+)'/.exec(source);
  assert.ok(acceptedMatch, 'plugin-migration.mjs 缺少 operation 白名单');
  const accepted = new Set([acceptedMatch[1], acceptedMatch[2]]);
  const found = new Set();
  for (const section of Object.values(sections)) {
    for (const match of section.matchAll(/"operation"\s*:\s*"([^"]+)"/g)) found.add(match[1]);
    for (const match of section.matchAll(/`((?:migrate|update)-plugin)`/g)) found.add(match[1]);
  }
  assert.ok(found.size > 0, '新增节没有写 operation 取值');
  for (const value of found) assert.ok(accepted.has(value), `未知 operation：${value}`);
});

test('T3 documented Paseo support range equals plugin manifest requirement', () => {
  const manifest = JSON.parse(read('stage/terminal-chat/paseo-plugin.json'));
  const range = manifest.requirements.paseo;
  for (const [file, section] of Object.entries(sections)) {
    assert.ok(section.includes(`Paseo 支持范围：\`${range}\``), `${file} 的 Paseo 支持范围与清单不一致`);
  }
});

test('T4 documented error codes exist in deploy or stage sources', () => {
  const codes = new Set();
  for (const section of Object.values(sections)) {
    for (const match of section.matchAll(/\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g)) codes.add(match[0]);
  }
  assert.ok(codes.size > 0, '新增节没有错误码');
  for (const code of codes) {
    const result = spawnSync('git', ['grep', '-l', '-F', code, '--', 'deploy', 'stage'], {cwd: repo, encoding: 'utf8', windowsHide: true});
    const files = (result.stdout ?? '').split(/\r?\n/).filter(Boolean).filter(file => !file.endsWith('.md'));
    assert.ok(result.status === 0 && files.length > 0, `源码中找不到错误码 ${code}`);
  }
});

test('T5 original parts of both documents match base commit 3eafa3b byte for byte', () => {
  for (const file of docs) {
    const base = execFileSync('git', ['show', `${baseCommit}:${file}`], {cwd: repo, windowsHide: true});
    const current = buffers[file];
    assert.ok(current.length > base.length, `${file} 没有新增内容`);
    assert.ok(current.subarray(0, base.length).equals(base), `${file} 新增节之前的内容与 ${baseCommit} 不一致`);
  }
});
