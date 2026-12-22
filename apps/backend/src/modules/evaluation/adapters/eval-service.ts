import { join } from 'node:path';
import { BuildApplicationPromptFragments, BuildDefaultPromptFragments, CompilePrompt, CreateDefaultModules } from '@avery/agent-modules-defaults';
import { BrowserExtensionBridge } from '../../browser/adapters/browser-extension-bridge';
import { EvaluationApplication } from '../application/evaluation-application';
import type { EvalScorer } from '../application/eval-scorer';
import { EvalArtifactStore } from './eval-artifact-store';
import { PromptEvalRunner } from './prompt-eval-runner';
import { BrowserEvalRunner } from './browser-eval-runner';
import { ApplicationBenchmarkVersion, BuildApplicationBenchmarkDataset } from './career-portal-fixture';
import { DatasetEnvironment, DatasetTemplate, DiagnoseDataset } from './dataset-validation';
import { EvaluationModelProvider, FreezeEvaluationCredentials, ValidateEvaluationModels, type EvaluationCredentials } from './evaluation-models';
import { EvaluationToolPolicy } from './evaluation-tools';

export { AssertEvaluationDeveloperModePreserved, FindEvalSnapshotDifferences, ParseEvalDataset, RunEvaluationTaskPool } from '../application/evaluation-application';

interface EvalServiceOptions {
  userDataPath: string;
  providerFetch?: typeof fetch;
  store: any;
  credentialPort: any;
  getStoredSettings: () => Promise<Record<string, unknown>>;
  Emit(event: import('@avery/contracts').EvalEvent): void;
  promptRunner?: PromptEvalRunner;
  scorer?: EvalScorer;
  browserRunner?: BrowserEvalRunner;
  browserExtensionBridge?: BrowserExtensionBridge;
  externalBrowserPaths?: Partial<Record<'chrome' | 'edge' | 'ego', string>>;
}

/** 将正式 Agent、评测网站和文件证据存储接入同一个评测应用服务。 */
export class EvalService extends EvaluationApplication<EvaluationCredentials> {
  constructor(options: EvalServiceOptions) {
    super({
      store: options.store, getStoredSettings: options.getStoredSettings, Emit: options.Emit, scorer: options.scorer,
      defaultBrowserEngine: options.externalBrowserPaths?.edge ? 'edge' : options.externalBrowserPaths?.chrome ? 'chrome' : 'edge',
      ports: {
        artifacts: new EvalArtifactStore(options.userDataPath),
        promptRunner: options.promptRunner ?? new PromptEvalRunner({ credentialPort: options.credentialPort, providerFetch: options.providerFetch }),
        browserRunner: options.browserRunner ?? new BrowserEvalRunner({
          credentialPort: options.credentialPort,
          providerFetch: options.providerFetch,
          browserExtensionBridge: options.browserExtensionBridge ?? new BrowserExtensionBridge({
            statePath: join(options.userDataPath, 'browser-extension', 'bridge.json'),
            browserPaths: options.externalBrowserPaths,
          }),
          externalBrowserPaths: options.externalBrowserPaths ?? {},
        }),
        freezeCredentials: () => FreezeEvaluationCredentials(options.credentialPort),
        validateModels: ValidateEvaluationModels,
        createJudgeProvider: (credentials) => EvaluationModelProvider(credentials ?? options.credentialPort, options.providerFetch),
        promptFragments: (runner) => runner === 'browser' ? BuildApplicationPromptFragments() : BuildDefaultPromptFragments(),
        compilePrompt: CompilePrompt,
        toolPolicy: EvaluationToolPolicy,
        toolDefinitions: (scenarioId) => CreateDefaultModules({
          getConfig: async () => null, saveConfig: async () => undefined, getStoredSettings: async () => ({}),
          file: {} as never, resumeRead: {} as never, resumeWrite: {} as never, observabilityStore: null,
        }).tools.GetToolDefinitions(scenarioId).map((tool) => tool.definition),
        datasetEnvironment: DatasetEnvironment,
        datasetTemplate: DatasetTemplate,
        diagnoseDataset: DiagnoseDataset,
        benchmarkVersion: ApplicationBenchmarkVersion,
        buildBenchmarkDataset: BuildApplicationBenchmarkDataset,
      },
    });
  }
}
