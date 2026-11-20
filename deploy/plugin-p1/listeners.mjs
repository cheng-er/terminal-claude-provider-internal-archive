import {isIP} from 'node:net';
import fs from 'node:fs';
import {ts,plugin,visit} from './scan.mjs';
import {issueNode} from './finding-site.mjs';
import {symbols} from './source-model.mjs';
import {importsOf} from './import-bindings.mjs';
import {keyOf,resourcePath} from './resource-paths.mjs';

const hook=plugin+'hook-server.mjs',delivery=plugin+'delivery.mjs';
const retired=new Set(JSON.parse(fs.readFileSync(new URL('./retired-commands.json',import.meta.url))));
const serverAPI=/^node:(?:https?|http2|tls|net)\.(?:createServer|createSecureServer|Server|Http2Server|Http2SecureServer)$/;
function address(value){
  if(value==='localhost'||value==='::1'||value==='0:0:0:0:0:0:0:1')return true;
  return isIP(value)===4 && value.startsWith('127.');
}
export function a3({sources,cover,issue,uncertain}){
  const model=symbols(sources);
  const constructors=new Set();
  for(const [file,{source}] of sources){
    if(file===hook)continue;
    const imports=importsOf(source);
    visit(source,node=>{
      if((ts.isCallExpression(node)||ts.isNewExpression(node)) &&
          [...imports.origin(node.expression)].some(name=>serverAPI.test(name))){
        const owner=ts.findAncestor(node,ts.isFunctionLike);
        if(owner)constructors.add(owner);
      }
    });
  }
  for(const [file,{source}] of sources){
    cover(file);
    const imports=importsOf(source);
    const api=node=>node&&(ts.isCallExpression(node)||ts.isNewExpression(node))?[...imports.origin(node.expression)]:[];
    function derived(node,test,seen=new Set()){
      if(!node||seen.has(node))return false;
      seen.add(node);
      if(test(node))return true;
      if(ts.isIdentifier(node))return derived(model.declaration(node)?.initializer,test,seen);
      if(ts.isParenthesizedExpression(node)||ts.isAwaitExpression(node))return derived(node.expression,test,seen);
      return false;
    }
    const server=node=>derived(node,current=>api(current).some(name=>serverAPI.test(name)));
    const stream=node=>derived(node,current=>keyOf(current)==='stdin'||api(current).some(name=>/^(?:node-pty|@lydell\/node-pty)\.spawn$/.test(name)));
    visit(source,node=>{
      const fail=reason=>issueNode(issue,file,source,node,reason);
      if(ts.isStringLiteralLike(node)&&retired.has(node.text.replace(/^\//,'')))fail('RETIRED_COMMAND');
      if(!ts.isCallExpression(node)&&!ts.isNewExpression(node))return;
      const args=node.arguments??[];
      const key=keyOf(node.expression);
      const origin=[...imports.origin(node.expression)];
      if(file!==hook && (origin.some(name=>serverAPI.test(name)) || constructors.has(model.declaration(node.expression))))fail('CUSTOM_MCP_PROXY');
      if(key==='listen' && server(node.expression.expression)){
        if(file!==hook){fail('CUSTOM_MCP_PROXY');return;}
        const first=args[0];
        const host=first&&ts.isObjectLiteralExpression(first)?first.properties.find(prop=>prop.name?.text==='host')?.initializer:args[1];
        if(!host || ts.isArrowFunction(host) || ts.isFunctionExpression(host)){fail('NON_LOOPBACK_HOOK');return;}
        const value=resourcePath(host,model,imports);
        if(value.includes('*')){uncertain(file,node.getStart(source),'UNKNOWN_HOOK_BIND_ADDRESS');return;}
        if(!address(value))fail('NON_LOOPBACK_HOOK');
      }
      if(key==='write' && (file!==delivery && stream(node.expression.expression) ||
          args.some(arg=>ts.isStringLiteralLike(arg)&&/[\r\x1b]/.test(arg.text))))fail('KEY_INPUT_CAPABILITY');
      if(['writeTerminal','sendKeys','sendInput','writeToTerminal'].includes(key) || origin.some(name=>/\.(writeTerminal|sendKeys|sendInput|writeToTerminal)$/.test(name)))
        fail('KEY_INPUT_CAPABILITY');
      if(key==='respondToPermissionAndWait'||origin.some(name=>name.endsWith('.respondToPermissionAndWait')))fail('APPROVAL_WITHOUT_HOOK');
    });
  }
}
