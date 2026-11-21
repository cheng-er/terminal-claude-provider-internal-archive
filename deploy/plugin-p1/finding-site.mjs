import {sha,ts} from './scan.mjs';

export function siteEnd(node,source){
  if(ts.isCallExpression(node)||ts.isNewExpression(node))return siteEnd(node.expression,source);
  if(ts.isPropertyAccessExpression(node))return node.name.getEnd();
  if(ts.isElementAccessExpression(node))return node.argumentExpression.getEnd();
  if(ts.isImportDeclaration(node)||ts.isExportDeclaration(node))return node.moduleSpecifier?.getEnd()??node.getStart(source)+1;
  if(ts.isBindingElement(node))return (node.propertyName??node.name).getEnd();
  if(ts.isSourceFile(node))return node.getStart(source)+1;
  return node.getEnd();
}

export function issueNode(issue,file,source,node,reason,chain){
  return issue(file,node.getStart(source),reason,chain,siteEnd(node,source),node);
}

export function siteFingerprint(rule,reason,node){
  const source=node.getSourceFile();
  const tokens=[];
  function collect(current){
    if(ts.isJSDoc(current))return;
    if(ts.isToken(current)){
      if(current.kind!==ts.SyntaxKind.EndOfFileToken)
        tokens.push(current.kind===ts.SyntaxKind.JsxText?current.getFullText(source):current.getText(source));
    }else{
      for(const child of current.getChildren(source))collect(child);
    }
  }
  collect(node);
  return sha(JSON.stringify([rule,reason,tokens]));
}

export function findingSpan(source,text,pos,explicitEnd){
  if(pos===null)return {start:0,end:0,normalized:''};
  if(text.slice(pos,pos+2)==='//'||text.slice(pos,pos+2)==='/*'){
    const end=text.startsWith('//',pos)?pos+text.slice(pos).split(/[\r\n\u2028\u2029]/,1)[0].length:text.indexOf('*/',pos+2)+2;
    return {start:pos,end,normalized:text.slice(pos,end).trim().replace(/\s+/g,' ')};
  }
  const token=source&&ts.getTokenAtPosition(source,pos);
  const end=explicitEnd??(token?.getStart(source)===pos&&token.getEnd()>pos?token.getEnd():pos+Math.max(1,text.slice(pos).match(/^"(?:\\.|[^"\\])*"/)?.[0].length||1));
  const scanner=ts.createScanner(ts.ScriptTarget.Latest,true,ts.LanguageVariant.Standard,text.slice(pos,end));
  const parts=[];
  for(let kind=scanner.scan();kind!==ts.SyntaxKind.EndOfFileToken;kind=scanner.scan())parts.push(scanner.getTokenText());
  return {start:pos,end,normalized:JSON.stringify(parts)};
}
