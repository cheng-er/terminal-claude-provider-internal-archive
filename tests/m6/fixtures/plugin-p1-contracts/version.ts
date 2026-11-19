import type {VersionDecision,VersionInput} from '../../../../deploy/plugin-p1/outlet-contract.ts';
export function qualifyHost(input:VersionInput):VersionDecision {
  const {version,identity,capable,reviewedAbi}=input;
  if(!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version))return 'INVALID_VERSION';
  if(!/^0\.16\.(?:2|3)$/.test(version))return 'INCOMPATIBLE';
  if(!identity)return 'WRONG_IDENTITY';
  if(!capable)return 'MISSING_CAPABILITY';
  if(!reviewedAbi)return 'UNKNOWN_ABI';
  return 'AVAILABLE';
}
