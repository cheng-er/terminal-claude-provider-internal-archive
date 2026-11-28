import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';

const defaultRepo = 'D:\\CCSwitch\\RemoteAgent\\terminal-chat-releases.git';

function git(args, cwd) {
  return execFileSync('git', args, {cwd, encoding: 'utf8', windowsHide: true,
    env: {...process.env, GIT_TERMINAL_PROMPT: '0'}}).trim();
}

export function publishRelease({repo = defaultRepo, source = process.cwd(), tag, branch = 'release', init = false}) {
  const bareRepo = path.resolve(repo);
  const worktree = fs.realpathSync(source);
  if (git(['rev-parse', '--is-inside-work-tree'], worktree) !== 'true' ||
      path.relative(worktree, git(['rev-parse', '--show-toplevel'], worktree)) !== '') throw Error('Source must be a worktree root');
  if (git(['status', '--porcelain', '--untracked-files=normal'], worktree)) throw Error('Source worktree is dirty');
  if (branch !== 'release' || !tag) throw Error('Expected --tag <tag> and branch release');
  const releaseRef = 'refs/heads/release';
  const tagRef = 'refs/tags/' + tag;
  git(['check-ref-format', tagRef], worktree);
  const manifest = git(['show', 'HEAD:stage/terminal-chat/paseo-plugin.json'], worktree);
  if (JSON.parse(manifest).id !== 'terminal-claude-provider') throw Error('Source plugin manifest is invalid');
  const commit = git(['rev-parse', 'HEAD'], worktree);
  if (init && !fs.existsSync(bareRepo)) git(['init', '--bare', '--initial-branch=release', bareRepo], worktree);
  if (!fs.statSync(bareRepo).isDirectory() ||
      git(['rev-parse', '--is-bare-repository'], bareRepo) !== 'true') throw Error('Release destination must be a bare repository');
  const existing = git(['ls-remote', '--tags', '--refs', '--', bareRepo, tagRef], worktree);
  if (existing && existing.split(/\s/)[0] !== commit) throw Error('Release tag is immutable: ' + tag);
  git(['push', '--atomic', '--', bareRepo, commit + ':' + releaseRef, commit + ':' + tagRef], worktree);
  return {commit, tag, bareRepo};
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const {values} = parseArgs({options: {
      repo: {type: 'string'}, source: {type: 'string'}, tag: {type: 'string'},
      branch: {type: 'string'}, init: {type: 'boolean'},
    }});
    console.log(JSON.stringify(publishRelease(values)));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
