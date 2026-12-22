import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { ApplicationScenario, BuildApplicationCompiledInstructions, BuildDefaultCompiledInstructions, CompactionTranslationPrompt, CreateDefaultModules, DefaultScenario, ScenarioPolicyVersion } from '@avery/agent-modules-defaults';
import type { AgentModules, CompiledInstructions, JobLibraryPort, ScenarioSnapshot } from '@avery/agent-sdk';
import { CreateObservabilityStoreClient } from '../../../infra/observability-store-client';
import { BossContactService } from '../../applications/adapters/boss-contact-service';
import type { AgentBrowserSessionPort } from '../../browser/application/browser-session-port';
import { AgentBrowserRuntime } from '../../browser/adapters/agent-browser-runtime';
import { BrowserExtensionBridge } from '../../browser/adapters/browser-extension-bridge';
import { CompactionArchive } from '../../conversations/adapters/compaction-archive';
import { ReadConversationResource } from '../../conversations/adapters/conversation-resource-reader';
import { AgentFileReader } from '../../files/adapters/agent-file-reader';
import { CreateVisionUserMessage, HydrateVisionHistory } from '../../files/adapters/vision-input';
import { CollectBossJobsToLibrary } from '../../jobs/adapters/job-collection-service';
import type { ResumeLockStore } from '../../resumes/application/resume-lock-store';
import type { AgentRuntimePorts } from '../application/agent-runtime-ports';
import { AgentSessionHost } from '../application/agent-session-host';
import type { AgentStatePort } from '../application/agent-state-port';
import { AgentSkillRegistry } from './agent-skill-registry';
import { GoalReviewInstructions } from './goal-review-instructions';
import { ModelConfigurationService } from './model-configuration-service';
import { UserModuleConfiguration } from './user-module-configuration';

export interface AgentHostOptions {
  userDataPath: string;
  workspacePath: string;
  Emit(event: unknown): void;
  business: any;
  observability: any;
  credentialPort: any;
  /** 仅组合根注入模型网络栈，不能通过渲染进程或 IPC 改写。 */
  providerFetch?: typeof fetch;
  resolveProjectEnvironment?: (projectId: string) => Promise<unknown> | unknown;
  resumeLockStore?: ResumeLockStore;
  externalBrowserPaths?: Partial<Record<'chrome' | 'edge' | 'ego', string>>;
  browserExtensionBridge?: BrowserExtensionBridge;
  /** 桌面主进程复用现有 PDF/PNG 渲染；仅 Backend AgentHost 能接收生成路径。 */
  renderResumeFile?: (input: { resume: { name: string; summary: string; content: string }; format: 'pdf' | 'png'; assetId: string; signal?: AbortSignal }) => Promise<{ path: string; fileName: string }>;
  /** 构造期 Skill 固定目录测试接缝；生产环境使用应用内置 skills 目录。 */
  skillRootPath?: string;
  /** 构造期测试接缝；生产组合根不传入，不能由 Renderer、IPC 或环境变量选择。 */
  createDefaultModules?: (ports: Parameters<typeof CreateDefaultModules>[0]) => AgentModules;
  /** 构造期测试接缝；用于完整链路测试连接精确本地 fixture origin。 */
  browserRuntime?: AgentBrowserSessionPort;
  /** 构造期测试接缝；生产环境在组合根绑定与岗位页面共享的持久采集服务。 */
  jobLibraryPort?: JobLibraryPort;
  /** 测评宿主专用接缝：生产组合根不传入，候选 Prompt 只能在隔离 AgentHost 内生效。 */
  compileInstructions?: (scenarioId: 'default' | 'application', toolPolicyHash: string) => CompiledInstructions;
  /** 测评宿主专用冻结场景；可收窄工具和轮数，不能由生产 Renderer 请求设置。 */
  scenarioOverride?: ScenarioSnapshot;
  /** Cron 数据写入后的 OS 唤醒同步由 Backend 组合根提供。 */
  onCronScheduleChanged?: () => Promise<void> | void;
  /** Cleanup deadline test seam; production defaults to six seconds. */
  browserTaskCleanupTimeoutMs?: number;
  /** 生产复用既有 DB Worker；隔离宿主缺省使用其用户目录下的同实现存储。 */
  stateStore?: AgentStatePort;
}

function OpenState(options: AgentHostOptions): ReturnType<AgentRuntimePorts['openState']> {
  if (options.stateStore) return { port: options.stateStore };
  const client = CreateObservabilityStoreClient({ userDataPath: options.userDataPath,
    workerPath: require.resolve('@avery/backend/dist/workers/observability-worker.js') });
  return {
    port: client as AgentStatePort,
    close: async () => {
      try { await client.Close(); }
      finally { client.close(); }
    },
  };
}

