import path from 'node:path';

export function bridgeLaunch(launch, trusted) {
  if (!trusted.pluginRoot) return launch;
  const args = launch.args ?? [];
  const target = path.join(trusted.pluginRoot, 'bridge.mjs');
  return {...launch, args: args.length
    ? args.map(arg => path.win32.basename(arg).toLowerCase() === 'bridge.mjs' ? target : arg)
    : [target]};
}
