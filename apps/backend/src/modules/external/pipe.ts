import { createServer } from 'node:net';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import { ExternalAccess, publicDiagnostic, type AccessPorts } from './access';

/** Windows 当前用户显式启用。每次启动轮换管道和凭据，单连接只接受一条有长度上限的命令。 */
export async function StartExternalAccess(root: string, ports: AccessPorts) {
  if (process.platform !== 'win32') return;
  const enabled = join(root, 'agent-access.enabled');
  if ((await readFile(enabled, 'utf8').catch(() => '')) !== 'v1') return;
  const file = join(root, 'agent-access.json');
  const pipe = '\\\\.\\pipe\\avery-' + randomUUID();
  const token = randomBytes(32).toString('hex');
  const access = new ExternalAccess(ports);
  const server = createServer((socket) => {
    let body = '';
    socket.on('error', () => socket.destroy());
    socket.setTimeout(5000, () => socket.destroy());
    socket.setEncoding('utf8');
    const receive = async (chunk: string) => {
      body += chunk;
      if (Buffer.byteLength(body) > 512 * 1024) {
        socket.destroy();
        return;
      }
      if (!body.includes('\n')) return;
      socket.off('data', receive);
      socket.setTimeout(150000);
      try {
        const packet = JSON.parse(body);
        if (
          packet.token !== token ||
          typeof packet.name !== 'string' ||
          (await readFile(enabled, 'utf8').catch(() => '')) !== 'v1'
        ) {
          socket.destroy();
          return;
        }
        const data = await access.Call(packet.name, packet.args);
        socket.end(JSON.stringify({ ok: true, data }) + '\n');
      } catch (error) {
        const code = (error as { code?: string })?.code ?? 'INVALID_REQUEST';
        const message =
          error instanceof Error && error.name !== 'ZodError' ? publicDiagnostic(error.message) : '请求参数无效。';
        socket.end(JSON.stringify({ ok: false, code, message }) + '\n');
      }
    };
    socket.on('data', receive);
  });
  server.maxConnections = 16;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(pipe, () => {
      server.off('error', reject);
      resolve();
    });
  });
  server.on('error', () => server.close());
  try {
    await writeFile(file, JSON.stringify({ pipe, token }), { mode: 0o600 });
  } catch (error) {
    server.close();
    throw error;
  }
  return async () => {
    server.close();
    await unlink(file).catch(() => undefined);
    await access.Close();
  };
}
