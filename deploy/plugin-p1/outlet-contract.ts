export type DiagnosticCode = 'TYPE' | 'PROBE_FAILED';
export type DiagnosticDto =
  | {readonly code:'TYPE'; readonly message:'Invalid input'}
  | {readonly code:'PROBE_FAILED'; readonly message:'Probe failed'};
export type ExplicitReadDto = {readonly kind:'explicit-read'; readonly value:string};
export type VersionDecision='AVAILABLE'|'MISSING_CAPABILITY'|'INCOMPATIBLE'|'WRONG_IDENTITY'|'UNKNOWN_ABI'|'INVALID_VERSION';
export type VersionInput={readonly version:string;readonly capable:boolean;readonly identity:boolean;readonly reviewedAbi:boolean};
export type DiagnosticHandler=()=>DiagnosticDto|Promise<DiagnosticDto>;
export interface RpcDefinition {readonly name:string}
export interface SettingsDefinition {readonly id:string}
export type DiagnosticRoute=
  | {readonly kind:'rpc';readonly rpc:RpcDefinition}
  | {readonly kind:'settings';readonly settings:SettingsDefinition;readonly rpc:RpcDefinition};
export interface RegistrationHost {
  handle(definition:RpcDefinition,handler:DiagnosticHandler):void;
  registerSettings(definition:SettingsDefinition):unknown;
}
export type RegisterDiagnostic=(host:RegistrationHost,route:DiagnosticRoute,handler:DiagnosticHandler)=>void;
