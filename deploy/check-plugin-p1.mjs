import {fileURLToPath,pathToFileURL} from 'node:url';
import path from 'node:path';


export async function main(args) {
  try {
    const {runAsync, rules} = await import('./plugin-p1/check.mjs');
    const options = {};
    for (let index = 0; index < args.length; index += 2) {
      const option = args[index], value = args[index + 1];
      if (!['--root', '--rule'].includes(option) || !value || value.startsWith('--') || Object.hasOwn(options, option)) throw Error('arguments');
      options[option] = value;
    }
    if (options['--rule'] && !rules.includes(options['--rule'])) throw Error('rule');
    const result = await runAsync(path.resolve(options['--root'] ?? fileURLToPath(new URL('..', import.meta.url))), options['--rule'], {
      reportAuthority: authority => console.log(JSON.stringify({authority}))
    });
    for (const row of result.rows) console.log(JSON.stringify(row));
    for (const finding of result.findings) console.log(JSON.stringify(finding));
    for (const status of result.statuses) console.log(JSON.stringify(status));
    for (const notice of result.notices) console.log(JSON.stringify(notice));
    return result.exit;
  } catch (error) {
    const reasons=new Map([['phase moved backwards','PHASE_REGRESSION'],['invalid phase','INVALID_PHASE'],
      ['invalid must-clear item or deadline','INVALID_ITEM_OR_DEADLINE'],['missing candidate source','MISSING_CANDIDATE_SOURCE'],
      ['syntax','INVALID_SOURCE_SYNTAX'],['arguments','INVALID_ARGUMENTS'],['rule','UNKNOWN_RULE']]);
    console.error(error.code==='P1_PARSER'?error.message:'plugin-p1: '+(reasons.get(error.message)??'INPUT_OR_GIT_ERROR'));
    return 2;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) process.exitCode = await main(process.argv.slice(2));
