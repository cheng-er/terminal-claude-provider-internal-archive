import type {DiagnosticCode,DiagnosticDto,RegisterDiagnostic} from '../../../../deploy/plugin-p1/outlet-contract.ts';
import {classifyError} from './classifier.ts';

function response(code:DiagnosticCode):DiagnosticDto {
  return code==='TYPE'?{code,message:'Invalid input'}:{code,message:'Probe failed'};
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
