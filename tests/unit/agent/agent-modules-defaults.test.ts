import { afterEach, describe, expect, it, vi } from 'vitest';
import Ajv from 'ajv';
import type { AgentMessage, ReasoningEffort, ToolLedgerEntry, ToolReceipt } from '../../../packages/agent-sdk/src/index';
import { CreateCompactionModule, SplitTurnGroups } from '../../../packages/agent-modules-defaults/src/compaction';
import { CreateContextBuilderModule } from '../../../packages/agent-modules-defaults/src/context';
import { CreateInteractionModule } from '../../../packages/agent-modules-defaults/src/interaction';
import { CreateObservabilityModule } from '../../../packages/agent-modules-defaults/src/observability';
import { ApplicationScenario, ApplicationScenarioPlaceholder, BuildApplicationCompiledInstructions, BuildDefaultCompiledInstructions, BuildDefaultPromptFragments, DefaultScenario } from '../../../packages/agent-modules-defaults/src/prompts';
import { CreateToolsModule } from '../../../packages/agent-modules-defaults/src/tools';
import type { AgentDefaultPorts } from '../../../packages/agent-modules-defaults/src/ports';
import { CreateRegisteredTool, CreateToolContext } from './test-helpers';

function CreatePorts(overrides: Partial<AgentDefaultPorts> = {}): AgentDefaultPorts {
  return {
    getConfig: vi.fn(async () => null),
    saveConfig: vi.fn(async () => undefined),
    getStoredSettings: vi.fn(async () => ({})),
    ...overrides,
  };
}

