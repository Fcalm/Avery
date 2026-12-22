import type { BrowserAutomationPort } from '@avery/agent-sdk';
import type { EvaluateJobsInput, EvaluateJobsResult, CollectedJob, JobCollectionRequest, JobCollectionTask, CandidateWriteResult, JobCandidate, CandidateQuery, CandidatePage, RecruitmentSource } from '@avery/contracts';
import type { NormalizedJob, SourceResult } from '../domain/ats-source';

export interface CollectionStore {
  schemaVersion: 1;
  /** 自定义来源和内置启停覆盖各自独立，版本更新不会覆盖用户偏好。 */
  customSources: RecruitmentSource[];
  sourceOverrides: Record<string, { enabled?: boolean; lastValidatedAt?: string; lastError?: string }>;
  tasks: JobCollectionTask[];
}

export interface AtsCollectionOptions {
  /** 首段小批读取，未达到数量时走原检查点继续。 */
  firstPageOnly?: boolean;
  useCache?: boolean;
  refresh?: boolean;
  reusePartial?: boolean;
  segmentTimeoutMs?: number;
}

/** 每次工作空间切换重新绑定事实缓存、来源与持久任务记录。 */
export interface JobCollectionWorkspace {
  Read(): Promise<CollectionStore | undefined>;
  Write(snapshot: CollectionStore): Promise<void>;
  RunAts(source: RecruitmentSource, signal: AbortSignal, options: AtsCollectionOptions): Promise<SourceResult>;
  DiscoverCampus(request: JobCollectionRequest, signal: AbortSignal): Promise<{ sources: RecruitmentSource[]; discovery: NonNullable<JobCollectionTask['discovery']> }>;
  HasCachedFeishuQuery(source: RecruitmentSource, request: JobCollectionRequest): Promise<boolean>;
  RunFeishu(input: {
    browser: BrowserAutomationPort; source: RecruitmentSource; request: JobCollectionRequest;
    signal: AbortSignal; deadline: number; accept(job: NormalizedJob): Promise<boolean>;
  }): Promise<{ received: number; complete: boolean; errors: string[] }>;
}

export interface JobLibraryCollectionOptions {
  workspacePath: string;
  openWorkspace(workspacePath: string): JobCollectionWorkspace;
  sources: RecruitmentSource[];
  stageCandidates(batch: JobCandidate[], taskId: string): Promise<CandidateWriteResult>;
  evaluateJobs?(input: EvaluateJobsInput): Promise<EvaluateJobsResult>;
  queryCandidates(input: CandidateQuery): Promise<CandidatePage>;
  withdrawCandidates(identities: string[], expiredTask?: string): Promise<void>;
  collectBoss(input: { engine?: JobCollectionRequest['engine']; keyword: string; city: string; jobSeekingTypes: JobCollectionRequest['jobSeekingTypes']; educations: JobCollectionRequest['educations']; signal: AbortSignal; deadline: number; accept(job: CollectedJob): Promise<boolean> }): Promise<void>;
  taskTimeoutMs?: (count: number) => number;
  withBrowser?: <T>(run: (browser: BrowserAutomationPort) => Promise<T>, engine?:JobCollectionRequest['engine']) => Promise<T>;
}
/** 仅Host传入的执行约束；不属于页面/模型可指定的采集条件。 */
export interface JobCollectionExecution {
  signal?: AbortSignal; deadline?: number; idempotencyKey?: string; reconcileOnly?: boolean;
  collectBoss?: JobLibraryCollectionOptions['collectBoss'];
  withBrowser?: JobLibraryCollectionOptions['withBrowser'];
}
