import {
  ErrorCode, type ErrorCodeValue, type ResultEnvelope, type DesktopAgentBridge, type DesktopEvaluationBridge, type WorkspaceBridge, type SettingsDto, type WriteCommandOptions,
} from '@avery/contracts';

/** 统一业务错误：携带稳定错误码与可选诊断明细，页面只消费 code，不再解析异常字符串。 */
export class AppError extends Error {
  code: ErrorCodeValue;
  details?: unknown;

  constructor(code: ErrorCodeValue, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.details = details;
  }
}

/** 从同步抛出的异常中提取稳定错误码；后端业务错误已走结果信封，此处仅兜底携带结构 code 的异常。 */
function ExtractErrorCode(error: unknown): ErrorCodeValue {
  const code = error instanceof Error ? (error as { code?: unknown }).code : null;
  if (typeof code === 'string' && (Object.values(ErrorCode) as string[]).includes(code)) return code as ErrorCodeValue;
  return ErrorCode.INTERNAL_ERROR;
}

/** 统一桥接调用：后端已返回统一结果信封，这里只兜底同步抛出的异常，其余原样透传。 */
async function CallBridge<T>(call: () => Promise<T>): Promise<ResultEnvelope<T>> {
  try {
    const result = await call();
    if (result && typeof result === 'object' && 'ok' in result) return result as unknown as ResultEnvelope<T>;
    return { ok: true, data: result as T };
  } catch (error) {
    return { ok: false, error: { code: ExtractErrorCode(error), message: error instanceof Error ? error.message : '请求失败', retryable: false } };
  }
}

/** 从成功信封中取出数据；失败信封抛 AppError（携带 details 供恢复页识别后端状态），供 Mutation 统一处理错误码。接受已解包或未解包的信封。 */
export async function Unwrap<T>(envelope: ResultEnvelope<T> | Promise<ResultEnvelope<T>>): Promise<T> {
  const resolved = await envelope;
  if (!resolved.ok) throw new AppError(resolved.error.code, resolved.error.message, resolved.error.details);
  return resolved.data;
}

/** 只读访问 Agent Bridge；未在桌面客户端时抛统一业务错误。 */
function RequireAgent(): DesktopAgentBridge {
  if (!window.averyAgent) throw new AppError(ErrorCode.INTERNAL_ERROR, '请使用 Avery 桌面客户端启动。');
  return window.averyAgent;
}

/** 只读访问 Workspace Bridge；未在桌面客户端时抛统一业务错误。 */
function RequireWorkspace(): WorkspaceBridge {
  if (!window.averyWorkspace) throw new AppError(ErrorCode.INTERNAL_ERROR, '请使用 Avery 桌面客户端启动。');
  return window.averyWorkspace;
}

function RequireEvaluation(): DesktopEvaluationBridge {
  if (!window.averyEvaluation) throw new AppError(ErrorCode.INTERNAL_ERROR, '请使用 Avery 桌面客户端启动测评系统。');
  return window.averyEvaluation;
}

/**
 * 未经 Mutation 协调的单次写调用仍必须携带键，防止生产链路退回“无幂等”模式。
 * 自动重试路径由 useWorkspaceMutation 传入同一键；此兜底只适用于一次性调用。
 */
function ResolveWriteOptions(options?: WriteCommandOptions): WriteCommandOptions {
  return options?.idempotencyKey ? options : { idempotencyKey: crypto.randomUUID() };
}

