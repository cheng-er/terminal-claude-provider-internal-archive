import { createHash } from 'node:crypto';
import { constants, realpath } from 'node:fs';
import { lstat, open, opendir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const nativePath = promisify(realpath.native);
const windows = process.platform === 'win32';
const decoder = new TextDecoder('utf-8', { fatal: true });
const deviceName = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;

export const MAX_INDEX_BYTES = 4 * 1024 * 1024;
export const MAX_TRANSCRIPT_BYTES = 16 * 1024 * 1024;
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const isDigest = value => typeof value === 'string' && value.length === 64 && !/[^a-f0-9]/.test(value);
export const isId = value => typeof value === 'string' && value.length > 0 &&
  value.length <= 128 && !/[^a-zA-Z0-9_-]/.test(value);
export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const failure = code => Object.assign(new Error(code), { code });
export const decode = bytes => decoder.decode(bytes);

export function parseJson(bytes, code) {
  try {
    return JSON.parse(decode(bytes));
  } catch {
    throw failure(code);
  }
}

export function absoluteRoot(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || (windows && !/^[a-z]:[\\/]/i.test(root))) {
    throw failure('INVALID_ROOT');
  }
  return path.resolve(root);
}

async function rejectWindowsReparse(parent, part) {
  const dir = await opendir(parent);
  try {
    for (let entry = await dir.read(); entry; entry = await dir.read()) {
      if (path.relative(part, entry.name) !== '') continue;
      if (entry.isSymbolicLink()) throw failure('REPARSE_POINT');
      return;
    }
    throw failure('ENOENT');
  } finally {
    await dir.close();
  }
}

async function checkedPath(file, directory) {
  const root = path.parse(file).root;
  const parts = file.slice(root.length).split(path.sep).filter(Boolean);
  let current = root;
  let stat = await lstat(root, { bigint: true });
  for (const part of parts) {
    if (!stat.isDirectory()) throw failure('FILE_TYPE');
    if (windows) await rejectWindowsReparse(current, part);
    current = path.join(current, part);
    stat = await lstat(current, { bigint: true });
    if (stat.isSymbolicLink()) throw failure('REPARSE_POINT');
  }
  if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n) throw failure('FILE_TYPE');
  if (path.relative(file, await nativePath(file)) !== '') throw failure('REPARSE_POINT');
  return stat;
}

export async function checkedDirectory(root) {
  await checkedPath(root, true);
}

function checkedReference(root, ref) {
  if (typeof ref !== 'string' || ref.length > 512 || !ref.split('/').every(part =>
    part.length > 0 && part.length <= 128 && !/[^a-zA-Z0-9_.-]/.test(part) &&
    !part.startsWith('.') && !part.endsWith('.') && !deviceName.test(part))) {
    throw failure('UNSAFE_REFERENCE');
  }
  return path.join(root, ...ref.split('/'));
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
    a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && b.nlink === 1n && b.isFile();
}

export async function readBounded(root, ref, limit) {
  const file = checkedReference(root, ref);
  const expected = await checkedPath(file, false);
  if (expected.size > BigInt(limit)) throw failure('FILE_TOO_LARGE');
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const handle = await open(file, flags);
  try {
    if (!sameFile(expected, await handle.stat({ bigint: true }))) throw failure('FILE_CHANGED');
    const size = Number(expected.size);
    const bytes = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await handle.read(bytes, offset, size - offset, offset);
      if (bytesRead === 0) throw failure('FILE_CHANGED');
      offset += bytesRead;
    }
    if (!sameFile(expected, await handle.stat({ bigint: true })) ||
        !sameFile(expected, await checkedPath(file, false))) throw failure('FILE_CHANGED');
    return bytes;
  } finally {
    await handle.close();
  }
}

export const objectRef = sha256 => 'objects/' + sha256 + '.jsonl';
