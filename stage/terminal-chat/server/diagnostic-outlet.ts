import {classifyError, type DiagnosticCode} from './error-classification.ts';

export type DiagnosticDto =
  | {readonly code: 'TYPE'; readonly message: 'Invalid input'}
  | {readonly code: 'PROBE_FAILED'; readonly message: 'Probe failed'}
  | {readonly code: 'unknown'; readonly message: 'Unknown error'};
export type ExplicitReadDto = {readonly kind: 'explicit-read'; readonly value: string};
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

const responses: {readonly [Code in DiagnosticCode]: Extract<DiagnosticDto, {code: Code}>} = {
  TYPE: {code: 'TYPE', message: 'Invalid input'},
  PROBE_FAILED: {code: 'PROBE_FAILED', message: 'Probe failed'},
  unknown: {code: 'unknown', message: 'Unknown error'},
};

function response(code: unknown): DiagnosticDto {
  if (code === 'TYPE') return responses.TYPE;
  if (code === 'PROBE_FAILED') return responses.PROBE_FAILED;
  return responses.unknown;
}

function codeOf(result: unknown): unknown {
  return typeof result === 'object' && result !== null && 'code' in result ? result.code : undefined;
}

export function emitDiagnostic(code: DiagnosticCode): void {
  const dto = response(code);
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
