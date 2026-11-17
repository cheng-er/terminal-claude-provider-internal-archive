// Revoke a local admission period without replacing guard receipt semantics.
// Once forwarded, a request must still settle from its actual response evidence.
const unavailable=receipt=>Object.assign(Error('MCP_UPSTREAM_UNAVAILABLE'),{code:'MCP_UPSTREAM_UNAVAILABLE',...(receipt?{receipt:receipt.receipt,generation:receipt.generation}:{})});
export function createMcpAdmissionAdapter({adapter,getAuthority,beforeBegin}){
 if(!['begin','complete','unknown'].every(key=>typeof adapter?.[key]==='function')||typeof getAuthority!=='function')throw TypeError('A real run adapter and current authority reader are required');
 return Object.freeze({
  async begin(arg){
   const period=getAuthority(arg.identity);
   if(!period||period.signal.aborted)throw unavailable();
   const signal=AbortSignal.any([period.signal,...(arg.signal?[arg.signal]:[])]);
   if(beforeBegin)await beforeBegin(arg,signal);
   const receipt=await adapter.begin({...arg,signal});
   // No await between this final check and handing the exact receipt to C.
   let latest;try{latest=getAuthority(arg.identity);}catch{throw unavailable(receipt);}
   if(signal.aborted||latest!==period)throw unavailable(receipt);
   return receipt;
  },
  complete:arg=>adapter.complete(arg),unknown:arg=>adapter.unknown(arg),
 });
}