/** 统一平台客户端：页面与 feature api 层访问桌面 Bridge 的唯一入口，全部返回统一结果信封。 */
export const platformClient = {
  desktop: {
    OpenEgoBrowserSetup: () => CallBridge(() => {
      if (!window.averyWindow?.OpenEgoBrowserSetup) throw new AppError(ErrorCode.INTERNAL_ERROR, '请重启 Avery 桌面客户端后接入 ego lite。');
      return Unwrap(window.averyWindow.OpenEgoBrowserSetup());
    }),
    /** 固定的扩展安装入口，不接受自定义 URL 或本地路径。 */
    OpenBrowserExtensionSetup: (engine: import('@avery/contracts').ExtensionBrowserEngine) => CallBridge(() => {
      if (!window.averyWindow?.OpenBrowserExtensionSetup) throw new AppError(ErrorCode.INTERNAL_ERROR, '请重启 Avery 桌面客户端后接入浏览器。');
      return Unwrap(window.averyWindow.OpenBrowserExtensionSetup(engine));
    }),
    /** 账户授权仅操作主进程持有的固定 MiMo 会话，不接收任意网址或登录凭据。 */
    ReadMimoAccountUsage: () => CallBridge(() => {
      if (!window.averyWindow?.ReadMimoAccountUsage) throw new AppError(ErrorCode.INTERNAL_ERROR, '请重启 Avery 后查看 MiMo 余额。');
      return Unwrap(window.averyWindow.ReadMimoAccountUsage());
    }),
    OpenMimoAccountLogin: () => CallBridge(() => {
      if (!window.averyWindow?.OpenMimoAccountLogin) throw new AppError(ErrorCode.INTERNAL_ERROR, '请重启 Avery 后登录 MiMo。');
      return Unwrap(window.averyWindow.OpenMimoAccountLogin());
    }),
    DisconnectMimoAccount: () => CallBridge(() => {
      if (!window.averyWindow?.DisconnectMimoAccount) throw new AppError(ErrorCode.INTERNAL_ERROR, '请重启 Avery 后断开 MiMo 授权。');
      return Unwrap(window.averyWindow.DisconnectMimoAccount());
    }),
    /** 主进程仅接受已知供应商 ID，禁止向系统传递任意 URL。 */
    OpenProviderDashboard: (provider: string) => CallBridge(() => {
      if (!window.averyWindow?.OpenProviderDashboard) throw new AppError(ErrorCode.INTERNAL_ERROR, '请重启 Avery 后查看供应商控制台。');
      return Unwrap(window.averyWindow.OpenProviderDashboard(provider));
    }),
    OpenJobLink: (url: string) => CallBridge(() => {
      if (!window.averyWindow?.OpenJobLink) throw new AppError(ErrorCode.INTERNAL_ERROR, '请重启 Avery 桌面客户端后打开岗位链接。');
      return Unwrap(window.averyWindow.OpenJobLink(url));
    }),
    /** 系统剪贴板走主进程写入，避免依赖被桌面权限策略禁止的网页 API。 */
    WriteClipboardText: (text: string) => CallBridge(() => {
      if (!window.averyWindow) throw new AppError(ErrorCode.INTERNAL_ERROR, '请使用 Avery 桌面客户端复制。');
      return Unwrap(window.averyWindow.WriteClipboardText(text));
    }),
  },
  agent: {
    RespondToInteraction: (response: import('@avery/contracts').AgentInteractionResponse) => CallBridge(() => RequireAgent().RespondToInteraction(response)),
    Configure: (config: Parameters<DesktopAgentBridge['Configure']>[0]) => CallBridge(() => RequireAgent().Configure(config)),
    TestConnection: (config: Parameters<DesktopAgentBridge['TestConnection']>[0]) => CallBridge(() => RequireAgent().TestConnection(config)),
    GetBalance: () => CallBridge(() => RequireAgent().GetBalance()),
    GetProviderUsage: () => CallBridge(() => RequireAgent().GetProviderUsage()),
    GetModels: (provider?: Parameters<DesktopAgentBridge['GetModels']>[0]) => CallBridge(() => RequireAgent().GetModels(provider)),
    GetProviderCatalog: () => CallBridge(() => RequireAgent().GetProviderCatalog()),
    GetModelConfiguration: (input: Parameters<DesktopAgentBridge['GetModelConfiguration']>[0]) => CallBridge(() => RequireAgent().GetModelConfiguration(input)),
    SaveModelConfiguration: (input: Parameters<DesktopAgentBridge['SaveModelConfiguration']>[0]) => CallBridge(() => RequireAgent().SaveModelConfiguration(input)),
    GetGoalModelTiers: () => CallBridge(() => RequireAgent().GetGoalModelTiers()),
    SaveGoalModelTiers: (input: Parameters<DesktopAgentBridge['SaveGoalModelTiers']>[0]) => CallBridge(() => RequireAgent().SaveGoalModelTiers(input)),
    ChangeGoal: (input: Parameters<DesktopAgentBridge['ChangeGoal']>[0]) => CallBridge(() => RequireAgent().ChangeGoal(input)),
    Send: (request: Parameters<DesktopAgentBridge['Send']>[0]) => CallBridge(() => RequireAgent().Send(request)),
    Cancel: (requestId: string) => CallBridge(() => RequireAgent().Cancel(requestId)),
    UpdateConfirmationMode: (requestId: string, confirmationMode: Parameters<DesktopAgentBridge['UpdateConfirmationMode']>[1]) => CallBridge(() => RequireAgent().UpdateConfirmationMode(requestId, confirmationMode)),
    UpdateReasoningEffort: (sessionId: string, reasoningEffort: Parameters<DesktopAgentBridge['UpdateReasoningEffort']>[1]) => CallBridge(() => RequireAgent().UpdateReasoningEffort(sessionId, reasoningEffort)),
    ConfirmResumeEdit: (confirmationId: string, accepted: boolean) => CallBridge(() => RequireAgent().ConfirmResumeEdit(confirmationId, accepted)),
    ConfirmCronTask: (confirmationId: string, accepted: boolean) => CallBridge(() => RequireAgent().ConfirmCronTask(confirmationId, accepted)),
    ListCronTasks: () => CallBridge(() => RequireAgent().ListCronTasks()),
    CreateManualCronTask: (...args: Parameters<DesktopAgentBridge['CreateManualCronTask']>) => CallBridge(() => RequireAgent().CreateManualCronTask(...args)),
    UpdateManagedCronTask: (...args: Parameters<DesktopAgentBridge['UpdateManagedCronTask']>) => CallBridge(() => RequireAgent().UpdateManagedCronTask(...args)),
    DeleteManagedCronTask: (...args: Parameters<DesktopAgentBridge['DeleteManagedCronTask']>) => CallBridge(() => RequireAgent().DeleteManagedCronTask(...args)),
    ConfirmBrowserAction: (confirmationId: string, accepted: boolean, sessionId: string) => CallBridge(() => RequireAgent().ConfirmBrowserAction(confirmationId, accepted, sessionId)),
    GetBrowserRuntimeStatus: (probeConnection = false) => CallBridge(() => RequireAgent().GetBrowserRuntimeStatus(probeConnection)),
    AcquireResumeEditLock: (resumeId: string) => CallBridge(() => RequireAgent().AcquireResumeEditLock(resumeId)),
    ReleaseResumeEditLock: (resumeId: string) => CallBridge(() => RequireAgent().ReleaseResumeEditLock(resumeId)),
    GetStatus: () => CallBridge(() => RequireAgent().GetStatus()),
    GetObservability: () => CallBridge(() => RequireAgent().GetObservability()),
    GetTraceEvents: (requestId: string) => CallBridge(() => RequireAgent().GetTraceEvents(requestId)),
    DeleteTraces: (sessionIds: string[]) => CallBridge(() => RequireAgent().DeleteTraces(sessionIds)),
    SetTraceRetention: (value: number) => CallBridge(() => RequireAgent().SetTraceRetention(value)),
    ClearObservability: () => CallBridge(() => RequireAgent().ClearObservability()),
    ReloadSession: (sessionId: string) => CallBridge(() => RequireAgent().ReloadSession(sessionId)),
    CompactSession: (input: Parameters<DesktopAgentBridge['CompactSession']>[0]) => CallBridge(() => RequireAgent().CompactSession(input)),
    GetCommandSkills: (input: Parameters<DesktopAgentBridge['GetCommandSkills']>[0]) => CallBridge(() => RequireAgent().GetCommandSkills(input)),
    SelectProjectDirectory: () => CallBridge(() => RequireAgent().SelectProjectDirectory()),
    GetSessionAssistantState: (sessionId: string) => CallBridge(() => RequireAgent().GetSessionAssistantState(sessionId)),
    ReadConversationResource: (sessionId: string, resource: import('@avery/contracts').ConversationResource) => CallBridge(() => RequireAgent().ReadConversationResource(sessionId, resource)),
    GetSessionScenes: () => CallBridge(() => RequireAgent().GetSessionScenes()),
    BindProjectEnvironment: (sessionId: string, projectId: string) => CallBridge(() => RequireAgent().BindProjectEnvironment(sessionId, projectId)),
    GetModuleConfiguration: () => CallBridge(() => RequireAgent().GetModuleConfiguration()),
    SelectModuleDirectory: () => CallBridge(() => RequireAgent().SelectModuleDirectory()),
    ResetModules: () => CallBridge(() => RequireAgent().ResetModules()),
    OnStream: (listener: Parameters<DesktopAgentBridge['OnStream']>[0]) => RequireAgent().OnStream(listener),
  },
  workspace: {
    QueryJobs: (query: Parameters<WorkspaceBridge['QueryJobs']>[0]) => CallBridge(() => RequireWorkspace().QueryJobs(query)),
    ListRecruitmentSources: () => CallBridge(() => RequireWorkspace().ListRecruitmentSources()),
    SetRecruitmentSourceEnabled: (id: string, enabled: boolean, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().SetRecruitmentSourceEnabled(id, enabled, ResolveWriteOptions(options))),
    StartJobCollection: (input: Parameters<WorkspaceBridge['StartJobCollection']>[0], options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().StartJobCollection(input, ResolveWriteOptions(options))),
    QueryCandidates: (query: Parameters<WorkspaceBridge['QueryCandidates']>[0]) => CallBridge(() => RequireWorkspace().QueryCandidates(query)),
    GetJobCollectionTask: (id?: string) => CallBridge(() => RequireWorkspace().GetJobCollectionTask(id)),
    CancelJobCollection: (id: string, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().CancelJobCollection(id, ResolveWriteOptions(options))),
    GetStatus: () => CallBridge(() => RequireWorkspace().GetStatus()),
    GetViewModel: () => CallBridge(() => RequireWorkspace().GetViewModel()),
    GetSettings: () => CallBridge(() => RequireWorkspace().GetSettings()),
    SaveSettings: (settings: Partial<SettingsDto>, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().SaveSettings(settings, ResolveWriteOptions(options))),
    CreateConversation: (conversation: { id: string; title: string; scenarioId?: 'default' | 'application'; projectId?: string; projectName?: string }, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().CreateConversation(conversation, ResolveWriteOptions(options))),
    RenameConversation: (id: string, title: string, expectedRevision?: number, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().RenameConversation(id, title, expectedRevision, ResolveWriteOptions(options))),
    SetConversationPinned: (id: string, pinned: boolean, expectedRevision?: number, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().SetConversationPinned(id, pinned, expectedRevision, ResolveWriteOptions(options))),
    SetConversationArchived: (id: string, archived: boolean, expectedRevision?: number, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().SetConversationArchived(id, archived, expectedRevision, ResolveWriteOptions(options))),
    DeleteConversation: (id: string, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().DeleteConversation(id, ResolveWriteOptions(options))),
    DeleteArchivedConversations: (items: import('@avery/contracts').ArchivedConversationSelection[], options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().DeleteArchivedConversations(items, ResolveWriteOptions(options))),
    OnConversationsChanged: (listener: () => void) => RequireWorkspace().OnConversationsChanged(listener),
    AppendConversationMessages: (conversationId: string, messages: Parameters<WorkspaceBridge['AppendConversationMessages']>[1], options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().AppendConversationMessages(conversationId, messages, ResolveWriteOptions(options))),
    CompleteConversationMessage: (conversationId: string, messageId: string, content: string, thinkingContent?: string, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().CompleteConversationMessage(conversationId, messageId, content, thinkingContent, ResolveWriteOptions(options))),
    RemoveConversationMessage: (conversationId: string, messageId: string, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().RemoveConversationMessage(conversationId, messageId, ResolveWriteOptions(options))),
    UpsertResume: (resume: Parameters<WorkspaceBridge['UpsertResume']>[0], expectedRevision?: number, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().UpsertResume(resume, expectedRevision, ResolveWriteOptions(options))),
    RenameResume: (id: string, name: string, expectedRevision?: number, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().RenameResume(id, name, expectedRevision, ResolveWriteOptions(options))),
    DeleteResume: (id: string, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().DeleteResume(id, ResolveWriteOptions(options))),
    UpsertJob: (job: Parameters<WorkspaceBridge['UpsertJob']>[0], expectedRevision?: number, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().UpsertJob(job, expectedRevision, ResolveWriteOptions(options))),
    SetJobFavorite: (id: string, favorite: boolean, expectedRevision?: number, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().SetJobFavorite(id, favorite, expectedRevision, ResolveWriteOptions(options))),
    DeleteJob: (id: string, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().DeleteJob(id, ResolveWriteOptions(options))),
    DeleteJobs: (ids: string[], options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().DeleteJobs(ids, ResolveWriteOptions(options))),
    UpsertApplication: (application: Parameters<WorkspaceBridge['UpsertApplication']>[0], expectedRevision?: number, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().UpsertApplication(application, expectedRevision, ResolveWriteOptions(options))),
    MoveApplicationStatus: (id: string, status: string, expectedRevision?: number, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().MoveApplicationStatus(id, status, expectedRevision, ResolveWriteOptions(options))),
    DeleteApplication: (id: string, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().DeleteApplication(id, ResolveWriteOptions(options))),
    GetProfiles: () => CallBridge(() => RequireWorkspace().GetProfiles()),
    SaveProfiles: (items: Parameters<WorkspaceBridge['SaveProfiles']>[0], force?: boolean, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().SaveProfiles(items, force, ResolveWriteOptions(options))),
    ReloadProfiles: () => CallBridge(() => RequireWorkspace().ReloadProfiles()),
    ImportAttachment: (file: File, mimeType: string, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().ImportAttachment(file, mimeType, ResolveWriteOptions(options))),
    CleanupAttachments: (options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().CleanupAttachments(ResolveWriteOptions(options))),
    GetRecoveryStatus: () => CallBridge(() => RequireWorkspace().GetRecoveryStatus()),
    RecoverOperations: (options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().RecoverOperations(ResolveWriteOptions(options))),
    GetDatabaseRecoveryStatus: () => CallBridge(() => RequireWorkspace().GetDatabaseRecoveryStatus()),
    RestoreLatestBackup: (options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().RestoreLatestBackup(ResolveWriteOptions(options))),
    RestoreBackup: (backupId: string, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().RestoreBackup(backupId, ResolveWriteOptions(options))),
    ExportRecoveryDiagnostic: (options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().ExportRecoveryDiagnostic(ResolveWriteOptions(options))),
    CreateBackup: (options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().CreateBackup(ResolveWriteOptions(options))),
    GetResumeRevisions: (resumeId: string) => CallBridge(() => RequireWorkspace().GetResumeRevisions(resumeId)),
    GetResumeRevision: (resumeId: string, revisionId: string) => CallBridge(() => RequireWorkspace().GetResumeRevision(resumeId, revisionId)),
    RestoreResumeRevision: (resumeId: string, revisionId: string, expectedRevision?: number, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().RestoreResumeRevision(resumeId, revisionId, expectedRevision, ResolveWriteOptions(options))),
    DeleteResumeRevision: (resumeId: string, revisionId: string, options?: WriteCommandOptions) => CallBridge(() => RequireWorkspace().DeleteResumeRevision(resumeId, revisionId, ResolveWriteOptions(options))),
    ExportResume: (resume: import('@avery/contracts').ResumeDocumentInput, format: 'html' | 'pdf' | 'docx' | 'png') => CallBridge(() => RequireWorkspace().ExportResume(resume, format)),
    OpenResumeExportDirectory: () => CallBridge(() => {
      const workspace = RequireWorkspace();
      if (!workspace.OpenResumeExportDirectory) throw new AppError(ErrorCode.INTERNAL_ERROR, '请重启 Avery 后打开简历导出文件夹。');
      return workspace.OpenResumeExportDirectory();
    }),
    PreviewResumePdf: (resume: import('@avery/contracts').ResumeDocumentInput) => CallBridge(() => RequireWorkspace().PreviewResumePdf(resume)),
    Migrate: () => CallBridge(() => RequireWorkspace().Migrate()),
  },
  evaluation: {
    PreviewDatasetImport: (id: string, jsonl: string) => CallBridge(() => RequireEvaluation().PreviewDatasetImport(id, jsonl)),
    CreateProject: (input: Parameters<DesktopEvaluationBridge['CreateProject']>[0]) => CallBridge(() => RequireEvaluation().CreateProject(input)),
    UpdateProject: (id: string, input: Parameters<DesktopEvaluationBridge['UpdateProject']>[1], revision: number) => CallBridge(() => RequireEvaluation().UpdateProject(id, input, revision)),
    ReadProject: (id: string) => CallBridge(() => RequireEvaluation().ReadProject(id)),
    ListProjects: () => CallBridge(() => RequireEvaluation().ListProjects()),
    DeleteProject: (id: string) => CallBridge(() => RequireEvaluation().DeleteProject(id)),
    PreviewProject: (id: string) => CallBridge(() => RequireEvaluation().PreviewProject(id)),
    ImportDataset: (id: string, jsonl: string, rubric: string, revision: number) => CallBridge(() => RequireEvaluation().ImportDataset(id, jsonl, rubric, revision)),
    ListDatasetVersions: (id: string) => CallBridge(() => RequireEvaluation().ListDatasetVersions(id)),
    SelectDatasetVersion: (id: string, version: string, revision: number) => CallBridge(() => RequireEvaluation().SelectDatasetVersion(id, version, revision)),
    DeleteDatasetVersion: (id: string, version: string, revision: number) => CallBridge(() => RequireEvaluation().DeleteDatasetVersion(id, version, revision)),
    ValidateProject: (id: string) => CallBridge(() => RequireEvaluation().ValidateProject(id)),
    StartRun: (id: string, candidateId?: string) => CallBridge(() => RequireEvaluation().StartRun(id, candidateId)),
    CancelRun: (id: string) => CallBridge(() => RequireEvaluation().CancelRun(id)),
    ReadRun: (id: string) => CallBridge(() => RequireEvaluation().ReadRun(id)),
    ListRuns: (projectId?: string) => CallBridge(() => RequireEvaluation().ListRuns(projectId)),
    ReadCaseResult: (id: string) => CallBridge(() => RequireEvaluation().ReadCaseResult(id)),
    CompareRuns: (left: string, right: string) => CallBridge(() => RequireEvaluation().CompareRuns(left, right)),
    OnEvent: (listener: Parameters<DesktopEvaluationBridge['OnEvent']>[0]) => RequireEvaluation().OnEvent(listener),
  },
};

/**
 * 编译期契约门禁：新增 Bridge 方法时，Renderer 平台客户端必须同步提供封装。
 * 这里仅校验方法名；参数与返回值由每个调用点的 WorkspaceBridge/DesktopAgentBridge 类型继续校验。
 */
const bridgeClientCompleteness: {
  agent: Record<keyof DesktopAgentBridge, unknown>;
  workspace: Record<keyof WorkspaceBridge, unknown>;
  evaluation: Record<keyof DesktopEvaluationBridge, unknown>;
} = platformClient;
void bridgeClientCompleteness;

/** 判断当前页面是否由带安全桥接的桌面客户端承载。 */
export function IsDesktopClientAvailable() {
  return Boolean(window.averyAgent);
}
