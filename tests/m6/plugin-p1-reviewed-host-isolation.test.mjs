import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {ts} from '../../deploy/plugin-p1/scan.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const installPath = /(?:program files|program%20files)[\\/]+paseo(?:[\\/]|$)/i;
const readCall = /^(?:readFile(?:Sync)?|open(?:Sync)?|readdir(?:Sync)?|stat(?:Sync)?|lstat(?:Sync)?|existsSync|createReadStream|copyFile(?:Sync)?|cp(?:Sync)?|spawn(?:Sync)?|execFile(?:Sync)?)$/;
const registryLoader = /^(?:resolveReviewedHost|loadReviewedRegistry|listReviewedVersions|getReviewedVersion)$/;

test('ordinary suites use explicit reviewed fixtures and never invoke the compatibility runner', () => {
  const runner = fs.readFileSync(path.join(root, 'deploy/run-tests.mjs'), 'utf8');
  const k5 = [...runner.matchAll(/['"]([^'"\n]+\.test\.mjs)['"]/g)]
    .map(([, rel]) => path.resolve(root, 'deploy', rel));
  const files = new Set([
    ...fs.globSync('tests/m6/**/*.test.mjs', {cwd: root}).map(file => path.resolve(root, file)),
    ...k5,
    path.join(root, 'deploy/test-support.mjs')
  ]);
  const issues = [];
  for (const file of files) {
    const rel = path.relative(root, file);
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const flag = (node, kind) => issues.push(rel + ':' +
      (source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1) + ' ' + kind);
    function visit(node) {
      if (ts.isStringLiteralLike(node) && /(?:^|[\\/])host-compat(?:[\\/]|$)/.test(node.text))
        flag(node, 'compatibility runner');
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(source);
        const name = callee.split('.').at(-1);
        if (readCall.test(name) && node.arguments.some(arg => installPath.test(arg.getText(source).replace(/['"]$/, ''))))
          flag(node, 'official install I/O');
        if (readCall.test(name) && node.arguments.some(arg => /['"]deploy(?:['"]\s*,\s*['"]|[/\\]+)reviewed-paseo(?:[/\\]|['"])/.test(arg.getText(source))))
          flag(node, 'direct production registry I/O');
        if (registryLoader.test(callee)) {
          const optionsIndex = ['listReviewedVersions', 'loadReviewedRegistry'].includes(callee) ? 0 : 1;
          if (!node.arguments[optionsIndex] || /^\{\s*\}$/.test(node.arguments[optionsIndex].getText(source)))
            flag(node, 'implicit production registry');
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  assert.deepEqual(issues, []);
});
