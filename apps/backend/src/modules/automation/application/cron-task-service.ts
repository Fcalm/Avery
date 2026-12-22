import type { CronRunDto, CronRunState, CronTaskDto, CronTaskListItem } from '@avery/contracts';

export type FinishedCronRunState = Exclude<CronRunState, 'running'>;
export interface CronClaim { task: CronTaskDto; run: CronRunDto; conversationId?: string }

/** 调度用例的持久化端口；领取次数及运行记录须在同一事务中推进。 */
export interface CronTaskRepositoryPort {
  Create(input: unknown, resourceContext?: { resumeId?: string }): CronTaskDto;
  Read(id: string): CronTaskDto | null;
  ListRuns(id: string): CronRunDto[];
  ListWithLatestRuns(): CronTaskListItem[];
  List(): CronTaskDto[];
  Update(input: unknown, expectedRevision?: number): CronTaskDto;
  Delete(id: string, expectedRevision?: number): { id: string; deleted: true };
  ClaimDue(now?: number): CronClaim[];
  AttachConversation(runId: string, conversationId: string): void;
  FinishRun(runId: string, state: FinishedCronRunState, reason?: string): CronRunDto;
  RecoverInterruptedRuns(): number;
  EarliestNextRunAt(): number | null;
}

/** CronTask 应用服务：Repository 是唯一事实源；每次写后通知调度器同步最早唤醒。 */
export class CronTaskService {
  constructor(private readonly repository: CronTaskRepositoryPort, private readonly syncWake: (nextRunAt: number | null) => Promise<unknown> | unknown = () => undefined) {}

  async Create(input: unknown, resourceContext?: { resumeId?: string }): Promise<CronTaskDto> { const task = this.repository.Create(input, resourceContext); await this.Sync(); return task; }
  Read(input: { cronTaskId?: string; includeRuns?: boolean } = {}): { task: CronTaskDto; runs?: CronRunDto[] } | { tasks: CronTaskDto[] } {
    if (input.cronTaskId) {
      const task = this.repository.Read(input.cronTaskId);
      if (!task) throw new Error('CronTask was not found.');
      return { task, ...(input.includeRuns ? { runs: this.repository.ListRuns(input.cronTaskId) } : {}) };
    }
    return { tasks: input.includeRuns ? this.repository.ListWithLatestRuns() : this.repository.List() };
  }
  async Update(input: unknown, expectedRevision?: number): Promise<CronTaskDto> { const task = this.repository.Update(input, expectedRevision); await this.Sync(); return task; }
  async Delete(id: string, expectedRevision?: number): Promise<{ id: string; deleted: true }> { const result = this.repository.Delete(id, expectedRevision); await this.Sync(); return result; }
  ClaimDue(now?: number): CronClaim[] { return this.repository.ClaimDue(now); }
  AttachConversation(runId: string, conversationId: string): void { this.repository.AttachConversation(runId, conversationId); }
  FinishRun(runId: string, state: FinishedCronRunState, reason?: string): CronRunDto { return this.repository.FinishRun(runId, state, reason); }
  RecoverInterruptedRuns(): number { return this.repository.RecoverInterruptedRuns(); }
  EarliestNextRunAt(): number | null { return this.repository.EarliestNextRunAt(); }
  async Sync(): Promise<void> { await this.syncWake(this.repository.EarliestNextRunAt()); }
}
