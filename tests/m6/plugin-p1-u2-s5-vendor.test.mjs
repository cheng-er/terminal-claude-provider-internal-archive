import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {run} from '../../deploy/plugin-p1/check.mjs';

const reviewed = Buffer.from('\uFEFF// upstream compatibility note\r\nexport default 0;\r\n');
const digest = createHash('sha256').update(reviewed).digest('hex');
const changed = Buffer.from(reviewed);
changed[changed.indexOf('0;')] = '1'.charCodeAt(0);

for (const [title, file, bytes, expected] of [
  ['S5 accepts the exact reviewed vendor bytes', 'vendor/rule.mjs', reviewed, 0],
  ['S5 reports the vendor comment after one byte changes', 'vendor/rule.mjs', changed, 1],
  ['S5 reports the same bytes at an unlisted vendor path', 'vendor/other.mjs', reviewed, 1],
  ['S5 reports the same bytes and filename outside vendor', 'rule.mjs', reviewed, 1],
]) {
  test(title, t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'u2-s5-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    const stage = path.join(root, 'stage/terminal-chat');
    fs.mkdirSync(path.join(stage, 'vendor'), {recursive: true});
    fs.writeFileSync(path.join(stage, 'vendor/VERSION.json'), JSON.stringify({files: {'rule.mjs': digest}}));
    fs.writeFileSync(path.join(stage, file), bytes);

    const result = run(root, 'S5');
    assert.equal(result.exit, expected);
    assert.equal(result.rows[0].covered, 1);
    assert.deepEqual(result.findings.map(hit => [hit.file, hit.reason]),
      expected ? [['stage/terminal-chat/' + file, 'FIRST_PARTY_COMMENT']] : []);
  });
}
