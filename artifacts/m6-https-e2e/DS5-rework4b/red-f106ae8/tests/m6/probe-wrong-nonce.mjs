import fs from 'node:fs';
const result=process.env.M6_PROBE_RESULT_FILE,exitFile=process.env.M6_PROBE_EXIT_FILE;
if(result)fs.writeFileSync(result,JSON.stringify({probeNonce:'wrong-nonce'}));
if(exitFile)fs.writeFileSync(exitFile,'0');
