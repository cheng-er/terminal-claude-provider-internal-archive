import {classifyMaintenance} from './maintenance/index.mjs';

const [registry, agentsRoot] = process.argv.slice(2);
if (!registry || !agentsRoot) throw Error('INVALID_CLASSIFY_ARGS');
const result = await classifyMaintenance({registry, agentsRoot});
process.stdout.write(JSON.stringify(result));
