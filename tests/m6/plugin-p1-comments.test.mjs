import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {run} from '../../deploy/plugin-p1/check.mjs';

const cases = [
  ['review2 S5-new-file', 'stage/terminal-chat/server/feature.ts', '// first do X\nexport const f=1;\n'],
  ['review2 S5-jsx', 'stage/terminal-chat/client/view.tsx', 'export const View=()=> <div>{/* explain business */}</div>;\n'],
  ['review2 S5-eof', 'stage/terminal-chat/server/eof.ts', 'export const a=1;\n/* later */\n'],
  ['review2 S5-deploy-subdir', 'deploy/lib/helper.mjs', '// explain\nexport const h=1;\n'],
  ['review2 S5-deploy-audit-name', 'deploy/audit-writer.mjs', '// explain\nexport const h=1;\n'],
  ['review2 S5-ts-ignore', 'stage/terminal-chat/server/feature.ts', "// @ts-ignore\nexport const f:number='x';\n"],
  ['自加 S5 nested CTS', 'deploy/a/nested/rename.cts', 'export const x = /* explain */ 4;'],
  ['自加 S5 D2 maintainer', 'deploy/d2-future.cjs', 'module.exports = 3; // audit later'],
  ['自加 S5 test-shaped maintenance module', 'deploy/check-plugin-p1.test.mjs', '/* fix */ export default 0;'],
  ['自加 S5 literal control', 'deploy/other/test-support.mjs', "export default '// no comment';", 0],
];

for (const [title, file, code, expected = 1] of cases) {
  test(title, t => {
    const parent = path.resolve(process.env.PLUGIN_P1_TEST_ROOT ?? path.join(import.meta.dirname, '../../../runs/rework1/fixtures'));
    fs.mkdirSync(parent, {recursive: true});
    const root = fs.mkdtempSync(path.join(parent, 'comments-'));
    t.after(() => fs.rmSync(root, {recursive: true, force: true}));
    const stage = path.join(root, 'stage/terminal-chat');
    fs.mkdirSync(stage, {recursive: true});
    fs.writeFileSync(path.join(stage, 'index.server.ts'), 'export {};');
    const dest = path.join(root, file);
    fs.mkdirSync(path.dirname(dest), {recursive: true});
    fs.writeFileSync(dest, code);
    const result = run(root, 'S5', {registry: []});
    assert.equal(result.exit, expected);
    assert.equal(result.rows[0].covered, 2);
    assert.equal(result.findings.length, expected);
    if (expected) {
      assert.equal(result.findings[0].file, file);
      assert.equal(result.findings[0].reason, 'FIRST_PARTY_COMMENT');
    }
  });
}
