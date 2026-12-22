import type {
  ApplicationDto, AttachmentDto, ChatMessageInput, ConversationDto, JobDto, ProfileItemDto, ArchivedConversationSelection, ArchivedConversationDeleteResult,
  ResumeDto, ResumeRevisionDocumentDto, ResumeRevisionDto, SettingsDto, WorkspaceStatusDto, WorkspaceViewModel,
} from './dto';
import type { WriteCommandOptions } from './envelope';
import type { DesktopEvaluationBridge } from './evaluation';
import type { CreateManualCronTaskInput, CronTaskDto, CronTaskListItem, UpdateCronTaskInput } from './cron-task';
import type { JobQueryInput, JobQueryResult } from './job-query';
import type { CandidatePage, CandidateQuery, JobCollectionInput, JobCollectionTask, RecruitmentSource } from './job-collection';

/** Agent 确认级别；完全信任仍受场景白名单、Schema、资源授权与幂等约束。 */
export type ConfirmationMode = 'always_confirm' | 'allow_low_risk' | 'fully_trusted';

/** 会话级思考强度；Provider 会按模型官方规则映射实际 effort。 */
export type ReasoningEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** Agent 请求的显式窄字段：确认模式、附件、项目与技能选择；简历只能由模型通过 ReadResume 渐进读取和绑定。 */
export interface AgentSendRequest {
  requestId: string;
  sessionId: string;
  content: string;
  model?: string;
  /** 请求级 Provider；与 model 一起按会话持久化并在 Run 创建时冻结。 */
  provider?: 'DeepSeek' | 'Z.AI' | 'MIMO' | '自定义';
  /** 请求级思考强度；缺省恢复会话值，旧会话默认 medium。 */
  reasoningEffort?: ReasoningEffort;
  /** 请求级确认模式；缺省由后端场景默认。 */
  confirmationMode?: ConfirmationMode;
  attachments?: Array<{ name: string; path: string }>;
  projectId?: string;
  /** 会话首次发送时冻结场景；后续不得在同一会话切换。 */
  scenarioId?: 'default' | 'application';
  /** 用户从命令面板明确选择的 Skill；宿主只接受本会话冻结快照内且场景允许的技能。 */
  selectedSkillId?: string;
  /** 目标只由明确的用户发送动作创建或恢复，工具和后台任务不能启动。 */
  goal?: 'start' | 'continue';
  /** 面板继续绑定其所显示的目标运行，防止迟到的点击恢复别的目标。 */
  goalRequestId?: string;
}

export type AgentGoalState = import('@avery/agent-sdk').GoalProgress;

export interface BrowserActionState {
  confirmationId?: string;
  proposalId?: string;
  toolName?: string;
  summary?: string;
  url?: string;
  risk?: 'low' | 'medium' | 'high';
  status?: 'rejected' | 'succeeded' | 'failed' | 'status_unknown' | 'user_action_required';
  message?: string;
  data?: unknown;
  receipt?: { receiptId: string; toolDefinitionId: string; resourceIds: string[]; idempotencyKey?: string };
}

export interface BrowserTaskCleanupOutcome {
  status: 'confirmed' | 'status_unknown' | 'failed';
  browserTaskId: string | null;
  code?: string;
  message?: string;
  closedTabs: number;
  /** 任务权限已收回、交还用户的页面数量。 */
  retainedTabs?: number;
  unknownTabs: number | null;
}

export interface AgentBrowserRuntimeStatus {
  available: boolean;
  running: boolean;
  pageRevision: number;
  state: 'not_installed' | 'stopped' | 'ready' | 'unhealthy';
  message?: string;
  currentUrl?: string;
  engine: 'chrome' | 'edge' | 'ego';
}

/** Agent 流式事件：preload 单通道 `agent:stream` 的全部事件类型。 */
export interface AgentStreamEvent {
  /** 面向用户的过程事件与宿主确认后的完整投影，不含原始工具参数。 */
  activity?: import('@avery/agent-sdk').ConversationActivity;
  presentation?: import('@avery/agent-sdk').ConversationPresentation;
  goal?: AgentGoalState;
  type: import('@avery/agent-sdk').AgentStreamEvent['type'];
  requestId?: string;
  sessionId?: string;
  delta?: string;
  content?: string;
  thinkingContent?: string;
  message?: string;
  resumeId?: string;
  resumeName?: string;
  reason?: string;
  task?: { id: string; title: string; description: string; status: string };
  confirmationId?: string;
  questions?: Array<{ id: string; question: string; options: string[] }>;
  browserAction?: BrowserActionState;
  cleanupOutcomes?: BrowserTaskCleanupOutcome[];
  cronTask?: { id?: string; title?: string; message?: string; scenarioId?: 'default' | 'application'; schedule?: unknown; state?: string; summary?: string };
}

