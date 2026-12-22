import { connectAvery } from '../client.mjs';
import { createInterface } from 'node:readline';
import { readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { createServer, connect } from 'node:net';

// 测评客户端跨轮保持一个 stdio 连接。随机管道名仅写入调用者指定的本地文件。
const [mode, file, ...args] = process.argv.slice(2);
if (mode === 'host') {
  const client = await connectAvery('test/benchmark.mjs');
  const pipe = '\\\\.\\pipe\\avery-bench-' + randomUUID();
  let busy = false;
  const server = createServer((socket) => {
    socket.on('error', () => socket.destroy());
    const lines = createInterface({ input: socket });
    lines.once('line', async (line) => {
      if (busy) {
        socket.end('{"error":"busy"}');
        return;
      }
      busy = true;
      try {
        const requests = JSON.parse(line);
        for (const [name, params = {}] of requests) {
          if (name === 'close') {
            await client.close();
            server.close();
            socket.end();
            return;
          }
          const result = await client.callTool({ name, arguments: params }, undefined, { timeout: 155000 });
          socket.write(
            JSON.stringify({
              name,
              ...(result.isError ? { error: result.content[0].text } : { data: JSON.parse(result.content[0].text) }),
            }) + '\n',
          );
          if (result.isError) break;
        }
        socket.end();
      } catch (e) {
        socket.end(JSON.stringify({ error: e.message }));
      } finally {
        busy = false;
      }
    });
  });
  server.listen(pipe, async () => {
    await writeFile(file, pipe, { mode: 0o600 });
    console.log('ready');
  });
} else if (mode === 'call') {
  const pipe = await readFile(file, 'utf8');
  if (!/^\\\\\.\\pipe\\avery-bench-[a-f0-9-]{36}$/.test(pipe)) throw new Error('无效测试管道');
  const requests = args[0].startsWith('@') ? await readFile(args[0].slice(1), 'utf8') : args[0];
  const socket = connect(pipe, () => socket.write(JSON.stringify(JSON.parse(requests)) + '\n'));
  socket.pipe(process.stdout);
} else throw new Error('host | call');