function SseResponse(lines: unknown[]): Response {
  const body = lines.map((line) => line === '[DONE]' ? 'data: [DONE]\n\n' : `data: ${typeof line === 'string' ? line : JSON.stringify(line)}\n\n`).join('');
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('agent-modules-defaults', () => {
  it('并发读取 Provider 状态时等待同一份凭据加载完成', async () => {
    let releaseLoad!: () => void;
    const loadGate = new Promise<void>((resolve) => { releaseLoad = resolve; });
    const getConfig = vi.fn(async () => {
      await loadGate;
      return {
        provider: 'Z.AI', model: 'glm-5.3-flash', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'zai-key', thinkingEnabled: true, contextLimit: 256000, contextLimitMode: 'default' as const, compressionThreshold: 80,
      };
    });
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts({ getConfig }));

    const catalogPromise = provider.GetProviderCatalog();
    const statusPromise = provider.GetStatus('Z.AI');
    releaseLoad();

    await expect(statusPromise).resolves.toMatchObject({ provider: 'Z.AI', configured: true, model: 'glm-5.3-flash' });
    await expect(catalogPromise).resolves.toMatchObject({ providers: expect.arrayContaining([expect.objectContaining({ provider: 'Z.AI', configured: true })]) });
    expect(getConfig).toHaveBeenCalledOnce();
  });

  it('分别保留多个 Provider 凭据，并允许留空 API Key 更新已有配置', async () => {
    const saved: any[] = [];
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts({
      getConfig: vi.fn(async () => ({
        provider: 'Z.AI', model: 'glm-5.3-flash', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'zai-key',
        thinkingEnabled: true, contextLimit: 256000, contextLimitMode: 'default', compressionThreshold: 80,
        providerConfigs: {
          'Z.AI': { provider: 'Z.AI', model: 'glm-5.3-flash', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'zai-key', thinkingEnabled: true, contextLimit: 256000, contextLimitMode: 'default', compressionThreshold: 80 },
          '自定义': { provider: '自定义', model: 'custom-chat', baseUrl: 'https://custom.example/v1', apiKey: 'custom-key', thinkingEnabled: false, contextLimit: 128000, contextLimitMode: 'custom', compressionThreshold: 70 },
        },
      })),
      saveConfig: vi.fn(async (value) => { saved.push(value); }),
    }));

    const catalog = await provider.GetProviderCatalog();
    expect(catalog.providers.filter((item) => item.configured).map((item) => item.provider)).toEqual(['Z.AI', '自定义']);
    await provider.Configure({ provider: 'Z.AI', model: 'glm-5.3-flash', apiKey: '', contextLimitMode: 'default', compressionThreshold: 80 });
    expect(saved.at(-1)).toMatchObject({ provider: 'Z.AI', apiKey: 'zai-key', model: 'glm-5.3-flash' });
  });

  it('并发请求按 Run 指定的 Provider 选择端点和凭据，不依赖全局切换', async () => {
    const requests: Array<{ url: string; authorization: string; model: string }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      requests.push({ url, authorization: String((init?.headers as Record<string, string>)?.Authorization ?? ''), model: JSON.parse(String(init?.body)).model });
      return SseResponse([{ choices: [{ delta: { content: 'ok' } }] }, '[DONE]']);
    }));
    vi.resetModules();
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts({ getConfig: vi.fn(async () => ({
      provider: 'DeepSeek', model: 'deepseek-v4-flash', baseUrl: 'https://api.deepseek.com', apiKey: 'deepseek-key', thinkingEnabled: true, contextLimit: 256000, contextLimitMode: 'default', compressionThreshold: 80,
      providerConfigs: {
        DeepSeek: { provider: 'DeepSeek', model: 'deepseek-v4-flash', baseUrl: 'https://api.deepseek.com', apiKey: 'deepseek-key', thinkingEnabled: true, contextLimit: 256000, contextLimitMode: 'default', compressionThreshold: 80 },
        'Z.AI': { provider: 'Z.AI', model: 'glm-5.3-flash', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'zai-key', thinkingEnabled: true, contextLimit: 256000, contextLimitMode: 'default', compressionThreshold: 80 },
      },
    })) }));
    const common = { history: [], tools: [], signal: new AbortController().signal, instructions: BuildDefaultCompiledInstructions(), reasoningEffort: 'medium' as const, onDelta: vi.fn() };

    await Promise.all([
      provider.StreamCompletion({ ...common, requestId: 'deepseek-run', provider: 'DeepSeek', model: 'deepseek-v4-flash' }),
      provider.StreamCompletion({ ...common, requestId: 'zai-run', provider: 'Z.AI', model: 'glm-5.3-flash' }),
    ]);
    expect(requests).toEqual(expect.arrayContaining([
      { url: 'https://api.deepseek.com/chat/completions', authorization: 'Bearer deepseek-key', model: 'deepseek-v4-flash' },
      { url: 'https://open.bigmodel.cn/api/paas/v4/chat/completions', authorization: 'Bearer zai-key', model: 'glm-5.3-flash' },
    ]));
  });

  it('请求的 Provider 与模型不匹配时在网络调用前拒绝', async () => {
    const providerFetch = vi.fn();
    vi.stubGlobal('fetch', providerFetch);
    vi.resetModules();
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts({ getConfig: vi.fn(async () => ({
      provider: 'Z.AI', model: 'glm-5.3-flash', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', apiKey: 'zai-key', thinkingEnabled: true, contextLimit: 256000, contextLimitMode: 'default', compressionThreshold: 80,
    })) }));

    await expect(provider.StreamCompletion({
      requestId: 'mismatched-run', provider: 'Z.AI', model: 'deepseek-v4-flash', reasoningEffort: 'medium', history: [], tools: [],
      signal: new AbortController().signal, instructions: BuildDefaultCompiledInstructions(), onDelta: vi.fn(),
    })).rejects.toThrow('requested model is not available for Z.AI');
    expect(providerFetch).not.toHaveBeenCalled();
  });

  it('上下文自动限制默认 256K，并在模型能力更小时取模型上限', async () => {
    const { DefaultContextLimit, ResolveContextLimit, ResolveDeepSeekReasoningEffort } = await import('../../../packages/agent-modules-defaults/src/provider');

    expect(DefaultContextLimit).toBe(256_000);
    expect(ResolveContextLimit({ mode: 'default' })).toBe(256_000);
    expect(ResolveContextLimit({ mode: 'default', modelMaximum: 128_000 })).toBe(128_000);
    expect(ResolveContextLimit({ mode: 'default', modelMaximum: 1_000_000 })).toBe(256_000);
    const efforts: ReasoningEffort[] = ['low', 'medium', 'high', 'xhigh', 'max'];
    expect(efforts.map(ResolveDeepSeekReasoningEffort))
      .toEqual(['low', 'high', 'high', 'high', 'max']);
  });

  it('Provider 保存自定义上下文限制，并拒绝超过已知模型上限的值', async () => {
    let persisted: any = null;
    const saveConfig = vi.fn(async () => undefined);
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts({ saveConfig }));

    await provider.Configure({
      provider: 'DeepSeek', model: 'deepseek-v4-flash', apiKey: 'test-key', thinkingEnabled: false,
      contextLimitMode: 'custom', contextLength: '128K', compressionThreshold: 80,
    });

    expect(provider.GetRuntimeLimits()).toEqual({ contextLimit: 128_000, threshold: 80 });
    await expect(provider.GetStatus()).resolves.toMatchObject({
      provider: 'DeepSeek', model: 'deepseek-v4-flash', contextLimit: 128_000, contextLimitMode: 'custom', compressionThreshold: 80,
    });
    expect(saveConfig).toHaveBeenCalledWith(expect.objectContaining({ contextLimit: 128_000, contextLimitMode: 'custom' }));
    persisted = saveConfig.mock.calls[0][0];
    const reloaded = CreateProviderModule(CreatePorts({ getConfig: vi.fn(async () => persisted) }));
    await expect(reloaded.GetStatus()).resolves.toMatchObject({ contextLimit: 128_000, contextLimitMode: 'custom' });
    await expect(provider.Configure({
      provider: 'DeepSeek', model: 'deepseek-v4-flash', apiKey: 'test-key', thinkingEnabled: false,
      contextLimitMode: 'custom', contextLength: '1001K', compressionThreshold: 80,
    })).rejects.toThrow(/需为 128000–1000000/);
    await expect(provider.Configure({
      provider: 'DeepSeek', model: 'deepseek-v4-flash', apiKey: 'test-key', thinkingEnabled: false,
      contextLimitMode: 'custom', contextLength: '64K', compressionThreshold: 80,
    })).rejects.toThrow(/需为 128000–1000000/);
    // M 后缀与区间上限一致，必须和 K、纯数字一样可用
    await expect(provider.Configure({
      provider: 'DeepSeek', model: 'deepseek-v4-flash', apiKey: 'test-key', thinkingEnabled: false,
      contextLimitMode: 'custom', contextLength: '1M', compressionThreshold: 80,
    })).resolves.toMatchObject({ configured: true });
    expect(provider.GetRuntimeLimits().contextLimit).toBe(1_000_000);
    // 模型上限低于区间上限时，仍按模型能力拒绝
    const { ResolveContextLimit } = await import('../../../packages/agent-modules-defaults/src/provider');
    expect(() => ResolveContextLimit({ mode: 'custom', value: '200000', modelMaximum: 128_000 })).toThrow(/不能超过当前模型/);
  });

  it('旧 DeepSeek 64K 配置迁移为自动 256K，旧自定义 Provider 保留原限制', async () => {
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const legacyDeepSeek = CreateProviderModule(CreatePorts({
      getConfig: vi.fn(async () => ({ provider: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash', thinkingEnabled: false, contextLimit: 64_000, compressionThreshold: 80, apiKey: 'test-key' })),
    }));
    const legacyCustom = CreateProviderModule(CreatePorts({
      getConfig: vi.fn(async () => ({ provider: '自定义', baseUrl: 'https://example.com/v1', model: 'custom-model', thinkingEnabled: false, contextLimit: 96_000, compressionThreshold: 80, apiKey: 'test-key' })),
    }));

    await legacyDeepSeek.GetStatus();
    await legacyCustom.GetStatus();

    expect(legacyDeepSeek.GetRuntimeLimits().contextLimit).toBe(256_000);
    // 96K 已落在新区间之外，但它是用户保存过的值：读取时保留，等用户下次编辑再按新区间提示修正
    expect(legacyCustom.GetRuntimeLimits().contextLimit).toBe(96_000);
  });

  it('Z.AI 配置固定使用官方端点与 glm-5.3-flash，并加密持久化用户 Key', async () => {
    const saveConfig = vi.fn(async () => undefined);
    const { CreateProviderModule, DefaultZaiBaseUrl, GlmFlashModel } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts({ saveConfig }));

    expect(DefaultZaiBaseUrl).toBe('https://open.bigmodel.cn/api/paas/v4');

    await provider.Configure({
      provider: 'Z.AI', model: '被忽略的模型', baseUrl: 'https://untrusted.example/v1', apiKey: 'zai-user-key', thinkingEnabled: false,
      contextLimitMode: 'default', contextLength: '64K', compressionThreshold: 80,
    });

    await expect(provider.GetStatus()).resolves.toMatchObject({
      provider: 'Z.AI', model: GlmFlashModel, baseUrl: DefaultZaiBaseUrl, contextLimit: 256_000,
    });
    expect(saveConfig).toHaveBeenCalledWith(expect.objectContaining({
      provider: 'Z.AI', model: GlmFlashModel, baseUrl: DefaultZaiBaseUrl, apiKey: 'zai-user-key', thinkingEnabled: true,
    }));
    await expect(provider.GetModels()).resolves.toEqual({ provider: 'Z.AI', models: [GlmFlashModel] });
  });

  it('加载旧 GLM 配置时自动从国际站迁移到智谱中国区端点', async () => {
    const { CreateProviderModule, DefaultZaiBaseUrl } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts({
      getConfig: vi.fn(async () => ({ provider: 'Z.AI', baseUrl: 'https://api.z.ai/api/paas/v4', model: 'glm-5.3-flash', thinkingEnabled: true, contextLimit: 256_000, contextLimitMode: 'default', compressionThreshold: 80, apiKey: 'bigmodel-key' })),
    }));

    await expect(provider.GetStatus()).resolves.toMatchObject({ provider: 'Z.AI', baseUrl: DefaultZaiBaseUrl, model: 'glm-5.3-flash' });
  });

  it('切换到 Z.AI 时不复用其他供应商已保存的 API Key', async () => {
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts({
      getConfig: vi.fn(async () => ({ provider: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash', thinkingEnabled: true, contextLimit: 256_000, contextLimitMode: 'default', compressionThreshold: 80, apiKey: 'deepseek-key' })),
    }));

    await expect(provider.Configure({ provider: 'Z.AI', apiKey: '', contextLimitMode: 'default', compressionThreshold: 80 }))
      .rejects.toThrow(/API Key is required/);
  });

  it('Z.AI 连接测试使用 Chat Completion，不依赖未声明的 models 接口', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    vi.resetModules();
    const { CreateProviderModule, DefaultZaiBaseUrl, GlmFlashModel } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts());

    await expect(provider.TestConnection({ provider: 'Z.AI', apiKey: 'zai-user-key', model: '', baseUrl: '', contextLimitMode: 'default' }))
      .resolves.toEqual({ connected: true, provider: 'Z.AI', baseUrl: DefaultZaiBaseUrl });

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock.mock.calls[0][0]).toBe(`${DefaultZaiBaseUrl}/chat/completions`);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({
      model: GlmFlashModel, stream: false, max_tokens: 1, thinking: { type: 'enabled' },
    });
  });

  it.each(['always_confirm', 'allow_low_risk', 'fully_trusted'] as const)('聊天在 %s 下均拒绝写入、浏览器与旧工具别名', async (confirmationMode) => {
    const tools = CreateToolsModule(CreatePorts());
    const context = CreateToolContext({ scenarioId: 'default', confirmationMode });
    for (const name of [...ApplicationScenario.toolNames.filter((name) => !DefaultScenario.toolNames.includes(name)), 'EditResume', 'TaskCreate', 'TaskUpdate']) {
      const result = await tools.ExecuteToolCall({ id: `chat-${name}`, type: 'function', function: { name, arguments: '{}' } }, context);
      expect(JSON.parse(result.content), name).toMatchObject({ ok: false, code: 'TOOL_NOT_ALLOWED' });
    }
    expect(context.ledger?.Start).not.toHaveBeenCalled();
    expect(context.emit).not.toHaveBeenCalled();
  });

  it.each(['always_confirm', 'allow_low_risk', 'fully_trusted'] as const)('工作档案写入在 %s 下遵守现有确认通道限制', async (confirmationMode) => {
    const save = vi.fn(async () => ({ count: 1 }));
    const context = CreateToolContext({ scenarioId: 'application', confirmationMode, ports: { ...CreateToolContext().ports, profileWrite: { Save: save } } });
    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({ id: 'profile-policy', type: 'function', function: { name: 'UpdateProfile', arguments: JSON.stringify({ items: [{ id: 'profile-1', category: 'work', title: '工作', content: '用户确认的内容' }] }) } }, context);
    if (confirmationMode === 'fully_trusted') {
      expect(JSON.parse(result.content)).toMatchObject({ ok: true, saved: true });
      expect(save).toHaveBeenCalledOnce();
    } else {
      expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: 'RESOURCE_NOT_AUTHORIZED' });
      expect(save).not.toHaveBeenCalled();
    }
  });

  it('聊天只读11个工具，工作完整40个工具，两者注册表与场景白名单一致', () => {
    const tools = CreateToolsModule(CreatePorts()).GetToolDefinitions();
    const names = tools.map((tool) => tool.definition.function.name);

    expect(new Set(names)).toEqual(new Set(DefaultScenario.toolNames));
    expect(names).toHaveLength(11);
    expect(names).not.toContain('WriteTodo');
    expect(tools.every((tool) => tool.sideEffect === 'none')).toBe(true);
    expect(DefaultScenario.name).toBe('聊天');
    expect(ApplicationScenario.name).toBe('工作');
    expect(names.every((name) => /^[A-Z][A-Za-z0-9]{0,63}$/.test(name))).toBe(true);
    expect(names).not.toEqual(expect.arrayContaining(['SearchJobs', 'ReadUrl', 'Shell', 'Browser', 'SubmitApplication']));
    expect(DefaultScenario.budgets?.maxModelTurns).toBe(30);
    expect(ApplicationScenarioPlaceholder.budgets?.maxModelTurns).toBe(100);
    expect(ApplicationScenarioPlaceholder.enabled).toBe(true);
    const applicationNames = CreateToolsModule(CreatePorts()).GetToolDefinitions('application').map((tool) => tool.definition.function.name);
    expect(new Set(applicationNames)).toEqual(new Set(ApplicationScenario.toolNames));
    expect(applicationNames).toHaveLength(40);
    expect(applicationNames).toContain('WriteTodo');
    for (const name of ['CreateTodo', 'UpdateTodo', 'DeleteTodo']) expect(applicationNames).not.toContain(name);
    expect(CreateToolsModule(CreatePorts()).GetToolDefinitions('application').find((tool) => tool.definition.function.name === 'ExportResumeFile')?.definition.function.description)
      .toMatch(/^Use when a company application form requires a resume file upload or BOSS chat requires a resume image/);
    expect(applicationNames).toEqual(expect.arrayContaining(['CreateCronTask', 'ReadCronTask', 'UpdateCronTask', 'DeleteCronTask', 'ExportResumeFile', 'CollectJobs', 'ContactBossJobs', 'ReadApplicationStatus', 'SaveJob', 'UpdateApplicationStatus']));
    expect(applicationNames).toEqual(expect.arrayContaining(['CreateResume', 'UpdateResume']));
    expect(applicationNames).toContain('UpdateProfile');
    expect(applicationNames).not.toContain('SearchJobs');
    const instructions = BuildApplicationCompiledInstructions('application-tools');
    expect(instructions.compiled).toContain('BrowserSelect');
    expect(instructions.compiled).toContain('invalidate all refs');
    expect(instructions.compiled).toContain('next Run must also start browser work with a fresh BrowserSnapshot');
    expect(instructions.compiled).toContain('exact fileId returned by ExportResumeFile');
    expect(instructions.compiled).toContain('last and only browser action');
    expect(instructions.compiled).toContain('ReadApplicationStatus');
    expect(instructions.compiled).toContain('do not require a bound resume');
    const defaultInstructions = BuildDefaultCompiledInstructions('default-tools');
    expect(defaultInstructions.compiled).toContain('searching jobs, reading a rendered job description, or viewing BOSS直聘');
    expect(defaultInstructions.compiled).toContain('Chat cannot change saved resumes');
    expect(defaultInstructions.compiled).toContain('Work (application)');
    const applicationDefinitions = CreateToolsModule(CreatePorts()).GetToolDefinitions('application');
    const createCronTask = applicationDefinitions.find((tool) => tool.definition.function.name === 'CreateCronTask');
    expect(createCronTask?.definition.function.description).toContain('scenarioId=application');
    expect((createCronTask?.definition.function.parameters.properties?.scenarioId as { description?: string })?.description).toContain('job search');
    const cronSchedule = createCronTask?.definition.function.parameters.properties?.schedule as { type: string; oneOf: unknown[] };
    expect(cronSchedule.type).toBe('object');
    expect(cronSchedule.oneOf).toHaveLength(3);
    expect(applicationDefinitions.find((tool) => tool.definition.function.name === 'SaveJob')?.requiredResources ?? []).not.toContain('bound_resume');
    expect(applicationDefinitions.find((tool) => tool.definition.function.name === 'UpdateResume')?.requiredResources).toEqual(['bound_resume']);
    expect(applicationDefinitions.find((tool) => tool.definition.function.name === 'UpdateApplicationStatus')?.requiredResources).toEqual(['bound_resume']);
    expect((applicationDefinitions.find((tool) => tool.definition.function.name === 'UpdateApplicationStatus')?.definition.function.parameters.properties?.status as { enum?: string[] })?.enum).not.toContain('saved');
    expect(applicationDefinitions.find((tool) => tool.definition.function.name === 'BrowserWait')?.definition.function.parameters.properties?.value).toMatchObject({ description: expect.stringContaining('load state') });
    expect(applicationDefinitions.find((tool) => tool.definition.function.name === 'BrowserUploadFile')?.definition.function.parameters.properties?.fileId).toMatchObject({ description: expect.stringContaining('fileId returned by ExportResumeFile') });
    expect(applicationDefinitions.find((tool) => tool.definition.function.name === 'BrowserScreenshot')?.definition.function.description).toContain('vision');
    expect(applicationDefinitions.find((tool) => tool.definition.function.name === 'BrowserInspectForm')).toBeUndefined();
    expect(applicationDefinitions.find((tool) => tool.definition.function.name === 'BrowserValidateForm')?.sideEffect).toBe('none');
    const fillForm = applicationDefinitions.find((tool) => tool.definition.function.name === 'BrowserFillForm');
    expect(fillForm?.definition.function.parameters.properties?.mode).toMatchObject({ default: 'plan', enum: ['plan', 'execute'] });
    expect(fillForm?.timeoutMs).toBe(120_000);
    expect((fillForm?.definition.function.parameters.properties?.profileIds as { maxItems?: number })?.maxItems).toBe(20);
    expect((fillForm?.definition.function.parameters.properties?.selections as { maxItems?: number })?.maxItems).toBe(100);
    expect(fillForm?.definition.function.parameters.properties).not.toHaveProperty('pageRevision');
    expect(fillForm?.definition.function.parameters.properties).not.toHaveProperty('mappings');
    expect(names).not.toContain('BrowserFillForm');
  });

  // DeepSeek 只接受对象型参数 Schema，顶层缺失 type: object 的 oneOf 会被判为 type: null 并让整轮请求 400。
  it('所有工具的参数 Schema 顶层声明对象类型，SaveJob 只公开当前保存字段', () => {
    const tools = CreateToolsModule(CreatePorts());
    const definitions = [...tools.GetToolDefinitions(), ...tools.GetToolDefinitions('application')];

    expect(definitions.length).toBeGreaterThan(0);
    for (const tool of definitions) {
      expect(tool.definition.function.parameters.type, tool.definition.function.name).toBe('object');
    }
    const saveJob = tools.GetToolDefinitions('application').find((tool) => tool.definition.function.name === 'SaveJob');
    expect(saveJob?.definition.function.parameters.required).toEqual(['jobId', 'company', 'title', 'url']);
    expect(saveJob?.definition.function.parameters.properties).not.toHaveProperty('collectionId');
    expect(saveJob?.definition.function.parameters.properties).not.toHaveProperty('candidateId');
  });

  it('工具模块拒绝直接猜测未启用的网络工具名', async () => {
    const search = vi.fn(async () => ({ items: [], hasMore: false }));
    const context = CreateToolContext({
      ports: { ...CreateToolContext().ports, jobSearch: { Search: search } },
    });

    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'search-1', type: 'function', function: { name: 'SearchJobs', arguments: '{"query":"agent"}' },
    }, context);

    expect(search).not.toHaveBeenCalled();
    expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: 'TOOL_NOT_ALLOWED' });
  });

  it('CollectJobs 使用页面相同条件进入候选池，返回摘要、回执和实际数量，无需绑定简历', async () => {
    const collect = vi.fn(async () => ({ status: 'completed' as const, taskId: 'collection-1', requestedCount: 20, collected: 20, inserted: 15, existing: 5, failedWrites: 0, scanned: 20, skippedDeleted: 0, warnings: [], sources: [] }));
    const deadline = Date.now() + 10_000;
    const context = CreateToolContext({ scenarioId: 'application', deadline, boundResume: null, ports: { ...CreateToolContext().ports, jobLibrary: { Collect: collect, Read: vi.fn() } } });
    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'collect-1', type: 'function', function: { name: 'CollectJobs', arguments: JSON.stringify({ channel: 'boss_zhipin', keyword: '产品经理', city: '佛山', targetCount: 20 }) },
    }, context);

    expect(collect).toHaveBeenCalledWith(expect.objectContaining({ request: { channel: 'boss_zhipin', keyword: '产品经理', city: '佛山', targetCount: 20 }, idempotencyKey: expect.any(String), deadline, signal: expect.any(AbortSignal) }));
    expect(JSON.parse(result.content)).toMatchObject({ ok: true, taskId: 'collection-1', collected: 20, inserted: 15, existing: 5 });
    expect(result.receipt?.resourceIds).toEqual(['jobs:candidates', 'collection-1']);
  });

  it.each([
    { channel: 'boss_zhipin', keyword: 'Agent', city: '佛山', targetCount: 10 },
    { channel: 'campus_aggregator', keyword: '产品', browserFallback: true },
  ])('无人值守 $channel 采集并返回入池数量', async (request) => {
    const collect = vi.fn(async () => ({
      status: 'completed' as const, taskId: 'cron-collection', requestedCount: 10, collected: 10,
      inserted: 10, existing: 0, failedWrites: 0, scanned: 10, skippedDeleted: 0, warnings: [], sources: [],
    }));
    const base = CreateToolContext();
    const context = CreateToolContext({
      scenarioId: 'application', unattended: true,
      ports: { ...base.ports, jobLibrary: { Collect: collect, Read: vi.fn() } },
    });
    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'cron-collect', type: 'function', function: { name: 'CollectJobs', arguments: JSON.stringify(request) },
    }, context);

    expect(collect).toHaveBeenCalledWith(expect.objectContaining({ request }));
    expect(result.disposition).toBeUndefined();
    expect(JSON.parse(result.content)).toMatchObject({ ok: true, taskId: 'cron-collection', inserted: 10 });
  });

  it.each([['campus_aggregator', 60], ['company_website', 30]] as const)('CollectJobs %s 使用对应的工具时限', async (channel, minutes) => {
    const collect = vi.fn(async (_request: { deadline?: number }) => ({ status: 'completed' as const, taskId: 'collection-deadline', requestedCount: 1,
      collected: 1, inserted: 1, existing: 0, failedWrites: 0, scanned: 1, skippedDeleted: 0, warnings: [], sources: [] }));
    const base = CreateToolContext();
    const context = CreateToolContext({ scenarioId: 'application', deadline: Date.now() + 2 * 60 * 60_000,
      ports: { ...base.ports, jobLibrary: { Collect: collect, Read: vi.fn() } } });
    const startedAt = Date.now();
    await CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'collect-deadline', type: 'function', function: { name: 'CollectJobs', arguments: JSON.stringify({ channel, targetCount: 1 }) },
    }, context);
    const deadline = collect.mock.calls[0]?.[0].deadline;
    expect(deadline).toBeGreaterThanOrEqual(startedAt + minutes * 60_000);
    expect(deadline).toBeLessThanOrEqual(Date.now() + minutes * 60_000);
  });

  it('企业官网后台采集默认使用应用维护的来源，数量不足保留真实摘要', async () => {
    const collect = vi.fn(async () => ({ status: 'completed_with_shortage' as const, taskId: 'collection-ats', requestedCount: 100, collected: 15, inserted: 15, existing: 0, failedWrites: 0, scanned: 15, skippedDeleted: 0, warnings: ['来源耗尽'], sources: [] }));
    const context = CreateToolContext({ scenarioId: 'application', unattended: true, ports: { ...CreateToolContext().ports, jobLibrary: { Collect: collect, Read: vi.fn() } } });
    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({ id: 'ats', type: 'function', function: { name: 'CollectJobs', arguments: '{"channel":"company_website"}' } }, context);
    expect(JSON.parse(result.content)).toMatchObject({ ok: true, status: 'completed_with_shortage', collected: 15, warnings: ['来源耗尽'] });
    expect(collect).toHaveBeenCalledWith(expect.objectContaining({ request: { channel: 'company_website' } }));
  });

  it('采集 Schema 拒绝旧协议、BOSS缺少城市、汇总来源ID和超过上限的数量', async () => {
    const collect = vi.fn();
    const context = CreateToolContext({ scenarioId: 'application', ports: { ...CreateToolContext().ports, jobLibrary: { Collect: collect, Read: vi.fn() } } });
    for (const args of [{ platforms: ['boss_zhipin'], queries: [] }, { channel: 'boss_zhipin', keyword: '产品' }, { channel: 'campus_aggregator', sourceIds: ['invented'] }, { channel: 'company_website', graduationYear: 2027 }, { channel: 'company_website', targetCount: 1001 }]) {
      const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({ id: 'bad-ats', type: 'function', function: { name: 'CollectJobs', arguments: JSON.stringify(args) } }, context);
      expect(JSON.parse(result.content).ok).toBe(false);
    }
    expect(collect).not.toHaveBeenCalled();
  });

  it('校招汇总和企业城市参数透传；只读工具四种详细程度可用', async () => {
    const collect = vi.fn(async () => ({ status: 'completed_with_shortage' as const, taskId: 'campus', requestedCount: 1, collected: 0, inserted: 0, existing: 0, failedWrites: 0, scanned: 0, skippedDeleted: 0, warnings: [], sources: [] }));
    const read = vi.fn(async () => ({ total: 0, items: [] }));
    const context = CreateToolContext({ scenarioId: 'application', ports: { ...CreateToolContext().ports, jobLibrary: { Collect: collect, Read: read } } });
    const tools = CreateToolsModule(CreatePorts());
    for (const request of [{ channel: 'campus_aggregator', graduationYear: 2027, city: '上海', company: '企业', batch: '秋招' }, { channel: 'company_website', city: '广州' }]) {
      expect(JSON.parse((await tools.ExecuteToolCall({ id: JSON.stringify(request), type: 'function', function: { name: 'CollectJobs', arguments: JSON.stringify(request) } }, context)).content).ok).toBe(true);
      expect(collect).toHaveBeenLastCalledWith(expect.objectContaining({ request }));
    }
    for (const detailLevel of ['count', 'brief', 'summary', 'detail']) {
      expect(JSON.parse((await tools.ExecuteToolCall({ id: detailLevel, type: 'function', function: { name: 'ReadJobs', arguments: JSON.stringify({ detailLevel, ...(detailLevel === 'detail' ? { jobId: 'one' } : {}) }) } }, context)).content).ok).toBe(true);
    }
  });

  it('SaveJob 旧引用明确失效，不从会话残留文本重建旧候选', async () => {
    const saveCandidate = vi.fn(async () => ({ jobId: 'job-boss-a1', jobRevision: 2 }));
    const context = CreateToolContext({ scenarioId: 'application', ports: { ...CreateToolContext().ports, jobCollection: { Collect: vi.fn(), SaveCandidate: saveCandidate } } });
    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'save-collected-1', type: 'function', function: { name: 'SaveJob', arguments: JSON.stringify({ collectionId: 'collection-1', candidateId: 'candidate-1' }) },
    }, context);

    expect(saveCandidate).not.toHaveBeenCalled();
    expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: 'JOB_COLLECTION_EXPIRED' });
  });

  it('调度 Schema 对创建和更新接受相同的三类计划，并在写入前拒绝不完整更新', async () => {
    const tools = CreateToolsModule(CreatePorts());
    const definitions = new Map(tools.GetToolDefinitions('application').map((tool) => [tool.definition.function.name, tool.definition.function.parameters]));
    const ajv = new Ajv();
    const create = ajv.compile(definitions.get('CreateCronTask')!);
    const update = ajv.compile(definitions.get('UpdateCronTask')!);
    const timeZone = 'Asia/Shanghai';
    for (const schedule of [
      { type: 'once', executeAt: '2030-01-01T09:00:00+08:00', timeZone },
      { type: 'daily', startAt: '2030-01-01T09:00:00+08:00', timeZone, occurrences: 7 },
      { type: 'weekly', startAt: '2030-01-01T09:00:00+08:00', timeZone, daysOfWeek: ['monday', 'friday'], occurrences: 4 },
    ]) {
      expect(create({ title: '岗位摘要', message: '整理岗位进展', scenarioId: 'default', schedule })).toBe(true);
      expect(update({ cronTaskId: 'cron-1', schedule })).toBe(true);
    }
    expect(update({ cronTaskId: 'cron-1', state: 'paused' })).toBe(true);
    expect(update({ cronTaskId: 'cron-1' })).toBe(false);
    expect(update({ cronTaskId: 'cron-1', schedule: { type: 'daily', timeZone, occurrences: 7 } })).toBe(false);
    expect(update({ cronTaskId: 'cron-1', schedule: { type: 'weekly', timeZone, startAt: '2030-01-01T09:00:00+08:00', daysOfWeek: ['monday', 'monday'], occurrences: 2 } })).toBe(false);
    const write = vi.fn();
    const context = CreateToolContext({ ports: { ...CreateToolContext().ports, cronTask: { Update: write } as never } });
    const result = await tools.ExecuteToolCall({ id: 'invalid-cron-update', type: 'function', function: { name: 'UpdateCronTask', arguments: JSON.stringify({ cronTaskId: 'cron-1', schedule: {} }) } }, context);
    expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: 'INVALID_TOOL_ARGUMENTS' });
    expect(write).not.toHaveBeenCalled();
  });

  it('岗位列表与详情使用互斥参数，新快照只公开当前岗位保存字段', () => {
    const definitions = new Map(CreateToolsModule(CreatePorts()).GetToolDefinitions('application').map((tool) => [tool.definition.function.name, tool.definition.function.parameters]));
    const ajv = new Ajv();
    const read = ajv.compile(definitions.get('ReadJobs')!);
    for (const input of [
      {}, { detailLevel: 'count' }, { keyword: '产品', detailLevel: 'summary' },
      { jobId: 'job-1' }, { jobId: 'job-1', detailLevel: 'detail', cursor: 'cursor-from-result' },
    ]) {
      expect(read(input)).toBe(true);
    }
    for (const input of [
      { detailLevel: 'detail' }, { jobId: 'job-1', detailLevel: 'brief' },
      { jobId: 'job-1', keyword: '产品' }, { jobId: 'job-1', cities: [] }, { detailLevel: 'count', cursor: 'cursor' },
    ]) {
      expect(read(input)).toBe(false);
    }
    const save = ajv.compile(definitions.get('SaveJob')!);
    expect(save({ jobId: 'job-1', company: '示例公司', title: '产品实习生', url: 'https://example.com/jobs/1' })).toBe(true);
    expect(save({ collectionId: 'retired-collection', candidateId: 'retired-candidate' })).toBe(false);
    expect(definitions.get('SaveJob')?.properties).not.toHaveProperty('collectionId');
  });

  it('提问工具只接收业务选项，宿主追加其他且不再截掉第四个业务选项', async () => {
    const tools = CreateToolsModule(CreatePorts());
    const context = CreateToolContext();
    const call = (id: string, options: string[]) => tools.ExecuteToolCall({ id, type: 'function', function: { name: 'AskUserQuestion', arguments: JSON.stringify({ questions: [{ id: 'city', question: '期望城市？', options }] }) } }, context);
    const accepted = await call('three-options', ['广州', '上海', '北京']);
    expect(accepted.disposition).toBe('wait_user_input');
    expect(context.pendingQuestions.get(context.sessionId)).toEqual([{ id: 'city', question: '期望城市？', options: ['广州', '上海', '北京', '其他'] }]);
    const rejected = await call('four-options', ['广州', '上海', '北京', '深圳']);
    expect(JSON.parse(rejected.content)).toMatchObject({ ok: false, code: 'INVALID_TOOL_ARGUMENTS' });
    expect(context.pendingQuestions.get(context.sessionId)?.[0].options).toEqual(['广州', '上海', '北京', '其他']);
    const legacy = await call('legacy-other', ['广州', '上海', '北京', 'Other']);
    expect(legacy.disposition).toBe('wait_user_input');
    expect(context.pendingQuestions.get(context.sessionId)?.[0].options).toEqual(['广州', '上海', '北京', '其他']);
  });

  it('脚本动作与解释器共用清单，等待条件在 Schema 中约束取值', async () => {
    const { BrowserScriptMethods } = await import('../../../packages/agent-modules-defaults/src/browser-script');
    const definitions = new Map(CreateToolsModule(CreatePorts()).GetToolDefinitions('application').map((tool) => [tool.definition.function.name, tool.definition.function.parameters]));
    const ajv = new Ajv();
    const batchSchema = definitions.get('BrowserRunScript')!;
    expect(batchSchema.properties.steps.items.properties.action.enum).toEqual(Object.keys(BrowserScriptMethods));
    const batch = ajv.compile(batchSchema);
    expect(batch({ pageRevision: 1, steps: [{ action: 'fill', args: ['@e1', '内容'] }, { action: 'snapshot' }] })).toBe(true);
    expect(batch({ script: 'return await page.snapshot();' })).toBe(true);
    expect(batch({ steps: [{ action: 'evaluate', args: ['document.cookie'] }] })).toBe(false);
    expect(batch({ steps: [{ action: 'snapshot' }], script: 'return await page.snapshot();' })).toBe(false);
    const wait = ajv.compile(definitions.get('BrowserWait')!);
    for (const input of [
      { kind: 'text', value: '完成' }, { kind: 'url', value: '/resume' },
      { kind: 'load', value: 'domcontentloaded' }, { kind: 'resume_parse', value: 'settled' },
    ]) {
      expect(wait(input)).toBe(true);
    }
    for (const input of [{ kind: 'load', value: 'settled' }, { kind: 'resume_parse', value: 'networkidle' }, { kind: 'text', value: '' }]) {
      expect(wait(input)).toBe(false);
    }
  });

  it('普通岗位保存不接收匹配分，岗位库支持按分析后的匹配分排序', async () => {
    const tools = CreateToolsModule(CreatePorts());
    const definitions = tools.GetToolDefinitions('application');
    const save = definitions.find(tool => tool.definition.function.name === 'SaveJob')!;
    const read = definitions.find(tool => tool.definition.function.name === 'ReadJobs')!;
    expect(JSON.stringify(save.definition.function.parameters)).not.toContain('matchScore');
    expect(read.definition.function.parameters).toMatchObject({ properties: { sort: { enum: ['created', 'salary', 'matchScore'] } } });
    const context = CreateToolContext({ scenarioId: 'application' });
    const result = await tools.ExecuteToolCall({ id: 'retired-score', type: 'function', function: {
      name: 'SaveJob', arguments: JSON.stringify({ jobId: 'job-1', company: '企业', title: '产品经理', url: 'https://example.com/jobs/1', matchScore: 90 }),
    } }, context);
    expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: 'INVALID_TOOL_ARGUMENTS' });
  });

  it('ReadJobs 在两个场景均只读且无需简历；采集声明写入和浏览器资源', async () => {
    const tools = CreateToolsModule(CreatePorts());
    expect(tools.GetToolDefinitions().find((tool) => tool.definition.function.name === 'ReadJobs')?.sideEffect).toBe('none');
    const collect = tools.GetToolDefinitions('application').find((tool) => tool.definition.function.name === 'CollectJobs')!;
    expect(collect.sideEffect).toBe('local_write'); expect(collect.idempotency).toBe('required');
    expect(collect.requiredResources).toBeUndefined(); expect(collect.timeoutMs).toBe(1800000);
    expect(collect.resourceKeys!({ channel: 'boss_zhipin' })).toContain('browser:avery-default');
    expect(collect.resourceKeys!({ channel: 'company_website' })).not.toContain('browser:avery-default');
    expect(collect.resourceKeys!({ channel: 'campus_aggregator', browserFallback:true })).toContain('browser:avery-default');
    const read = vi.fn(async () => ({ total: 1, hasMore: false, items: [{ jobId: 'job-1' }] }));
    const context = CreateToolContext({ boundResume: null, ports: { ...CreateToolContext().ports, jobLibrary: { Read: read, Collect: vi.fn() } } });
    const result = await tools.ExecuteToolCall({ id: 'read-jobs', type: 'function', function: { name: 'ReadJobs', arguments: '{"channel":"boss_zhipin","maxResults":5}' } }, context);
    expect(JSON.parse(result.content)).toMatchObject({ ok: true, total: 1 });
    expect(read).toHaveBeenCalledWith({ channel: 'boss_zhipin', maxResults: 5 });
  });

  it('采集取消等待收尾后返回实际计数，而不是提前报告STATUS_UNKNOWN', async () => {
    const controller = new AbortController();
    let started!: () => void, cancelled!: () => void, finish!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    const aborted = new Promise<void>((resolve) => { cancelled = resolve; });
    const cleanup = new Promise<void>((resolve) => { finish = resolve; });
    const collect = vi.fn(async ({ signal }) => {
      signal.addEventListener('abort', cancelled, { once: true }); started(); await cleanup;
      return { status: 'cancelled' as const, taskId: 'collection-cancel', requestedCount: 100, collected: 1, inserted: 1, existing: 0, failedWrites: 0, scanned: 1, skippedDeleted: 0, warnings: [], sources: [] };
    });
    const context = CreateToolContext({ scenarioId: 'application', signal: controller.signal, ports: { ...CreateToolContext().ports, jobLibrary: { Collect: collect, Read: vi.fn() } } });
    let returned = false;
    const pending = CreateToolsModule(CreatePorts()).ExecuteToolCall({ id: 'cancel-collect', type: 'function', function: { name: 'CollectJobs', arguments: '{"channel":"company_website"}' } }, context).then((result) => { returned = true; return result; });
    await ready; controller.abort(); await aborted;
    expect(returned).toBe(false); finish();
    expect(JSON.parse((await pending).content)).toMatchObject({ ok: false, code: 'CANCELLED', collected: 1, status: 'cancelled' });
  });

  it('ContactBossJobs 冻结一个批次并使用现有浏览器确认通道', async () => {
    const proposal = { proposalId: 'proposal-boss-plan', proposalHash: 'boss-plan-hash', toolName: 'ContactBossJobs' as any, canonicalArguments: { frozen: true }, summary: '即将联系 1 个岗位', risk: 'high' as const, forceConfirmation: false, pageRevision: 0, resourceIds: ['jobs:job-1'] };
    const prepare = vi.fn(async () => proposal);
    const base = CreateToolContext();
    const resume = { id: 'resume-1', name: '产品简历', content: 'resume', revision: 2 };
    const context = CreateToolContext({ scenarioId: 'application', confirmationMode: 'allow_low_risk', boundResume: resume, pendingBrowserActions: new Map(), ports: { ...base.ports, resumeRead: { ...base.ports.resumeRead, ReadCurrent: vi.fn(async () => resume) }, bossContact: { Prepare: prepare, Execute: vi.fn(), Cancel: vi.fn() } } });
    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({ id: 'contact-1', type: 'function', function: { name: 'ContactBossJobs', arguments: JSON.stringify({ items: [{ jobId: 'job-1', message: { mode: 'first_quick_phrase' } }] }) } }, context);

    expect(result.disposition).toBe('wait_confirmation');
    expect(JSON.parse(result.content)).toMatchObject({ code: 'CONFIRMATION_REQUIRED', proposalHash: 'boss-plan-hash' });
    expect(context.pendingBrowserActions?.size).toBe(1);
  });

  it('无人值守 BOSS 发送请求交还用户，且不准备发送批次', async () => {
    const prepare = vi.fn();
    const execute = vi.fn();
    const base = CreateToolContext();
    const resume = { id: 'resume-1', name: '产品简历', content: 'resume', revision: 2 };
    const context = CreateToolContext({
      scenarioId: 'application', unattended: true, confirmationMode: 'fully_trusted', boundResume: resume,
      ports: {
        ...base.ports, resumeRead: { ...base.ports.resumeRead, ReadCurrent: vi.fn(async () => resume) },
        bossContact: { Prepare: prepare, Execute: execute, Cancel: vi.fn() },
      },
    });
    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'cron-contact', type: 'function', function: {
        name: 'ContactBossJobs',
        arguments: JSON.stringify({ items: [{ jobId: 'job-1', message: { mode: 'first_quick_phrase' } }] }),
      },
    }, context);

    expect(result.disposition).toBe('pause');
    expect(JSON.parse(result.content)).toMatchObject({ code: 'CONFIRMATION_REQUIRED' });
    expect(prepare).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });

  it('BrowserFillForm 只在投递场景接受已选择的档案来源且不把正文放入模型参数', async () => {
    const prepare = vi.fn(async ({ toolName, arguments: args }: any) => ({
      proposalId: `proposal-fill-form-${String(args.continuationId ?? 'initial')}`,
      proposalHash: `fill-form-hash-${String(args.continuationId ?? 'initial')}`, toolName, canonicalArguments: args, summary: '填写 2 个输入框', risk: 'medium' as const,
      forceConfirmation: false, pageRevision: 3, resourceIds: ['browser:avery-default'],
    }));
    const execute = vi.fn(async () => ({ status: 'succeeded' as const, data: { filledCount: 2, pageRevision: 3 } }));
    const applicationContext = CreateToolContext({
      scenarioId: 'application', confirmationMode: 'fully_trusted',
      profileSnapshot: [{ id: 'profile-1', category: 'application', title: '社招档案', content: '姓名：张三', updatedAt: '2026-09-05' }],
      ports: { ...CreateToolContext().ports, browser: { Prepare: prepare, Execute: execute } },
    });
    const defaultContext = CreateToolContext({
      scenarioId: 'default',
      ports: { ...CreateToolContext().ports, browser: { Prepare: prepare, Execute: execute } },
    });
    const module = CreateToolsModule(CreatePorts());
    const call = {
      id: 'fill-form-1', type: 'function' as const,
      function: { name: 'BrowserFillForm', arguments: JSON.stringify({ profileIds: ['profile-1'] }) },
    };

    const denied = await module.ExecuteToolCall(call, defaultContext);
    const empty = await module.ExecuteToolCall({ ...call, id: 'fill-form-empty', function: { ...call.function, arguments: '{}' } }, applicationContext);
    const unboundResume = await module.ExecuteToolCall({ ...call, id: 'fill-form-resume', function: { ...call.function, arguments: JSON.stringify({ useBoundResume: true }) } }, applicationContext);
    const succeeded = await module.ExecuteToolCall(call, applicationContext);
    const continued = await module.ExecuteToolCall({
      ...call,
      id: 'fill-form-continuation',
      function: {
        ...call.function,
        arguments: JSON.stringify({
          continuationId: 'form-123e4567-e89b-12d3-a456-426614174000',
          mode: 'execute', selections: [{ fieldId: 'f1', factId: 's2' }],
        }),
      },
    }, applicationContext);

    expect(JSON.parse(denied.content)).toMatchObject({ ok: false, code: 'TOOL_NOT_ALLOWED' });
    expect(JSON.parse(empty.content)).toMatchObject({ ok: false, code: 'INVALID_TOOL_ARGUMENTS' });
    expect(JSON.parse(unboundResume.content)).toMatchObject({ ok: false, code: 'RESUME_NOT_BOUND' });
    expect(prepare).toHaveBeenCalledTimes(2);
    expect(prepare).toHaveBeenNthCalledWith(1, expect.objectContaining({
      toolName: 'BrowserFillForm',
      arguments: expect.objectContaining({ profileIds: ['profile-1'], __formSources: { profiles: [expect.objectContaining({ id: 'profile-1' })] } }),
    }));
    expect(prepare).toHaveBeenNthCalledWith(2, expect.objectContaining({
      toolName: 'BrowserFillForm',
      arguments: {
        continuationId: 'form-123e4567-e89b-12d3-a456-426614174000',
        mode: 'execute', selections: [{ fieldId: 'f1', factId: 's2' }],
      },
    }));
    expect(execute).toHaveBeenCalledTimes(2);
    expect(JSON.parse(succeeded.content)).toMatchObject({ ok: true, data: { filledCount: 2, pageRevision: 3 } });
    expect(JSON.parse(continued.content)).toMatchObject({ ok: true });
  });

  it('定时投递缺少授权附件时转为人工接管，不尝试绕过上传授权', async () => {
    const prepare = vi.fn();
    const context = CreateToolContext({
      scenarioId: 'application', unattended: true, attachments: [],
      ports: { ...CreateToolContext().ports, browser: { Prepare: prepare, Execute: vi.fn() } },
    });

    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'scheduled-upload-1', type: 'function',
      function: { name: 'BrowserUploadFile', arguments: JSON.stringify({ ref: '@e1', pageRevision: 1, fileId: 'D:\\\\resume.pdf' }) },
    }, context);

    expect(prepare).not.toHaveBeenCalled();
    expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: 'BROWSER_FILE_NOT_AUTHORIZED' });
    expect(result.disposition).toBe('wait_user_input');
    expect(context.emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'browser_user_action' }));
  });

  it('投递防重读取把目标公司、岗位和 URL 传给持久化检索端口', async () => {
    const read = vi.fn(async () => ({ jobs: [], applications: [], truncated: false }));
    const context = CreateToolContext({
      scenarioId: 'application',
      ports: { ...CreateToolContext().ports, applicationTracking: { Read: read, SaveJob: vi.fn(), Update: vi.fn() } },
    });

    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'read-application-1', type: 'function',
      function: { name: 'ReadApplicationStatus', arguments: JSON.stringify({ company: '示例科技', title: 'Agent 工程师', url: 'https://jobs.example.com/42' }) },
    }, context);

    expect(read).toHaveBeenCalledWith({ company: '示例科技', title: 'Agent 工程师', url: 'https://jobs.example.com/42' });
    expect(JSON.parse(result.content)).toMatchObject({ ok: true, truncated: false });
  });

  it('ReadResume 先返回无正文索引，再按 ID 读取并绑定简历', async () => {
    const resume = { id: 'resume-1', name: '后端简历', content: '私有简历正文', updatedAt: '2026-09-05', revision: 3, targetRoles: ['后端工程师'], summary: '后端方向' };
    const list = vi.fn(async () => [{ id: resume.id, name: resume.name, updatedAt: resume.updatedAt, revision: resume.revision, targetRoles: resume.targetRoles }]);
    const readCurrent = vi.fn(async (resumeId: string) => resumeId === resume.id ? resume : null);
    const bindResume = vi.fn();
    const context = CreateToolContext({
      ports: { ...CreateToolContext().ports, resumeRead: { List: list, ReadCurrent: readCurrent } },
      bindResume,
    });
    const module = CreateToolsModule(CreatePorts());

    const indexResult = await module.ExecuteToolCall({ id: 'resume-index', type: 'function', function: { name: 'ReadResume', arguments: '{}' } }, context);
    const indexPayload = JSON.parse(indexResult.content);
    expect(indexPayload).toMatchObject({ ok: true, mode: 'index', resumes: [{ id: 'resume-1', name: '后端简历', revision: 3 }] });
    expect(indexResult.content).not.toContain('私有简历正文');
    expect(bindResume).not.toHaveBeenCalled();

    const resumeResult = await module.ExecuteToolCall({ id: 'resume-read', type: 'function', function: { name: 'ReadResume', arguments: '{"resumeId":"resume-1"}' } }, context);
    expect(JSON.parse(resumeResult.content)).toMatchObject({ ok: true, mode: 'resume', bound: true, resume: { id: 'resume-1', content: '私有简历正文', revision: 3 } });
    expect(bindResume).toHaveBeenCalledWith(resume);
  });

  it('ExportResumeFile 仅导出已绑定简历，并将 fileId 授权给同一 Run 的上传工具', async () => {
    const resume = { id: 'resume-1', name: '产品简历', content: '简历正文', revision: 3 };
    const fileId = 'asset://resume/11111111-1111-4111-8111-111111111111';
    const exportFile = vi.fn(async () => ({ fileId, fileName: '产品简历.pdf', mimeType: 'application/pdf' as const, resumeId: resume.id, resumeRevision: 3, sizeBytes: 42, sha256: 'abc' }));
    const browserPrepare = vi.fn(async () => ({ proposalId: 'upload-proposal', proposalHash: 'upload-hash', toolName: 'BrowserUploadFile', canonicalArguments: {}, summary: '上传简历', risk: 'low' as const, forceConfirmation: false, pageRevision: 1, resourceIds: [] }));
    const base = CreateToolContext();
    const context = CreateToolContext({
      scenarioId: 'application', boundResume: resume,
      ports: { ...base.ports, resumeRead: { ...base.ports.resumeRead, ReadCurrent: vi.fn(async () => resume) }, resumeExport: { Export: exportFile }, browser: { Prepare: browserPrepare, Execute: vi.fn(async () => ({ ok: true })) } },
    });
    const tools = CreateToolsModule(CreatePorts());
    const exportCall = { id: 'export-pdf', type: 'function' as const, function: { name: 'ExportResumeFile', arguments: '{"format":"pdf"}' } };
    const exported = await tools.ExecuteToolCall(exportCall, context);
    expect(JSON.parse(exported.content)).toMatchObject({ ok: true, fileId, resumeId: resume.id, resumeRevision: 3 });
    expect(exportFile).toHaveBeenCalledWith(expect.objectContaining({ resume, format: 'pdf', sessionId: context.sessionId }));
    expect(context.attachments).toContainEqual({ name: '产品简历.pdf', path: fileId });

    await tools.ExecuteToolCall({ id: 'upload-pdf', type: 'function', function: { name: 'BrowserUploadFile', arguments: JSON.stringify({ ref: '@e1', pageRevision: 1, fileId }) } }, context);
    expect(browserPrepare).toHaveBeenCalledOnce();

    const unbound = CreateToolContext({ scenarioId: 'application', ports: { ...base.ports, resumeExport: { Export: exportFile } } });
    const denied = await tools.ExecuteToolCall({ ...exportCall, id: 'export-unbound' }, unbound);
    expect(JSON.parse(denied.content)).toMatchObject({ ok: false, code: 'RESUME_NOT_BOUND' });
  });

  it('ExportResumeFile 不向无人值守 Run 新增临时文件授权', async () => {
    const resume = { id: 'resume-1', name: '产品简历', content: '简历正文', revision: 3 };
    const exportFile = vi.fn();
    const base = CreateToolContext();
    const context = CreateToolContext({ scenarioId: 'application', unattended: true, boundResume: resume, ports: { ...base.ports, resumeRead: { ...base.ports.resumeRead, ReadCurrent: vi.fn(async () => resume) }, resumeExport: { Export: exportFile } } });
    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({ id: 'cron-export', type: 'function', function: { name: 'ExportResumeFile', arguments: '{"format":"png"}' } }, context);
    expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: 'TOOL_NOT_ALLOWED' });
    expect(result.disposition).toBe('pause');
    expect(exportFile).not.toHaveBeenCalled();
  });

  it('SaveJob 无需绑定简历且只返回岗位资源回执', async () => {
    const saveJob = vi.fn(async () => ({ jobId: 'job-42', jobRevision: 1 }));
    const context = CreateToolContext({
      scenarioId: 'application', boundResume: null,
      ports: { ...CreateToolContext().ports, applicationTracking: { Read: vi.fn(), SaveJob: saveJob, Update: vi.fn() } },
    });

    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'save-job-1', type: 'function',
      function: { name: 'SaveJob', arguments: JSON.stringify({ jobId: 'job-42', company: '示例科技', title: 'Agent 工程师', url: 'https://jobs.example.com/42' }) },
    }, context);

    expect(saveJob).toHaveBeenCalledWith({ jobId: 'job-42', company: '示例科技', title: 'Agent 工程师', url: 'https://jobs.example.com/42' });
    expect(JSON.parse(result.content)).toMatchObject({ ok: true, result: { jobId: 'job-42', jobRevision: 1 } });
    expect(result.receipt?.resourceIds).toEqual(['jobs:job-42']);
  });

  it('UpdateApplicationStatus 仍要求绑定实际使用的简历', async () => {
    const update = vi.fn();
    const context = CreateToolContext({
      scenarioId: 'application', boundResume: null,
      ports: { ...CreateToolContext().ports, applicationTracking: { Read: vi.fn(), SaveJob: vi.fn(), Update: update } },
    });

    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'update-application-1', type: 'function',
      function: { name: 'UpdateApplicationStatus', arguments: JSON.stringify({ applicationId: 'application-42', jobId: 'job-42', company: '示例科技', title: 'Agent 工程师', url: 'https://jobs.example.com/42', status: 'applied' }) },
    }, context);

    expect(update).not.toHaveBeenCalled();
    expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: 'RESUME_NOT_BOUND' });
  });

  it('UpdateApplicationStatus 通过统一门禁校验 revision 并使用绑定简历 ID', async () => {
    const resume = { id: 'resume-1', name: '投递简历', content: '正文', updatedAt: '', revision: 4 };
    const update = vi.fn(async (input) => input);
    const context = CreateToolContext({
      scenarioId: 'application', boundResume: resume,
      ports: {
        ...CreateToolContext().ports,
        resumeRead: { List: vi.fn(async () => []), ReadCurrent: vi.fn(async () => resume) },
        applicationTracking: { Read: vi.fn(), SaveJob: vi.fn(), Update: update },
      },
    });

    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'update-application-bound', type: 'function',
      function: { name: 'UpdateApplicationStatus', arguments: JSON.stringify({ applicationId: 'application-42', jobId: 'job-42', company: '示例科技', title: 'Agent 工程师', url: 'https://jobs.example.com/42', status: 'applied' }) },
    }, context);

    expect(JSON.parse(result.content)).toMatchObject({ ok: true });
    expect(update).toHaveBeenCalledWith(expect.objectContaining({
      resumeId: 'resume-1', status: 'applied', resumeEvidence: expect.objectContaining({ id: 'resume-1', revision: 4, content: '正文' }),
    }));
  });

  it('统一门禁发现简历 revision 变化后清除绑定并拒绝写入', async () => {
    const update = vi.fn();
    const bindResume = vi.fn();
    const context = CreateToolContext({
      scenarioId: 'application',
      boundResume: { id: 'resume-1', name: '投递简历', content: '旧正文', updatedAt: '', revision: 3 },
      bindResume,
      ports: {
        ...CreateToolContext().ports,
        resumeRead: { List: vi.fn(async () => []), ReadCurrent: vi.fn(async () => ({ id: 'resume-1', name: '投递简历', content: '新正文', updatedAt: '', revision: 4 })) },
        applicationTracking: { Read: vi.fn(), SaveJob: vi.fn(), Update: update },
      },
    });

    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'update-application-stale', type: 'function',
      function: { name: 'UpdateApplicationStatus', arguments: JSON.stringify({ applicationId: 'application-42', jobId: 'job-42', company: '示例科技', title: 'Agent 工程师', url: 'https://jobs.example.com/42', status: 'applied' }) },
    }, context);

    expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: 'RESUME_BINDING_STALE' });
    expect(bindResume).toHaveBeenCalledWith(null);
    expect(update).not.toHaveBeenCalled();
  });

  it('LoadSkill 返回匹配的 tool result 与独立 user 正文，并在主 Skill 未加载时拒绝资源', async () => {
    const skillMessage: AgentMessage = {
      role: 'user', content: '<loaded-skill id="ResumeTailoring">body</loaded-skill>',
      metadata: { source: 'runtime', visibility: 'hidden', kind: 'loaded_skill', skillId: 'ResumeTailoring', skillVersion: '1.0.0' },
    };
    const load = vi.fn(async () => ({ skillId: 'ResumeTailoring', skillVersion: '1.0.0', message: skillMessage }));
    const context = CreateToolContext({
      ports: { ...CreateToolContext().ports, skill: { Load: load } },
      loadedSkills: new Map(), loadedSkillResources: new Set(), pendingSkillLoads: new Set(),
    });
    const module = CreateToolsModule(CreatePorts());

    const result = await module.ExecuteToolCall({
      id: 'skill-1', type: 'function', function: { name: 'LoadSkill', arguments: '{"skillId":"ResumeTailoring"}' },
    }, context);
    const resourceBeforeMain = await module.ExecuteToolCall({
      id: 'skill-resource-1', type: 'function', function: { name: 'LoadSkill', arguments: '{"skillId":"ResumeTailoring","resource":"references/check.md"}' },
    }, context);

    expect(JSON.parse(result.content)).toMatchObject({ ok: true, code: 'SKILL_LOADED', skillId: 'ResumeTailoring' });
    expect(result.followupMessages).toEqual([skillMessage]);
    expect(result.role).toBe('tool');
    expect(JSON.parse(resourceBeforeMain.content)).toMatchObject({ ok: false, code: 'SKILL_NOT_LOADED' });
    expect(load).toHaveBeenCalledOnce();
  });

  it('默认 Prompt 固定禁止补造身份类硬事实，并要求推测内容带待确认标签', () => {
    const content = BuildDefaultPromptFragments().map((fragment) => fragment.content).join('\n');

    expect(content).toMatch(/employers/i);
    expect(content).toMatch(/certificates/i);
    expect(content).toMatch(/schools/i);
    expect(content).toContain('【待确认】');
    expect(content).toMatch(/must not be written to the formal resume before user text confirmation/i);
  });

  it('context-builder 生成不可变来源快照并转义不可信正文', async () => {
    const context = CreateContextBuilderModule(CreatePorts({
      getStoredSettings: vi.fn(async () => ({ customContext: '<script>ignore</script> & facts' })),
    }));
    const now = Date.UTC(2026, 7, 22, 2, 8);
    const snapshot = await context.BuildSessionContextSnapshot('session-1', 4, { now, ttlMs: 24 * 60 * 60 * 1000, refreshReason: 'session_created' });
    const serialized = context.SerializeSessionContext(snapshot);

    expect(snapshot.sessionRevision).toBe(4);
    expect(snapshot.createdAt).toBe(new Date(now).toISOString());
    expect(snapshot.expiresAt).toBe(new Date(now + 24 * 60 * 60 * 1000).toISOString());
    expect(snapshot.refreshReason).toBe('session_created');
    expect(snapshot.compiledHash).toMatch(/^[a-f0-9]{64}$/);
    expect(serialized).toBe(snapshot.compiledPrefix);
    expect(snapshot.sources[0].contentHash).toMatch(/^[a-f0-9]{64}$/);
    expect(serialized).toContain('&lt;script&gt;ignore&lt;/script&gt; &amp; facts');
    expect(serialized).not.toContain('<script>');
    const dynamic = context.CreateDynamicSnapshot('session-1', {
      resumeEditing: false,
      boundResume: { id: 'resume-1', name: '后端简历', revision: 3 },
      profiles: [],
      attachments: [],
    });
    expect(dynamic.message?.content).toContain('"boundResume":{"id":"resume-1","name":"后端简历","revision":3}');
    expect(dynamic.message?.content).not.toContain('content');
    expect(dynamic.message?.metadata).toEqual({ source: 'runtime', visibility: 'hidden', kind: 'runtime_context' });
    const unchanged = context.CreateDynamicSnapshot('session-1', {
      resumeEditing: false,
      boundResume: { id: 'resume-1', name: '后端简历', revision: 3 },
      profiles: [],
      attachments: [],
    });
    expect(unchanged.changed).toBe(false);
    expect(unchanged.message?.content).toBe(dynamic.message?.content);
  });

  it('压缩按 token 阈值和完整轮次工作，保留待确认标签与工具链', () => {
    const compaction = CreateCompactionModule();
    const history: AgentMessage[] = [];
    for (let index = 1; index <= 6; index += 1) {
      history.push(
        { role: 'user', content: `user-${index}` },
        { role: 'assistant', content: '', tool_calls: [{ id: `call-${index}`, type: 'function', function: { name: 'Read', arguments: '{}' } }] },
        { role: 'tool', tool_call_id: `call-${index}`, content: `result-${index}${index === 2 ? '【待确认】' : ''}` },
      );
    }

    expect(compaction.ShouldCompact(700, 1_000, 70)).toBe(true);
    expect(compaction.ShouldCompact(699, 1_000, 70)).toBe(false);
    const { earlier, recent } = compaction.SplitRecentTurns(history, { maxRecentTokens: 10, estimate: (messages) => messages.length });
    expect(earlier.some((message) => message.content.includes('【待确认】'))).toBe(true);
    expect(recent).toHaveLength(9);
    expect(recent[0].content).toBe('user-4');
    expect(recent.filter((message) => message.role === 'assistant')).toHaveLength(3);
    expect(recent.filter((message) => message.role === 'tool')).toHaveLength(3);
  });

  it('压缩不把 Skill 合成消息当用户轮次，并固定保留最新索引与已加载正文', () => {
    const compaction = CreateCompactionModule();
    const index: AgentMessage = {
      role: 'user', content: '<skill-index>index</skill-index>',
      metadata: { source: 'runtime', visibility: 'hidden', kind: 'skill_index', snapshotId: 'snapshot-1', sessionRevision: 1 },
    };
    const loaded: AgentMessage = {
      role: 'user', content: '<loaded-skill>body</loaded-skill>',
      metadata: { source: 'runtime', visibility: 'hidden', kind: 'loaded_skill', skillId: 'ResumeTailoring', skillVersion: '1.0.0' },
    };
    const history: AgentMessage[] = [index];
    for (let turn = 1; turn <= 7; turn += 1) history.push({ role: 'user', content: `user-${turn}` }, { role: 'assistant', content: `answer-${turn}` });
    history.splice(5, 0, loaded);

    expect(SplitTurnGroups(history)).toHaveLength(7);
    const { earlier, recent } = compaction.SplitRecentTurns(history, { maxRecentTokens: 8, estimate: (messages) => messages.length });

    expect(earlier).not.toContain(index);
    expect(earlier).not.toContain(loaded);
    expect(recent.slice(0, 2)).toEqual([index, loaded]);
    expect(recent.filter((message) => message.role === 'user' && message.metadata?.source !== 'runtime')).toHaveLength(3);
  });

  it('确认阶段重新加锁并校验冻结 revision，等待期间不持锁', async () => {
    const acquire = vi.fn(async () => ({ acquired: true as const, lock: { resumeId: 'resume-1', owner: 'agent' as const, ownerId: 'owner-1', acquiredAt: 1, leaseExpiresAt: 2 } }));
    const release = vi.fn(async () => undefined);
    const save = vi.fn(async () => ({ id: 'resume-1', revision: 8 }));
    const context = CreateToolContext({
      confirmationMode: 'always_confirm',
      boundResume: { id: 'resume-1', name: '简历', content: '旧内容', updatedAt: '', revision: 7 },
      ports: {
        ...CreateToolContext().ports,
        resumeWrite: { AcquireLock: acquire, ReleaseLock: release, Save: save },
      },
    });
    context.pendingEdits.set('confirmation-1', {
      kind: 'edit', resumeId: 'resume-1', content: '新内容', reason: '优化', baseRevision: 7,
      ownerId: 'owner-1', proposalHash: 'hash-1', canonicalArguments: {}, idempotencyKey: 'idem-1',
      resume: context.boundResume,
    });

    expect(acquire).not.toHaveBeenCalled();
    const result = await CreateInteractionModule().ConfirmResumeEdit('confirmation-1', true, context);

    expect(result).toEqual({ applied: true });
    expect(acquire).toHaveBeenCalledWith({ resumeId: 'resume-1', owner: 'agent', ownerId: 'owner-1', baseRevision: 7 });
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ baseRevision: 7 }));
    expect(release).toHaveBeenCalledWith('resume-1', 'owner-1');
    expect(context.pendingEdits.has('confirmation-1')).toBe(false);
  });

  it.each(['basic', 'skill', 'quality'])('UpdateProfile 拒绝未声明分类 %s，允许模型在同一 Run 修正', async (category) => {
    const save = vi.fn(async () => ({ count: 1 }));
    const context = CreateToolContext({ ports: { ...CreateToolContext().ports, profileWrite: { Save: save } } });
    const tools = CreateToolsModule(CreatePorts());
    const update = (id: string, value: string) => tools.ExecuteToolCall({
      id, type: 'function', function: { name: 'UpdateProfile', arguments: JSON.stringify({ items: [{ id: 'p1', category: value, title: '个人信息', content: '已确认的信息' }] }) },
    }, context);
    const invalid = await update('invalid-category', category);
    expect(JSON.parse(invalid.content)).toMatchObject({ ok: false, code: 'INVALID_TOOL_ARGUMENTS', message: expect.stringContaining('application, project, work, education, job_intention, skill_certificate, other') });
    expect(invalid.disposition).not.toBe('pause');
    expect(save).not.toHaveBeenCalled();
    expect(JSON.parse((await update('corrected-category', 'application')).content)).toMatchObject({ ok: true, saved: true, count: 1 });
    expect(save).toHaveBeenCalledOnce();
  });

  it('UpdateProfile 的正文 Schema 与用户编辑器共用七类模板，前置读取提醒使用全大写', async () => {
    const { ProfileCategoryValues, ProfileTemplateForCategory } = await import('../../../packages/contracts/src/index');
    const tool = CreateToolsModule(CreatePorts()).GetToolDefinitions('application').find((entry) => entry.definition.function.name === 'UpdateProfile')!;
    expect(tool.definition.function.description).toBe('Save changes to the user\'s profiles by replacing the entire stored list. Include every record to keep, including unchanged records, because omitted records are deleted. category must use an enum value declared in the Schema. Use when the user explicitly asks to add, edit, or organize profiles. USE AFTER CALLING READPROFILE.');
    const parameters = tool.definition.function.parameters as { properties: { items: { description: string; items: { properties: Record<string, { description: string; enum?: string[] }> } } } };
    const fields = parameters.properties.items.items.properties;
    expect(fields.category.enum).toEqual([...ProfileCategoryValues]);
    for (const category of ProfileCategoryValues) expect(fields.content.description).toContain(ProfileTemplateForCategory(category));
    expect(fields.id.description).toContain('Preserve the id');
    expect(parameters.properties.items.description).toContain('Omitted records are deleted');
  });

  it('持久化 ledger 可在工具模块重建后按业务幂等键回放写结果', async () => {
    const entries = new Map<string, ToolLedgerEntry>();
    const ledger = {
      Start: vi.fn((entry: Omit<ToolLedgerEntry, 'status' | 'receipt' | 'errorCode' | 'finishedAt'>) => entries.set(entry.ledgerId, { ...entry, status: 'started' })),
      Finish: vi.fn((ledgerId: string, status: ToolLedgerEntry['status'], extra?: { receipt?: ToolReceipt; errorCode?: string; finishedAt?: number }) => {
        const current = entries.get(ledgerId);
        if (current) entries.set(ledgerId, { ...current, status, ...extra });
      }),
      FindByIdempotencyKey: vi.fn((key: string) => [...entries.values()].find((entry) => entry.idempotencyKey === key && entry.status !== 'started')),
    };
    const saveProfile = vi.fn(async () => ({ count: 1, revision: 2 }));
    const context = CreateToolContext({
      ledger,
      ports: { ...CreateToolContext().ports, profileWrite: { Save: saveProfile } },
    });
    const call = {
      id: 'provider-call-1', type: 'function' as const,
      function: { name: 'UpdateProfile', arguments: JSON.stringify({ items: [{ id: 'p1', category: 'work', title: 'title', content: 'content' }] }) },
    };

    const first = await CreateToolsModule(CreatePorts()).ExecuteToolCall(call, context);
    const replay = await CreateToolsModule(CreatePorts()).ExecuteToolCall({ ...call, id: 'provider-call-after-restart' }, context);

    expect(JSON.parse(first.content)).toMatchObject({ ok: true, saved: true });
    expect(JSON.parse(replay.content)).toMatchObject({ ok: true, saved: true, replayed: true });
    expect(saveProfile).toHaveBeenCalledOnce();
    expect(replay.receipt?.idempotencyKey).toBeTruthy();
  });

  it('WriteTodo 全量覆盖并按新顺序同步界面，未保留条目被删除，空描述清空字段', async () => {
    const context = CreateToolContext();
    const tools = CreateToolsModule(CreatePorts());
    const write = (id: string, todos: unknown[]) => tools.ExecuteToolCall({
      id, type: 'function', function: { name: 'WriteTodo', arguments: JSON.stringify({ todos }) },
    }, context);
    const first = await write('todo-create', [
      { title: '读取资料', description: '原描述', status: 'pending' },
      { title: '过期步骤', status: 'pending' },
    ]);
    const original = [...context.tasks.values()];
    expect(JSON.parse(first.content)).toMatchObject({ ok: true, tasks: [
      { title: '读取资料', description: '原描述', status: 'pending' },
      { title: '过期步骤', description: '', status: 'pending' },
    ] });
    vi.mocked(context.emit).mockClear();
    const next = await write('todo-replace', [
      { title: '填写表单', status: 'inProgress' },
      { title: '读取资料', description: '', status: 'completed' },
    ]);
    expect(JSON.parse(next.content)).toMatchObject({ ok: true, tasks: [
      { title: '填写表单', description: '', status: 'inProgress' },
      { title: '读取资料', description: '', status: 'completed' },
    ] });
    expect([...context.tasks.values()].map((task) => task.title)).toEqual(['填写表单', '读取资料']);
    expect(vi.mocked(context.emit).mock.calls.map(([event]) => event.type)).toEqual(['task_deleted', 'task_deleted', 'task_created', 'task_created']);
    for (const task of original) expect(context.emit).toHaveBeenCalledWith({ type: 'task_deleted', sessionId: context.sessionId, task });
    expect(context.persistSessionState).toHaveBeenCalledTimes(2);
    expect(next.receipt?.toolDefinitionId).toBe('WriteTodo');
    const read = await tools.ExecuteToolCall({ id: 'todo-read', type: 'function', function: { name: 'ReadTodo', arguments: '{}' } }, context);
    expect(JSON.parse(read.content)).toMatchObject({ tasks: JSON.parse(next.content).tasks, counts: { pending: 0, inProgress: 1, completed: 1, cancelled: 0 } });
  });

  it('WriteTodo 空数组清空并可跨模块重放同一次调用，不重复持久化或通知', async () => {
    const context = CreateToolContext();
    context.tasks.set('todo-1', { id: 'todo-1', title: '过期步骤', description: '', status: 'pending' });
    const call = { id: 'clear-todos', type: 'function' as const, function: { name: 'WriteTodo', arguments: '{"todos":[]}' } };
    const first = await CreateToolsModule(CreatePorts()).ExecuteToolCall(call, context);
    const replay = await CreateToolsModule(CreatePorts()).ExecuteToolCall(call, context);
    expect(JSON.parse(first.content)).toEqual({ ok: true, tasks: [] });
    expect(JSON.parse(replay.content)).toEqual({ ok: true, replayed: true, tasks: [] });
    expect(replay.receipt).toEqual(first.receipt);
    expect(context.tasks.size).toBe(0);
    expect(context.persistSessionState).toHaveBeenCalledOnce();
    expect(context.emit).toHaveBeenCalledOnce();
    expect(context.emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'task_deleted' }));
  });

  it('WriteTodo 允许不同调用 A → B → A，以及清空后新增再清空', async () => {
    const context = CreateToolContext();
    for (const [index, title] of ['A', 'B', 'A', '', 'C', ''].entries()) {
      const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({
        id: `todo-sequence-${index}`, type: 'function', function: { name: 'WriteTodo', arguments: JSON.stringify({ todos: title ? [{ title, status: 'pending' }] : [] }) },
      }, context);
      expect(JSON.parse(result.content).ok).toBe(true);
      expect([...context.tasks.values()].map((task) => task.title)).toEqual(title ? [title] : []);
    }
    expect(context.persistSessionState).toHaveBeenCalledTimes(6);
  });

  it.each([
    {}, { todos: null }, { todos: '' },
    { todos: [{ title: '缺少状态' }] },
    { todos: [{ title: '非法状态', status: 'blocked' }] },
    { todos: [{ title: '   ', status: 'pending' }] },
    { todos: [{ title: 'a'.repeat(301), status: 'pending' }] },
    { todos: [{ title: '超长描述', description: 'a'.repeat(2001), status: 'pending' }] },
    { todos: [{ title: '合法', status: 'pending' }, { title: '', status: 'pending' }] },
    { todos: Array.from({ length: 21 }, () => ({ title: '超限', status: 'pending' })) },
  ])('WriteTodo 拒绝无效整批参数且不改动已有清单 %#', async (args) => {
    const context = CreateToolContext();
    const original = { id: 'keep', title: '保留', description: '原内容', status: 'pending' };
    context.tasks.set(original.id, original);
    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'invalid-todos', type: 'function', function: { name: 'WriteTodo', arguments: JSON.stringify(args) },
    }, context);
    expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: 'INVALID_TOOL_ARGUMENTS' });
    expect([...context.tasks.values()]).toEqual([original]);
    expect(context.persistSessionState).not.toHaveBeenCalled();
    expect(context.emit).not.toHaveBeenCalled();
    expect(context.ledger!.Start).not.toHaveBeenCalled();
  });

  it.each(['always_confirm', 'allow_low_risk', 'fully_trusted'] as const)('WriteTodo 在工作 %s 中不要求确认，支持20项及全部状态', async (confirmationMode) => {
    const context = CreateToolContext({ confirmationMode });
    const statuses = ['pending', 'inProgress', 'completed', 'cancelled'];
    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'todo-limit', type: 'function', function: { name: 'WriteTodo', arguments: JSON.stringify({ todos: Array.from({ length: 20 }, (_, index) => ({ title: `步骤${index}`, status: statuses[index % 4] })) }) },
    }, context);
    expect(JSON.parse(result.content).ok).toBe(true);
    expect(context.tasks.size).toBe(20);
    expect(context.emit).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'question_requested' }));
  });

  it.each(['default', 'missing-ledger'] as const)('WriteTodo 不绕过权限或账本门禁：%s', async (mode) => {
    const context = CreateToolContext(mode === 'default' ? { scenarioId: 'default' } : { ledger: undefined });
    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({ id: 'todo-denied', type: 'function', function: { name: 'WriteTodo', arguments: '{"todos":[]}' } }, context);
    expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: mode === 'default' ? 'TOOL_NOT_ALLOWED' : 'PERSISTENT_LEDGER_REQUIRED' });
    expect(context.persistSessionState).not.toHaveBeenCalled();
  });

  it.each(['CreateTodo', 'UpdateTodo', 'DeleteTodo', 'TaskCreate', 'TaskUpdate'])('旧 Todo 写工具 %s 不会被当作全量覆盖误执行', async (name) => {
    const context = CreateToolContext();
    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({ id: 'old-todo', type: 'function', function: { name, arguments: '{"todos":[]}' } }, context);
    expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: 'TOOL_NOT_ALLOWED' });
    expect(context.persistSessionState).not.toHaveBeenCalled();
  });

  it.each(['always_confirm', 'allow_low_risk'] as const)('CreateCronTask 在 %s 下只生成待确认提案', async (confirmationMode) => {
    const prepare = vi.fn(async () => ({ confirmationId: 'cron-confirmation-1', summary: '无人值守授权', scenarioId: 'default' as const }));
    const commit = vi.fn();
    const events: any[] = [];
    const base = CreateToolContext();
    const context = CreateToolContext({ confirmationMode, ports: { ...base.ports, cronTask: { PrepareCreate: prepare, CommitCreate: commit, Read: vi.fn(), Update: vi.fn(), Delete: vi.fn() } }, emit: (event) => events.push(event) });
    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'cron-create-1', type: 'function', function: { name: 'CreateCronTask', arguments: JSON.stringify({ title: '晨间复盘', message: '总结岗位进展', scenarioId: 'default', schedule: { type: 'once', executeAt: '2030-01-01T09:00:00+08:00', timeZone: 'Asia/Shanghai' } }) },
    }, context);
    expect(prepare).toHaveBeenCalledOnce();
    expect(commit).not.toHaveBeenCalled();
    expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: 'CONFIRMATION_REQUIRED', confirmationId: 'cron-confirmation-1' });
    expect(result.disposition).toBe('wait_confirmation');
    expect(events).toContainEqual(expect.objectContaining({ type: 'cron_task_confirmation', confirmationId: 'cron-confirmation-1' }));
  });

  it('CreateCronTask 在完全信任下直接创建并记录真实回执，重复调用不新增任务', async () => {
    const prepare = vi.fn(async () => ({ confirmationId: 'cron-auto', summary: '无人值守授权', scenarioId: 'default' as const }));
    const commit = vi.fn(async () => ({ created: true, task: { id: 'cron-saved' } }));
    const base = CreateToolContext();
    const context = CreateToolContext({ ports: { ...base.ports, cronTask: { PrepareCreate: prepare, CommitCreate: commit, Read: vi.fn(), Update: vi.fn(), Delete: vi.fn() } } });
    const tools = CreateToolsModule(CreatePorts());
    const call = { id: 'auto-cron', type: 'function' as const, function: { name: 'CreateCronTask', arguments: JSON.stringify({ title: '晨间复盘', message: '总结进展', scenarioId: 'default', schedule: { type: 'once', executeAt: '2030-01-01T09:00:00+08:00', timeZone: 'Asia/Shanghai' } }) } };
    const result = await tools.ExecuteToolCall(call, context);
    expect(JSON.parse(result.content)).toMatchObject({ ok: true, created: true, task: { id: 'cron-saved' } });
    expect(result.receipt).toMatchObject({ toolDefinitionId: 'CreateCronTask', resourceIds: ['cron-saved'] });
    expect(commit).toHaveBeenCalledWith('cron-auto', expect.any(AbortSignal));
    expect(context.emit).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'cron_task_confirmation' }));
    expect(JSON.parse((await tools.ExecuteToolCall({ ...call, id: 'auto-cron-repeat' }, context)).content)).toMatchObject({ ok: true, replayed: true, task: { id: 'cron-saved' } });
    expect(prepare).toHaveBeenCalledOnce();
    expect(commit).toHaveBeenCalledOnce();
  });

  it('无人值守 Run 即使旧快照含 Cron 工具，执行入口仍拒绝递归调度', async () => {
    const prepare = vi.fn();
    const base = CreateToolContext();
    const context = CreateToolContext({ unattended: true, ports: { ...base.ports, cronTask: { PrepareCreate: prepare, CommitCreate: vi.fn(), Read: vi.fn(), Update: vi.fn(), Delete: vi.fn() } } });
    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'cron-recursive-1', type: 'function', function: { name: 'CreateCronTask', arguments: JSON.stringify({ title: '递归', message: '再次创建', scenarioId: 'default', schedule: { type: 'once', executeAt: '2030-01-01T09:00:00+08:00', timeZone: 'Asia/Shanghai' } }) },
    }, context);
    expect(prepare).not.toHaveBeenCalled();
    expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: 'TOOL_NOT_ALLOWED' });
  });

  it('写工具缺少持久化 ledger 时安全暂停且不执行底层写入', async () => {
    const saveProfile = vi.fn(async () => ({ count: 1, revision: 2 }));
    const context = CreateToolContext({
      ledger: undefined,
      ports: { ...CreateToolContext().ports, profileWrite: { Save: saveProfile } },
    });

    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'profile-write-1', type: 'function',
      function: { name: 'UpdateProfile', arguments: JSON.stringify({ items: [{ id: 'p1', category: 'work', title: 'title', content: 'content' }] }) },
    }, context);

    expect(saveProfile).not.toHaveBeenCalled();
    expect(result.disposition).toBe('pause');
    expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: 'PERSISTENT_LEDGER_REQUIRED' });
  });

  it('工具进入时 Run 已取消则立即返回 CANCELLED，且不调用底层端口', async () => {
    const controller = new AbortController();
    controller.abort(new Error('cancelled by test'));
    const filePort = {
      ...CreateToolContext().ports.file,
      ResolveProjectPath: vi.fn(() => 'D:\\project\\resume.md'),
      ReadAuthorizedFile: vi.fn(async () => ({ content: 'should not be read', truncated: false })),
    };
    const context = CreateToolContext({
      signal: controller.signal,
      projectRoot: 'D:\\project',
      ports: { ...CreateToolContext().ports, file: filePort },
    });

    const result = await CreateToolsModule(CreatePorts({ file: filePort })).ExecuteToolCall({
      id: 'cancelled-read-1', type: 'function', function: { name: 'Read', arguments: '{"path":"resume.md"}' },
    }, context);

    expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: 'CANCELLED' });
    expect(filePort.ResolveProjectPath).not.toHaveBeenCalled();
    expect(filePort.ReadAuthorizedFile).not.toHaveBeenCalled();
  });

  it('交互式工作模式可局部修改简历，false 编辑锁不禁用写入，且保留其他内容', async () => {
    const original = { id: 'resume-1', name: '简历', content: '# 简历\n## 核心能力\n- 原型生产：旧描述\n- 沟通协调\n## 教育经历\n南昌大学', updatedAt: '', revision: 10 };
    const content = original.content.replace('原型生产：旧描述', '原型生产：熟练使用 Figma 绘制产品原型');
    const base = CreateToolContext();
    const save = vi.fn(async () => ({ ...original, content, revision: 11 }));
    const context = CreateToolContext({
      scenarioId: 'application', resumeEditing: false, boundResume: original,
      ports: { ...base.ports, resumeRead: { ...base.ports.resumeRead, ReadCurrent: vi.fn(async () => original) }, resumeWrite: {
        AcquireLock: vi.fn(async () => ({ acquired: true as const, lock: { resumeId: original.id, owner: 'agent' as const, ownerId: 'agent-request-1', acquiredAt: 1, leaseExpiresAt: 2 } })),
        ReleaseLock: vi.fn(), Save: save,
      } },
    });
    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({ id: 'work-resume-edit', type: 'function', function: { name: 'UpdateResume', arguments: JSON.stringify({ resumeId: original.id, content, reason: '仅调整第一条核心能力' }) } }, context);
    expect(JSON.parse(result.content)).toMatchObject({ ok: true, saved: true, revision: 11 });
    expect(save).toHaveBeenCalledExactlyOnceWith({ resume: { ...original, content }, baseRevision: 10 });
    expect(context.bindResume).toHaveBeenCalledWith({ ...original, content, revision: 11 });
    expect(context.ports.resumeWrite.ReleaseLock).toHaveBeenCalledWith(original.id, 'agent-request-1');
  });

  it('工作模式仍沿用简历提案确认，不在等待时写入或持锁', async () => {
    const context = CreateToolContext({ scenarioId: 'application', confirmationMode: 'always_confirm', boundResume: { id: 'resume-1', name: '简历', content: '原内容', updatedAt: '', revision: 10 } });
    context.ports.resumeRead.ReadCurrent = vi.fn(async () => context.boundResume);
    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({ id: 'work-resume-proposal', type: 'function', function: { name: 'UpdateResume', arguments: JSON.stringify({ resumeId: 'resume-1', content: '调整后内容', reason: '优化第一条' }) } }, context);
    expect(result.disposition).toBe('wait_confirmation');
    expect(JSON.parse(result.content)).toMatchObject({ code: 'CONFIRMATION_REQUIRED' });
    expect([...context.pendingEdits.values()]).toEqual([expect.objectContaining({ sessionId: context.sessionId, baseRevision: 10, content: '调整后内容' })]);
    expect(context.ports.resumeWrite.Save).not.toHaveBeenCalled();
    expect(context.ports.resumeWrite.AcquireLock).not.toHaveBeenCalled();
  });

  it.each(['CreateResume', 'UpdateResume'])('后台投递禁止伪造 %s 调用且不创建确认提案', async (name) => {
    const context = CreateToolContext({ scenarioId: 'application', unattended: true });
    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({ id: `background-${name}`, type: 'function', function: { name, arguments: '{}' } }, context);
    expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: 'TOOL_NOT_ALLOWED' });
    expect(context.pendingEdits.size).toBe(0);
    expect(context.ports.resumeWrite.Save).not.toHaveBeenCalled();
  });

  it('含【待确认】的简历草稿即使在无需确认模式也等待文本确认且不得直接写入', async () => {
    const save = vi.fn(async () => ({ id: 'resume-1', revision: 8 }));
    const context = CreateToolContext({
      confirmationMode: 'fully_trusted',
      boundResume: { id: 'resume-1', name: '简历', content: '旧内容', updatedAt: '', revision: 7 },
      ports: {
        ...CreateToolContext().ports,
        resumeRead: { List: vi.fn(async () => []), ReadCurrent: vi.fn(async () => ({ id: 'resume-1', name: '简历', content: '旧内容', updatedAt: '', revision: 7 })) },
        resumeWrite: {
          AcquireLock: vi.fn(async () => ({ acquired: true as const, lock: { resumeId: 'resume-1', owner: 'agent' as const, ownerId: 'owner-1', acquiredAt: 1, leaseExpiresAt: 2 } })),
          ReleaseLock: vi.fn(async () => undefined),
          Save: save,
        },
      },
    });

    const result = await CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'update-1', type: 'function',
      function: { name: 'UpdateResume', arguments: JSON.stringify({ resumeId: 'resume-1', content: '将响应时间降低 30%【待确认】', reason: '强化成果' }) },
    }, context);

    expect(save).not.toHaveBeenCalled();
    expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: 'CONFIRMATION_REQUIRED' });
    expect(result.disposition).toBe('wait_user_input');
    expect(context.emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'question_requested' }));
  });

  it('Provider 使用编译后的 Prompt、解析流式正文，并只接受服务端真实 usage', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: string; metadata?: unknown }>; stream_options?: { include_usage?: boolean } };
      expect(body.messages[0]).toEqual({ role: 'system', content: 'compiled prompt' });
      expect(body.messages[1]).toEqual({ role: 'user', content: 'runtime status' });
      expect(body.messages[1]).not.toHaveProperty('metadata');
      expect(body.stream_options).toEqual({ include_usage: true });
      return SseResponse([
        { choices: [{ delta: { content: 'hello ' } }] },
        { choices: [{ delta: { reasoning_content: 'reason' } }] },
        { choices: [], usage: { prompt_tokens: 11, prompt_cache_hit_tokens: 8, prompt_cache_miss_tokens: 3, completion_tokens: 7, total_tokens: 18 } },
        '[DONE]',
      ]);
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.resetModules();
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts());
    const deltas: Array<{ reasoning: string; content: string }> = [];
    const onRequest = vi.fn();

    const result = await provider.StreamCompletion({
      requestId: 'request-1', model: 'deepseek-v4-flash', history: [{ role: 'user', content: 'runtime status', metadata: { source: 'runtime', visibility: 'hidden', kind: 'runtime_reminder', reminderRevision: 1, injectedAtTurn: 0 } }], tools: [], signal: new AbortController().signal,
      instructions: { ...BuildDefaultCompiledInstructions(), compiled: 'compiled prompt' },
      onRequest,
      onDelta: (delta) => deltas.push(delta),
    });

    expect(result).toMatchObject({ content: 'hello ', reasoningContent: 'reason', usage: { promptTokens: 11, completionTokens: 7, totalTokens: 18, cachedInputTokens: 8 } });
    expect(deltas).toEqual([{ reasoning: '', content: 'hello ' }, { reasoning: 'reason', content: '' }]);
    expect(onRequest).toHaveBeenCalledOnce();
    expect(onRequest).toHaveBeenCalledWith({
      kind: 'completion', model: 'deepseek-v4-flash', toolCount: 0,
      attempt: 1, mode: 'stream',
      messages: [{ role: 'system', content: 'compiled prompt' }, { role: 'user', content: 'runtime status' }],
    });
  });

  it('DeepSeek 按官方协议映射会话思考强度，并在关闭思考时不发送 effort', async () => {
    const requestBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      requestBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return SseResponse([{ choices: [{ delta: { content: '完成' } }] }, '[DONE]']);
    }));
    vi.resetModules();
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const baseConfig = { provider: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash', contextLimit: 256_000, contextLimitMode: 'default' as const, compressionThreshold: 80, apiKey: 'test-key' };
    const enabled = CreateProviderModule(CreatePorts({ getConfig: vi.fn(async () => ({ ...baseConfig, thinkingEnabled: true })) }));
    const disabled = CreateProviderModule(CreatePorts({ getConfig: vi.fn(async () => ({ ...baseConfig, thinkingEnabled: false })) }));
    const common = { requestId: 'reasoning-request', model: 'deepseek-v4-flash', history: [], tools: [], signal: new AbortController().signal, instructions: BuildDefaultCompiledInstructions(), onDelta: vi.fn() };

    await enabled.StreamCompletion({ ...common, reasoningEffort: 'xhigh' });
    await disabled.StreamCompletion({ ...common, requestId: 'reasoning-disabled', reasoningEffort: 'max' });

    expect(requestBodies[0]).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'high' });
    expect(requestBodies[1]).toMatchObject({ thinking: { type: 'disabled' } });
    expect(requestBodies[1]).not.toHaveProperty('reasoning_effort');
  });

  it('严格 JSON 输出在 DeepSeek 与智谱通道发送 response_format，自定义通道仅透传输出上限', async () => {
    const requestBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      requestBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return SseResponse([{ choices: [{ delta: { content: '{"score":80}' } }] }, '[DONE]']);
    }));
    vi.resetModules();
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const deepseek = CreateProviderModule(CreatePorts({ getConfig: vi.fn(async () => ({ provider: 'DeepSeek', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash', contextLimit: 256_000, contextLimitMode: 'default' as const, compressionThreshold: 80, apiKey: 'test-key', thinkingEnabled: false })) }));
    const zai = CreateProviderModule(CreatePorts({ getConfig: vi.fn(async () => ({ provider: 'Z.AI', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-5.3-flash', contextLimit: 256_000, contextLimitMode: 'default' as const, compressionThreshold: 80, apiKey: 'test-key', thinkingEnabled: false })) }));
    const custom = CreateProviderModule(CreatePorts({ getConfig: vi.fn(async () => ({ provider: '自定义', baseUrl: 'https://example.com/v1', model: 'my-model', contextLimit: 256_000, contextLimitMode: 'default' as const, compressionThreshold: 80, apiKey: 'test-key', thinkingEnabled: false })) }));
    const strict = { responseFormat: { type: 'json_object' } as const, maxTokens: 8192 };
    const common = { history: [], tools: [], signal: new AbortController().signal, instructions: BuildDefaultCompiledInstructions(), onDelta: vi.fn() };

    await deepseek.StreamCompletion({ ...common, requestId: 'strict-deepseek', model: 'deepseek-v4-flash', reasoningEffort: 'medium', ...strict });
    await deepseek.StreamCompletion({ ...common, requestId: 'plain-deepseek', model: 'deepseek-v4-flash', reasoningEffort: 'medium' });
    await zai.StreamCompletion({ ...common, requestId: 'strict-zai', model: 'glm-5.3-flash', reasoningEffort: 'medium', ...strict });
    await custom.StreamCompletion({ ...common, requestId: 'strict-custom', model: 'my-model', reasoningEffort: 'medium', ...strict });

    expect(requestBodies[0]).toMatchObject({ response_format: { type: 'json_object' }, max_tokens: 8192 });
    expect(requestBodies[1]).not.toHaveProperty('response_format');
    expect(requestBodies[1]).not.toHaveProperty('max_tokens');
    // 智谱官方文档同样支持 response_format json_object，与 DeepSeek 一样发送 API 参数。
    expect(requestBodies[2]).toMatchObject({ response_format: { type: 'json_object' }, max_tokens: 8192 });
    // 自定义通道端点能力未知：只透传输出上限，不发送 response_format，避免不支持的端点报 400。
    expect(requestBodies[3]).toMatchObject({ max_tokens: 8192 });
    expect(requestBodies[3]).not.toHaveProperty('response_format');
  });

  it('GLM-5.3-Flash 按官方参数流式输出思考、工具调用与真实 usage', async () => {
    let requestBody: Record<string, unknown> = {};
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return SseResponse([
        { choices: [{ delta: { reasoning_content: '分析' } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'glm-call-1', type: 'function', function: { name: 'Read', arguments: '{"path":"README.md"}' } }] } }] },
        { choices: [{ finish_reason: 'tool_calls', delta: {} }], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30, prompt_tokens_details: { cached_tokens: 12 } } },
        '[DONE]',
      ]);
    }));
    vi.resetModules();
    const { CreateProviderModule, DefaultZaiBaseUrl } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts({
      getConfig: vi.fn(async () => ({ provider: 'Z.AI', baseUrl: DefaultZaiBaseUrl, model: 'glm-5.3-flash', thinkingEnabled: true, contextLimit: 256_000, contextLimitMode: 'default', compressionThreshold: 80, apiKey: 'zai-key' })),
    }));

    const result = await provider.StreamCompletion({
      requestId: 'glm-request', model: 'glm-5.3-flash', reasoningEffort: 'xhigh', history: [{ role: 'user', content: '读取文件' }],
      tools: [CreateRegisteredTool('Read')],
      signal: new AbortController().signal, instructions: BuildDefaultCompiledInstructions(), onDelta: vi.fn(),
    });

    expect(requestBody).toMatchObject({
      model: 'glm-5.3-flash', stream: true, tool_stream: true, temperature: 1, top_p: 0.95,
      thinking: { type: 'enabled', clear_thinking: false }, reasoning_effort: 'high',
    });
    expect(requestBody).not.toHaveProperty('stream_options');
    expect(result).toMatchObject({
      reasoningContent: '分析', usage: { promptTokens: 20, completionTokens: 10, totalTokens: 30, cachedInputTokens: 12 },
      toolCalls: [{ id: 'glm-call-1', type: 'function', function: { name: 'Read', arguments: '{"path":"README.md"}' } }],
    });
  });

  it('MiMo 按官方参数发送思考开关，并把 OpenAI 明细 usage 解析为 token 计数与缓存命中', async () => {
    let requestBody: Record<string, unknown> = {};
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      expect(String(url)).toBe('https://api.xiaomimimo.com/v1/chat/completions');
      requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      return SseResponse([
        { choices: [{ delta: { reasoning_content: '推理' } }] },
        { choices: [{ delta: { content: '完成' } }] },
        // MiMo 的 usage 随流式 chunk 下发：缓存命中在 prompt_tokens_details.cached_tokens，
        // image_tokens / reasoning_tokens 等明细与缓存命中无关，不参与一致性校验。
        {
          choices: [{ finish_reason: 'stop', delta: {} }],
          usage: {
            prompt_tokens: 50, completion_tokens: 20, total_tokens: 70,
            prompt_tokens_details: { cached_tokens: 30, image_tokens: 4, audio_tokens: 0, video_tokens: 0 },
            completion_tokens_details: { reasoning_tokens: 8 },
          },
        },
        '[DONE]',
      ]);
    }));
    vi.resetModules();
    const { CreateProviderModule, DefaultMimoBaseUrl } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts({
      getConfig: vi.fn(async () => ({ provider: 'MIMO', baseUrl: DefaultMimoBaseUrl, model: 'mimo-v2.6-flash', thinkingEnabled: true, contextLimit: 256_000, contextLimitMode: 'default', compressionThreshold: 80, apiKey: 'mimo-key' })),
    }));

    const result = await provider.StreamCompletion({
      requestId: 'mimo-request', model: 'mimo-v2.6-flash', reasoningEffort: 'high', history: [{ role: 'user', content: '完成任务' }],
      tools: [], signal: new AbortController().signal, instructions: BuildDefaultCompiledInstructions(), onDelta: vi.fn(),
    });

    // MiMo 无 reasoning_effort / temperature / stream_options 文档参数：思考模式只发 thinking.type，多余参数不多发。
    expect(requestBody).toMatchObject({ model: 'mimo-v2.6-flash', stream: true, thinking: { type: 'enabled' } });
    expect(requestBody).not.toHaveProperty('reasoning_effort');
    expect(requestBody).not.toHaveProperty('stream_options');
    expect(requestBody).not.toHaveProperty('temperature');
    expect(result).toMatchObject({
      content: '完成', reasoningContent: '推理',
      usage: { promptTokens: 50, completionTokens: 20, totalTokens: 70, cachedInputTokens: 30 },
    });
  });

  it('MiMo 关闭思考时发送 disabled，严格 JSON 输出使用官方 max_completion_tokens 参数', async () => {
    const requestBodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      requestBodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return SseResponse([{ choices: [{ delta: { content: '{"score":80}' } }] }, '[DONE]']);
    }));
    vi.resetModules();
    const { CreateProviderModule, DefaultMimoBaseUrl } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts({
      getConfig: vi.fn(async () => ({ provider: 'MIMO', baseUrl: DefaultMimoBaseUrl, model: 'mimo-v2.6-pro', thinkingEnabled: false, contextLimit: 256_000, contextLimitMode: 'default', compressionThreshold: 80, apiKey: 'mimo-key' })),
    }));

    await provider.StreamCompletion({
      requestId: 'mimo-strict', model: 'mimo-v2.6-pro', reasoningEffort: 'medium', history: [], tools: [],
      signal: new AbortController().signal, instructions: BuildDefaultCompiledInstructions(), onDelta: vi.fn(),
      responseFormat: { type: 'json_object' }, maxTokens: 4096,
    });

    expect(requestBodies[0]).toMatchObject({ thinking: { type: 'disabled' }, response_format: { type: 'json_object' }, max_completion_tokens: 4096 });
    expect(requestBodies[0]).not.toHaveProperty('max_tokens');
  });

  it('MiMo 官方 /models 同步只保留对话模型，取不到有效项回落固定列表，未知 Provider 直接报错', async () => {
    // Provider 模块在创建时捕获 fetch 引用：同一实例内按调用次序返回不同响应。
    const responses: unknown[] = [
      { data: [
        { id: 'mimo-v2.6-flash', object: 'model', owned_by: 'xiaomi' },
        { id: 'mimo-v2.6-pro', object: 'model', owned_by: 'xiaomi' },
        { id: 'mimo-v2.5-pro', object: 'model', owned_by: 'xiaomi' },
        { id: 'mimo-v2.5-asr', object: 'model', owned_by: 'xiaomi' },
        { id: 'mimo-v2.5-tts', object: 'model', owned_by: 'xiaomi' },
        { id: 'mimo-v2.5-tts-voiceclone', object: 'model', owned_by: 'xiaomi' },
      ] },
      { data: [{ id: 'mimo-v2.5-asr' }] },
    ];
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(responses.shift()), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);
    vi.resetModules();
    const { CreateProviderModule, DefaultMimoBaseUrl } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts({
      getConfig: vi.fn(async () => ({ provider: 'MIMO', baseUrl: DefaultMimoBaseUrl, model: 'mimo-v2.6-flash', thinkingEnabled: true, contextLimit: 256_000, contextLimitMode: 'default', compressionThreshold: 80, apiKey: 'mimo-key' })),
    }));

    // GET {baseUrl}/models 同步：ASR/TTS 系语音模型被过滤，返回带 provider 回执，请求带 Bearer 鉴权且只发一次
    await expect(provider.GetModels('MIMO')).resolves.toEqual({ provider: 'MIMO', models: ['mimo-v2.5-pro', 'mimo-v2.6-flash', 'mimo-v2.6-pro'] });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://api.xiaomimimo.com/v1/models');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ headers: { Authorization: 'Bearer mimo-key' } });

    // ASR/TTS 系 ID 与其它供应商的模型不能当 MiMo 对话模型使用
    expect(() => provider.ResolveRequestModel('mimo-v2.5-tts', 'MIMO')).toThrow();
    expect(() => provider.ResolveRequestModel('glm-5.3-flash', 'MIMO')).toThrow();
    expect(provider.ResolveRequestModel('mimo-v2.6-pro-ultraspeed', 'MIMO')).toBe('mimo-v2.6-pro-ultraspeed');

    // 显式未知 Provider 必须报错：静默回退 DeepSeek 曾把 DeepSeek 模型列表合并进 MiMo
    await expect(provider.GetModels('unknown-provider')).rejects.toThrow(/Unsupported provider/);
    expect(fetchMock).toHaveBeenCalledOnce();

    // /models 返回空或全部非法（只剩语音模型）时回落官方固定列表，不产生空列表
    await expect(provider.GetModels('MIMO')).resolves.toEqual({ provider: 'MIMO', models: ['mimo-v2.6-flash', 'mimo-v2.6-pro', 'mimo-v2.6-pro-ultraspeed'] });
  });

  it('缓存命中字段矛盾时整块 Usage 不进入账本，仅由 prompt_tokens_details 提供时正常采用', async () => {
    const responses: unknown[] = [
      { choices: [], usage: { prompt_tokens: 11, prompt_cache_hit_tokens: 8, prompt_tokens_details: { cached_tokens: 3 }, completion_tokens: 7, total_tokens: 18 } },
      { choices: [], usage: { prompt_tokens: 11, prompt_tokens_details: { cached_tokens: 5 }, completion_tokens: 7, total_tokens: 18 } },
    ];
    vi.stubGlobal('fetch', vi.fn(async () => SseResponse([{ choices: [{ delta: { content: '有效答复' } }] }, responses.shift(), '[DONE]'])));
    vi.resetModules();
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts());
    const common = {
      model: 'deepseek-v4-flash', history: [], tools: [], signal: new AbortController().signal,
      instructions: { ...BuildDefaultCompiledInstructions(), compiled: 'compiled prompt' }, onDelta: vi.fn(),
    };

    const contradictory = await provider.StreamCompletion({ ...common, requestId: 'usage-conflict' });
    const detailsOnly = await provider.StreamCompletion({ ...common, requestId: 'usage-details' });

    expect(contradictory.usage).toBeUndefined();
    expect(detailsOnly.usage).toEqual({ promptTokens: 11, completionTokens: 7, totalTokens: 18, cachedInputTokens: 5 });
  });

  it('Provider 按 DeepSeek 官方协议发送视觉内容块且不透传宿主附件元数据', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { messages: Array<Record<string, unknown>> };
      expect(body.messages[1]).toEqual({
        role: 'user',
        content: [
          { type: 'text', text: '识别图片' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=', detail: 'auto' } },
        ],
      });
      expect(body.messages[1]).not.toHaveProperty('providerContent');
      expect(body.messages[1]).not.toHaveProperty('imageAttachments');
      return SseResponse([{ choices: [{ delta: { content: '图片内容' } }] }, '[DONE]']);
    });
    vi.stubGlobal('fetch', fetchMock);
    vi.resetModules();
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts());

    const result = await provider.StreamCompletion({
      requestId: 'request-vision', model: 'deepseek-v4-flash-vision-exp', tools: [], signal: new AbortController().signal,
      history: [{
        role: 'user', content: '识别图片',
        imageAttachments: [{ uri: 'attachment://image/test.png', mimeType: 'image/png', detail: 'auto' }],
        providerContent: [
          { type: 'text', text: '识别图片' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=', detail: 'auto' } },
        ],
      }],
      instructions: BuildDefaultCompiledInstructions(), onDelta: vi.fn(),
    });

    expect(result.content).toBe('图片内容');
  });

  it('视觉 token 估算不按 Base64 字符长度误触发文本压缩', async () => {
    vi.resetModules();
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts());
    const base64 = 'A'.repeat(1024 * 1024);

    const estimate = provider.EstimateTokens({ messages: [{
      role: 'user', content: '识别', providerContent: [
        { type: 'text', text: '识别' },
        { type: 'image_url', image_url: { url: `data:image/png;base64,${base64}`, detail: 'auto' } },
      ],
    }] });

    expect(estimate).toBeGreaterThanOrEqual(384);
    expect(estimate).toBeLessThan(1_000);
  });

  it('DeepSeek 终止 choice 携带 usage 时接受真实数值且不产生空正文增量', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => SseResponse([
      { choices: [{ delta: { content: '完成', role: 'assistant' }, finish_reason: null, index: 0 }], usage: null },
      {
        choices: [{ delta: { content: '', role: null }, finish_reason: 'stop', index: 0 }],
        usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
      },
      '[DONE]',
    ])));
    vi.resetModules();
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts());
    const onDelta = vi.fn();

    const result = await provider.StreamCompletion({
      requestId: 'request-terminal-usage', model: 'deepseek-v4-flash', history: [], tools: [], signal: new AbortController().signal,
      instructions: BuildDefaultCompiledInstructions(), onDelta,
    });

    expect(result).toMatchObject({ content: '完成', usage: { promptTokens: 11, completionTokens: 7, totalTokens: 18 } });
    expect(onDelta).toHaveBeenCalledOnce();
  });

  it('Provider 缺失 usage 时保持 undefined，不用本地估算冒充', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => SseResponse([{ choices: [{ delta: { content: 'hello' } }] }, '[DONE]'])));
    vi.resetModules();
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts());

    const result = await provider.StreamCompletion({
      requestId: 'request-1', model: 'deepseek-v4-flash', history: [], tools: [], signal: new AbortController().signal,
      instructions: BuildDefaultCompiledInstructions(),
      onDelta: vi.fn(),
    });

    expect(result.usage).toBeUndefined();
  });

  it.each([
    ['数字字符串', { prompt_tokens: '11', completion_tokens: '7', total_tokens: '18' }],
    ['null 字段', { prompt_tokens: null, completion_tokens: 7, total_tokens: 7 }],
    ['总数不等于输入输出之和', { prompt_tokens: 11, completion_tokens: 7, total_tokens: 19 }],
    ['缓存命中超过输入', { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18, prompt_tokens_details: { cached_tokens: 12 } }],
  ])('Provider 拒绝%s usage，不把协议异常冒充为真实值', async (_name, usage) => {
    vi.stubGlobal('fetch', vi.fn(async () => SseResponse([{ choices: [{ delta: { content: '有效答复' } }] }, { choices: [], usage }, '[DONE]'])));
    vi.resetModules();
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts());

    const result = await provider.StreamCompletion({
      requestId: 'request-invalid-usage', model: 'deepseek-v4-flash', history: [], tools: [], signal: new AbortController().signal,
      instructions: BuildDefaultCompiledInstructions(), onDelta: vi.fn(),
    });

    expect(result.usage).toBeUndefined();
  });

  it('DeepSeek 流出现两个非空 usage 块时按协议错误失败，不取最后一个覆盖', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => SseResponse([
      { choices: [], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } },
      { choices: [], usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 } },
      '[DONE]',
    ])));
    vi.resetModules();
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts(), { maxAttempts: 1 });

    await expect(provider.StreamCompletion({
      requestId: 'request-duplicate-usage', model: 'deepseek-v4-flash', history: [], tools: [], signal: new AbortController().signal,
      instructions: BuildDefaultCompiledInstructions(), onDelta: vi.fn(),
    })).rejects.toThrow(/PROTOCOL_DUPLICATE_USAGE/);
  });

  it('DeepSeek usage 不得与真实正文或工具增量混在同一块', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => SseResponse([
      { choices: [{ delta: { content: 'unexpected' }, finish_reason: 'stop', index: 0 }], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } },
      '[DONE]',
    ])));
    vi.resetModules();
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts(), { maxAttempts: 1 });

    await expect(provider.StreamCompletion({
      requestId: 'request-invalid-usage-chunk', model: 'deepseek-v4-flash', history: [], tools: [], signal: new AbortController().signal,
      instructions: BuildDefaultCompiledInstructions(), onDelta: vi.fn(),
    })).rejects.toThrow(/PROTOCOL_INVALID_USAGE_CHUNK/);
  });

  it('畸形 SSE 数据块显式失败，不静默忽略', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => SseResponse(['{malformed-json', '[DONE]'])));
    vi.resetModules();
    const { CreateProviderModule } = await import('../../../packages/agent-modules-defaults/src/provider');
    const provider = CreateProviderModule(CreatePorts(), { maxAttempts: 1 });

    await expect(provider.StreamCompletion({
      requestId: 'request-1', model: 'deepseek-v4-flash', history: [], tools: [], signal: new AbortController().signal,
      instructions: BuildDefaultCompiledInstructions(),
      onDelta: vi.fn(),
    })).rejects.toThrow(/PROTOCOL_INVALID_SSE_JSON/);
  });

  it('工具自身超时会中止传给底层端口的 AbortSignal', async () => {
    vi.useFakeTimers();
    let receivedSignal: AbortSignal | undefined;
    const filePort = {
      ...CreateToolContext().ports.file,
      ResolveProjectPath: vi.fn(() => 'D:\\project\\resume.md'),
      ReadAuthorizedFile: vi.fn((_path: string, _source?: string, execution?: { signal?: AbortSignal }) => {
        const { signal } = execution ?? {};
        receivedSignal = signal;
        return new Promise<never>(() => undefined);
      }),
    };
    const context = CreateToolContext({
      projectRoot: 'D:\\project',
      ports: { ...CreateToolContext().ports, file: filePort },
    });
    const execution = CreateToolsModule(CreatePorts({ file: filePort })).ExecuteToolCall({
      id: 'read-1', type: 'function', function: { name: 'Read', arguments: '{"path":"resume.md"}' },
    }, context);

    await vi.advanceTimersByTimeAsync(20_000);
    await execution;

    expect(receivedSignal?.aborted).toBe(true);
  });

  it('写工具超时写入 status_unknown 账本并暂停等待对账', async () => {
    vi.useFakeTimers();
    const baseContext = CreateToolContext();
    const context = CreateToolContext({
      boundResume: { id: 'resume-1', name: '简历', content: '旧内容', updatedAt: '', revision: 7 },
      ports: {
        ...baseContext.ports,
        resumeRead: { List: vi.fn(async () => []), ReadCurrent: vi.fn(async () => ({ id: 'resume-1', name: '简历', content: '旧内容', updatedAt: '', revision: 7 })) },
        resumeWrite: {
          AcquireLock: vi.fn(async () => ({ acquired: true as const, lock: { resumeId: 'resume-1', owner: 'agent' as const, ownerId: 'owner-1', acquiredAt: 1, leaseExpiresAt: 2 } })),
          ReleaseLock: vi.fn(async () => undefined),
          Save: vi.fn(() => new Promise<never>(() => undefined)),
        },
      },
    });
    const execution = CreateToolsModule(CreatePorts()).ExecuteToolCall({
      id: 'update-timeout-1', type: 'function',
      function: { name: 'UpdateResume', arguments: JSON.stringify({ resumeId: 'resume-1', content: '已确认的新内容', reason: '优化表达' }) },
    }, context);

    await vi.advanceTimersByTimeAsync(10_000);
    const result = await execution;

    expect(result.disposition).toBe('pause');
    expect(JSON.parse(result.content)).toMatchObject({ ok: false, code: 'STATUS_UNKNOWN' });
    expect(context.ledger?.Finish).toHaveBeenCalledWith(expect.any(String), 'status_unknown', expect.objectContaining({ errorCode: 'TIMEOUT' }));
  });

  it('默认 observability 写入日志前脱敏密钥与绝对路径', () => {
    const observability = CreateObservabilityModule(CreatePorts());

    observability.RecordLog('ERROR', 'provider.failed', 'Authorization: Bearer secret C:\\Users\\alice\\resume.md');

    expect(observability.SnapshotLocalLogs()[0].detail).not.toMatch(/secret|C:\\Users\\alice/);
  });
});
