import type { CompiledInstructions, ModelProviderModule, PromptFragment, RegisteredAgentTool } from '@avery/agent-sdk';
import type {
  EvalDatasetCase, EvalDatasetImportPreview, EvalProjectConfig, EvalPromptCandidate, EvalProvider, EvalUserSimulatorStrategy,
} from '@avery/contracts';

export type EvaluationRunner = 'prompt' | 'browser';

export interface PromptEvalCaseInput<Credentials> {
  runId: string;
  caseRunId: string;
  candidate: EvalPromptCandidate & { compiledPrompt?: CompiledInstructions };
  testCase: EvalDatasetCase;
  model: string;
  provider?: EvalProvider;
  credentialPort?: Credentials;
  toolNames: string[];
  maxModelTurns: number;
  userSimulator: EvalUserSimulatorStrategy;
  caseRoot: string;
  signal: AbortSignal;
}

export interface BrowserEvalCaseInput<Credentials> extends PromptEvalCaseInput<Credentials> {
  fixtureBranch: 'clean' | 'realistic-dom' | 'career-portal';
  browserEngine: 'chrome' | 'edge' | 'ego';
  closeTaskTabs?: boolean;
}

export interface EvaluationCaseResult {
  finalResponse: string;
  events: Array<{ type: string; createdAt: number; payload: Record<string, unknown> }>;
  finalState: Record<string, unknown>;
  metrics: Record<string, number | boolean | null>;
}

export interface EvaluationArtifactsPort {
  Initialize(): Promise<void>;
  PrepareCaseRuntime(runId: string, caseRunId: string): Promise<string>;
  WriteJson(runId: string, fileName: string, value: unknown): Promise<void>;
  WriteCaseJson(runId: string, caseRunId: string, fileName: string, value: unknown): Promise<void>;
  AppendEvent(runId: string, value: unknown): Promise<void>;
  AppendCaseEvent(runId: string, caseRunId: string, fileName: string, value: unknown): Promise<void>;
  ReadCaseJson<T>(runId: string, caseRunId: string, fileName: string): Promise<T | null>;
  WriteDataset(projectId: string, version: string, jsonl: string): Promise<string>;
  ReadDataset(projectId: string, version: string): Promise<string>;
  DeleteDataset(projectId: string, version: string): Promise<void>;
  DeleteProjectDatasets(projectId: string): Promise<void>;
}

type DatasetProjectMode = { runnerType: EvaluationRunner; config: Pick<EvalProjectConfig, 'fixtureBranch'> };

/** 测评队列冻结模型、数据和候选策略，由正式运行器和隔离环境消费。 */
export interface EvaluationRuntimePorts<Credentials> {
  artifacts: EvaluationArtifactsPort;
  promptRunner: { Execute(input: PromptEvalCaseInput<Credentials>): Promise<EvaluationCaseResult> };
  browserRunner: { Execute(input: BrowserEvalCaseInput<Credentials>): Promise<EvaluationCaseResult> };
  freezeCredentials(): Promise<Credentials>;
  validateModels(config: EvalProjectConfig, runner: EvaluationRunner, credentials: Credentials): Promise<{
    [role: string]: { provider: EvalProvider; model: string; baseUrl?: string; contextLimit?: number };
  }>;
  createJudgeProvider(credentials: Credentials): ModelProviderModule;
  promptFragments(runner: EvaluationRunner): PromptFragment[];
  compilePrompt(fragments: PromptFragment[], scenarioId: string, toolHash: string, version: string): CompiledInstructions;
  toolPolicy(runner: EvaluationRunner, selected?: readonly string[]): { allowed: string[]; defaults: string[]; invalid: string[]; suggested: string[] };
  toolDefinitions(scenarioId: 'default' | 'application'): RegisteredAgentTool['definition'][];
  datasetEnvironment(project: DatasetProjectMode): EvalDatasetImportPreview['environment'];
  datasetTemplate(project: DatasetProjectMode): string;
  diagnoseDataset(project: DatasetProjectMode, cases: EvalDatasetCase[], jsonl: string): EvalDatasetImportPreview;
  benchmarkVersion: string;
  buildBenchmarkDataset(): string;
}
