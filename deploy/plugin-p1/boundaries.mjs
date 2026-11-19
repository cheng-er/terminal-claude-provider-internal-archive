import fs from 'node:fs';
import path from 'node:path';
import {visit,ts,dependencies,plugin} from './scan.mjs';

const adapter=plugin+'runtime/paseo-private-adapter.mjs';
const allowedPaseo=new Set(['@getpaseo/plugin','@getpaseo/plugin/client','@getpaseo/plugin/server','@getpaseo/plugin/server/acp','@getpaseo/plugin/server/provider']);
const privateUse=new Set(['DaemonClient','createHostClient','respondToPermissionAndWait','captureNativeCliPin']);
function stageSources(context,inspect){
  for(const [file,{source}] of context.sources)if(file.startsWith(plugin)){context.cover(file);inspect(file,source);}
}
function nameOf(node) {
  return ts.isIdentifier(node)?node.text:ts.isPropertyAccessExpression(node)?node.name.text:ts.isElementAccessExpression(node)&&ts.isStringLiteralLike(node.argumentExpression)?node.argumentExpression.text:null;
}

function boundNames(source){
  const names=new Map();
  visit(source,node=>{
    if(ts.isImportSpecifier(node))names.set(node.name.text,(node.propertyName??node.name).text);
    if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.initializer){
      const name=nameOf(node.initializer);if(name)names.set(node.name.text,names.get(name)??name);
    }
    if(ts.isBindingElement(node)&&ts.isIdentifier(node.name) && node.propertyName)names.set(node.name.text,node.propertyName.text);
  });
  return node=>{const name=nameOf(node);return names.get(name)??name;};
}
function safeAdapter(source) {
  const fn=source.statements.find(stmt=>ts.isFunctionDeclaration(stmt)&&stmt.name?.text==='openPrivateAdapter');
  if(!fn?.body || !source.statements.every(stmt=>ts.isFunctionDeclaration(stmt)||ts.isImportDeclaration(stmt)||ts.isInterfaceDeclaration(stmt)||ts.isTypeAliasDeclaration(stmt)))return false;
  const steps=fn.body.statements;
  if(source.statements.filter(ts.isFunctionDeclaration).length!==1)return false;
  return ['verifyHostVersion','verifyReviewedAbi','verifyProcessIdentity'].every((guard,index)=>{
    const stmt=steps[index];return stmt && ts.isIfStatement(stmt)&&ts.isPrefixUnaryExpression(stmt.expression)&&stmt.expression.operator===ts.SyntaxKind.ExclamationToken && ts.isCallExpression(stmt.expression.operand)&&nameOf(stmt.expression.operand.expression)===guard && ts.isThrowStatement(stmt.thenStatement);
  });
}
export function a2(context){
  stageSources(context,(file,source)=>{
    const fail=(node,reason)=>context.issue(file,node.getStart(source),reason);
    const privateFile=file===adapter;
    if(privateFile&&!safeAdapter(source))fail(source,'ADAPTER_GUARDS');
    const bound=boundNames(source);
    for(const {node,spec} of dependencies(source))if(spec && (/^@getpaseo\//.test(spec)&&!allowedPaseo.has(spec) || /(?:app\.asar|node_modules\/@getpaseo\/|@getpaseo\/[^/]+\/dist\/)/.test(spec))) {
      if(!privateFile)fail(node,'PRIVATE_SDK_EDGE');
    }
    visit(source,node=>{
      if(!privateFile && ts.isStringLiteralLike(node) && /(?:app\.asar(?:[!/]|$)|node_modules\/@getpaseo\/[^/]+\/dist\/)/i.test(node.text)){
        const buildInventory=file===plugin+'tools/build-sdk.mjs' && ts.isArrayLiteralExpression(node.parent) && node.parent.parent?.name?.getText()==='entries';
        if(!buildInventory)fail(node,'PRIVATE_HOST_PATH');
      }
      if(ts.isCallExpression(node) && node.expression.kind===ts.SyntaxKind.ImportKeyword && !ts.isStringLiteralLike(node.arguments[0]) && !privateFile){
        const verifiedLoader=file.endsWith('/sdk.mjs') && node.arguments[0] && ts.isCallExpression(node.arguments[0]) && node.arguments[0].expression.getText()==='entryUrl';
        if(!verifiedLoader)fail(node,'UNKNOWN_DYNAMIC_IMPORT');
      }
      if(ts.isCallExpression(node)||ts.isNewExpression(node)){
        const name=bound(node.expression);
        if(name==='respondToPermissionAndWait')fail(node,'PRIVATE_APPROVAL');
        else if(!privateFile&&privateUse.has(name))fail(node,'PRIVATE_HOST_CALL');
      }
    });
  });
}
const retired=new Set(['/take-over','/show-terminal','/resume-here','take-over','show-terminal','resume-here']);
export function a3(context){
  stageSources(context,(file,source)=>{
    const bound=boundNames(source);
    visit(source,node=>{
      let reason;
      if(ts.isStringLiteralLike(node)&&retired.has(node.text))reason='RETIRED_COMMAND';
      if(ts.isCallExpression(node)){
        const name=bound(node.expression);
        if(name==='startNativeMcpTlsListener' || name==='createServer' && (/native-mcp/.test(file)||node.expression.getText().startsWith('https.')))reason='CUSTOM_MCP_PROXY';
        if(['writeTerminal','sendKeys','sendInput','writeToTerminal'].includes(name)||name==='write'&&node.arguments.some(arg=>ts.isStringLiteralLike(arg)&&['\x1b','\r'].includes(arg.text)))reason='KEY_INPUT_CAPABILITY';
        if(name==='respondToPermissionAndWait')reason='APPROVAL_WITHOUT_HOOK';
      }
      if(reason)context.issue(file,node.getStart(source),reason);
    });
  });
}
const writes=new Set(['writeFile','writeFileSync','appendFile','appendFileSync','rename','renameSync','rm','rmSync','unlink','unlinkSync','createWriteStream','atomic','cp','cpSync','copyFile','copyFileSync','mkdir','mkdirSync']);
export function a4(context){
  for(const [file,{source}] of context.sources){
    context.cover(file);
    const bound=boundNames(source),declarations=new Map();
    const scope=node=>{
      while(node && !ts.isFunctionLike(node) && !ts.isSourceFile(node))node=node.parent;
      return node;
    };
    visit(source,node=>{
      if(!ts.isVariableDeclaration(node)||!ts.isIdentifier(node.name)||!node.initializer)return;
      const owner=scope(node);
      if(!declarations.has(owner))declarations.set(owner,new Map());
      declarations.get(owner).set(node.name.text,node.initializer);
    });
    const hostValue=(node,visited=new Set())=>{
      if(!node||visited.has(node))return false;
      visited.add(node);
      if(ts.isStringLiteralLike(node))return /(?:^|\/)\.paseo(?:\/agents(?:\/|$)|$)|^agents\//i.test(node.text.replaceAll('\\','/'));
      if(ts.isIdentifier(node)){
        let owner=scope(node);
        while(owner){
          const value=declarations.get(owner)?.get(node.text);
          if(value)return hostValue(value,visited);
          owner=scope(owner.parent);
        }
      }
      if(ts.isCallExpression(node) && ['join','resolve','normalize','realpathSync'].includes(nameOf(node.expression)))return node.arguments.some(arg=>hostValue(arg,visited));
      if(ts.isBinaryExpression(node))return hostValue(node.left,visited)||hostValue(node.right,visited);
      if(ts.isTemplateExpression(node))return hostValue(node.head,visited)||node.templateSpans.some(span=>hostValue(span.expression,visited)||hostValue(span.literal,visited));
      return false;
    };
    const reader=/legacy-history|settings-screen/.test(file);
    visit(source,node=>{
      let reason;
      if(ts.isPropertyAccessExpression(node)&&node.name.text==='originalRegistry' && ts.isElementAccessExpression(node.parent))reason='RESTORE_STALE_TREE';
      if(ts.isPropertyAssignment(node)&&node.name.getText()==='newPluginAgentsNotConverted'&&node.initializer.kind===ts.SyntaxKind.TrueKeyword)reason='NEW_SESSIONS_NOT_PROJECTED';
      if(ts.isCallExpression(node)&&writes.has(bound(node.expression))){
        if(reader)reason='READ_ONLY_WRITER';
        else if(hostValue(node.arguments[0]) || ['rename','renameSync','copyFile','copyFileSync','cp','cpSync'].includes(bound(node.expression)) && hostValue(node.arguments[1]))reason='HOST_INTERNAL_WRITE';
      }
      if(ts.isPropertyAssignment(node)&&node.name.getText()==='pluginProviderPersistence'&&/claudeSessionId/.test(node.initializer.getText()))reason='OWN_UUID_IN_HOST_HANDLE';
      if(reason)context.issue(file,node.getStart(source),reason);
    });
  }
}
export function a5(context){
  for(const [file,{source}] of context.sources){
    if(!file.startsWith(plugin))continue;
    const bound=boundNames(source);
    if(/(?:host-settings|settings-screen)\.[cm]?[jt]sx?$/.test(file))context.cover(file);
    visit(source,node=>{
      if(!ts.isCallExpression(node))return;
      const name=bound(node.expression);
      let reason;
      if(name==='registerHostSettings'){
        context.cover(file);
        const options=node.arguments[1];
        const roots=options&&ts.isObjectLiteralExpression(options)&&options.properties.find(prop=>prop.name?.getText()==='protectedRoots');
        const base=roots?.initializer && ts.isPropertyAccessExpression(roots.initializer)?roots.initializer.expression.getText():null;
        const trusted=source.statements.some(stmt=>ts.isImportDeclaration(stmt) && stmt.moduleSpecifier.text==='./server/trusted-bootstrap' && stmt.importClause?.namedBindings?.elements?.some(el=>el.name.text===base && !el.propertyName));
        if(!trusted || roots.initializer.name.text!=='protectedRoots')reason='MISSING_TRUSTED_ROOTS';
      }
      if(/(?:host-settings|settings-screen)\.[cm]?[jt]sx?$/.test(file)&&(['publishActivationPermit','activateRuntime','writeRuntime','applyDeploy','recordBootstrap'].includes(name)||writes.has(name)))reason='SETTINGS_ACTIVATION_WRITE';
      if(reason)context.issue(file,node.getStart(source),reason);
    });
  }
}
export function s2(context){
  const manifest=[plugin+'paseo-plugin.json',plugin+'provider/paseo-plugin.json'].filter(file=>fs.existsSync(path.join(context.root,file)));
  for(const file of manifest){
    context.cover(file);
    const requirement=JSON.parse(fs.readFileSync(path.join(context.root,file),'utf8')).requirements?.paseo;
    if(typeof requirement!=='string'||!/[<>^~]/.test(requirement)||!/\d+\.\d+\.\d+/.test(requirement))context.issue(file,0,'HOST_RANGE_REQUIRED');
  }
  for(const [file,{source}] of context.sources){
    if(file===adapter)continue;
    const relevant=/(?:version|sdk-artifact|startup-checks)\.[cm]?[jt]s$/.test(file);
    if(!relevant && !/getLastServerInfoMessage|clientVersion|daemonVersion/.test(source.text))continue;
    context.cover(file);
    visit(source,node=>{
      if(!ts.isBinaryExpression(node)||!['===','!==','!=','=='].includes(node.operatorToken.getText()))return;
      const operands=[node.left.getText(),node.right.getText()];
      if(operands.some(value=>/^(?:daemon|host)(?:Version)?$|(?:daemon|host)\.version/i.test(value))&&operands.some(value=>/vendor|sdkVersion|artifact\.clientVersion|clientVersion/i.test(value)))context.issue(file,node.getStart(source),'EXACT_HOST_SDK_COUPLING');
    });
  }
}
