import { join } from 'node:path';
import { writeFile, unlink } from 'node:fs/promises';

if (process.platform !== 'win32') throw new Error('当前桌面端使用 Windows 命名管道。');
const root = process.env.AVERY_USER_DATA || join(process.env.APPDATA, 'avery');
const file = join(root, 'agent-access.enabled');
if (process.argv[2] === 'on') await writeFile(file, 'v1', { mode: 0o600 });
else if (process.argv[2] === 'off')
  await unlink(file).catch((e) => {
    if (e.code !== 'ENOENT') throw e;
  });
else throw new Error('node enable.mjs on | off');
console.log('配置已保存。开启接入后请重启 Avery。');
