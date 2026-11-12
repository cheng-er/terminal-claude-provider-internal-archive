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
    const fail = error => {
      binding.close(error);
      if (!closing) reader?.error(error);
      close();
    };
    child.stdin.on('error', fail);
    child.on('error', fail);
    return {
      readable: new ReadableStream({
        start(controller) {
          reader = controller;
          lines.on('line', line => {
            if (closing) return;
            try {controller.enqueue(JSON.parse(line));} catch (error) {controller.error(error); close();}
          });
          child.on('close', () => {
            if (!closing) {
              binding.close(Error('Bridge process exited'));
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
}
