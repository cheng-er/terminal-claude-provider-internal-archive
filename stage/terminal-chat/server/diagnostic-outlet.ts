import {processDiagnosticSink} from '../logging.mjs';
import {classifyError, type DiagnosticCode} from './error-classification.ts';

export type DiagnosticDto =
  | {readonly code: 'TYPE'; readonly message: 'Invalid input'}
  | {readonly code: 'PROBE_FAILED'; readonly message: 'Probe failed'}
  | {readonly code: 'unknown'; readonly message: 'Unknown error'};
export type {ExplicitReadDto} from './explicit-read.ts';
export interface DiagnosticRpc {readonly name: string}
export interface DiagnosticSettings {readonly id: string}
export type DiagnosticRoute =
  | {readonly kind: 'rpc'; readonly rpc: DiagnosticRpc}
  | {readonly kind: 'settings'; readonly settings: DiagnosticSettings; readonly rpc: DiagnosticRpc};
export interface DiagnosticHost {
  handle(definition: DiagnosticRpc, handler: () => Promise<DiagnosticDto>): void;
  registerSettings(definition: DiagnosticSettings): unknown;
}
type IsAny<T> = 0 extends (1 & T) ? true : false;

function response(code: unknown): DiagnosticDto {
  const dto: DiagnosticDto =
    code === 'TYPE' ? {code: 'TYPE', message: 'Invalid input'}
    : code === 'PROBE_FAILED' ? {code: 'PROBE_FAILED', message: 'Probe failed'}
    : {code: 'unknown', message: 'Unknown error'};
  return Object.freeze(dto);
}

function codeOf(result: unknown): unknown {
  return typeof result === 'object' && result !== null && 'code' in result ? result.code : undefined;
}

export function emitDiagnostic(code: DiagnosticCode): void {
  const dto = response(code);
  const sink = processDiagnosticSink();
  if (sink) {
    sink('terminal-chat-diagnostic', dto);
    return;
  }
  process.stderr.write(JSON.stringify({event: 'terminal-chat-diagnostic', code: dto.code, message: dto.message}) + '\n');
}

export function registerDiagnostic<const D extends DiagnosticDto>(
  host: DiagnosticHost,
  route: DiagnosticRoute,
  handler: (() => D | Promise<D>) & (IsAny<NoInfer<D['code']>> extends true ? never : unknown),
): void {
  const settled = async (): Promise<DiagnosticDto> => {
    try {
      return response(codeOf(await handler()));
    } catch (problem) {
      return response(classifyError(problem));
    }
  };
  if (route.kind === 'settings') host.registerSettings(route.settings);
  host.handle(route.rpc, settled);
}
