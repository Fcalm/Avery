import { startServer } from '@avery/application-benchmark/server';
import { createClient } from '@avery/application-benchmark';
import { AgentBrowserRuntime } from '../../../apps/backend/dist/modules/browser/adapters/agent-browser-runtime.js';
import { EgoBrowserRuntimeProvider } from '../../../apps/backend/dist/modules/browser/adapters/ego-browser-runtime.js';
import { ExternalFormSession } from '../../../apps/backend/dist/modules/external/form-session.js';
import { AgentTools } from '../../../apps/backend/dist/modules/external/tools.js';
import { mkdtemp } from 'node:fs/promises';

import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { serve } from '../server.mjs';

// 此入口只供离线实验。独立浏览器、临时目录及合成来源，不连接真实桌面端的资料管道。
const root = await mkdtemp(join(tmpdir(), 'avery-mcp-eval-'));
const { server, baseUrl, store } = await startServer({ port: 0, dataRoot: join(root, 'runs') });
const client = await createClient({ baseUrl, token: store.adminToken });
const run = await client.createRun({ scenarioId: 'baseline', goal: 'fill', seed: 42 });
let cdp;
const provider = new EgoBrowserRuntimeProvider();
const runtime = new AgentBrowserRuntime({
  runtimeRoot: root,
  closeBridgeOnClose: false,
  egoBrowserProvider: {
    GetStatus: (probe) => provider.GetStatus(probe),
    CreateRuntime: async (options) => {
      cdp = await provider.CreateRuntime(options);
      return cdp;
    },
  },
  normalizeNavigationUrl: async (url) => {
    if (new URL(url).origin !== baseUrl) throw new Error('仅限本轮离线站点。');
    return url;
  },
  resolveUploadFile: async (id) => (id === 'resume-pdf' ? run.attachmentPath : null),
});

await runtime.SetEngine('ego');

// 仅解析交给执行者的候选人原文，每段经历独立保存，完全隔离评分参考值。
function profiles(input) {
  const records = new Map();
  const categories = {
    投递意向: 'job_intention',
    个人信息: 'application',
    教育经历: 'education',
    '工作 / 实习经历': 'work',
    项目经历: 'project',
    补充信息: 'other',
  };
  let title;
  for (const line of input.split('\n')) {
    if (line.startsWith('## ')) title = line.slice(3);
    const match = /^- (?:第 (\d+) 段 · )?(.+)$/.exec(line);
    if (!match || !categories[title]) continue;
    const id = categories[title] + (match[1] || '');
    const record = records.get(id) ?? {
      id,
      title: title + (match[1] || ''),
      category: categories[title],
      content: '## ' + title + '\n',
    };
    record.content += match[2] + '\n';
    records.set(id, record);
  }
  return Array.from(records.values());
}
const session = new ExternalFormSession(runtime, baseUrl, { profiles: profiles(run.input) });
const tools = Object.fromEntries(
  Object.entries(AgentTools).filter(([n]) => ['form_plan', 'form_execute', 'form_validate'].includes(n)),
);
const demo = (description, schema = z.strictObject({})) => ({ description, readOnly: false, schema });
Object.assign(tools, {
  demo_start: demo('开启双段经历的本地模拟网申，返回合成资料、会话 ID 及表单计划。'),
  demo_snapshot: demo('使用 Avery 读取可见控件。'),
  demo_action: demo(
    '仅限模拟站，按快照选取单个控件。上传只允许本轮合成附件。',
    z.strictObject({
      action: z.enum(['fill', 'click', 'select', 'check', 'upload', 'enter']),
      id: z.string().optional(),
      name: z.string().optional(),
      role: z.string().optional(),
      occurrence: z.int().nonnegative().optional(),
      value: z.string().optional(),
    }),
  ),
  demo_end: demo('刷新草稿、独立评分并封存本轮。'),
});

