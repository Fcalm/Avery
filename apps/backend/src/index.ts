import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
/** Backend Utility Process 组合根：以 require 保持异常处理器早于领域加载的时序。 */
const parentPort = (process as any).parentPort as { postMessage(message: unknown): void; once(event: string, listener: (...args: any[]) => void): unknown; on(event: string, listener: (...args: any[]) => void): unknown } | undefined;
const PostMessage = (message: unknown): void => parentPort?.postMessage(message);

// 必须早于领域加载注册，故障进程不能仅记录错误后继续接受新的对话。
const { InstallBackendFatalHandlers } = require('./infra/backend-fatal.js') as typeof import('./infra/backend-fatal');
InstallBackendFatalHandlers(PostMessage);
const { ErrorCode } = require('@avery/contracts') as typeof import('@avery/contracts');

// 必须在依赖 pdf-parse 的模块 require 之前注入，否则其 bundle 顶层引用 DOMMatrix 会抛 ReferenceError。
const { InstallBrowserPolyfills } = require('./modules/files/adapters/pdf-polyfills.js') as { InstallBrowserPolyfills(): void };
InstallBrowserPolyfills();

// 进程编排层：TS 模块（同包 require 保持调用时序，不强求类型）。
const { CreateWorkerHost } = require('./worker-host.js') as any;
const { CreateBackend, ReadOnlyChannels } = require('./router.js') as any;

// 在组合根装配各业务模块；require 用于维持启动加载顺序。
const { CreateDesktopCapabilityClient } = require('./infra/desktop-capability-client.js') as any;
const { IdempotencyStore } = require('./idempotency-store.js') as any;
const { CreateCredentialClient } = require('./infra/credential-client.js') as any;
const { AgentRunService } = require('./modules/agent/application/agent-run-service.js') as any;
const { DeveloperService } = require('./modules/evaluation/application/developer-service.js') as any;
const { AgentHost } = require('./modules/agent/adapters/agent-host.js') as any;
const { CreateProviderFetch } = require('./infra/provider-fetch.js') as typeof import('./infra/provider-fetch');
const { BrowserExtensionBridge } = require('./modules/browser/adapters/browser-extension-bridge.js') as typeof import('./modules/browser/adapters/browser-extension-bridge');
const { ResumeLockStore } = require('./modules/resumes/application/resume-lock-store.js') as any;
const { EvalService, AssertEvaluationDeveloperModePreserved } = require('./modules/evaluation/adapters/eval-service.js') as any;
const { CronRunnerService } = require('./modules/automation/application/cron-runner-service.js') as any;
const { CreateWorkspaceJobCollection } = require('./modules/jobs/adapters/workspace-job-collection.js') as typeof import('./modules/jobs/adapters/workspace-job-collection');
const { CollectBossJobsToLibrary } = require('./modules/jobs/adapters/job-collection-service.js') as typeof import('./modules/jobs/adapters/job-collection-service');
const { ConversationRetentionService } = require('./modules/conversations/application/conversation-retention-service.js') as typeof import('./modules/conversations/application/conversation-retention-service');

