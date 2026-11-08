import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const validKey = key => typeof key === 'string' && /^terminal-[a-zA-Z0-9-]+$/.test(key);
function ordinary(file, directory = false) {
  try {
    const s = fs.lstatSync(file);
    if (s.isSymbolicLink() || (directory ? !s.isDirectory() : !s.isFile())) throw Error('Takeover path must be ordinary');
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
}

/** PID/token lease; a live owner is never evicted based on elapsed time. */
export async function withTakeoverLease(directory, key, work, { waitMs = 12000 } = {}) {
  if (!validKey(key)) throw Error('Invalid managed session');
  ordinary(directory, true);
  await fsp.mkdir(directory, { recursive: true });
  const file = path.join(directory, `${key}.lock`), token = randomUUID(), end = Date.now() + waitMs;
  let handle;
  while (!handle) {
   try {
    ordinary(file);
    try {
      handle = await fsp.open(file, 'wx');
      await handle.writeFile(JSON.stringify({ pid: process.pid, token }));
      await handle.sync();
    } catch (e) {
      if (handle) { await handle.close(); await fsp.unlink(file); throw e; }
      if (e.code !== 'EEXIST') throw e;
      let owner;
      try { owner = JSON.parse(await fsp.readFile(file, 'utf8')); }
      catch (readError) { if (!['ENOENT'].includes(readError.code) && !(readError instanceof SyntaxError)) throw readError; }
      if (!owner?.pid) {
        try {
          const before = await fsp.stat(file);
          if (Date.now() - before.mtimeMs > 15000) {
            const latest = await fsp.stat(file);
            if (latest.mtimeMs === before.mtimeMs && latest.size === before.size) await fsp.unlink(file);
            continue;
          }
        } catch (error) { if (error.code === 'ENOENT') continue; throw error; }
      }
      if (Number.isSafeInteger(owner?.pid) && owner.pid > 0 && typeof owner.token === 'string') {
        let dead = false;
        try { process.kill(owner.pid, 0); } catch (error) { if (error.code === 'ESRCH') dead = true; else if (error.code !== 'EPERM') throw error; }
        if (dead) {
          try {
            const latest = JSON.parse(await fsp.readFile(file, 'utf8'));
            if (latest.pid === owner.pid && latest.token === owner.token) await fsp.unlink(file);
          } catch (error) { if (error.code !== 'ENOENT') throw error; }
          continue;
        }
      }
      // Fresh incomplete owners wait; live owners are never evicted by age.
      if (Date.now() >= end) throw Error('Takeover session lease busy');
      await pause(10);
    }
   } catch (error) {
    if (handle || process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
    if (Date.now() >= end) throw Error('Takeover session lease busy', {cause:error});
    await pause(10);
   }
  }
  try { return await work(); }
  finally {
    await handle.close();
    const latest = JSON.parse(await fsp.readFile(file, 'utf8'));
    if (latest.token !== token) throw Error('Takeover session lease changed');
    await fsp.unlink(file);
  }
}

/** Self-contained JSON per ACP key. Inject the coordinator's shared session lease on integration. */
export class JsonTakeoverStore {
  constructor(directory, { lease = withTakeoverLease } = {}) {
    this.directory = path.resolve(directory);
    this.lease = lease;
    ordinary(this.directory, true);
    fs.mkdirSync(this.directory, { recursive: true });
  }
  file(key) {
    if (!validKey(key)) throw Error('Invalid managed session');
    return path.join(this.directory, `${key}.json`);
  }
  read(key) {
    const file = this.file(key);
    ordinary(this.directory, true); ordinary(file);
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  }
  async compareAndSwap(key, expected, next) {
    const file = this.file(key);
    if (next.key !== key || !Number.isSafeInteger(next.epoch) || next.epoch < 1 ||
        !Number.isSafeInteger(next.revision) || next.revision !== (expected ? expected.revision + 1 : 1) ||
        (expected && (!Number.isSafeInteger(expected.epoch) || !Number.isSafeInteger(expected.revision) ||
          (next.epoch !== expected.epoch && next.epoch !== expected.epoch + 1)))) throw Error('Invalid takeover CAS');
    return this.lease(this.directory, key, async () => {
      const prefix = `${key}.json.`;
      for (const name of await fsp.readdir(this.directory)) {
        if (name.startsWith(prefix) && /^[0-9a-f-]{36}\.tmp$/i.test(name.slice(prefix.length))) {
          const stale = path.join(this.directory, name);
          ordinary(stale);
          await fsp.unlink(stale); // The same key's lease excludes legitimate active writers.
        }
      }
      const old = this.read(key);
      if (expected ? !old || old.epoch !== expected.epoch || old.revision !== expected.revision : old !== null) return false;
      const temp = `${file}.${randomUUID()}.tmp`;
      let handle;
      try {
        handle = await fsp.open(temp, 'wx');
        await handle.writeFile(JSON.stringify(next) + '\n', 'utf8');
        await handle.sync(); // The delivery gate must reach disk before rename.
        await handle.close(); handle = null;
        for (let i = 0;; i++) {
          try { await fsp.rename(temp, file); break; }
          catch (e) { if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code) || i >= 8) throw e; await pause(Math.min(10 * 2 ** i, 250)); }
        }
        return true;
      } finally {
        if (handle) await handle.close();
        try { await fsp.unlink(temp); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      }
    });
  }
}
