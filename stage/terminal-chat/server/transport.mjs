import {execFile, spawn} from 'node:child_process';
import readline from 'node:readline';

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
  let shutdown=async()=>{};
  const connect=async () => {
    const child = spawn(launch.command, [...launch.args,'--terminal-chat-direct-mcp'], {env: {...launch.env, ...env}, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true});
    let reader, closing = false, stderr = '', settled;
    const lines = readline.createInterface({input: child.stdout});
    const explain = () => stderr.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(' ');
    const close = () => {
      if (settled) return settled;
      closing = true;
      child.stdin.end();
      return settled=completion.then(code=>{if(code!==0)throw Error(code===73?'DIRECT_MCP_EXIT_UNCONFIRMED':'DIRECT_MCP_BRIDGE_CLOSE_FAILED');});
    };
    shutdown=close;
    const completion=new Promise(resolve=>child.once('close',resolve));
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
            try {controller.enqueue(JSON.parse(line));} catch (error) {controller.error(error); void close().catch(()=>{});}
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
  return Object.assign(connect,{shutdown:()=>shutdown()});
}
