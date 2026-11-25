import {createHash} from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {readAsarFile} from '../stage/terminal-chat/managed-contract.mjs';
import {captureNativeCliPin} from '../stage/terminal-chat/native-cli-admission.mjs';
import {cliCheck} from './engine.mjs';
import {canonicalPath, fail} from './platform.mjs';
import {
  DEFAULT_REGISTRY_DIR,
  REVIEWED_BY,
  readInstallIdentity,
  validateRegistryEntry
} from './reviewed-paseo.mjs';

const DEFAULT_INSTALL = 'C:\\Program Files\\Paseo';
const DEFAULT_SOURCE = path.resolve(import.meta.dirname, '../stage/terminal-chat');
const AGENT_ENTRY = 'node_modules/@getpaseo/server/dist/server/server/agent/providers/claude/agent.js';
const MODEL_MANIFEST_ENTRY = 'node_modules/@getpaseo/server/dist/server/server/agent/providers/claude/model-manifest.js';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

const insideOrEqual = (root, target) => {
  const base = canonicalPath(root);
  const child = canonicalPath(target);
  return child === base || child.startsWith(base + '\\');
};

function realPathOf(file) {
  try {
    return fs.realpathSync.native(file);
  } catch {
    return path.resolve(file);
  }
}

function assertSafeOutputPath(targetOut, registryDir = DEFAULT_REGISTRY_DIR) {
  const resolvedOut = path.resolve(targetOut);
  const resolvedReg = path.resolve(registryDir);
  const realReg = realPathOf(resolvedReg);
  if (insideOrEqual(resolvedReg, resolvedOut) || insideOrEqual(realReg, resolvedOut)) {
    fail('REVIEW_OUTPUT_IN_REGISTRY_FORBIDDEN');
  }
  let probe = resolvedOut;
  const tail = [];
  while (true) {
    const stat = fs.lstatSync(probe, {throwIfNoEntry: false});
    if (stat) {
      const realProbe = realPathOf(probe);
      const effective = tail.length ? path.join(realProbe, ...tail.slice().reverse()) : realProbe;
      if (insideOrEqual(resolvedReg, effective) || insideOrEqual(realReg, effective)) {
        fail('REVIEW_OUTPUT_IN_REGISTRY_FORBIDDEN');
      }
      if (stat.isSymbolicLink() || stat.isFile() && stat.nlink !== 1) {
        fail('LINK_FORBIDDEN');
      }
      if (tail.length === 0) {
        if (!stat.isFile()) fail('NON_REGULAR_FILE');
      } else if (!stat.isDirectory()) {
        fail('NON_REGULAR_FILE');
      }
      break;
    }
    const parent = path.dirname(probe);
    if (parent === probe) break;
    tail.push(path.basename(probe));
    probe = parent;
  }
  noLinks(resolvedOut);
}

function printHelp() {
  process.stdout.write(
    'Usage: node deploy/review-paseo-version.mjs [--install <dir>] [--out <file>] [--source <dir>]\n\n' +
    'Inspect a read-only Paseo installation and generate a verified reviewed-paseo draft JSON.\n' +
    'Never writes into deploy/reviewed-paseo/ or runs git commit.\n\n' +
    'Options:\n' +
    '  --install <dir>   Paseo installation directory (default: C:\\Program Files\\Paseo)\n' +
    '  --out <file>      Output JSON path outside deploy/reviewed-paseo/ (default: temp file)\n' +
    '  --source <dir>    Plugin candidate directory for local pin checks (default: stage/terminal-chat)\n' +
    '  --help, -h        Show this help message\n'
  );
}

function parseArgs(argv) {
  let install = DEFAULT_INSTALL;
  let out = null;
  let source = DEFAULT_SOURCE;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') return {help: true};
    if (arg === '--install') {
      const value = argv[++i];
      if (!value) fail('INVALID_ARGUMENTS');
      install = value;
    } else if (arg === '--out') {
      const value = argv[++i];
      if (!value) fail('INVALID_ARGUMENTS');
      out = value;
    } else if (arg === '--source') {
      const value = argv[++i];
      if (!value) fail('INVALID_ARGUMENTS');
      source = value;
    } else {
      fail('INVALID_ARGUMENTS');
    }
  }
  return {help: false, install, out, source};
}

