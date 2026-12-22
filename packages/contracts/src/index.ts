/** Avery 跨进程契约包：错误码、信封、DTO 与 Bridge 类型的唯一来源。 */
export type { ConversationActivity, ConversationPart, ConversationPresentation, ConversationResource, ConversationRunStatus, ConversationToolStatus } from '@avery/agent-sdk';
export type { ProviderAmount, ProviderQuotaWindow, ProviderAccountUsage, ProviderUsageSnapshot } from '@avery/agent-sdk';
export { ErrorCode } from './error-codes';
export type { ErrorCodeValue } from './error-codes';
export { ErrorInfoSchema, RequestEnvelopeSchema, ResultEnvelopeSchema, WriteCommandEnvelopeSchema, CreateResultSuccess, CreateResultFailure } from './envelope';
export type { FailureResult, RequestEnvelope, ResultEnvelope, SuccessResult, WriteCommandEnvelope, WriteCommandOptions } from './envelope';
export { CreateWriteIntentKeyStore } from './write-intent';
export { ExtractDetails, NormalizeError } from './error-normalizer';
export type { NormalizedError } from './error-normalizer';
export { CreateResumeDocumentMarkup } from './resume-template';
export type { ResumeDocumentInput } from './resume-template';
export * from './resume-data';
export { CreateProfileContentJsonSchema, ProfileSupplementSection, ProfileTemplateForCategory, ProfileTemplateSections } from './profile-content';
export type { ProfileTemplateField, ProfileTemplateSection } from './profile-content';
export { JobQuerySchema, ParseJobQuery } from './job-query';
export type { JobQueryInput, JobQuery, JobLibraryView, JobQueryResult } from './job-query';
export { EvaluateJobsSchema, CandidateQuerySchema, CampusJobCollectionTimeoutMs, JobCollectionInputSchema, JobCollectionLimits } from './job-collection';
export type { EvaluateJobsInput, EvaluateJobsResult, EvaluationProgress, CandidatePage, CandidateQuery, CandidateWriteResult, JobCandidate, JobCollectionInput, JobCollectionRequest, JobCollectionTask, JobCollectionState, JobCollectionSourceResult, RecruitmentSource, CollectedJob, JobImportResult } from './job-collection';
export {
  ApplicationUpsertSchema, ChatMessageInputSchema, ChatMessageSkillSchema, ChatMessagesSchema, ConversationCreateSchema,
  JobUpsertSchema, ProfileItemSchema, ProfileItemsSchema, ResumeUpsertSchema, SettingsSubmitSchema,
} from './write-schemas';
export type {
  ApplicationDto, AttachmentDto, ChatMessageDto, ChatMessageInput, ChatMessageSkill, ConversationDto, ConversationResourceView, JobDto, ArchivedConversationSelection, ArchivedConversationDeleteResult,
  ProfileItemDto, ResumeDto, ResumeRevisionDocumentDto, ResumeRevisionDto, SettingsDto, WorkspaceStatusDto, WorkspaceViewModel,
} from './dto';
export {
  ApplicationStatusValues, ChannelValues, JobSeekingTypeValues, ProfileCategoryValues,
} from './enums';
export {
  CronTaskScenarioSchema, CronTaskStateSchema, CronRunStateSchema, CronDayOfWeekSchema,
  CronScheduleSchema, CreateCronTaskSchema, CreateManualCronTaskSchema, UpdateCronTaskSchema, ReadCronTaskSchema, DeleteCronTaskSchema,
} from './cron-task';
export type { CronSchedule, CreateCronTaskInput, CreateManualCronTaskInput, UpdateCronTaskInput, CronTaskExecution, CronTaskState, CronRunState, CronTaskDto, CronRunDto, CronTaskListItem } from './cron-task';
export type {
  ApplicationStatus, Channel, JobSeekingType, ProfileCategory,
} from './enums';
export { BridgeNamespaces } from './bridge';
export type { BridgeNamespaceName } from './bridge';
export type { BrowserExtensionSetup, EgoBrowserSetup, ExtensionBrowserEngine } from './browser-setup';
export type {
  AgentBrowserRuntimeStatus, AgentConfiguration, AgentModuleConfiguration, AgentObservability, AgentSendRequest, AgentSessionAssistantState, AgentStreamEvent, AgentTraceEvent, BrowserActionState, ConfirmationMode, ReasoningEffort,
  DesktopAgentBridge, WorkspaceBridge,
} from './bridge';
export type {
  DesktopEvaluationBridge, EvalApplicationBenchmarkReport, EvalBrowserAssertion, EvalBrowserAssertionResult, EvalBrowserAssertionType, EvalCaseRun, EvalCaseRunDetail, EvalCaseRunStatus, EvalCaseScore, EvalComparison, EvalDatasetCase, EvalDatasetImportResult,
  EvalEvent, EvalExpectedResult, EvalDatasetVersion, EvalDatasetDiagnostic, EvalDatasetImportPreview, EvalProject, EvalProjectConfig, EvalProjectInput, EvalProvider, EvalPromptCandidate, EvalPromptPreview,
  EvalRequirementResult, EvalRubricDimension, EvalScriptedResponse, EvalRunnerType, EvalRun, EvalRunDetail, EvalRunStatus, EvalRunSummary, EvalTraceNode, EvalTraceNodeType, EvalUserSimulatorStrategy,
} from './evaluation';
export { AgentInteractionResponseSchema } from './agent-interaction';
export { AgentGoalChangeSchema, type AgentGoalChange } from './write-schemas';
export type { AgentInteractionResponse } from './agent-interaction';
export * from './model-configuration';
export type { AgentGoalState } from './bridge';
export * from './app-update';
