// Synthetic Claude's MCP client runs in the reviewed Electron Node runtime.
// It receives only the launcher's local run config, never a daemon capability.
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
const moduleUrl=file=>pathToFileURL('C:/Program Files/Paseo/resources/app.asar/node_modules/'+file);
const {Client}=await import(moduleUrl('@modelcontextprotocol/sdk/dist/esm/client/index.js'));
const {StreamableHTTPClientTransport}=await import(moduleUrl('@modelcontextprotocol/sdk/dist/esm/client/streamableHttp.js'));
const [configFile,requestFile]=process.argv.slice(2),client=new Client({name:'M6 terminal local MCP',version:'1.0.0'});
try{
 const request=JSON.parse(fs.readFileSync(requestFile,'utf8')),config=JSON.parse(fs.readFileSync(configFile,'utf8')),server=config.mcpServers.paseo;
 const url=new URL(server.url);if(server.type!=='http'||url.origin!=='http://127.0.0.1:19468'||!url.pathname.startsWith('/native-mcp/')||url.search)throw Error();
 await client.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers:server.headers}}));
 const tools=await client.listTools();let result;
 if(request.tool)result=await client.callTool({name:request.tool,arguments:request.arguments});
 process.stdout.write(JSON.stringify({tools:tools.tools.map(tool=>tool.name),result}));
}catch(error){process.stderr.write(error.code&&/^[A-Z0-9_]+$/.test(String(error.code))?String(error.code):'MCP_CLIENT_FAILED');process.exitCode=1;}
finally{try{await client.close();}catch{process.stderr.write(' MCP_CLIENT_CLOSE_FAILED');process.exitCode=1;}}
