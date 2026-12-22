/** agent-sdk：Agent 模块化 SDK——六槽接口、窄 Port、Manifest、Tool 契约与 Kernel 接口的唯一来源；零运行时依赖。 */
export { AgentSdkContractVersion, SlotOrder } from './manifest';
export type { ResumeData, ResumeTemplateId } from './resume';
export type { ModuleManifest, SlotName } from './manifest';
export { SlotToModuleKey } from './modules';
export { JobLibraryReadLimits } from './tools';
export { BrowserFormSourceFieldValues } from './browser-form';
export type { BrowserFormSourceField } from './browser-form';
export type { AgentModules, CompactionModule, ContextBuilderModule, InteractionModule, ModelProviderModule, ObservabilityModule, ProviderRequestSnapshot, ProviderRecoveryEvent, SessionContextSnapshot, SessionContextSource, ToolsModule } from './modules';
export type { AgentStreamEvent } from './events';
export type { ProviderAmount, ProviderQuotaWindow, ProviderAccountUsage, ProviderUsageSnapshot } from './provider-usage';
export { ApplyConversationActivity, CreateConversationPresentation, GetConversationResult, GetConversationArtifacts, IsConversationPresentation, MatchConversationResourceHref } from './conversation';
export type { ConversationActivity, ConversationPart, ConversationPresentation, ConversationResource, ConversationRunStatus, ConversationToolStatus } from './conversation';
export type { GoalProgress, KernelCheckpoint, KernelGoalDecision, KernelHookCandidate, KernelRunFunction, KernelRunHooks, KernelRunInput, KernelRunResult } from './kernel';
export { DropOldestTurnGroups, IsRuntimeContextMessage, IsUserTurn, KeepRecentTurnGroups, SplitTurnGroups } from './turn-group';
export type {
  BossContactPort, BrowserActionProposal, BrowserAutomationPort, BrowserEngine, BrowserToolName, FileReadPort, JobCollectionCandidate, JobCollectionFilters, JobCollectionPort, JobCollectionQuery, JobSearchPort, ProfileWritePort, RegisteredAgentTool, ResumeReadPort, ResumeWritePort,
  JobLibraryPort, SkillReadPort, ToolContext, ToolLedgerPort, ToolPorts, UrlReadPort,
} from './tools';
export type {
  AgentMessage, AgentRole, AttachmentDescriptor, CompiledInstructions, ConfirmationMode, ReasoningEffort, LogEntry, ModelCapabilities,
  ModelCompletion, ModelDelta, ModelStreamEvent, ModelSummary, ModelUsage, NormalizedUsage, PendingConfirmation,
  FrozenSkill, LoadedSkillState, PendingInteraction, PendingQuestionInteraction, ProfileSnapshotItem, PromptFragment, PromptManifest,
  ProviderError, ProviderUsageFact, ResumeSnapshot, RunDisposition, RunState, RuntimeContext, ScenarioSnapshot, StructuredRunError,
  SkillManifest, SkillSnapshot, TaskItem, ToolCallFragment, ToolDisposition, ToolExecutionResult, ToolLedgerEntry, ToolReceipt, TraceEntry,
  TraceEventEntry, TurnGroup,
} from './types';
export * from './model-capabilities';
export { BundledModelDirectory } from './model-capabilities-snapshot';
