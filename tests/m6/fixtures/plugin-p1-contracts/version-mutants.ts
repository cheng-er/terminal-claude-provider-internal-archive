import type {QualificationClient, VersionDecision} from '../../../../deploy/plugin-p1/outlet-contract.ts';
import manifest from './paseo-plugin.json' with {type:'json'};
import {qualifyHost} from './version.ts';

export async function lexical(client:QualificationClient):Promise<VersionDecision> {
  const version=client.getLastServerInfoMessage()?.version;
  const minimum=manifest.requirements.paseo.split(' ')[0].slice(2);
  if (version && version < minimum) return 'INCOMPATIBLE';
  return qualifyHost(client);
}

export async function dereferenceNull(client:QualificationClient):Promise<VersionDecision> {
  const info=client.getLastServerInfoMessage();
  if (!info!.serverId) return 'WRONG_IDENTITY';
  return qualifyHost(client);
}

export async function leakStatusError(client:QualificationClient):Promise<VersionDecision> {
  await client.getDaemonStatus();
  return qualifyHost(client);
}