/** Agent 模型配置：API Key 仅经 IPC 进入主进程 safeStorage。 */
export interface AgentConfiguration {
  provider: 'DeepSeek' | 'Z.AI' | 'MIMO' | '自定义';
  apiKey: string;
  baseUrl: string;
  model: string;
  contextLength: string;
  contextLimitMode?: 'default' | 'custom';
  compressionThreshold: number;
  thinkingEnabled: boolean;
}

/** Agent 运行指标：供开发者界面展示脱敏后的 Usage 与日志。 */
export interface AgentObservability {
  configured: boolean;
  model: string;
  historySessions: number;
  taskCount: number;
  contextUsage: { inputTokens: number; contextLimit: number; compressionCount: number; compressionThreshold: number };
  logs: Array<{ time: string; level: 'INFO' | 'WARN' | 'ERROR'; event: string; detail: string }>;
  traces: Array<{ requestId: string; sessionId: string; model: string; state: string; summary: string; createdAt: number; completedAt: number | null; eventCount: number; usage: { source: 'provider' | 'unavailable'; promptTokens: number; completionTokens: number; totalTokens: number; cachedInputTokens: number; reportedRequestCount: number; unreportedRequestCount: number } }>;
}

/** 单会话的助手运行状态；用于恢复输入栏 usage、模型与确认权限，不含真实路径或凭据。 */
export interface AgentSessionAssistantState {
  goal?: AgentGoalState;
  /** 同一会话的 Todo 与待处理交互；重进页面时恢复，不读取其它会话。 */
  tasks?: Array<{ id: string; title: string; description: string; status: string }>;
  pendingEvents?: AgentStreamEvent[];
  activeRequestId?: string;
  usage: {
    inputTokens: number;
    contextLimit: number;
    compressionCount: number;
    compressionThreshold: number;
    /** 手动压缩后尚无业务请求的真实输入测量；累计 usage 仍是 Provider 事实。 */
    contextPending?: boolean;
    source: 'actual' | 'unavailable' | 'legacy_estimate';
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    cachedInputTokens: number;
    reportedRequestCount: number;
    unreportedRequestCount: number;
  };
  project: { projectId: string | null; name: string } | null;
  scenarioId: 'default' | 'application';
  /** 经当前 Provider 校验后的会话模型；失效值已回退。 */
  model: string;
  provider: 'DeepSeek' | 'Z.AI' | 'MIMO' | '自定义';
  /** 会话级确认策略；不扩展场景、工具或资源授权边界。 */
  confirmationMode: ConfirmationMode;
  /** 会话级思考强度；切换会话或重启应用后从 Backend 快照恢复。 */
  reasoningEffort: ReasoningEffort;
}

/** 高级用户模块配置只返回目录掩码和校验状态，绝不向 Renderer 暴露绝对路径。 */
export interface AgentModuleConfiguration {
  enabled: boolean;
  trusted: boolean;
  status: 'default' | 'active' | 'blocked';
  directoryName: string | null;
  error?: string;
  modules: Array<{ slot: string; name: string; version: string; sdkVersion: string; capabilities: string[] }>;
}

/** Agent Trace 事件：开发者模式只读。 */
export interface AgentTraceEvent {
  ordinal: number;
  eventType: string;
  payload: unknown;
  tokenCount: number;
  createdAt: number;
}

