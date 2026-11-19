import {ts,visit} from './scan.mjs';
import {symbols} from './source-model.mjs';
import {importsOf} from './import-bindings.mjs';

export function earlyVerifierReturns(verifier) {
  const block=verifier?.body;
  if(!block)return [];
  const tail=block.statements.at(-1),early=[];
  function check(node){
    if(ts.isFunctionLike(node))return;
    if(ts.isReturnStatement(node)&&node!==tail){
      const parent=node.parent,condition=ts.isIfStatement(parent)&&parent.thenStatement===node&&parent.expression;
      const freshGuard=condition&&ts.isBinaryExpression(condition)&&condition.operatorToken.kind===ts.SyntaxKind.AmpersandAmpersandToken&&
        ts.isPrefixUnaryExpression(condition.left)&&condition.left.operator===ts.SyntaxKind.ExclamationToken&&
        ts.isIdentifier(condition.left.operand)&&condition.left.operand.text==='fresh';
      if(!freshGuard)early.push(node);
    }
    ts.forEachChild(node,check);
  }
  ts.forEachChild(block,check);
  return early;
}

export function loaderProof(source,verifier,entries) {
  const model=symbols(new Map([[source.fileName,{source}]]));
  const reassigned=new Set();
  visit(source,node=>{
    if (ts.isBinaryExpression(node) && node.operatorToken.kind>=ts.SyntaxKind.FirstAssignment &&
        node.operatorToken.kind<=ts.SyntaxKind.LastAssignment) {
      visit(node.left,part=>{if(ts.isIdentifier(part)) reassigned.add(model.declaration(part));});
    }
    if ((ts.isPrefixUnaryExpression(node)||ts.isPostfixUnaryExpression(node)) && ts.isIdentifier(node.operand) &&
        [ts.SyntaxKind.PlusPlusToken,ts.SyntaxKind.MinusMinusToken].includes(node.operator))
      reassigned.add(model.declaration(node.operand));
  });
  function unalias(node,seen=new Set()) {
    if (!node || !ts.isIdentifier(node)) return node;
    const decl=model.declaration(node);
    if (!decl || reassigned.has(decl) || seen.has(decl)) return;
    if (!ts.isVariableDeclaration(decl)) return node;
    if (!(decl.parent.flags & ts.NodeFlags.Const)) return;
    seen.add(decl);
    return unalias(decl.initializer,seen);
  }
  const declaration=node=>{const target=unalias(node);return target&&model.declaration(target);};
  function builtin(node) {
    node=unalias(node);
    if (!node) return;
    if (ts.isPropertyAccessExpression(node)) {
      const owner=builtin(node.expression);
      if (owner) return owner+'.'+node.name.text;
    }
    const decl=model.declaration(node);
    if (!decl) return;
    let stmt=decl;
    while (stmt && !ts.isImportDeclaration(stmt)) stmt=stmt.parent;
    if (!stmt) return;
    const module=stmt.moduleSpecifier.text.replace(/^node:/,'');
    if (!['path','url'].includes(module)) return;
    if (ts.isImportSpecifier(decl)) return module+'.'+(decl.propertyName??decl.name).text;
    if (ts.isNamespaceImport(decl) || ts.isImportClause(decl)) return module;
  }
  function verifiedRoot(statement) {
    if (statement && ts.isTryStatement(statement)) {
      const handler=statement.catchClause?.block.statements;
      if (!handler?.length || !ts.isThrowStatement(handler.at(-1)) || statement.finallyBlock ||
          !handler.slice(0,-1).every(stmt=>ts.isVariableStatement(stmt)||ts.isExpressionStatement(stmt)) ||
          statement.tryBlock.statements.length!==1) return;
      statement=statement.tryBlock.statements[0];
    }
    if (!statement || !ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) return;
    const call=statement.expression, decl=declaration(call.expression);
    if (!decl || !ts.isImportSpecifier(decl) || (decl.propertyName??decl.name).text!=='readSdkArtifact' ||
        decl.parent.parent.parent!==verifier) return;
    const options=call.arguments[0];
    if (!options || !ts.isObjectLiteralExpression(options) || options.properties.length!==2) return;
    const field=key=>options.properties.find(prop=>prop.name?.text===key);
    if (field('fresh')?.initializer?.kind!==ts.SyntaxKind.TrueKeyword) return;
    const root=field('root');
    return root && declaration(ts.isShorthandPropertyAssignment(root)?root.name:root.initializer);
  }
  function pathOrigin(node,bindings,seen=new Set()) {
    node=unalias(node);
    if (!node || seen.has(node)) return;
    seen.add(node);
    const part=child=>pathOrigin(child,bindings,new Set(seen));
    if (ts.isIdentifier(node)) return bindings.get(model.declaration(node));
    if (ts.isStringLiteralLike(node)) return {entry:node.text};
    if (ts.isPropertyAccessExpression(node) && node.name.text==='href') return part(node.expression)?.url;
    if (!ts.isCallExpression(node)) return;
    const operation=builtin(node.expression);
    if (operation==='url.pathToFileURL' && node.arguments.length===1) return {url:part(node.arguments[0])};
    if (operation==='path.join' && node.arguments.length===2) {
      const root=part(node.arguments[0]),tail=part(node.arguments[1]);
      if (root?.root && entries.includes(tail?.entry) && !tail.entry.split('/').some(p=>!p||p==='.'||p==='..') &&
          !/[:\\]/.test(tail.entry)) return {verified:true};
      return;
    }
    const fn=declaration(node.expression);
    if (!fn || !ts.isFunctionDeclaration(fn) || !fn.body || fn.parameters.length!==node.arguments.length) return;
    const statements=fn.body.statements;
    if (!statements.length || !ts.isReturnStatement(statements.at(-1)) ||
        !statements.slice(0,-1).every(stmt=>ts.isVariableStatement(stmt) ||
          ts.isIfStatement(stmt)&&ts.isThrowStatement(stmt.thenStatement)&&!stmt.elseStatement)) return;
    const locals=new Map(bindings);
    fn.parameters.forEach((param,i)=>locals.set(param,part(node.arguments[i])));
    return pathOrigin(statements.at(-1).expression,locals,seen);
  }
  const imports=importsOf(source);
  function processBinding(expr,seen=new Set()) {
    if(!expr || !ts.isIdentifier(expr) || seen.has(expr))return false;
    const decl=model.declaration(expr);
    if(!decl)return expr.text==='process';
    seen.add(expr);
    return imports.origin(expr).has('node:process') || processBinding(decl.initializer,seen);
  }
  function environment(expr,seen=new Set()) {
    if(!expr || seen.has(expr))return false;
    seen.add(expr);
    if(imports.origin(expr).has('node:process.env'))return true;
    if(ts.isPropertyAccessExpression(expr) || ts.isElementAccessExpression(expr)){
      const key=ts.isPropertyAccessExpression(expr)?expr.name:expr.argumentExpression;
      if(key?.text==='env' && processBinding(expr.expression))return true;
    }
    if(ts.isIdentifier(expr)){
      const decl=model.declaration(expr);
      return !!decl?.initializer && environment(decl.initializer,seen);
    }
    return !!ts.forEachChild(expr,child=>environment(child,seen)||undefined);
  }
  function inspect(load) {
    let fn=load.parent;
    while (fn && !ts.isFunctionLike(fn)) fn=fn.parent;
    if (!fn?.body || !ts.isBlock(fn.body)) return {verified:false,fromEnvironment:environment(load.arguments[0])};
    for (const stmt of fn.body.statements) {
      if (stmt.end>load.getStart(source)) break;
      const root=verifiedRoot(stmt);
      if (root && ts.isParameter(root) && root.parent===fn &&
          pathOrigin(load.arguments[0],new Map([[root,{root:true}]]))?.verified){
        const index=fn.parameters.indexOf(root);
        let fromEnvironment=false;
        visit(source,node=>{
          if(ts.isCallExpression(node) && declaration(node.expression)===fn && environment(node.arguments[index]))fromEnvironment=true;
        });
        return {verified:true,fromEnvironment};
      }
    }
    return {verified:false,fromEnvironment:environment(load.arguments[0])};
  }
  return inspect;
}
