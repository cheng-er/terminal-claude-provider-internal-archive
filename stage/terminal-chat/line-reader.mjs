import {EventEmitter} from 'node:events';
import {StringDecoder} from 'node:string_decoder';

export function createInterface({input}) {
  const lines = new EventEmitter();
  const decoder = new StringDecoder('utf8');
  let buffer = '', closed = false;
  const emitLine = line => lines.emit('line', line.endsWith('\r') ? line.slice(0, -1) : line);
  input.on('data', chunk => {
    buffer += typeof chunk === 'string' ? chunk : decoder.write(chunk);
    let start = 0;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n', start)) {
      emitLine(buffer.slice(start, end));
      start = end + 1;
    }
    buffer = buffer.slice(start);
  });
  input.on('end', () => {
    buffer += decoder.end();
    if (buffer.length > 0) {
      const tail = buffer;
      buffer = '';
      emitLine(tail);
    }
    if (closed) return;
    closed = true;
    lines.emit('close');
  });
  return lines;
}