/** preload `averyAgent` 命名空间的类型化 Bridge 接口。 */
export interface DesktopAgentBridge {
  /** 读取或显式刷新目录后的模型能力；返回脱敏生效值和个人覆盖，未知模型不推断视觉能力。 */
  GetModelConfiguration: (input: import('./model-configuration').GetModelConfigurationInput) => Promise<import('./model-configuration').ResolvedModelConfiguration>;
  /** 原子保存单模型个人覆盖；revision 冲突时拒绝覆盖其他窗口的更新。 */
  SaveModelConfiguration: (input: import('./model-configuration').SaveModelConfigurationInput) => Promise<import('./model-configuration').ResolvedModelConfiguration>;
  GetGoalModelTiers: () => Promise<import('./model-configuration').GoalModelTiersConfiguration>;
  SaveGoalModelTiers: (input: import('./model-configuration').SaveGoalModelTiersInput) => Promise<import('./model-configuration').GoalModelTiersConfiguration>;
  ChangeGoal: (input: import('./write-schemas').AgentGoalChange) => Promise<{ goal?: AgentGoalState }>;
  Configure: (config: AgentConfiguration) => Promise<{ configured: boolean }>;
  TestConnection: (config: AgentConfiguration) => Promise<{ connected: boolean }>;
  GetBalance: () => Promise<{ available: boolean; balances: Array<{ currency: string; totalBalance: string }> }>;
  /** 读取全部已配置供应商的账户用量；凭据仅在后端使用。 */
  GetProviderUsage: () => Promise<import('@avery/agent-sdk').ProviderUsageSnapshot>;
  /** 读取指定 Provider 凭据可访问的模型列表（DeepSeek / MiMo 走官方 GET /models 同步）；provider 回执用于确认结果来源，凭据不会离开主进程。缺省查询 DeepSeek。 */
  GetModels: (provider?: 'DeepSeek' | 'Z.AI' | 'MIMO' | '自定义') => Promise<{ provider: 'DeepSeek' | 'Z.AI' | 'MIMO' | '自定义'; models: string[]; modelConfigurations?: import('./model-configuration').ResolvedModelConfiguration[] }>;
  /** 返回所有已配置 Provider 及其可选模型，不暴露 API Key。 */
  GetProviderCatalog: () => Promise<{ providers: Array<{ provider: 'DeepSeek' | 'Z.AI' | 'MIMO' | '自定义'; configured: boolean; model: string; models: string[]; baseUrl: string; contextLimit: number; contextLimitMode: 'default' | 'custom'; compressionThreshold: number; thinkingEnabled: boolean; modelConfigurations?: import('./model-configuration').ResolvedModelConfiguration[] }> }>;
  Send: (request: AgentSendRequest) => Promise<{ accepted: boolean }>;
  /** 结构化审批/答案提交；宿主负责原 Run 的结果落盘和恢复，不产生合成用户消息。 */
  RespondToInteraction: (response: import('./agent-interaction').AgentInteractionResponse) => Promise<{ accepted: boolean; requestId: string; replayed?: boolean }>;
  Cancel: (requestId: string) => Promise<{ cancelled: boolean }>;
  UpdateConfirmationMode: (requestId: string, confirmationMode: ConfirmationMode) => Promise<{ updated: boolean; confirmationMode?: ConfirmationMode; reason?: string }>;
  UpdateReasoningEffort: (sessionId: string, reasoningEffort: ReasoningEffort) => Promise<{ updated: boolean; reasoningEffort: ReasoningEffort }>;
  ConfirmResumeEdit: (confirmationId: string, accepted: boolean) => Promise<{ applied: boolean }>;
  ConfirmCronTask: (confirmationId: string, accepted: boolean) => Promise<{ created: boolean; task?: unknown }>;
  ListCronTasks: () => Promise<CronTaskListItem[]>;
  CreateManualCronTask: (input: CreateManualCronTaskInput, options?: WriteCommandOptions) => Promise<CronTaskDto>;
  UpdateManagedCronTask: (input: UpdateCronTaskInput, expectedRevision: number, options?: WriteCommandOptions) => Promise<CronTaskDto>;
  DeleteManagedCronTask: (id: string, expectedRevision: number, options?: WriteCommandOptions) => Promise<{ id: string; deleted: boolean }>;
  ConfirmBrowserAction: (confirmationId: string, accepted: boolean, sessionId: string) => Promise<BrowserActionState>;
  GetBrowserRuntimeStatus: (probeConnection?: boolean) => Promise<AgentBrowserRuntimeStatus>;
  /** 用户开始编辑简历前获取互斥锁；Agent 占用时返回未获取及原因。 */
  AcquireResumeEditLock: (resumeId: string) => Promise<{ acquired: boolean; reason?: string }>;
  /** 用户保存或取消编辑后释放简历锁。 */
  ReleaseResumeEditLock: (resumeId: string) => Promise<{ released: boolean }>;
  GetStatus: () => Promise<{
    configured: boolean;
    provider: string;
    model: string;
    baseUrl?: string;
    contextLimit?: number;
    contextLimitMode?: 'default' | 'custom';
    compressionThreshold?: number;
  }>;
  GetObservability: () => Promise<AgentObservability>;
  GetTraceEvents: (requestId: string) => Promise<AgentTraceEvent[]>;
  /** 按会话删除其全部 Trace 索引和事件，不影响日志与会话业务数据。 */
  DeleteTraces: (sessionIds: string[]) => Promise<{ deleted: number }>;
  SetTraceRetention: (value: number) => Promise<{ traceRetention: number }>;
  ClearObservability: () => Promise<{ cleared: boolean }>;
  ReloadSession: (sessionId: string) => Promise<{ reloaded: boolean; sessionRevision?: number; reason?: string }>;
  /** 空闲会话的上下文操作；原始 instructions 仅用于翻译，不直接交给摘要模型。 */
  CompactSession: (input: { requestId: string; sessionId: string; instructions?: string; provider?: AgentSendRequest['provider']; model?: string; reasoningEffort?: ReasoningEffort }) => Promise<{ compacted: boolean; beforeTokens: number; afterTokens: number; summary?: string }>;
  /** 仅返回当前场景可用的技能索引，不暴露正文、资源路径或其他会话信息。 */
  GetCommandSkills: (input: { sessionId?: string; scenarioId: 'default' | 'application' }) => Promise<Array<{ id: string; name: string; description: string }>>;
  SelectProjectDirectory: () => Promise<{ projectId: string; name: string } | null>;
  /** 按会话读取 usage、项目环境、模型与确认权限；绝不暴露项目绝对路径或凭据。 */
  GetSessionAssistantState: (sessionId: string) => Promise<AgentSessionAssistantState>;
  /** 只预览当前会话已落库的资源；禁止把任意路径作为输入。 */
  ReadConversationResource: (sessionId: string, resource: import('@avery/agent-sdk').ConversationResource) => Promise<import('./dto').ConversationResourceView>;
  /** 批量读取会话场景映射；未记录场景的会话不在返回值中，渲染层按默认场景处理。 */
  GetSessionScenes: () => Promise<Record<string, 'default' | 'application'>>;
  /** 将已由原生选择器授权的项目环境立即绑定到会话。 */
  BindProjectEnvironment: (sessionId: string, projectId: string) => Promise<AgentSessionAssistantState['project']>;
  GetModuleConfiguration: () => Promise<AgentModuleConfiguration>;
  SelectModuleDirectory: () => Promise<AgentModuleConfiguration>;
  ResetModules: () => Promise<AgentModuleConfiguration>;
  OnStream: (listener: (event: AgentStreamEvent) => void) => () => void;
}

