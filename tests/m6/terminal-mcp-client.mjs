// Synthetic Claude's MCP client runs in the reviewed Electron Node runtime.
// It receives only the launcher's local run config and loads the exact CA file
// that the launcher injected through NODE_EXTRA_CA_CERTS. Electron's OpenSSL
// rejects non-ASCII NODE_EXTRA_CA_CERTS paths on this host, so the file is read
// explicitly and passed to TLS without disabling certificate validation.
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import {pathToFileURL} from 'node:url';
const moduleUrl=file=>pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/'+file);
const {Client}=await import(moduleUrl('@modelcontextprotocol/sdk/dist/esm/client/index.js'));
const {StreamableHTTPClientTransport}=await import(moduleUrl('@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js'));
const [configFile,requestFile]=process.argv.slice(2),client=new Client({name:'M6 terminal local MCP',version:'1.0.0'});
const caFromLauncher=()=>{
 const key=Object.keys(process.env).find(name=>name.toUpperCase()==='NODE_EXTRA_CA_CERTS'),value=key?process.env[key]:'';
 if(!value||fs.realpathSync(value)!==fs.realpathSync(path.join(path.dirname(configFile),'ca.pem')))throw Object.assign(Error(),{code:'MCP_LAUNCH_CA_MISSING'});
 return fs.readFileSync(value);
};
const fetchWithCa=ca=>async(url,init={})=>new Promise((resolve,reject)=>{
 const target=new URL(url),headers={};new Headers(init.headers).forEach((value,key)=>{headers[key]=value;});
 const request=https.request({hostname:target.hostname,port:target.port,path:target.pathname+target.search,method:init.method??'GET',headers,ca,rejectUnauthorized:true,agent:false,signal:init.signal},response=>{const chunks=[];response.on('data',chunk=>chunks.push(chunk));response.on('end',()=>resolve(new Response(Buffer.concat(chunks),{status:response.statusCode,headers:response.headers})));});
 request.setTimeout(20000,()=>request.destroy(Error('MCP_CLIENT_TIMEOUT')));request.on('error',reject);request.end(init.body??undefined);
});
try{
 const request=JSON.parse(fs.readFileSync(requestFile,'utf8')),config=JSON.parse(fs.readFileSync(configFile,'utf8')),server=config.mcpServers.paseo;
 const registry=process.env.TERMINAL_CHAT_REGISTRY,runtime=registry?JSON.parse(fs.readFileSync(path.join(registry,'terminal-chat-runtime.json'),'utf8')):null;
 const expectedOrigin='https://127.0.0.1:'+runtime?.nativeMcpHttpsPort,url=new URL(server.url);
 if(server.type!=='http'||url.origin!==expectedOrigin||!url.pathname.startsWith('/native-mcp/')||url.search)throw Error();
 const ca=caFromLauncher();
 await client.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers:server.headers},fetch:fetchWithCa(ca)}));
 const tools=await client.listTools();let result;
 if(request.tool)result=await client.callTool({name:request.tool,arguments:request.arguments});
 process.stdout.write(JSON.stringify({tools:tools.tools.map(tool=>tool.name),result,caFromLauncher:true,httpsPort:runtime.nativeMcpHttpsPort}));
}catch(error){process.stderr.write(error.code&&/^[A-Z0-9_]+$/.test(String(error.code))?String(error.code):'MCP_CLIENT_FAILED');if(process.env.M6_MCP_DEBUG==='1')process.stderr.write('\n'+(error.stack??String(error)));process.exitCode=1;}
finally{try{await client.close();}catch{process.stderr.write(' MCP_CLIENT_CLOSE_FAILED');process.exitCode=1;}}
