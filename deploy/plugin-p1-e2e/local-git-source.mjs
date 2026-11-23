import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {childEnv, validateRoot} from './isolated-env.mjs';
import {git as gitExe, system32} from './windows-runtime.mjs';

const pluginPath = 'stage/terminal-chat';

function localCommand(root) {
  const env = childEnv({root});
  Object.assign(env, {
    GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(root, 'fixture.gitconfig'),
    GIT_TERMINAL_PROMPT: '0',
  });

  return (executable, args, cwd) => {
    const program = executable === 'git' ? gitExe : executable;
    const result = spawnSync(program, args, {cwd, env, encoding: 'utf8', windowsHide: true, timeout: 60000});
    assert.equal(result.status, 0, result.error?.message ?? result.stderr);
    return result.stdout.trim();
  };
}

export function extractPluginTree({root: input, fromRepo, revision, run: command}) {
  const root = validateRoot(input);
  assert.match(revision, /^[a-f0-9]{7,64}$/i);
  const sourceTree = path.join(root, 'source-tree');
  const archive = path.join(root, 'source.tar');
  const run = command ?? localCommand(root);
  const listing = run('git', ['ls-tree', '-r', revision, '--', pluginPath], fromRepo);
  assert(listing && listing.split('\n').every(row => /^100(?:644|755) blob /.test(row)), 'Plugin tree contains a non-file entry');
  fs.mkdirSync(sourceTree);
  run('git', ['archive', '--format=tar', '--output=' + archive, revision, pluginPath], fromRepo);
  run(path.join(system32, 'tar.exe'), ['-xf', archive], sourceTree);
  return path.join(sourceTree, pluginPath);
}

export function makeLocalSource({root: input, fromRepo, commits, run: command}) {
  const root = validateRoot(input);
  assert.equal(commits.length, 2);
  const [revision, change] = commits;
  assert(typeof change.readmeAppend === 'string' && change.readmeAppend.length > 0);
  const source = extractPluginTree({root, fromRepo, revision, run: command});
  const repository = path.join(root, 'source-repo');
  const run = command ?? localCommand(root);

  function git(args) {
    return run('git', ['-c', 'core.autocrlf=false', '-c', 'core.hooksPath=' + path.join(root, 'hooks'), ...args], repository);
  }

  fs.mkdirSync(repository);
  fs.mkdirSync(path.join(repository, 'stage'));
  fs.cpSync(source, path.join(repository, pluginPath), {recursive: true});
  git(['init', '--initial-branch=main']);
  function commit(message) {
    git(['add', '--force', '--', pluginPath]);
    git(['-c', 'user.name=E2E1 fixture', '-c', 'user.email=e2e1@example.invalid', '-c', 'commit.gpgSign=false', 'commit', '-m', message]);
    return git(['rev-parse', 'HEAD']);
  }
  const sha1 = commit('Import terminal-chat from ' + revision);
  const originalTree = run('git', ['rev-parse', revision + ':' + pluginPath], fromRepo);
  assert.equal(git(['rev-parse', sha1 + ':' + pluginPath]), originalTree, 'Fixture plugin tree differs from the original commit');
  fs.appendFileSync(path.join(repository, pluginPath, 'README.md'), change.readmeAppend);
  const sha2 = commit('Add local smoke update marker');
  assert.equal(git(['diff', '--name-only', sha1, sha2]), pluginPath + '/README.md');
  return {url: pathToFileURL(repository).href, revisions: [sha1, sha2], pluginPath};
}