/** preload `averyWorkspace` 命名空间的类型化 Bridge 接口；形状与当前实现保持一致。 */
export interface WorkspaceBridge {
  GetStatus: () => Promise<WorkspaceStatusDto>;
  GetViewModel: () => Promise<WorkspaceViewModel>;
  GetSettings: () => Promise<Partial<SettingsDto>>;
  SaveSettings: (settings: Partial<SettingsDto>, options?: WriteCommandOptions) => Promise<{ saved: boolean }>;
  CreateConversation: (conversation: { id: string; title: string; scenarioId?: 'default' | 'application'; projectId?: string; projectName?: string }, options?: WriteCommandOptions) => Promise<ConversationDto>;
  SetConversationPinned: (id: string, pinned: boolean, expectedRevision?: number, options?: WriteCommandOptions) => Promise<{ id: string; pinned: boolean; revision: number }>;
  SetConversationArchived: (id: string, archived: boolean, expectedRevision?: number, options?: WriteCommandOptions) => Promise<{ id: string; archived: boolean; revision: number; archivedAt: number | null; autoDeleteAt: number | null }>;
  DeleteArchivedConversations: (items: ArchivedConversationSelection[], options?: WriteCommandOptions) => Promise<ArchivedConversationDeleteResult>;
  OnConversationsChanged: (listener: () => void) => () => void;
  RenameConversation: (id: string, title: string, expectedRevision?: number, options?: WriteCommandOptions) => Promise<{ id: string; title: string; revision: number }>;
  DeleteConversation: (id: string, options?: WriteCommandOptions) => Promise<{ id: string }>;
  AppendConversationMessages: (conversationId: string, messages: ChatMessageInput[], options?: WriteCommandOptions) => Promise<{ conversationId: string; count: number }>;
  CompleteConversationMessage: (conversationId: string, messageId: string, content: string, thinkingContent?: string, options?: WriteCommandOptions) => Promise<{ conversationId: string; messageId: string }>;
  RemoveConversationMessage: (conversationId: string, messageId: string, options?: WriteCommandOptions) => Promise<{ conversationId: string; messageId: string }>;
  UpsertResume: (resume: ResumeDto, expectedRevision?: number, options?: WriteCommandOptions) => Promise<{ id: string; revision: number }>;
  RenameResume: (id: string, name: string, expectedRevision?: number, options?: WriteCommandOptions) => Promise<{ id: string; name: string; revision: number }>;
  DeleteResume: (id: string, options?: WriteCommandOptions) => Promise<{ id: string }>;
  UpsertJob: (job: JobDto, expectedRevision?: number, options?: WriteCommandOptions) => Promise<{ id: string; revision: number }>;
  /** 查询岗位库当前页；条件、排序和总数均由业务 Worker 计算。 */
  QueryJobs: (query: JobQueryInput) => Promise<JobQueryResult>;
  /** 只读候选池，按任务或跨任务分页，取消保留已确认批次。 */
  QueryCandidates: (query: CandidateQuery) => Promise<CandidatePage>;
  ListRecruitmentSources: () => Promise<RecruitmentSource[]>;
  SetRecruitmentSourceEnabled: (sourceId: string, enabled: boolean, options?: WriteCommandOptions) => Promise<RecruitmentSource>;
  StartJobCollection: (input: JobCollectionInput, options?: WriteCommandOptions) => Promise<JobCollectionTask>;
  GetJobCollectionTask: (taskId?: string) => Promise<JobCollectionTask | null>;
  CancelJobCollection: (taskId: string, options?: WriteCommandOptions) => Promise<JobCollectionTask>;
  SetJobFavorite: (id: string, favorite: boolean, expectedRevision?: number, options?: WriteCommandOptions) => Promise<{ id: string; isFavorite: boolean; revision: number }>;
  DeleteJob: (id: string, options?: WriteCommandOptions) => Promise<{ id: string }>;
  /** 批量逻辑删除明确选中的岗位；单次最多 10000 个，不删除关联投递记录。 */
  DeleteJobs: (ids: string[], options?: WriteCommandOptions) => Promise<{ ids: string[] }>;
  UpsertApplication: (application: ApplicationDto, expectedRevision?: number, options?: WriteCommandOptions) => Promise<{ id: string; revision: number }>;
  MoveApplicationStatus: (id: string, status: string, expectedRevision?: number, options?: WriteCommandOptions) => Promise<{ id: string; status: string; revision: number }>;
  DeleteApplication: (id: string, options?: WriteCommandOptions) => Promise<{ id: string }>;
  GetProfiles: () => Promise<{ items: ProfileItemDto[]; hash: string | null; modified: boolean }>;
  SaveProfiles: (items: ProfileItemDto[], force?: boolean, options?: WriteCommandOptions) => Promise<{ count: number; hash: string }>;
  ReloadProfiles: () => Promise<{ items: ProfileItemDto[]; hash: string | null }>;
  ImportAttachment: (file: File, mimeType: string, options?: WriteCommandOptions) => Promise<AttachmentDto>;
  CleanupAttachments: (options?: WriteCommandOptions) => Promise<{ scanned: number; logicallyDeleted: number; filesDeleted: number; snapshotFilesDeleted: number; failed: number; pending: number }>;
  GetRecoveryStatus: () => Promise<{ recovering: boolean; blocked: boolean; recovered: number; failed: number; blockedCount?: number }>;
  RecoverOperations: (options?: WriteCommandOptions) => Promise<{ recovered: number; failed: number; blocked: number; writable: boolean }>;
  GetDatabaseRecoveryStatus: () => Promise<{ mode: 'healthy' | 'recovery'; readOnly: boolean; reason: string | null; backups: Array<{ id: string; valid: boolean; schemaVersion: number | null; createdAt: number }>; canRestore: boolean }>;
  RestoreLatestBackup: (options?: WriteCommandOptions) => Promise<{ restored: boolean; backupId: string; sceneId: string }>;
  RestoreBackup: (backupId: string, options?: WriteCommandOptions) => Promise<{ restored: boolean; backupId: string; sceneId: string }>;
  ExportRecoveryDiagnostic: (options?: WriteCommandOptions) => Promise<{ exported: boolean; fileName: string }>;
  CreateBackup: (options?: WriteCommandOptions) => Promise<{ created: boolean; timestamp: number; retainedCount: number }>;
  GetResumeRevisions: (resumeId: string) => Promise<ResumeRevisionDto[]>;
  GetResumeRevision: (resumeId: string, revisionId: string) => Promise<ResumeRevisionDocumentDto>;
  RestoreResumeRevision: (resumeId: string, revisionId: string, expectedRevision?: number, options?: WriteCommandOptions) => Promise<{ id: string; revision: number; restoredFromRevision: number; resume: ResumeDto }>;
  DeleteResumeRevision: (resumeId: string, revisionId: string, options?: WriteCommandOptions) => Promise<{ id: string }>;
  ExportResume: (resume: import('./resume-template').ResumeDocumentInput, format: 'html' | 'pdf' | 'docx' | 'png') => Promise<{ fileName: string; exported: boolean }>;
  OpenResumeExportDirectory: () => Promise<boolean>;
  PreviewResumePdf: (resume: import('./resume-template').ResumeDocumentInput) => Promise<{ base64: string }>;
  Migrate: () => Promise<WorkspaceStatusDto & { migration: unknown }>;
}

