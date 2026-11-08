// Code-generated 1x1 fixtures; no photographs or external image dependencies.
import { deflateSync } from 'node:zlib';

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(name, bytes) {
  const type = Buffer.from(name), size = Buffer.alloc(4), crc = Buffer.alloc(4);
  size.writeUInt32BE(bytes.length);
  crc.writeUInt32BE(crc32(Buffer.concat([type, bytes])));
  return Buffer.concat([size, type, bytes, crc]);
}
function jpegSegment(marker, bytes) {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(bytes.length + 2, 2);
  return Buffer.concat([head, Buffer.from(bytes)]);
}
export function images() {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8;
  const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.from([0, 0]))), chunk('IEND', Buffer.alloc(0))]);
  const counts = [1, ...Array(15).fill(0)];
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8]),
    jpegSegment(0xdb, [0, ...Array(64).fill(1)]),
    jpegSegment(0xc0, [8, 0, 1, 0, 1, 1, 1, 0x11, 0]),
    jpegSegment(0xc4, [0, ...counts, 0, 0x10, ...counts, 0]),
    jpegSegment(0xda, [1, 1, 0, 0, 63, 0]), Buffer.from([0x3f, 0xff, 0xd9])]);
  const gif = Buffer.from('47494638396101000100800000000000ffffff2c00000000010001000002024401003b', 'hex');
  // Lossless WebP, single opaque black pixel (VP8L literal stream).
  const payload = Buffer.from('2f00000000071011118888fe0700', 'hex');
  const webpHead = Buffer.alloc(20);
  webpHead.write('RIFF'); webpHead.writeUInt32LE(12 + payload.length + (payload.length % 2), 4);
  webpHead.write('WEBPVP8L', 8); webpHead.writeUInt32LE(payload.length, 16);
  const webp = Buffer.concat([webpHead, payload, Buffer.alloc(payload.length % 2)]);
  return { png, jpeg, gif, webp };
}
export function imageBlock(format = 'png') {
  return { type: 'image', mimeType: `image/${format}`, data: images()[format].toString('base64') };
}
