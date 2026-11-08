import fs from 'node:fs';import path from 'node:path';
export class ChangeHub {
 constructor(refresh,{interval=2000,coalesce=25,timeout=25000,watch=true}={}){this.refresh=refresh;this.interval=interval;this.coalesce=coalesce;this.timeout=timeout;this.watchEnabled=watch;this.revision=0;this.waiters=new Set();this.watchers=new Map();this.closed=false;this.running=null;this.timer=null;this.poll=null;this.again=false;}
 start(){if(this.poll)return;this.poll=setInterval(()=>this.schedule(),this.interval);void this.flush();}
 schedule(){if(this.closed)return;if(this.running){this.again=true;return;}if(!this.timer)this.timer=setTimeout(()=>{this.timer=null;void this.flush();},this.coalesce);}
 async flush(){if(this.closed)return;if(this.running){this.again=true;return this.running;}this.running=(async()=>{try{if(await this.refresh()){this.revision++;for(const wake of [...this.waiters])wake();}}catch{this.revision++;for(const wake of [...this.waiters])wake();}finally{this.running=null;if(this.again){this.again=false;this.schedule();}}})();return this.running;}
 watch(paths){if(!this.watchEnabled)return;const dirs=new Set(paths.map(p=>path.resolve(p)));for(const [dir,w]of this.watchers)if(!dirs.has(dir)){w.close();this.watchers.delete(dir);}for(const dir of dirs)if(!this.watchers.has(dir))try{const w=fs.watch(dir,()=>this.schedule());w.on('error',()=>{w.close();this.watchers.delete(dir);});this.watchers.set(dir,w);}catch{/* Missing directory is retried by the fallback refresh. */}}
 wait(since,timeout=this.timeout){if(this.closed||since!==this.revision)return Promise.resolve(this.revision);return new Promise(resolve=>{let timer;const wake=()=>{clearTimeout(timer);this.waiters.delete(wake);resolve(this.revision);};this.waiters.add(wake);timer=setTimeout(wake,timeout);});}
 async close(){this.closed=true;clearInterval(this.poll);clearTimeout(this.timer);for(const w of this.watchers.values())w.close();for(const wake of [...this.waiters])wake();await this.running;}
}
