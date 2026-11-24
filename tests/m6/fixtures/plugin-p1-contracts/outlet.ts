import type {DiagnosticCode,DiagnosticDto,RegisterDiagnostic,RegisterReadModel,RegisterAction} from '../../../../deploy/plugin-p1/outlet-contract.ts';
import {classifyError} from './classifier.ts';

function response(code:DiagnosticCode):DiagnosticDto {
  if(code==='TYPE')return {code:'TYPE',message:'Invalid input'};
  if(code==='PROBE_FAILED')return {code:'PROBE_FAILED',message:'Probe failed'};
  return {code:'unknown',message:'Unknown error'};
}
export function emitDiagnostic(code:DiagnosticCode):void {
  console.error(response(code).message);
}
export const registerDiagnostic:RegisterDiagnostic=(host,route,handler)=>{
  const safe=async()=>{
    try {return response((await handler()).code);}
    catch(problem){return response(classifyError(problem));}
  };
  if(route.kind==='settings')host.registerSettings(route.settings);
  host.handle(route.rpc,safe);
};

export const registerReadModel: RegisterReadModel = (host, rpc, schema, handler) => {
  host.handle(rpc, async (input, context) => {
    try {
      return schema.parse(await handler(input, context));
    } catch (problem) {
      return response(classifyError(problem));
    }
  });
};

export const registerAction: RegisterAction = (host, rpc, schema, handler) => {
  registerReadModel(host, rpc, schema.output, (input, context) => handler(schema.input.parse(input), context));
};
