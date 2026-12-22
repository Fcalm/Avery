/** 构建后手工验收。只打开本机临时页面，模型响应由进程内夹具生成，不读取用户档案或访问模型服务。 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentHost } from '../apps/backend/dist/modules/agent/adapters/agent-host.js';
import { AgentBrowserRuntime } from '../apps/backend/dist/modules/browser/adapters/agent-browser-runtime.js';
import { EgoBrowserRuntimeProvider } from '../apps/backend/dist/modules/browser/adapters/ego-browser-runtime.js';

const root = await mkdtemp(join(tmpdir(), 'avery-recovery-smoke-'));
const server = createServer((_, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' });
  response.end('<title>Runtime recovery</title><button>RecoveryVerified</button>');
});
await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const browser = new AgentBrowserRuntime({
  runtimeRoot: root, egoBrowserProvider: new EgoBrowserRuntimeProvider(), closeBridgeOnClose: false,
  normalizeNavigationUrl: async url => {
    assert.equal(new URL(url).origin, origin);
    return url;
  },
  resolveUploadFile: async () => null,
});
const actions = [], terminals = [];
const execute = browser.Execute.bind(browser);
browser.Execute = async input => {
  const name = input.proposal.toolName;
  actions.push(name);
  if (name === 'BrowserReadPage') throw Object.assign(new Error('固定故障'), { code: 'BROWSER_COMMAND_TIMEOUT' });
  assert.ok(['BrowserSnapshot', 'BrowserNavigate'].includes(name));
  return execute(input);
};

const model = 'deepseek-v4-flash';
const config = { provider: 'DeepSeek', model, apiKey: 'synthetic-local-only', baseUrl: 'https://api.deepseek.com',
  thinkingEnabled: false, contextLimit: 128000, compressionThreshold: 80 };
let requests = 0;
function stream(content, name, args = {}) {
  const delta = name ? { tool_calls: [{ index: 0, id: 'call-' + requests, type: 'function',
    function: { name, arguments: JSON.stringify(args) } }] } : { content };
  const event = { choices: [{ index: 0, delta, finish_reason: name ? 'tool_calls' : 'stop' }] };
  return new Response('data: ' + JSON.stringify(event) + '\n\ndata: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } });
}
const host = new AgentHost({
  userDataPath: root, workspacePath: join(root, 'workspace'), browserRuntime: browser,
  business: { GetProfiles: async () => ({ items: [] }), GetStoredSettings: async () => ({ browserEngine: 'ego' }) },
  credentialPort: { Load: async () => ({ ...config, providerConfigs: { DeepSeek: config } }) },
  Emit: event => {
    if (['completed','paused','error','cancelled','waiting_user_input'].includes(event.type)) terminals.push(event.type);
  },
  providerFetch: async (_, init) => {
    const messages = JSON.parse(init.body).messages;
    const last = messages.filter(m => m.role === 'tool').at(-1);
    requests++;
    if (!last && requests === 1) return stream('', 'BrowserNavigate', { url: origin + '/' });
    const result = JSON.parse(last.content);
    if (requests === 2 && result.ok) return stream('', 'BrowserReadPage');
    if (requests === 3 && result.code === 'BROWSER_COMMAND_TIMEOUT') return stream('', 'BrowserSnapshot');
    assert.equal(requests, 4);
    assert.ok(result.ok && last.content.includes('RecoveryVerified'), '未从实际快照读取到验收标记');
    return stream('已从快照读取到验收标记。');
  },
});
try {
  await host.Ready();
  await host.Send({ requestId: 'recovery-smoke', sessionId: 'local-fixture', scenarioId: 'application',
    provider: config.provider, model, confirmationMode: 'fully_trusted', content: '读取本地验收页，遇到故障改用快照。' });
  assert.deepEqual(actions, ['BrowserNavigate','BrowserReadPage','BrowserReadPage','BrowserSnapshot']);
  assert.equal(requests, 4);
  assert.deepEqual(terminals, ['completed']);
  assert.equal(host.IsBusy(), false);
} finally {
  const closed = new Promise(resolve => server.close(resolve));
  // 浏览器会预建空闲连接，关闭测试服务器时一并释放，避免宿主已退出后脚本仍在等待。
  server.closeAllConnections();
  await closed;
  await host.Close();
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
console.log(JSON.stringify({ engine: 'ego', actions, requests, terminals, verified: true }));