function CreatePorts(options: AgentHostOptions): AgentRuntimePorts {
  const modelConfigurations = new ModelConfigurationService({
    userDataPath: options.userDataPath, readLegacy: async () => options.credentialPort?.Load?.() ?? null,
  });
  const fileReader = new AgentFileReader((uri) => options.business?.ResolveAttachmentMarkdownUri?.(uri) ?? Promise.resolve(null));
  const renderResumeFile = options.renderResumeFile;
  const recordLog = (level: 'INFO' | 'WARN', event: string, detail: string) => options.observability?.RecordLog?.(level, event, detail);
  return {
    modelConfigurations,
    fileReader,
    skillRegistry: new AgentSkillRegistry(options.skillRootPath),
    archives: new CompactionArchive(path.join(options.userDataPath, 'compaction-archives')),
    moduleConfiguration: new UserModuleConfiguration(path.join(options.userDataPath, 'agent-modules.json')),
    openState: () => OpenState(options),
    createDefaults: (ports) => (options.createDefaultModules ?? CreateDefaultModules)({
      ...ports,
      providerFetch: options.providerFetch,
      getConfig: async () => { await modelConfigurations.Initialize(); return (await options.credentialPort?.Load?.()) ?? null; },
      saveConfig: async (config) => { await options.credentialPort?.Save?.(config); },
      getStoredSettings: async () => (await options.business?.GetStoredSettings?.()) ?? {},
      file: fileReader,
      observabilityStore: options.observability,
    }),
    createBrowser: (resolveUploadFile) => options.browserRuntime ?? new AgentBrowserRuntime({
      externalBrowserPaths: options.externalBrowserPaths,
      browserExtensionBridge: options.browserExtensionBridge ?? new BrowserExtensionBridge({
        statePath: path.join(options.userDataPath, 'browser-extension', 'bridge.json'),
        browserPaths: options.externalBrowserPaths,
        recordLog,
      }),
      runtimeRoot: path.join(options.userDataPath, 'browser-runtime'),
      resolveUploadFile,
      recordLog,
    }),
    createBossContact: ({ browser, resolveAsset, readResume }) => new BossContactService({
      browser, resolveAsset, readResume,
      loadViewModel: () => options.business.LoadViewModel(),
      saveJob: (input) => options.business.SaveTrackedJob(input),
      getBrowserStatus: () => browser.GetStatus(true),
      createBatch: (input) => options.business.CreateBossContactBatch(input),
      checkpointBatch: (batchId, jobId, step, result) => options.business.CheckpointBossContactBatch(batchId, jobId, step, result),
      finishBatch: (batchId, status, result) => options.business.FinishBossContactBatch(batchId, status, result),
    }),
    collectBoss: CollectBossJobsToLibrary,
    assertProjectDirectory: async (root, signal) => {
      signal?.throwIfAborted();
      const directory = await stat(root);
      signal?.throwIfAborted();
      if (!directory.isDirectory()) throw new Error('The selected project environment is unavailable.');
    },
    createVisionUserMessage: CreateVisionUserMessage,
    hydrateVisionHistory: HydrateVisionHistory,
    readConversationResource: (workspacePath, sessionId, resource) => ReadConversationResource(sessionId, resource, {
      workspacePath,
      presentations: (id) => options.business.GetConversationPresentations(id),
      workspace: () => options.business.LoadViewModel(), profiles: () => options.business.GetProfiles(),
      revisions: (id) => options.business.GetResumeRevisions(id), revision: (id, version) => options.business.GetResumeRevision(id, version),
    }),
    ...(renderResumeFile ? {
      exportResumeFile: async ({ workspacePath, ...input }) => {
        const { format, assetId } = input;
        const exported = await renderResumeFile(input);
        const assetRoot = await realpath(path.join(workspacePath, 'exports', 'agent-resume-files', assetId));
        const physicalPath = await realpath(exported.path);
        if (path.dirname(physicalPath) !== assetRoot || path.basename(physicalPath) !== exported.fileName || path.extname(physicalPath).toLowerCase() !== `.${format}`) throw Object.assign(new Error('The exported resume path is invalid.'), { code: 'RESUME_EXPORT_INVALID' });
        const bytes = await readFile(physicalPath);
        if (bytes.length === 0 || bytes.length > 25 * 1024 * 1024) throw Object.assign(new Error('The exported resume exceeds the browser upload size limit.'), { code: 'RESUME_EXPORT_INVALID' });
        const validPdf = format === 'pdf' && bytes.subarray(0, 5).equals(Buffer.from('%PDF-'));
        const validPng = format === 'png' && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        if (!validPdf && !validPng) throw Object.assign(new Error('The exported resume format is invalid.'), { code: 'RESUME_EXPORT_INVALID' });
        return { physicalPath, fileName: exported.fileName, sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
      },
    } : {}),
  };
}

/** 桌面及隔离测评使用同一运行用例，按宿主环境装配各端口。 */
export class AgentHost extends AgentSessionHost {
  constructor(options: AgentHostOptions) {
    super({
      workspacePath: options.workspacePath, Emit: options.Emit, business: options.business,
      resolveProjectEnvironment: options.resolveProjectEnvironment, resumeLockStore: options.resumeLockStore,
      jobLibraryPort: options.jobLibraryPort, scenarioOverride: options.scenarioOverride,
      onCronScheduleChanged: options.onCronScheduleChanged, browserTaskCleanupTimeoutMs: options.browserTaskCleanupTimeoutMs,
      allowLegacyBrowserBindings: options.browserRuntime !== undefined,
      defaultBrowserEngine: options.externalBrowserPaths?.edge ? 'edge' : options.externalBrowserPaths?.chrome ? 'chrome' : 'edge',
      ports: CreatePorts(options),
      policy: {
        defaultScenario: DefaultScenario, applicationScenario: ApplicationScenario, scenarioPolicyVersion: ScenarioPolicyVersion,
        compactionPrompt: CompactionTranslationPrompt, goalReviewInstructions: GoalReviewInstructions,
        compileInstructions: options.compileInstructions ?? ((scenarioId, toolPolicyHash) => scenarioId === 'application'
          ? BuildApplicationCompiledInstructions(toolPolicyHash)
          : BuildDefaultCompiledInstructions(toolPolicyHash)),
      },
    });
  }
}
