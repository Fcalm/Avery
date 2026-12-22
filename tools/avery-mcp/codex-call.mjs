import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

// 直接用本机 Codex App Server 发现和调用工具，无需云端模型参与回归验证。
const child = spawn('codex', ['app-server'], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
const reader = createInterface({ input: child.stdout });
let id = 0;
const pending = new Map();
reader.on('line', (line) => {
  const res = JSON.parse(line);
  if (res.id !== undefined && res.method) {
    child.stdin.write(JSON.stringify({ id: res.id, error: { code: -32601, message: 'Unsupported request' } }) + '\n');
    return;
  }
  pending.get(res.id)?.(res);
  pending.delete(res.id);
});
function rpc(method, params) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Codex timeout ' + method)), 60000);
    const seq = ++id;
    pending.set(seq, (r) => {
      clearTimeout(timer);
      if (r.error) reject(new Error(r.error.message));
      else resolve(r.result);
    });
    child.stdin.write(JSON.stringify({ id: seq, method, params }) + '\n');
  });
}
try {
  await rpc('initialize', {
    clientInfo: { name: 'avery_smoke', version: '1.0.0' },
    capabilities: { experimentalApi: true },
  });
  child.stdin.write(JSON.stringify({ method: 'initialized', params: {} }) + '\n');
  const { thread } = await rpc('thread/start', {
    ephemeral: true,
    cwd: process.cwd(),
    approvalPolicy: 'never',
    sandbox: 'read-only',
  });
  const [tool = 'jobs', args = '{"keyword":"联调测试"}'] = process.argv.slice(2);
  const result = await rpc('mcpServer/tool/call', {
    threadId: thread.id,
    server: 'avery',
    tool,
    arguments: JSON.parse(args),
  });
  console.log(JSON.stringify({ threadId: thread.id, tool, result }));
  if (result.isError) process.exitCode = 1;
} finally {
  reader.close();
  child.stdin.end();
  child.kill();
}
