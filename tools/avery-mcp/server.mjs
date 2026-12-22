import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { AgentTools } from '../../apps/backend/dist/modules/external/tools.js';
import { connect } from 'node:net';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const offline = 'Avery 未连接。请启动已启用 Agent 接入的桌面版。';

/** 每次调用重新发现本地管道，桌面版重启后不复用旧凭据。写入超时不能静默重试。 */
export async function callDesktop(name, args) {
  const root = process.env.AVERY_USER_DATA || join(process.env.APPDATA, 'avery');
  const { pipe, token } = await readFile(join(root, 'agent-access.json'), 'utf8')
    .then(JSON.parse)
    .catch(() => ({}));
  if (!/^\\\\\.\\pipe\\avery-[0-9a-f-]{36}$/.test(pipe) || !/^[0-9a-f]{64}$/.test(token)) throw new Error(offline);
  return new Promise((resolve, reject) => {
    const socket = connect(pipe);
    let response = '';
    socket.setEncoding('utf8');
    socket.setTimeout(150000, () => socket.destroy(new Error('timeout')));
    socket.once('connect', () => socket.write(JSON.stringify({ token, name, args }) + '\n'));
    socket.on('data', (chunk) => {
      response += chunk;
      if (response.length > 4 * 1024 * 1024) socket.destroy(new Error('overflow'));
    });
    socket.on('error', () => reject(new Error(offline + ' 若写入结果不明，请先查询确认。')));
    socket.on('end', () => {
      try {
        const result = JSON.parse(response);
        if (result.ok) resolve(result.data);
        else reject(new Error(result.code + ' ' + result.message));
      } catch {
        reject(new Error(offline));
      }
    });
  });
}

/** 测试也通过真实的 SDK 工具发现和参数校验，禁止将调试输出混入标准输出。 */
export async function serve(invoke, tools = AgentTools) {
  const server = new McpServer({ name: 'avery', version: '0.1.0' });
  for (const [name, { description, schema, readOnly }] of Object.entries(tools)) {
    server.registerTool(
      name,
      {
        description,
        inputSchema: schema,
        annotations: { readOnlyHint: readOnly, openWorldHint: name.startsWith('form_') || name === 'collect_jobs' },
      },
      async (args) => {
        try {
          const result = await invoke(name, args);
          return { content: [{ type: 'text', text: JSON.stringify(result) }] };
        } catch (error) {
          return { isError: true, content: [{ type: 'text', text: error.message }] };
        }
      },
    );
  }
  await server.connect(new StdioServerTransport());
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await serve(callDesktop);
