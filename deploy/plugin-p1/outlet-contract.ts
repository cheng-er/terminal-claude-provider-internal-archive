export type DiagnosticCode = 'TYPE' | 'PROBE_FAILED' | 'unknown';
export type DiagnosticDto =
  | {readonly code:'TYPE'; readonly message:'Invalid input'}
  | {readonly code:'PROBE_FAILED'; readonly message:'Probe failed'}
  | {readonly code:'unknown'; readonly message:'Unknown error'};
export type ExplicitReadDto = {readonly kind:'explicit-read'; readonly value:string};
export type VersionDecision='AVAILABLE'|'MISSING_CAPABILITY'|'MISSING_STATUS_METHOD'|'INCOMPATIBLE'|'WRONG_IDENTITY'|'UNKNOWN_ABI'|'INVALID_VERSION'|'no_server_info'|'host_unreachable';
export interface QualificationClient {
  getLastServerInfoMessage():{version?:string|null;serverId:string;permissions?:readonly string[];protocolVersion?:number}|null;
  getDaemonStatus():Promise<{version?:string|null}>;
}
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
type IsAny<T>=0 extends (1 & T)?true:false;
export type RegisterDiagnostic=<const D extends DiagnosticDto>(
  host:RegistrationHost,route:DiagnosticRoute,handler:(()=>D|Promise<D>) & (IsAny<NoInfer<D['code']>> extends true?never:unknown)
)=>void;

export type RegisterReadModel = <Rpc extends {readonly name: string}, Input, Context, Result>(
  host: {handle(rpc: Rpc, callback: (input: Input, context: Context) => Promise<Result | DiagnosticDto>): void},
  rpc: Rpc,
  schema: {parse(value: unknown): Result},
  handler: (input: Input, context: Context) => unknown,
) => void;

export type RegisterAction = <Rpc extends {readonly name: string}, Input, Context, Result>(
  host: {handle(rpc: Rpc, callback: (input: Input, context: Context) => Promise<Result | DiagnosticDto>): void},
  rpc: Rpc,
  schema: {input: {parse(value: unknown): Input}; output: {parse(value: unknown): Result}},
  handler: (input: Input, context: Context) => unknown,
) => void;
