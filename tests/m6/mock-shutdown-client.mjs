import {registerHooks} from 'node:module';
const mock=`import fs from 'node:fs';
const log=value=>{const file=process.env.M6_SHUTDOWN_PROBE_LOG;if(file)fs.writeFileSync(file,JSON.stringify(value));};
export class DaemonClient{
 constructor(options){this.options=options;log({phase:'constructed',url:options.url,realNetwork:false});}
 async connect(){log({phase:'connect',url:this.options.url,connectCalled:true,realNetwork:false});}
 async shutdownServer(){log({phase:'shutdown',url:this.options.url,shutdownCalled:true,realNetwork:false});return 'mock shutdown';}
 async close(){}
}`;
registerHooks({resolve(specifier,context,next){if(specifier.includes('/app.asar/node_modules/@getpaseo/client/dist/daemon-client.js'))return {url:'data:text/javascript,'+encodeURIComponent(mock),shortCircuit:true};return next(specifier,context);}});
