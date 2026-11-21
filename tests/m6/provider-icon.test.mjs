import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

import os from 'node:os';
import {stagePlugin} from '../../stage/terminal-chat/tools/stage-plugin.mjs';
import {writeTrustedRootsLocator} from '../../deploy/write-trusted-roots.mjs';

const work = path.resolve(import.meta.dirname, '../..');
const providerDir = path.join(work, 'stage/terminal-chat');
const iconFile = path.join(providerDir, 'provider/icon.svg');
const maxBytes = 64 * 1024;

function assertValidSvgXml(svg) {
  assert.match(svg, /^\s*<svg(?:\s|>)/i, 'must start with <svg>');
  assert.match(svg, /<\/svg>\s*$/i, 'must end with </svg>');
  assert.doesNotMatch(svg, /<script(?:\s|>)/i);
  assert.doesNotMatch(svg, /<foreignObject(?:\s|>)/i);
  assert.doesNotMatch(svg, /<style(?:\s|>)/i);
  assert.doesNotMatch(svg, /\son[a-z0-9_-]*\s*=/i);
  assert.doesNotMatch(svg, /javascript\s*:/i);
  for (const match of svg.matchAll(/\s(?:href|xlink:href)\s*=\s*(?:(["'])(.*?)\1|([^\s>]+))/gi)) {
    const href = match[2] ?? match[3] ?? '';
    assert.ok(href.startsWith('#'), `external href forbidden: ${href}`);
  }
  const stack = [];
  const tagPattern = /<(\/?)([a-zA-Z][a-zA-Z0-9:_-]*)([^>]*)>/g;
  let lastIndex = 0;
  for (const match of svg.matchAll(tagPattern)) {
    const between = svg.slice(lastIndex, match.index);
    assert.equal(between.trim(), '', `unexpected text/junk between tags: ${between}`);
    lastIndex = match.index + match[0].length;
    const [, closing, tagName, rawAttrs] = match;
    const selfClosing = rawAttrs.trimEnd().endsWith('/');
    const attrText = selfClosing ? rawAttrs.trimEnd().slice(0, -1) : rawAttrs;
    if (closing) {
      assert.equal(attrText.trim(), '');
      assert.equal(stack.pop(), tagName, `mismatched closing tag </${tagName}>`);
    } else {
      let rest = attrText.trim();
      while (rest.length > 0) {
        const attrMatch = /^([a-zA-Z_:][a-zA-Z0-9:._-]*)\s*=\s*(?:"([^"<&]*)"|'([^'<&]*)')/.exec(rest);
        assert.ok(attrMatch, `invalid XML attribute syntax near: ${rest}`);
        rest = rest.slice(attrMatch[0].length).trimStart();
      }
      if (!selfClosing) stack.push(tagName);
    }
  }
  assert.equal(svg.slice(lastIndex).trim(), '');
  assert.deepEqual(stack, [], 'unclosed XML tags remain');
}

if (!process.versions.electron) {
  test('icon.svg is valid, self-contained, uses currentColor, and is under 64 KiB', async () => {
    const stat = await fs.stat(iconFile);
    assert.ok(stat.isFile());
    const bytes = await fs.readFile(iconFile);
    assert.ok(bytes.byteLength > 0 && bytes.byteLength <= maxBytes, `size ${bytes.byteLength} out of range`);
    const svg = bytes.toString('utf8');
    assertValidSvgXml(svg);
    assert.match(svg, /\bviewBox="0 0 24 24"/);
    assert.match(svg, /\bcurrentColor\b/);
    assert.doesNotMatch(svg, /\bid=/i, 'avoid duplicate DOM id collisions');
  });

  test('Paseo Electron plugin loader compiles provider, loads iconSvg, and preserves display label', async () => {
    const result = await promisify(execFile)(
      'C:/Program Files/Paseo/Paseo.exe',
      ['--test', '--test-reporter=tap', '--test-timeout=45000', import.meta.filename],
      {
        env: {
          ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('NODE_TEST_') && !k.startsWith('NODE_CHANNEL_'))),
          NODE_OPTIONS: '',
          ELECTRON_RUN_AS_NODE: '1',
        },
        windowsHide: true,
        timeout: 30000,
      },
    );
    assert.match(result.stdout, /# tests 2\r?\n/);
    assert.match(result.stdout, /# pass 2\r?\n/);
    for (const key of ['fail', 'cancelled', 'skipped']) {
      assert.match(result.stdout, new RegExp(`# ${key} 0\\r?\\n`));
    }
  });
}

if (process.versions.electron) {
  const asarRoot = 'C:/Program Files/Paseo/resources/app.asar';
  const { compileDirectoryPlugin } = await import(pathToFileURL(path.join(asarRoot, 'node_modules/@getpaseo/server/dist/server/server/plugins/compiler-build.js')));
  const { evaluateBundle } = await import(pathToFileURL(path.join(asarRoot, 'node_modules/@getpaseo/server/dist/server/server/plugins/bundle-evaluator.js')));
  const { readPluginProviderIcon } = await import(pathToFileURL(path.join(asarRoot, 'node_modules/@getpaseo/server/dist/server/server/plugins/provider-icon.js')));
  const { findSvgIconProblem, PLUGIN_SVG_ICON_MAX_BYTES } = await import(pathToFileURL(path.join(asarRoot, 'node_modules/@getpaseo/plugin/dist/icons.js')));
  const { buildProviderRegistry } = await import(pathToFileURL(path.join(asarRoot, 'node_modules/@getpaseo/server/dist/server/server/agent/provider-registry.js')));

  test('compiled plugin registers terminal-claude with 终端 Claude label and valid icon.svg', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'm6-provider-icon-'));
    t.after(() => fs.rm(root, {recursive:true,force:true}));
    const plugin = stagePlugin(providerDir, path.join(root, 'plugin'));
    const runtime = path.join(root, 'runtime.json');
    await fs.writeFile(runtime, JSON.stringify({hiddenTerminal:true, managedEnabled:true, registry:root, nativeMcpPrivateRoot:path.join(root,'private')}));
    await writeTrustedRootsLocator(plugin, runtime, {stateRoot:path.join(root,'state')});
    const compiled = await compileDirectoryPlugin(plugin, '0.16.2');
    assert.equal(compiled.manifest.id, 'terminal-claude-provider');
    const setup = evaluateBundle(compiled.serverBundle);
    const registered = [];
    setup({ registerProvider: provider => registered.push(provider), registerSettings(){}, handle(){} });
    assert.equal(registered.length, 1);
    const reg = registered[0];
    assert.equal(reg.id, 'terminal-claude');
    assert.equal(reg.label, '终端 Claude');
    assert.equal(reg.icon, 'provider/icon.svg');

    const iconSvg = await readPluginProviderIcon(plugin, reg.icon);
    assert.equal(findSvgIconProblem(iconSvg), null);
    assert.ok(Buffer.byteLength(iconSvg, 'utf8') <= PLUGIN_SVG_ICON_MAX_BYTES);
    assertValidSvgXml(iconSvg);
  });

  test('buildProviderRegistry keeps plugin label when deploy desiredProvider omits label, and respects explicit override', async () => {
    const iconSvg = await readPluginProviderIcon(providerDir, 'provider/icon.svg');
    const noopLogger = { child: () => noopLogger, info() {}, warn() {}, error() {}, debug() {} };
    const pluginProviders = {
      'terminal-claude': {
        id: 'terminal-claude',
        label: '终端 Claude',
        description: 'Plugin provider 终端 Claude',
        iconSvg,
        defaultModeId: null,
        modes: [],
        supportsExactMcpPreapproval: true,
        createClient: () => ({ capabilities: {}, close: async () => {} }),
      },
    };

    const deployed = buildProviderRegistry(noopLogger, {
      pluginProviders,
      providerOverrides: {
        'terminal-claude': {
          command: ['node', 'bridge.mjs'],
          env: { TERMINAL_CHAT_RUNTIME: 'runtime.json' },
        },
      },
    });
    assert.equal(deployed['terminal-claude'].label, '终端 Claude');
    assert.equal(deployed['terminal-claude'].iconSvg, iconSvg);

    const overridden = buildProviderRegistry(noopLogger, {
      pluginProviders,
      providerOverrides: {
        'terminal-claude': {
          label: 'Custom Label',
          command: ['node', 'bridge.mjs'],
        },
      },
    });
    assert.equal(overridden['terminal-claude'].label, 'Custom Label');
  });
}
