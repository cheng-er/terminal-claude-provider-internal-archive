import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';


export async function main(args) {
  try {
    const {run, rules} = await import('./plugin-p1/check.mjs');
    const options = {};
    for (let index = 0; index < args.length; index += 2) {
      const option = args[index], value = args[index + 1];
      if (!['--root', '--rule'].includes(option) || !value || value.startsWith('--') || Object.hasOwn(options, option)) throw Error('arguments');
      options[option] = value;
    }
    if (options['--rule'] && !rules.includes(options['--rule'])) throw Error('rule');
    const result = run(path.resolve(options['--root'] ?? fileURLToPath(new URL('..', import.meta.url))), options['--rule'], {
      reportAuthority: authority => console.log(JSON.stringify({authority}))
    });
    for (const row of result.rows) console.log(JSON.stringify(row));
    for (const finding of result.findings) console.log(JSON.stringify(finding));
    for (const notice of result.notices) console.log(JSON.stringify(notice));
    return result.exit;
  } catch (error) {
    console.error(error.code === 'P1_PARSER' ? error.message : 'plugin-p1: invalid input, unreadable source or invalid must-clear list or Git history');
    return 2;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) process.exitCode = await main(process.argv.slice(2));