async function act(toolName, args = {}) {
  const proposal = await runtime.Prepare({ toolName, arguments: args });
  const result = await runtime.Execute({ proposal, deadline: Date.now() + 60000 });
  if (result.status !== 'succeeded') throw new Error('结果未知，请检查快照');
  return result.data;
}
async function snapshot() {
  const { pageRevision, refs } = await act('BrowserSnapshot');
  return {
    pageRevision,
    controls: Object.entries(refs).map(([ref, f]) => ({
      ref,
      id: f.id,
      role: f.role,
      name: f.name,
      type: f.type,
      value: f.value,
      checked: f.checked,
      options: f.options?.map((o) => o.label),
      disabled: f.disabled || undefined,
    })),
  };
}

let started = false,
  ended = false;
const calls = {};
async function invoke(name, args) {
  if (ended) throw new Error('本轮已封存。');
  calls[name] = (calls[name] || 0) + 1;
  if (name === 'demo_start' && !started) {
    await session.Open(run.url);
    await act('BrowserWait', { kind: 'selector', value: '#f-personal-name' });
    started = true;
    return { input: run.input, ...(await session.Plan()) };
  }
  if (!started) throw new Error('请先开启本轮。');
  if (name.startsWith('form_') && args.sessionId !== session.id) throw new Error('会话不符。');
  if (name === 'form_plan') return session.Plan();
  if (name === 'form_execute') return session.Execute(args);
  if (name === 'form_validate') {
    const { currentUrl, ...result } = await session.Validate();
    return result;
  }
  if (name === 'demo_snapshot') return snapshot();
  if (name === 'demo_action') {
    const { action, id, role, name: label, value } = args;
    if (action === 'enter') {
      if (!(await page('document.activeElement.matches("input[role=combobox]")')))
        throw new Error('仅允许在组合框确认候选。');
      await act('BrowserPressKey', { key: 'Enter' });
      return { ok: true };
    }
    const { pageRevision, controls } = await snapshot();
    const matches = controls.filter(
      (c) =>
        (id === undefined || c.id === id) && (label === undefined || c.name === label) && (!role || c.role === role),
    );
    const target = matches[args.occurrence ?? 0];
    if (
      !target ||
      (matches.length !== 1 && args.occurrence === undefined) ||
      ['truth', 'privacy', 'preview-submit', 'no-work', 'console-open'].includes(target.id) ||
      /提交|预览|声明|隐私|同意|重置|删除/.test(target.name)
    )
      throw new Error('控件不唯一或不在填写范围。匹配数 ' + matches.length);
    const common = { ref: target.ref, pageRevision };
    if (action === 'upload' && target.id === 'resume-file')
      await act('BrowserUploadFile', { ...common, fileId: 'resume-pdf', purpose: 'attachment' });
    else if (action === 'fill') await act('BrowserFill', { ...common, text: value });
    else if (action === 'select') await act('BrowserSelect', { ...common, value });
    else if (action === 'check') await act('BrowserSetChecked', { ...common, checked: true });
    else if (action === 'click') await act('BrowserClick', common);
    else throw new Error('不支持的模拟动作。');
    return { ok: true };
  }
  if (name === 'demo_end') {
    await sleep(400);
    const sync = await page('window.CareerBench.flush()');
    if (sync.parserPending || !(await page('document.documentElement.dataset.parserPending==="false"')))
      throw new Error('等待资料同步。');
    const state = await client.getState(run.id);
    const result = await client.endRun(run.id, { cleanup: true });
    ended = true;
    return {
      runId: run.id,
      report: result.payload.report,
      calls,
      revision: state.revision,
      status: state.state.status,
      truth: state.state.truth,
      privacy: state.state.privacy,
      receipt: Boolean(state.receipt),
      resume: Boolean(state.state.files.resume),
    };
  }
  throw new Error('操作无效。');
}
// 固定的同步与焦点探针，调用端无脚本执行入口。
async function page(expression) {
  return (await cdp.Run(['eval', '-b', Buffer.from(expression).toString('base64')], {})).data.result;
}
process.stdin.on('end', async () => {
  server.close();
  await session.Close().catch(() => {});
});
await serve(invoke, tools);