function noLinks(file) {
  let at = path.resolve(file);
  while (true) {
    try {
      const stat = fs.lstatSync(at);
      if (stat.isSymbolicLink() || stat.isFile() && stat.nlink !== 1) fail('LINK_FORBIDDEN');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    const parent = path.dirname(at);
    if (parent === at) break;
    at = parent;
  }
}

export async function generateReviewedHostDraft({
  installRoot = DEFAULT_INSTALL,
  outPath = null,
  sourceRoot = DEFAULT_SOURCE
} = {}) {
  if (process.versions.electron) fail('NATIVE_CLI_CAPTURE_REQUIRES_SYSTEM_NODE');
  if (typeof installRoot !== 'string' || !path.isAbsolute(installRoot)) fail('INVALID_INSTALL_ROOT');
  if (outPath !== null) {
    if (typeof outPath !== 'string' || !outPath.trim() || outPath.includes('\0')) fail('INVALID_ARGUMENTS');
    assertSafeOutputPath(outPath);
  }

  const resolvedInstall = path.resolve(installRoot);
  const resolvedSource = path.resolve(sourceRoot);
  const installIdentity = readInstallIdentity(resolvedInstall, {includeFileVersion: true});
  if (!installIdentity.paseoExe.fileVersion) fail('REVIEW_FILE_VERSION_UNAVAILABLE');

  const asarPath = path.join(resolvedInstall, 'resources', 'app.asar');
  const pkg = JSON.parse(readAsarFile(asarPath, 'package.json', {maxEntryBytes: 256 * 1024}).toString('utf8'));
  const version = typeof pkg?.version === 'string' && pkg.version.trim() ? pkg.version.trim() : null;
  if (!version) fail('REVIEW_PACKAGE_VERSION_UNAVAILABLE');

  const targetOut = path.resolve(outPath ?? path.join(os.tmpdir(), `paseo-review-${version}.json`));
  assertSafeOutputPath(targetOut);

  const program = path.join(resolvedInstall, 'Paseo.exe');
  const runner = path.join(resolvedInstall, 'resources', 'app.asar.unpacked', 'dist', 'daemon', 'node-entrypoint-runner.js');
  const cliEntry = path.join(asarPath, 'node_modules', '@getpaseo', 'cli', 'dist', 'index.js');
  const clientModule = path.join(asarPath, 'node_modules', '@getpaseo', 'client', 'dist', 'daemon-client.js');
  const hostModule = path.join(asarPath, 'node_modules', '@getpaseo', 'client', 'dist', 'node', 'index.js');
  noLinks(runner);
  if (!fs.lstatSync(runner, {throwIfNoEntry: false})?.isFile()) fail('REVIEW_RUNNER_MISSING');

  const cliArgs = ['--disable-warning=DEP0040', runner, 'node-script', cliEntry];
  const trustedEnv = Object.fromEntries(
    ['SystemRoot', 'WINDIR', 'PATH', 'PATHEXT', 'COMSPEC', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'PROGRAMFILES']
      .filter(key => typeof process.env[key] === 'string')
      .map(key => [key, process.env[key]])
  );
  trustedEnv.ELECTRON_RUN_AS_NODE = '1';

  const admissionPin = await captureNativeCliPin(
    {program, args: cliArgs, clientModule, hostModule},
    {env: trustedEnv, timeoutMs: 20000}
  );
  if (admissionPin.cliVersion !== version || admissionPin.clientVersion !== version) {
    fail('REVIEW_CLI_VERSION_MISMATCH');
  }

  const vendorSource = {
    sourceAgentSha256: sha(readAsarFile(asarPath, AGENT_ENTRY, {maxEntryBytes: 4 * 1024 * 1024})),
    modelManifestSha256: sha(readAsarFile(asarPath, MODEL_MANIFEST_ENTRY, {maxEntryBytes: 1024 * 1024}))
  };

  const entry = {
    version,
    installIdentity,
    cli: {
      program,
      args: cliArgs,
      admissionPin
    },
    vendorSource,
    reviewedBy: REVIEWED_BY
  };
  validateRegistryEntry(entry, version);

  const bytes = Buffer.from(JSON.stringify(entry, null, 2) + '\n', 'utf8');
  assertSafeOutputPath(targetOut);
  fs.mkdirSync(path.dirname(targetOut), {recursive: true});
  noLinks(targetOut);
  fs.writeFileSync(targetOut, bytes);

  const reread = JSON.parse(fs.readFileSync(targetOut, 'utf8'));
  validateRegistryEntry(reread, version);
  const recheckedIdentity = readInstallIdentity(resolvedInstall, {includeFileVersion: true});
  if (JSON.stringify(recheckedIdentity) !== JSON.stringify(reread.installIdentity)) {
    fail('REVIEW_IDENTITY_RECHECK_FAILED');
  }
  const recheckedVendor = {
    sourceAgentSha256: sha(readAsarFile(asarPath, AGENT_ENTRY, {maxEntryBytes: 4 * 1024 * 1024})),
    modelManifestSha256: sha(readAsarFile(asarPath, MODEL_MANIFEST_ENTRY, {maxEntryBytes: 1024 * 1024}))
  };
  if (JSON.stringify(recheckedVendor) !== JSON.stringify(reread.vendorSource)) {
    fail('REVIEW_VENDOR_RECHECK_FAILED');
  }

  const verifyRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'paseo-review-verify-'));
  try {
    const regDir = path.join(verifyRoot, 'reviewed-paseo');
    const cliFile = path.join(verifyRoot, 'reviewed-cli.json');
    fs.mkdirSync(regDir, {recursive: true});
    fs.writeFileSync(path.join(regDir, `${version}.json`), bytes);
    fs.writeFileSync(cliFile, JSON.stringify(reread.cli, null, 2) + '\n');
    cliCheck(
      {source: resolvedSource, paseoInstallRoot: resolvedInstall, reviewedCli: cliFile},
      {registryDir: regDir}
    );
  } finally {
    fs.rmSync(verifyRoot, {recursive: true, force: true});
  }

  return {ok: true, version, out: targetOut, sha256: sha(bytes)};
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.help) {
      printHelp();
    } else {
      const result = await generateReviewedHostDraft({
        installRoot: opts.install,
        outPath: opts.out,
        sourceRoot: opts.source
      });
      process.stdout.write(JSON.stringify(result) + '\n');
    }
  } catch (error) {
    process.stderr.write((error?.code ? error.code + ': ' : '') + (error?.message ?? String(error)) + '\n');
    process.exitCode = 1;
  }
}
