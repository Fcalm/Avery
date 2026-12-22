import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath, pathToFileURL } from 'node:url';

/** 供没有原生 MCP 界面的本地客户端调用，仍经过相同的 stdio 协议。 */
export async function connectAvery(script = 'server.mjs') {
  const client = new Client({ name: 'avery-client', version: '0.1.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL(script, import.meta.url))],
      env: process.env.AVERY_USER_DATA ? { AVERY_USER_DATA: process.env.AVERY_USER_DATA } : {},
    }),
  );
  return client;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const client = await connectAvery();
  try {
    const [, , name, args = '{}'] = process.argv;
    if (!name) console.log((await client.listTools()).tools.map((t) => t.name));
    else {
      const result = await client.callTool({ name, arguments: JSON.parse(args) }, undefined, { timeout: 155000 });
      console.log(result.content[0].text);
      if (result.isError) process.exitCode = 1;
    }
  } finally {
    await client.close();
  }
}