/** Bridge 方法清单：preload 暴露的方法名唯一来源，供一致性冒烟校验与契约生成使用。 */
export const BridgeNamespaces = {
  agent: [
    'Configure', 'TestConnection', 'GetBalance', 'GetProviderUsage', 'GetModels', 'GetProviderCatalog', 'GetModelConfiguration', 'SaveModelConfiguration', 'GetGoalModelTiers', 'SaveGoalModelTiers', 'ChangeGoal', 'Send', 'Cancel', 'RespondToInteraction', 'UpdateConfirmationMode', 'UpdateReasoningEffort', 'ConfirmResumeEdit', 'ConfirmCronTask',
    'ListCronTasks', 'CreateManualCronTask', 'UpdateManagedCronTask', 'DeleteManagedCronTask', 'ConfirmBrowserAction', 'GetBrowserRuntimeStatus',
    'AcquireResumeEditLock', 'ReleaseResumeEditLock', 'GetStatus',
    'GetObservability', 'GetTraceEvents', 'DeleteTraces', 'SetTraceRetention', 'ClearObservability',
    'ReloadSession', 'CompactSession', 'GetCommandSkills', 'SelectProjectDirectory', 'GetSessionAssistantState', 'ReadConversationResource', 'BindProjectEnvironment', 'GetSessionScenes',
    'GetModuleConfiguration', 'SelectModuleDirectory', 'ResetModules', 'OnStream',
  ] as const,
  workspace: [
    'GetStatus', 'GetViewModel', 'GetSettings', 'SaveSettings',
    'CreateConversation', 'RenameConversation', 'SetConversationPinned', 'SetConversationArchived', 'DeleteConversation', 'DeleteArchivedConversations', 'OnConversationsChanged', 'AppendConversationMessages',
    'CompleteConversationMessage', 'RemoveConversationMessage', 'UpsertResume', 'RenameResume',
    'DeleteResume', 'UpsertJob', 'QueryJobs', 'SetJobFavorite', 'DeleteJob', 'DeleteJobs', 'UpsertApplication',
    'QueryCandidates', 'ListRecruitmentSources', 'SetRecruitmentSourceEnabled', 'StartJobCollection', 'GetJobCollectionTask', 'CancelJobCollection',
    'MoveApplicationStatus', 'DeleteApplication', 'GetProfiles', 'SaveProfiles', 'ReloadProfiles',
    'ImportAttachment', 'CleanupAttachments', 'GetRecoveryStatus', 'RecoverOperations', 'GetDatabaseRecoveryStatus',
    'RestoreLatestBackup', 'RestoreBackup', 'ExportRecoveryDiagnostic', 'CreateBackup', 'GetResumeRevisions', 'GetResumeRevision', 'RestoreResumeRevision', 'DeleteResumeRevision',
    'ExportResume', 'OpenResumeExportDirectory', 'PreviewResumePdf', 'Migrate',
  ] as const,
  evaluation: [
    'CreateProject', 'UpdateProject', 'ReadProject', 'ListProjects', 'DeleteProject',
    'ImportDataset', 'PreviewDatasetImport', 'ValidateProject', 'PreviewProject', 'StartRun', 'CancelRun', 'ReadRun', 'ListRuns',
    'ReadCaseResult', 'CompareRuns', 'OnEvent',
  ] as const satisfies readonly (keyof DesktopEvaluationBridge)[],
} as const;

/** Bridge 命名空间名：evaluation 对应独立的 averyEvaluation，不进入 Agent Tool。 */
export type BridgeNamespaceName = keyof typeof BridgeNamespaces;
