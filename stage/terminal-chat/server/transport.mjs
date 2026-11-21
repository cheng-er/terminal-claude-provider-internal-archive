import {execFile, spawn} from 'node:child_process';
import readline from 'node:readline';
import path from 'node:path';
import {CLOSE_FORCE_MS} from '../shared/close-budgets.mjs';

export async function readProviderCatalog(launch) {
  const args = [...launch.args, '--terminal-chat-direct-mcp', '--terminal-chat-read-catalog'];
  const output = await new Promise((resolve, reject) => {
    execFile(launch.command, args, {env:launch.env, windowsHide:true, timeout:15000, maxBuffer:1024*1024},
      (error, stdout) => error ? reject(Error('Terminal catalog unavailable')) : resolve(stdout));
  });
  const reply = JSON.parse(output);
  if (reply.jsonrpc !== '2.0' || reply.id !== 'catalog' || !Array.isArray(reply.result?.modes) ||
      !Array.isArray(reply.result.models)) throw Error('Invalid terminal catalog');
  return reply.result;
}

export function bridgeConnector(launch, env, binding) {
  let stopped=false;
  let shutdown=async()=>{};
  let forceShutdown=async()=>{};
  let observed=Object.freeze({started:false});
  let completion=Promise.resolve(observed);
  const connect=async () => {
    if(stopped)throw Error('DIRECT_MCP_BRIDGE_CLOSE_FAILED');
    const child = spawn(launch.command, [...launch.args,'--terminal-chat-direct-mcp'], {env: {...launch.env, ...env, TERMINAL_CHAT_HOST_REPLY:'1'}, stdio: ['pipe', 'pipe', 'pipe', 'ipc'], windowsHide: true, detached:process.platform!=='win32'});
    let hostRejection;
    child.on('message',message=>{
      if(typeof message?.hostRejection!=='string')return;
      hostRejection=message.hostRejection;
      child.send({received:true},error=>{if(error)binding.close(error);});
    });
    observed=null;
    completion=new Promise(resolve=>child.once('close',(code,signal)=>{
      observed=Object.freeze({code,signal});
      resolve(observed);
    }));
    let reader, closing = false, stderr = '', settled;
    const lines = readline.createInterface({input: child.stdout});
    const explain = () => stderr.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ');
    const close = () => {
      if (settled) return settled;
      closing = true;
      child.stdin.end();
      return settled=completion.then(({code})=>{if(code!==0)throw Error(code===73?'DIRECT_MCP_EXIT_UNCONFIRMED':'DIRECT_MCP_BRIDGE_CLOSE_FAILED');});
    };
    shutdown=close;
    forceShutdown=async()=>{
      const canSignal=!observed&&child.pid&&child.exitCode===null&&child.signalCode===null;
      if(canSignal){
        if(process.platform==='win32'){
          const root=process.env.SystemRoot||process.env.windir;
          if(!root||!path.isAbsolute(root))throw Object.assign(Error('DIRECT_MCP_BRIDGE_CLOSE_FAILED'),{code:'DIRECT_MCP_BRIDGE_CLOSE_FAILED'});
          await new Promise((resolve,reject)=>execFile(path.join(root,'System32','taskkill.exe'),
            ['/pid',String(child.pid),'/t','/f'],{env:{...process.env,SystemRoot:root},windowsHide:true,timeout:CLOSE_FORCE_MS},error=>error?reject(error):resolve()));
        }else{
          process.kill(-child.pid,'SIGKILL');
        }
      }
      const {code}=await completion;
      if(code===73)throw Error('DIRECT_MCP_EXIT_UNCONFIRMED');
      if(!canSignal&&code!==0)throw Error('DIRECT_MCP_BRIDGE_CLOSE_FAILED');
    };
    child.stderr.on('data', (chunk) => {
      stderr = `${stderr}${chunk.toString("utf8")}`.slice(-8000);
    });
    const fail = error => {
      const detail = explain();
      binding.close(detail ? Error(`${error.message}：${detail}`) : error);
      if (!closing) reader?.error(error);
      void close().catch(()=>{});
    };
    child.stdin.on('error', fail);
    child.on('error', fail);
    return {
      readable: new ReadableStream({
        start(controller) {
          reader = controller;
          lines.on('line', line => {
            if (closing) return;
            try {
              const message=JSON.parse(line);
              if(hostRejection && message.error?.data?.code==='DIRECT_MCP_COORDINATOR_NOT_READY'){
                message.error.message=hostRejection;
                hostRejection=undefined;
              }
              controller.enqueue(message);
            } catch (error) {controller.error(error); void close().catch(()=>{});}
          });
          child.on('close', () => {
            if (!closing) {
              const detail = explain();
              binding.close(detail ? Error(`终端 Claude 桥接进程退出：${detail}`) : Error('Bridge process exited'));
              closing = true;
              controller.close();
            }
          });
        },
        cancel: close,
      }),
      writable: new WritableStream({
        write(message) {
          const value = binding.serialize(message);
          return new Promise((resolve, reject) => child.stdin.write(JSON.stringify(value) + '\n', error => error ? reject(error) : resolve()));
        },
        close,
        abort: close,
      }),
    };
  };
  return Object.assign(connect,{
    shutdown(){stopped=true;return shutdown();},
    forceShutdown(){stopped=true;return forceShutdown();},
    exitStatus:()=>observed,
    waitForExit:()=>completion,
  });
}
