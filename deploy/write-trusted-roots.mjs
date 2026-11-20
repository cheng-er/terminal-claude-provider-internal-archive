import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {atomicJson} from '../stage/terminal-chat/registration.mjs';
import {assertNoReparsePoint} from '../stage/terminal-chat/server/trusted-path.mjs';

async function ordinary(file, {missing = false} = {}) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) throw Error('TRUSTED_ROOTS_PATH');
  const full = path.resolve(file);
  let attributePath = full;
  for (let current = full;; current = path.dirname(current)) {
    let stat;
    try {
      stat = await fs.lstat(current);
    } catch (error) {
      if (!(missing && current === full && error.code === 'ENOENT')) throw error;
      attributePath = path.dirname(full);
    }
    if (stat?.isSymbolicLink() || (current === full && stat && (!stat.isFile() || stat.nlink !== 1))) {
      throw Error('TRUSTED_ROOTS_LINK');
    }
    if (stat && (await fs.realpath(current)).toLowerCase() !== current.toLowerCase()) {
      throw Error('TRUSTED_ROOTS_LINK');
    }
    if (current === path.dirname(current)) {
      assertNoReparsePoint(attributePath);
      return full;
    }
  }
}

export async function writeTrustedRootsLocator(pluginRoot, runtimeFile, {stateRoot, certificateRoot} = {}) {
  if (!path.isAbsolute(pluginRoot) || [stateRoot, certificateRoot].some(root => root !== undefined && !path.isAbsolute(root))) {
    throw Error('TRUSTED_ROOTS_PATH');
  }
  const runtime = await ordinary(runtimeFile);
  const location = await ordinary(path.join(pluginRoot,'server','trusted-roots-location.ts'), {missing:true});
  const runtimeDescription = JSON.parse(await fs.readFile(runtime,'utf8'));
  let file = runtime;
  if (runtimeDescription.trustedPluginRoot !== pluginRoot || stateRoot !== undefined || certificateRoot !== undefined) {
    file = await ordinary(path.join(path.dirname(runtime),'terminal-chat-protected-roots.json'), {missing:true});
    await atomicJson(file,{kind:'terminal-chat-protected-roots',runtimeFile:runtime,pluginRoot,stateRoot,certificateRoot});
  }
  const temp = location+'.'+randomUUID()+'.tmp';
  try {
    await fs.writeFile(temp,`export const description = ${JSON.stringify(file)};\n`,{flag:'wx'});
    await ordinary(location,{missing:true});
    await fs.rename(temp,location);
  } finally {
    await fs.unlink(temp).catch(error => {if (error.code !== 'ENOENT') throw error;});
  }
}
