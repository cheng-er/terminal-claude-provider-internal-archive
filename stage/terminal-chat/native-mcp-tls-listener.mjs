import https from 'node:https';
import tls from 'node:tls';

const fail=(code,cause)=>{const error=Object.assign(Error(code),{code});if(cause!==undefined)error.cause=cause;return error;};
const object=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const loopback=address=>address==='127.0.0.1'||address==='::1'||address==='::ffff:127.0.0.1';
const route=/^\/native-mcp\/[a-zA-Z0-9_-]{8,128}$/;
const none=Symbol('none');

function classifyPath(value){
 if(typeof value!=='string'||!value.startsWith('/'))return 400;
 if(value.startsWith('/native-mcp'))return route.test(value)?200:400;
 return 404;
}

function empty(res,status){
 try{
  if(res.headersSent||res.destroyed||res.writableEnded)return;
  res.writeHead(status,{'Content-Type':'text/plain; charset=utf-8','Content-Length':'0','Cache-Control':'no-store','Connection':'close'});
  res.end();
 }catch{
  try{res.destroy();}catch{}
 }
}

function dropped(res){
 try{if(!res.writableFinished)res.destroy();}catch{}
}

export async function startNativeMcpTlsListener({port,tls:material,handleRequest,onUnavailable}={}){
 if(!Number.isInteger(port)||port<1||port>65535||typeof handleRequest!=='function'||typeof onUnavailable!=='function')throw fail('MCP_TLS_LISTENER_INVALID_CONFIG');
 if(!object(material)||typeof material.keyPem!=='string'||material.keyPem.length===0||typeof material.certPem!=='string'||material.certPem.length===0)throw fail('MCP_TLS_LISTENER_INVALID_TLS');
 const keyPem=material.keyPem,certPem=material.certPem;
 if(/-----BEGIN ENCRYPTED PRIVATE KEY-----|Proc-Type:\s*4,\s*ENCRYPTED|DEK-Info:/i.test(keyPem))throw fail('MCP_TLS_LISTENER_INVALID_TLS');

 const sockets=new Set();
 let accepting=true,listening=false;
 let boundPort=0,origin='';
 let closePromise=null,unavailableStarted=false,unavailablePromise=null;
 let serverFailure=none,closedResolve;
 const closedPromise=new Promise(resolve=>{closedResolve=resolve;});

 const settleUnavailable=reason=>{
  if(unavailableStarted)return unavailablePromise;
  unavailableStarted=true;
  try{unavailablePromise=Promise.resolve(onUnavailable(reason));}
  catch(error){unavailablePromise=Promise.reject(error);}
  unavailablePromise.catch(()=>{});
  return unavailablePromise;
 };

 let server;
 try{
  server=https.createServer({key:keyPem,cert:certPem,minVersion:'TLSv1.2',handshakeTimeout:10000},onRequest);
 }catch(error){
  throw fail('MCP_TLS_LISTENER_INVALID_TLS',error);
 }
 if(typeof server.closeIdleConnections==='function')server.closeIdleConnections=()=>{};

 function onRequest(req,res){
  handleSafely(req,res).catch(()=>dropped(res));
 }

 async function handleSafely(req,res){
  if(!accepting){empty(res,503);return;}
  const socket=req.socket;
  if(!(socket instanceof tls.TLSSocket)||socket.encrypted!==true||!socket.getProtocol()||!['TLSv1.2','TLSv1.3'].includes(socket.getProtocol())||!loopback(socket.localAddress)||!loopback(socket.remoteAddress)||socket.localPort!==boundPort){empty(res,403);return;}
  const raw=req.rawHeaders??[];
  const count=name=>{let total=0;for(let index=0;index<raw.length;index+=2)if(String(raw[index]).toLowerCase()===name)total++;return total;};
  if(count('host')!==1||req.headers.host!==`127.0.0.1:${boundPort}`||count('origin')>1||req.headers.origin!==undefined&&req.headers.origin!==origin){empty(res,403);return;}
  const pathStatus=classifyPath(req.url);
  if(pathStatus===400){empty(res,400);return;}
  if(pathStatus===404){empty(res,404);return;}
  let handled;
  try{handled=await handleRequest(req,res);}
  catch{
   if(res.headersSent)dropped(res);else empty(res,500);
   return;
  }
  if(handled===true)return;
  if(handled===false){
   if(res.headersSent)dropped(res);else empty(res,404);
   return;
  }
  if(res.headersSent)dropped(res);else empty(res,500);
 }

 const onServerError=error=>{
  if(!listening)return;
  if(serverFailure===none)serverFailure=error;
  stopAccepting();
  void settleUnavailable('server-error');
 };

 server.on('error',onServerError);
 server.on('connection',socket=>{
  sockets.add(socket);
  socket.once('close',()=>sockets.delete(socket));
  socket.on('error',()=>{});
 });
 server.on('tlsClientError',()=>{});
 server.on('close',()=>{listening=false;closedResolve();});

 try{
  await new Promise((resolve,reject)=>{
   const cleanup=()=>{server.off('listening',onListening);server.off('error',onStartupError);};
   const onListening=()=>{
    const address=server.address();
    cleanup();
    if(!object(address)||address.address!=='127.0.0.1'||address.port!==port||String(address.family)!=='IPv4'){reject(fail('MCP_TLS_LISTENER_ADDRESS_MISMATCH'));return;}
    boundPort=address.port;
    origin=`https://127.0.0.1:${boundPort}`;
    listening=true;
    resolve();
   };
   const onStartupError=error=>{cleanup();listening=false;reject(error);};
   server.once('listening',onListening);
   server.once('error',onStartupError);
   server.listen(port,'127.0.0.1');
  });
 }catch(error){
  listening=false;
  server.off('error',onServerError);
  server.on('error',()=>{});
  try{server.close(()=>{});}catch{}
  throw error;
 }

 function stopAccepting(){
  if(!accepting)return;
  accepting=false;
  try{
   server.close(error=>{
    if(error&&error.code!=='ERR_SERVER_NOT_RUNNING'&&serverFailure===none)serverFailure=error;
    closedResolve();
   });
  }catch(error){
   if(serverFailure===none)serverFailure=error;
   closedResolve();
  }
 }

 function close(){
  if(closePromise)return closePromise;
  closePromise=(async()=>{
   stopAccepting();
   const settlement=settleUnavailable('close');
   let settlementFailure=none;
   try{await settlement;}catch(error){settlementFailure=error;}
   for(const socket of sockets)socket.destroy();
   await closedPromise;
   const failures=[];
   if(serverFailure!==none)failures.push(serverFailure);
   if(settlementFailure!==none)failures.push(settlementFailure);
   if(failures.length===1)throw failures[0];
   if(failures.length>1)throw new AggregateError(failures,'MCP_TLS_LISTENER_CLOSE_FAILED',{cause:failures[0]});
  })();
  return closePromise;
 }

 return Object.freeze({origin,stopAccepting,close});
}
