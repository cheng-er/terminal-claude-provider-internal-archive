import {spawn} from 'node:child_process';
import readline from 'node:readline';

export function bridgeConnector(launch, env, binding) {
  return async () => {
    const child = spawn(launch.command, launch.args, {env: {...launch.env, ...env}, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true});
    let reader, closing = false;
    const lines = readline.createInterface({input: child.stdout});
    const close = () => {
      if (closing) return;
      closing = true;
      lines.close();
      child.stdin.destroy();
      child.kill();
    };
    child.stderr.on('data', () => {});
    child.stdin.on('error', error => {if (!closing) reader?.error(error);});
    child.on('error', error => {if (!closing) reader?.error(error);});
    return {
      readable: new ReadableStream({
        start(controller) {
          reader = controller;
          lines.on('line', line => {
            try {controller.enqueue(JSON.parse(line));} catch (error) {controller.error(error); close();}
          });
          child.on('close', () => {if (!closing) {closing = true; controller.close();}});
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
}
