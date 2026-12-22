import type {
  AgentMessage, AgentModules, BossContactPort, CompiledInstructions, FileReadPort, FrozenSkill,
  ModelConfigurationIdentity, ResolvedModelConfiguration, ResumeReadPort, ResumeWritePort, ScenarioSnapshot, SkillSnapshot,
} from '@avery/agent-sdk';
import type { ResolveModulesInput } from '@avery/agent-module-host';
import type { ConversationResource, ConversationResourceView, GoalModelTiersConfiguration } from '@avery/contracts';
import type { AgentBrowserSessionPort } from '../../browser/application/browser-session-port';
import type { JobLibraryCollectionOptions } from '../../jobs/application/job-collection-ports';
import type { AgentStatePort } from './agent-state-port';

interface AgentModelConfigurationPort {
  Initialize(): Promise<void>;
  Close(): void;
  Resolve(input: ModelConfigurationIdentity): ResolvedModelConfiguration;
  Get(input: unknown): Promise<ResolvedModelConfiguration>;
  Save(input: unknown): Promise<ResolvedModelConfiguration>;
  GetGoalModelTiers(): Promise<GoalModelTiersConfiguration>;
  SaveGoalModelTiers(input: unknown, validate: (tier: GoalModelTiersConfiguration['tiers'][number]) => Promise<void>): Promise<GoalModelTiersConfiguration>;
}

interface AgentSkillPort {
  ReadEgoWorkspaceInstructions(): Promise<string>;
  BuildSnapshot(sessionId: string, sessionRevision: number, scenarioId: string): Promise<SkillSnapshot>;
  CreateIndexMessage(snapshot: SkillSnapshot): AgentMessage;
  MatchExplicitCommand(content: string, snapshot: SkillSnapshot): FrozenSkill | null;
  Load(snapshot: SkillSnapshot, scenarioId: string, input: { skillId: string; resource?: string }): {
    skillId: string; skillVersion: string; resource?: string; message: AgentMessage;
  };
}

type CompactionArchive = {
  summaryId: string;
  messages: AgentMessage[];
  original?: AgentMessage[];
  activity?: { instructions: string; compressionInstructions: string; beforeTokens: number; afterTokens: number; createdAt: string };
};

interface CompactionArchivePort {
  RemoveSession(sessionId: string): Promise<void>;
  Save(sessionId: string, archive: CompactionArchive, signal?: AbortSignal): Promise<void>;
  Expand(sessionId: string, messages: AgentMessage[], signal: AbortSignal): Promise<AgentMessage[]>;
}

export interface AgentModuleConfigurationPort {
  Read(): { enabled?: unknown; trusted?: unknown; directoryPath?: unknown } | null;
  Trust(directoryPath: string): void;
  Reset(): void;
  LoadOverrides(directoryPath: string, defaults: AgentModules): ResolveModulesInput['overrides'];
}

interface ExportedResumeFile {
  physicalPath: string;
  fileName: string;
  sizeBytes: number;
  sha256: string;
}

interface AttachmentInput { name: string; path: string }
type ResolveAttachment = (uri: string) => unknown | Promise<unknown>;
type ResolveContactAsset = (id: string) => Promise<{ name: string; mimeType: string; physicalPath: string } | null>;

/** Agent 用例依赖的出站能力。实际磁盘、浏览器、模型模块和 Worker 在组合时注入。 */
export interface AgentRuntimePorts {
  modelConfigurations: AgentModelConfigurationPort;
  skillRegistry: AgentSkillPort;
  fileReader: FileReadPort;
  archives: CompactionArchivePort;
  moduleConfiguration: AgentModuleConfigurationPort;
  openState(): { port: AgentStatePort; close?: () => Promise<void> };
  createDefaults(input: {
    resolveModelConfiguration(provider: string, model: string, baseUrl: string): ResolvedModelConfiguration;
    resumeRead: ResumeReadPort; resumeWrite: ResumeWritePort;
  }): AgentModules;
  createBrowser(resolveUploadFile: (id: string) => Promise<string | null>): AgentBrowserSessionPort;
  createBossContact(input: {
    browser: AgentBrowserSessionPort; resolveAsset: ResolveContactAsset;
    readResume: ResumeReadPort['ReadCurrent'];
  }): BossContactPort;
  collectBoss(browser: AgentBrowserSessionPort, input: Parameters<JobLibraryCollectionOptions['collectBoss']>[0]): Promise<void>;
  assertProjectDirectory(path: string, signal?: AbortSignal): Promise<void>;
  createVisionUserMessage(content: string, attachments: AttachmentInput[], resolveAttachment: ResolveAttachment, signal?: AbortSignal): Promise<AgentMessage>;
  hydrateVisionHistory(history: AgentMessage[], resolveAttachment: ResolveAttachment, signal: AbortSignal): Promise<AgentMessage[]>;
  readConversationResource(workspacePath: string, sessionId: string, resource: ConversationResource): Promise<ConversationResourceView>;
  exportResumeFile?(input: {
    workspacePath: string; resume: { name: string; summary: string; content: string };
    format: 'pdf' | 'png'; assetId: string; signal?: AbortSignal;
  }): Promise<ExportedResumeFile>;
}

/** 供正式及隔离宿主装配的产品策略，同一运行只使用同一份版本。 */
export interface AgentRuntimePolicy {
  defaultScenario: ScenarioSnapshot;
  applicationScenario: ScenarioSnapshot;
  scenarioPolicyVersion: number;
  compactionPrompt: string;
  goalReviewInstructions: CompiledInstructions;
  compileInstructions(scenarioId: 'default' | 'application', toolPolicyHash: string): CompiledInstructions;
}
