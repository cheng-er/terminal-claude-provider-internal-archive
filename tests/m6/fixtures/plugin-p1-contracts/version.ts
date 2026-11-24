import type {QualificationClient,VersionDecision} from '../../../../deploy/plugin-p1/outlet-contract.ts';
import manifest from './paseo-plugin.json' with {type:'json'};
import sdk from './sdk-package.json' with {type:'json'};

function tuple(value:string){
  return /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(value)?.slice(1).map(Number);
}
function compare(a:number[],b:number[]){
  return a[0]-b[0] || a[1]-b[1] || a[2]-b[2];
}
export function lastHostQualification(){return null;}
export async function qualifyHost(client:QualificationClient):Promise<VersionDecision>{
  let info:ReturnType<QualificationClient['getLastServerInfoMessage']>;
  try { info=client.getLastServerInfoMessage(); }
  catch { return 'no_server_info'; }
  if (!info) return 'no_server_info';
  let status:Awaited<ReturnType<QualificationClient['getDaemonStatus']>>; try { status=await client.getDaemonStatus(); }
  catch { return 'host_unreachable'; }
  const {version}=info;
  if(typeof version!=='string'||!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version))return 'INVALID_VERSION';
  const parsed=tuple(version);
  const [minimum,maximum]=manifest.requirements.paseo.split(' ');
  const min=tuple(minimum.replace(/^[<>=]+/,''));
  const max=maximum===undefined?undefined:tuple(maximum.replace(/^[<>=]+/,''));
  if(!parsed||!min||(maximum!==undefined&&!max)||compare(parsed,min)<0||(max&&compare(parsed,max)>=0))return 'INCOMPATIBLE';
  if(!info.serverId||typeof status!=='object'||status===null||!('serverId' in status)||status.serverId!==info.serverId)return 'WRONG_IDENTITY';
  if(!info.permissions?.includes('daemon.read'))return 'MISSING_CAPABILITY';
  if(sdk.version!=='0.16.2'||info.protocolVersion!==1)return 'UNKNOWN_ABI';
  return 'AVAILABLE';
}
