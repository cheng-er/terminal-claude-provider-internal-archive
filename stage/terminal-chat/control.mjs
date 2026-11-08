export function throwIfCancelled(signal){signal?.throwIfAborted();}
export function pauseControl(ms,signal){
 throwIfCancelled(signal);
 return new Promise((resolve,reject)=>{const done=()=>{signal?.removeEventListener('abort',abort);resolve();},timer=setTimeout(done,ms),abort=()=>{clearTimeout(timer);signal.removeEventListener('abort',abort);reject(signal.reason);};signal?.addEventListener('abort',abort,{once:true});});
}
