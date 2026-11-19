import {ts,visit,comments,plugin} from './scan.mjs';
import {symbols} from './source-model.mjs';

function success(node) {
  if (!node) return false;
  if (node.kind===ts.SyntaxKind.TrueKeyword || ts.isStringLiteralLike(node) && ['success','ok','done','confirmed'].includes(node.text)) return true;
  return ts.isObjectLiteralExpression(node) && node.properties.some(prop=>
    ts.isPropertyAssignment(prop) && ['ok','success','status','state'].includes(prop.name.text) && success(prop.initializer));
}

export function s4({sources,cover,issue}) {
  const files=new Map([...sources].filter(([file])=>file.startsWith(plugin)&&/\.(?:[cm]?ts|tsx)$/.test(file)));
  const {checker}=symbols(files);
  for(const [file,{source}] of files) {
    cover(file);
    const fail=(node,reason)=>issue(file,node.getStart(source),reason);
    for(const offset of comments(source)){
      const line=source.text.slice(offset).split(/\r?\n/,1)[0];
      if(/^\/[/\*]+\s*@ts-(?:ignore|expect-error)\b/.test(line))issue(file,offset,'TYPE_CHECK_SUPPRESSED');
    }
    visit(source,node=>{
      if(ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)){
        let inner=node.expression;
        while(ts.isParenthesizedExpression(inner))inner=inner.expression;
        if(node.type.kind===ts.SyntaxKind.AnyKeyword ||
            (ts.isAsExpression(inner)||ts.isTypeAssertionExpression(inner)) && inner.type.kind===ts.SyntaxKind.UnknownKeyword)
          fail(node,'UNCHECKED_TYPE_ASSERTION');
      }
      if(ts.isNonNullExpression(node))fail(node,'UNCHECKED_NON_NULL');
      if(!ts.isSwitchStatement(node))return;
      const fallback=node.caseBlock.clauses.find(ts.isDefaultClause);
      const type=checker.getTypeAtLocation(node.expression);
      if(!fallback || !type.isUnion())return;
      const handled=new Set(node.caseBlock.clauses.filter(ts.isCaseClause).map(clause=>checker.getTypeAtLocation(clause.expression)));
      if(type.types.every(item=>handled.has(item)))return;
      visit(fallback,statement=>{if(ts.isReturnStatement(statement)&&success(statement.expression))fail(statement,'INCOMPLETE_SUCCESS_SWITCH');});
    });
  }
}
