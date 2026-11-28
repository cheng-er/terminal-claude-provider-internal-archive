import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';

export async function writeUpgradeRecord(file, data) {
  await fs.mkdir(path.dirname(file), {recursive: true});
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await fs.writeFile(temp, JSON.stringify(data) + '\n', {flag: 'wx'});
    for (let attempt = 0; ; attempt++) {
      try {await fs.rename(temp, file); return;} catch (error) {
        if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code) || attempt >= 8) throw error;
        await wait(5);
      }
    }
  } finally {
    try {await fs.unlink(temp);} catch (error) {if (error.code !== 'ENOENT') throw error;}
  }
}
