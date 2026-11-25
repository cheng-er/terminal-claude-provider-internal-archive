import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import test from 'node:test';

const clientRoot = new URL('../../stage/terminal-chat/', import.meta.url);

const HOST_0174 = new Map([
  ['@getpaseo/plugin/client', new Set([
    'PluginFileConflictError', 'PluginFileDeletedError',
    'useFileBytes', 'useFileText', 'useFileUrl', 'usePaseo',
    'useAgent', 'useWorkspace', 'useProject', 'useTerminal',
    'useWorkspaces', 'useAgents', 'useProjects', 'useTerminals',
    'useComposer', 'useComposers', 'useNewWorkspace',
    'useRpc', 'useSubscription', 'defineTranslations', 'useTranslation', 'useTabState',
    'useSettings', 'openExternalUrl', 'getPaseoClient', 'useHosts',
  ])],
  ['@getpaseo/plugin/client/ui', new Set([
    'SettingsSection', 'SettingsCard', 'SettingsRow', 'SettingsSwitch', 'SettingsSelect',
    'SettingsInput', 'SettingsAction', 'ExternalLink', 'SidebarRow', 'SidebarSeparator',
    'WorkspaceRowBadge', 'DocumentFrame', 'Loading', 'SettingsGroup', 'Icon', 'Action',
    'Combobox', 'Select', 'Toggle', 'Modal', 'ScrollView', 'FlatList', 'TextInput',
    'copyText', 'useToast', 'StreamedText', 'Markdown',
  ])],
]);

const MEMBERS_0174 = new Map([
  ['@getpaseo/plugin/client/ui:Modal', new Set(['Content'])],
]);

function sourceFiles() {
  const directory = new URL('client/', clientRoot);
  const files = readdirSync(directory, {encoding: 'utf8'})
    .filter(name => name.endsWith('.ts') || name.endsWith('.tsx'))
    .map(name => new URL(name, directory));
  files.push(new URL('index.client.tsx', clientRoot));
  return files;
}

function importsOf(source) {
  const found = [];
  const pattern = /import\s+(type\s+)?\{([\s\S]*?)\}\s+from\s+(["'])([^"']+)\3/g;
  for (const match of source.matchAll(pattern)) {
    if (match[1]) continue;
    const specifier = match[4];
    for (const part of match[2].split(',')) {
      const trimmed = part.trim();
      if (!trimmed || /^type\s/.test(trimmed)) continue;
      const [name, alias] = trimmed.split(/\s+as\s+/);
      found.push({specifier, name: name.trim(), local: (alias ?? name).trim()});
    }
  }
  return found;
}

function escape(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

test('0.17.4 宿主客户端入口只提供取证清单里的名字与子成员（app-dist 模块 4396/4010/4130）', () => {
  const violations = [];
  for (const file of sourceFiles()) {
    const name = file.pathname.split('/').at(-1);
    const source = readFileSync(file, 'utf8');
    for (const item of importsOf(source)) {
      const provided = HOST_0174.get(item.specifier);
      if (!provided) continue;
      if (!provided.has(item.name)) {
        violations.push(`${name}: ${item.specifier} 没有 ${item.name}`);
      }
      const memberPattern = new RegExp('\\b' + escape(item.local) + '\\s*\\.\\s*([A-Za-z_$][\\w$]*)', 'g');
      const allowed = MEMBERS_0174.get(`${item.specifier}:${item.name}`) ?? new Set();
      for (const access of source.matchAll(memberPattern)) {
        if (!allowed.has(access[1])) {
          violations.push(`${name}: ${item.local}.${access[1]} 不在 0.17.4 宿主形状里`);
        }
      }
    }
  }
  assert.deepEqual(violations, []);
});