/** 组装业务/可观测性 DB Worker、Agent 运行时与 Router，经 parentPort 服务 Main 命令；桌面能力与凭据经反向 RPC 交由 Main 适配器执行。 */
async function Bootstrap(): Promise<void> {
  if (!parentPort) throw new Error('parentPort is unavailable in Backend process.');
  const hello = await new Promise<any>((resolve) => parentPort.once('message', (event: any) => resolve(event?.data ?? event)));
  const app = hello?.app ?? {};
  const userDataPath = String(app.userDataPath ?? '');
  const defaultWorkspacePath = String(app.defaultWorkspacePath ?? '');
  let currentWorkspacePath = String(app.workspacePath || defaultWorkspacePath);
  const externalBrowserPaths = app.externalBrowserPaths && typeof app.externalBrowserPaths === 'object' ? app.externalBrowserPaths : undefined;
  const smoke = Boolean(app.smoke);

  const desktop = CreateDesktopCapabilityClient(PostMessage);
  // Cron 等初始化流程会在完整命令循环注册前请求桌面能力，必须先接收回包，避免初始化等待永久悬挂。
  parentPort.on('message', (event: any) => {
    const message = event?.data ?? event;
    if (message?.kind === 'desktop-result') desktop.OnMessage(message);
  });
  const credentialPort = CreateCredentialClient(desktop);
  // Utility Process 的 Chromium 网络栈跟随系统代理；不替换全局 fetch，避免改变采集器等独立网络边界。
  const { net } = require('electron') as typeof import('electron');
  const providerFetch = CreateProviderFetch((input, init) => net.fetch(input instanceof URL ? input.toString() : input, { ...init, bypassCustomProtocolHandlers: true }));
  const host = CreateWorkerHost({ workspacePath: currentWorkspacePath, userDataPath, smoke });
  const browserExtensionBridge = new BrowserExtensionBridge({
    statePath: join(userDataPath, 'browser-extension', 'bridge.json'),
    browserPaths: externalBrowserPaths,
    recordLog: (level, event, detail) => host.observability.RecordLog(level, event, detail),
  });
  try { await host.Ready(); }
  catch (error) {
    if ((error as { code?: string })?.code !== ErrorCode.WORKSPACE_VERSION_UNSUPPORTED) throw error;
    // 先于会话恢复、Cron 和维护任务退出，将启动提示交给 Main。
    host.Close();
    PostMessage({ kind: 'workspace-version-unsupported' });
    setTimeout(() => process.exit(0), 100);
    return;
  }
  await host.observability.RecoverInterruptedTraces();
  await host.business.RecoverInterruptedConversations();

  // 项目环境映射：渲染层只持有 projectId 掩码，真实目录路径只存在 Backend 内存。
  const projectEnvironments = new Map<string, { path: string; name: string }>();
  const resumeLockStore = new ResumeLockStore();

  let cronRunner: any = null;
  const agent = new AgentHost({
    providerFetch,
    userDataPath,
    workspacePath: currentWorkspacePath,
    Emit: (event: unknown) => PostMessage({ kind: 'event', channel: 'agent:stream', payload: event }),
    business: host.business,
    stateStore: host.observability,
    observability: host.observability,
    credentialPort,
    resolveProjectEnvironment: (projectId: string) => projectEnvironments.get(projectId) || null,
    resumeLockStore,
    externalBrowserPaths,
    browserExtensionBridge,
    renderResumeFile: ({ signal, ...input }: { resume: { name: string; summary: string; content: string }; format: 'pdf' | 'png'; assetId: string; signal?: AbortSignal }) => desktop.Call('ExportResumeAsset', [{ workspacePath: currentWorkspacePath, ...input }], { signal }),
    onCronScheduleChanged: () => cronRunner?.Sync(),
  });

  await agent.Ready();
  const agentRunService = new AgentRunService({ agentHost: agent, selectModuleDirectory: () => desktop.Call('SelectModuleDirectory') });
  const developerService = new DeveloperService({ agentHost: agent });
  const evaluationService = new EvalService({
    providerFetch,
    userDataPath,
    store: host.observability,
    credentialPort,
    browserExtensionBridge,
    externalBrowserPaths,
    getStoredSettings: async () => (await host.business.GetStoredSettings()) ?? {},
    Emit: (event: unknown) => PostMessage({ kind: 'event', channel: 'evaluation:event', payload: { type: 'evaluation_event', event } }),
  });
  await evaluationService.Initialize();
  const AssertCollectionBrowserAvailable = () => {
    if (evaluationService.HasActiveRuns()) throw Object.assign(new Error('测评运行时不能占用浏览器采集。'), { code: 'RESOURCE_LOCKED' });
  };
  const notifyWorkspaceChanged = () => PostMessage({kind:'event',channel:'workspace:changed',payload:{type:'external_workspace_changed'}});
  const jobCollection = CreateWorkspaceJobCollection({
    workspacePath: currentWorkspacePath,
    stageCandidates: (batch, taskId) => host.business.StageCandidates(batch, taskId),
    evaluateJobs: (input) => host.business.EvaluateJobs(input),
    queryCandidates: (query) => host.business.QueryCandidates(query),
    withdrawCandidates: (identities, expiredTask) => host.business.WithdrawCandidates(identities, expiredTask),
    collectBoss: (input) => {
      AssertCollectionBrowserAvailable();
      return agent.WithCollectionBrowser(`job-collection-${randomUUID()}`, (browser: import('@avery/agent-sdk').BrowserAutomationPort) => CollectBossJobsToLibrary(browser, input), input.engine);
    },
    withBrowser: (run, engine) => { AssertCollectionBrowserAvailable(); return agent.WithCollectionBrowser(`job-collection-${randomUUID()}`, run, engine); },
  });
  await jobCollection.Initialize();
  agent.SetJobLibraryCollectionService(jobCollection, AssertCollectionBrowserAvailable);
  cronRunner = new CronRunnerService({
    business: host.business,
    agent,
    syncOsWake: (nextRunAt: number | null) => desktop.Call('SyncCronWake', [nextRunAt]),
    emit: (event: unknown) => PostMessage({ kind: 'event', channel: 'agent:stream', payload: event }),
  });
  await cronRunner.Initialize();

  let migrating = false;
  const conversationRetention = new ConversationRetentionService({
    business: host.business,
    agent,
    changed: () => PostMessage({ kind: 'event', channel: 'workspace:conversations-changed', payload: { type: 'conversations_changed' } }),
    report: error => console.error('归档会话维护失败:', error),
  });

  /** 工作空间迁移编排：Agent 空闲校验、弹目录选择、复制校验并切换业务 Worker；迁移全程门禁写命令，原目录保留为安全副本。 */
  async function MigrateWorkspace(): Promise<any> {
    if (agent.IsBusy() || evaluationService.HasActiveRuns() || jobCollection.HasActiveTask()) throw new Error('Cannot migrate the workspace while an Agent, evaluation or collection run is active.');
    migrating = true;
    try {
      await conversationRetention.Suspend();
      const destinationPath = await desktop.Call('SelectWorkspaceDirectory');
      if (!destinationPath) return { ...(await host.business.GetStatus()), migration: { succeeded: false, cancelled: true } };
      const result = await host.business.CopyWorkspaceTo(destinationPath);
      await host.business.SwitchWorkspace(destinationPath);
      currentWorkspacePath = destinationPath;
      agent.SetWorkspacePath(destinationPath);
      await jobCollection.SetWorkspacePath(destinationPath);
      return { ...(await host.business.GetStatus()), migration: { succeeded: true, retainedSource: true, integrity: result.integrity } };
    } finally {
      migrating = false;
      conversationRetention.Resume();
      void conversationRetention.Sweep().catch(error => console.error('迁移后归档会话维护失败:', error));
    }
  }

  // 业务写路径守卫：用户经工作空间保存/重命名/删除简历时，若 Agent 持有该简历互斥锁则拒绝（Agent 的保存走简历端口，不受此守卫）。
  const guardedMethods = new Set(['UpsertResume', 'RenameResume', 'DeleteResume']);
  const guardedBusiness = new Proxy(host.business, {
    get(target: any, property: string | symbol) {
      if (typeof property === 'string' && guardedMethods.has(property)) {
        return async (...args: any[]) => {
          const resumeId = args[0]?.id ?? args[0];
          const lock = resumeLockStore.GetLock(resumeId);
          if (lock && lock.owner === 'agent') throw Object.assign(new Error('Agent is currently editing this resume.'), { code: 'RESOURCE_LOCKED' });
          return target[property](...args);
        };
      }
      return target[property];
    },
  });

  const Facade = (methods: string[]): any => {
    const service: Record<string, (...args: any[]) => any> = {};
    for (const method of methods) service[method] = (...args: any[]) => guardedBusiness[method](...args);
    return service;
  };

  const conversations = {
    ...Facade(['CreateConversation', 'RenameConversation', 'SetConversationPinned', 'AppendConversationMessages', 'CompleteConversationMessage', 'RemoveConversationMessage']),
    SetConversationArchived: (id: string, archived: boolean, revision?: number) => conversationRetention.SetConversationArchived(id, archived, revision),
    DeleteConversation: (id: string) => conversationRetention.DeleteConversation(id),
    DeleteArchivedConversations: (items: import('@avery/contracts').ArchivedConversationSelection[]) => conversationRetention.DeleteArchivedConversations(items),
  };
  const resumes = Facade(['UpsertResume', 'RenameResume', 'DeleteResume', 'GetResumeRevisions', 'GetResumeRevision', 'RestoreResumeRevision', 'DeleteResumeRevision']);
  const jobs = Facade(['UpsertJob', 'QueryJobs', 'SetJobFavorite', 'DeleteJob', 'DeleteJobs']);
  const applications = Facade(['UpsertApplication', 'MoveApplicationStatus', 'DeleteApplication']);
  const profiles = Facade(['GetProfiles', 'SaveProfiles', 'ReloadProfiles']);
  const settings = {
    GetStoredSettings: () => guardedBusiness.GetStoredSettings(),
    SaveSettings: async (nextSettings: any) => {
      AssertEvaluationDeveloperModePreserved(nextSettings, evaluationService.HasActiveRuns());
      return guardedBusiness.SaveSettings(nextSettings);
    },
  };
  const workspace = Facade(['GetStatus', 'LoadViewModel', 'ImportAttachment', 'CleanupAttachments', 'GetWorkspaceRecoveryStatus', 'RecoverWorkspaceOperations', 'GetDatabaseRecoveryStatus', 'RestoreLatestBackup', 'RestoreBackup', 'ExportRecoveryDiagnostic', 'CreateBackup']);
  // 恢复也可能替换业务数据库，不能与旧数据库上的删除/补清理交错。
  for (const method of ['RecoverWorkspaceOperations', 'RestoreLatestBackup', 'RestoreBackup']) {
    workspace[method] = async (...args: unknown[]) => {
      if (migrating) throw Object.assign(new Error('工作空间正在维护，请稍后重试。'), { code: 'WORKSPACE_BUSY' });
      migrating = true;
      try { await conversationRetention.Suspend(); return await guardedBusiness[method](...args); }
      finally {
        migrating = false; conversationRetention.Resume();
        void conversationRetention.Sweep().catch(error => console.error('恢复后归档会话维护失败:', error));
      }
    };
  }

  const backend = CreateBackend({
    container: {
      agent: agentRunService,
      developer: developerService,
      evaluation: evaluationService,
      cron: { RunDue: () => cronRunner.RunDue(), GetStatus: async () => ({ nextRunAt: (await host.business.GetEarliestCronRunAt())?.nextRunAt ?? null }) },
      conversations,
      resumes,
      jobs,
      jobCollection,
      applications,
      profiles,
      settings,
      workspace,
      desktop: {
        SelectProjectDirectory: async () => {
          const result = await desktop.Call('SelectProjectDirectory');
          if (!result) return null;
          const projectId = `proj-${randomUUID()}`;
          projectEnvironments.set(projectId, { path: result.path, name: result.name });
          return { projectId, name: result.name };
        },
        ExportResume: (resume: unknown, format: unknown) => desktop.Call('ExportResume', [{ workspacePath: currentWorkspacePath, resume, format }]),
        OpenResumeExportDirectory: () => desktop.Call('OpenResumeExportDirectory', [{ workspacePath: currentWorkspacePath }]),
        PreviewResumePdf: (resume: unknown) => desktop.Call('PreviewResumePdf', [{ resume }]),
      },
    },
    functionRoutes: { 'workspace:migrate': MigrateWorkspace },
    idempotencyStore: new IdempotencyStore(join(userDataPath, 'idempotency-replay.json')),
  });

  PostMessage({ kind: 'ready', pid: process.pid });
  // 外部客户端复用同一 Router、工作空间和幂等存储，不向渲染进程增加通用调用通道。
  const external = smoke ? undefined : (require('./modules/external/pipe') as typeof import('./modules/external/pipe')).StartExternalAccess(userDataPath,{
    workspace:()=>currentWorkspacePath,
    checkAvailable:async()=>{
      if (migrating || (await host.business.GetWorkspaceRecoveryStatus()).blocked) throw new Error('工作空间正在维护。');
    },
    command:async(channel,key,...args)=>{
      if (migrating || (key && (await host.business.GetWorkspaceRecoveryStatus()).blocked)) throw new Error('工作空间正在维护。');
      return backend.HandleCommand(channel,randomUUID(),key,...args);
    },
    changed:notifyWorkspaceChanged,
    createBrowser:async(engine,keepPage=true)=>{
      AssertCollectionBrowserAvailable();
      if (agent.IsBusy() || jobCollection.HasActiveBrowserTask()) throw new Error('浏览器正在使用中。');
      const { AgentBrowserRuntime }=require('./modules/browser/adapters/agent-browser-runtime') as typeof import('./modules/browser/adapters/agent-browser-runtime');
      const browser=new AgentBrowserRuntime({runtimeRoot:join(userDataPath,'agent-browser'),browserExtensionBridge,
        closeBridgeOnClose:false,externalBrowserPaths,resolveUploadFile:async()=>null});
      const settings=await host.business.GetStoredSettings();
      await browser.SetEngine(engine ?? settings?.browserEngine ?? 'edge');
      browser.SetCloseTaskTabs(!keepPage);
      return browser;
    },
  }).catch(()=>{ console.error('Avery 外部接口启动失败。'); return undefined; });
  conversationRetention.Start();
  setTimeout(() => { void guardedBusiness.CleanupAttachments().catch(() => undefined); }, 5000);

  // utilityProcess 子进程侧消息为 MessageEvent 包装（{ data, ports }），需解包后再按 kind 分发。
  parentPort.on('message', async (event: any) => {
    const raw = event;
    const message = raw?.data ?? raw;
    const typed = message;
    if (!typed || typeof typed.kind !== 'string') return;
    if (typed.kind === 'desktop-result') {
      return;
    }
    if (typed.kind === 'command') {
      try {
        const recoveryStatus = await host.business.GetWorkspaceRecoveryStatus();
        const recoveryCommands = new Set(['workspace:recover-operations', 'workspace:restore-latest-backup', 'workspace:restore-backup', 'workspace:export-recovery-diagnostic']);
        const recoveryBlocksWrite = recoveryStatus.blocked && !recoveryCommands.has(typed.channel) && !ReadOnlyChannels.has(typed.channel);
        if ((migrating && typed.channel !== 'workspace:migrate' && !ReadOnlyChannels.has(typed.channel)) || recoveryBlocksWrite) {
          PostMessage({ kind: 'result', requestId: typed.requestId, result: { ok: false, error: { code: 'WORKSPACE_BUSY', message: '工作空间正在迁移，请稍后重试。', retryable: true } } });
          return;
        }
        const args = Array.isArray(typed.payload) ? typed.payload : [typed.payload];
        if (typed.channel === 'evaluation:run-start' && jobCollection.HasActiveBrowserTask()) {
          PostMessage({ kind: 'result', requestId: typed.requestId, result: { ok: false, error: { code: 'RESOURCE_LOCKED', message: '岗位采集正在占用浏览器，请等待或取消后再运行测评。', retryable: true } } });
          return;
        }
        const result = await backend.HandleCommand(typed.channel, typed.requestId, typed.idempotencyKey, ...args);
        PostMessage({ kind: 'result', requestId: typed.requestId, result });
      } catch (error) {
        PostMessage({ kind: 'result', requestId: typed.requestId, result: { ok: false, error: { code: 'INTERNAL_ERROR', message: (error as Error)?.message || 'Backend command failed.', retryable: true } } });
      }
      return;
    }
    if (typed.kind === 'ping') {
      PostMessage({ kind: 'pong', seq: typed.seq });
      return;
    }
    if (typed.kind === 'shutdown') {
      await (await external)?.().catch(()=>undefined);
      await conversationRetention.Close();
      desktop.Close();
      cronRunner.Close();
      await jobCollection.Close();
      await evaluationService.Close();
      await agent.Close();
      host.Close();
      setTimeout(() => process.exit(0), 50);
    }
  });
}

Bootstrap().catch((error) => {
  console.error('Backend bootstrap failed:', error);
  PostMessage({ kind: 'backend-error', code: 'INTERNAL_ERROR', message: (error as Error)?.message || 'Backend bootstrap failed.' });
  setTimeout(() => process.exit(1), 100);
});
