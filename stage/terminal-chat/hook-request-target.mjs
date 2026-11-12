// The hook listener accepts only canonical origin-form request targets.
// Paths are never percent-decoded: the original extension still receives the
// untouched req.url, so this classifier only decides whether it may run at all.
const reserved=/^\/(?:native-mcp|native-cli)(?:\/|$)/;
const reservedAnyCase=/^\/(?:native-mcp|native-cli)(?:\/|$)/i;
const forbidden=/[\\#\x00-\x1f\x7f]/;
const visible=/^[\x21-\x7e]+$/;

export function classifyHookRequestTarget(target){
 if(typeof target!=='string'||target==='')return 'invalid';
 if(forbidden.test(target))return 'invalid';
 const query=target.indexOf('?'),path=query<0?target:target.slice(0,query);
 if(!path.startsWith('/')||path.startsWith('//'))return 'invalid';
 if(!visible.test(path))return 'invalid';
 if(path.includes('%'))return 'invalid';
 if(path.slice(1).includes('//'))return 'invalid';
 if(path.split('/').some(segment=>segment==='.'||segment==='..'))return 'invalid';
 if(reservedAnyCase.test(path))return reserved.test(path)?'reserved':'invalid';
 return 'allowed';
}
