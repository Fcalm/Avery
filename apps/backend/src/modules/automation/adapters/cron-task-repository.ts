import { randomUUID } from 'node:crypto';
import { CreateCronTaskSchema, UpdateCronTaskSchema, type CronRunDto, type CronRunState, type CronSchedule, type CronTaskDto, type CronTaskListItem } from '@avery/contracts';
import { CronOccurrenceAt, CronTotalOccurrences, PlanCronScheduleChange, PlanDueCronRuns, ValidateCronScheduleTiming } from '../domain/cron-schedule';
import { GetNow, WriteAudit, AssertRevision } from '../../../infra/sqlite/helpers';

function ToTask(row: any): CronTaskDto {
  return {
    id: row.id, title: row.title, message: row.message, scenarioId: row.scenario_id, ...(row.resume_id ? { resumeId: row.resume_id } : {}),
    schedule: JSON.parse(row.schedule_json), ...(row.execution_json ? { execution: JSON.parse(row.execution_json) } : {}), state: row.state, consumedOccurrences: row.consumed_occurrences,
    totalOccurrences: row.total_occurrences, nextRunAt: row.next_run_at, revision: row.revision,
    createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

function ToRun(row: any): CronRunDto {
  return {
    id: row.id, cronTaskId: row.cron_task_id, occurrence: row.occurrence, scheduledAt: row.scheduled_at,
    state: row.state, ...(row.reason ? { reason: row.reason } : {}), ...(row.conversation_id ? { conversationId: row.conversation_id } : {}),
    ...(row.started_at ? { startedAt: row.started_at } : {}), ...(row.completed_at ? { completedAt: row.completed_at } : {}),
  };
}

/** CronTask 与 CronRun 的单写者 Repository；claim 在事务中消费 occurrence，避免重复唤醒产生双重执行。 */
export class CronTaskRepository {
  constructor(private readonly db: any) {}

  List(includeCancelled = false): any[] {
    return this.db.prepare(`SELECT * FROM cron_tasks ${includeCancelled ? '' : "WHERE state <> 'cancelled'"} ORDER BY created_at DESC`).all().map(ToTask);
  }

  /** 按 occurrence 取最近状态，结果入口只指向仍可在对话区打开的会话。 */
  ListWithLatestRuns(): CronTaskListItem[] {
    const latestRun = this.db.prepare('SELECT * FROM cron_runs WHERE cron_task_id = ? ORDER BY occurrence DESC LIMIT 1');
    return this.List().map((task) => {
      const run = latestRun.get(task.id);
      const conversationId = this.LatestConversationId(task.id);
      return { ...task, ...(run ? { latestRun: ToRun(run) } : {}), ...(conversationId ? { conversationId } : {}) };
    });
  }

  private LatestConversationId(taskId: string): string | undefined {
    return this.db.prepare(`SELECT run.conversation_id FROM cron_runs run
      JOIN conversations conversation ON conversation.id = run.conversation_id AND conversation.archived = 0
      WHERE run.cron_task_id = ? ORDER BY run.occurrence DESC LIMIT 1`).get(taskId)?.conversation_id;
  }

  Read(id: string): any | null {
    const row = this.db.prepare('SELECT * FROM cron_tasks WHERE id = ?').get(id);
    return row ? ToTask(row) : null;
  }

  ListRuns(cronTaskId: string): any[] {
    return this.db.prepare('SELECT * FROM cron_runs WHERE cron_task_id = ? ORDER BY occurrence DESC').all(cronTaskId).map(ToRun);
  }

  Create(raw: unknown, resourceContext: { resumeId?: string } = {}): any {
    const input = CreateCronTaskSchema.parse(raw);
    ValidateCronScheduleTiming(input.schedule);
    const id = `cron-${randomUUID()}`;
    const now = GetNow();
    const total = CronTotalOccurrences(input.schedule);
    const nextRunAt = CronOccurrenceAt(input.schedule, 1);
    this.db.prepare('INSERT INTO cron_tasks(id,title,message,scenario_id,resume_id,schedule_json,execution_json,state,consumed_occurrences,total_occurrences,next_run_at,revision,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(id, input.title, input.message, input.scenarioId, resourceContext.resumeId ?? null, JSON.stringify(input.schedule), input.execution ? JSON.stringify(input.execution) : null, 'active', 0, total, nextRunAt, 1, now, now);
    WriteAudit(this.db, 'user', 'create', 'cron_task', id, { scenarioId: input.scenarioId });
    return this.Read(id);
  }

  Update(raw: unknown, expectedRevision?: number): any {
    const input = UpdateCronTaskSchema.parse(raw);
    const row = this.db.prepare('SELECT * FROM cron_tasks WHERE id = ?').get(input.cronTaskId);
    if (!row || row.state === 'cancelled') throw new Error('CronTask was not found.');
    AssertRevision(row, expectedRevision, 'cron_task', input.cronTaskId);
    const schedule = (input.schedule ?? JSON.parse(row.schedule_json)) as CronSchedule;
    if (input.schedule) ValidateCronScheduleTiming(schedule);
    const { total, state, nextRunAt } = PlanCronScheduleChange(schedule, row.consumed_occurrences, input.state ?? row.state);
    const revision = row.revision + 1;
    this.db.prepare('UPDATE cron_tasks SET title=?,message=?,schedule_json=?,execution_json=?,state=?,total_occurrences=?,next_run_at=?,revision=?,updated_at=? WHERE id=?')
      .run(input.title ?? row.title, input.message ?? row.message, JSON.stringify(schedule), input.execution ? JSON.stringify(input.execution) : row.execution_json, state, total, nextRunAt, revision, GetNow(), input.cronTaskId);
    WriteAudit(this.db, 'user', 'update', 'cron_task', input.cronTaskId, { state });
    return this.Read(input.cronTaskId);
  }

  Delete(id: string, expectedRevision?: number): any {
    const row = this.db.prepare('SELECT revision,state FROM cron_tasks WHERE id = ?').get(id);
    if (!row) throw new Error('CronTask was not found.');
    if (row.state === 'cancelled') return { id, deleted: true };
    AssertRevision(row, expectedRevision, 'cron_task', id);
    const now = GetNow();
    this.db.prepare("UPDATE cron_tasks SET state='cancelled',next_run_at=NULL,cancelled_at=?,revision=revision+1,updated_at=? WHERE id=?")
      .run(now, now, id);
    WriteAudit(this.db, 'user', 'cancel', 'cron_task', id, {});
    return { id, deleted: true };
  }

  EarliestNextRunAt(): number | null {
    return this.db.prepare("SELECT MIN(next_run_at) AS value FROM cron_tasks WHERE state='active' AND next_run_at IS NOT NULL").get()?.value ?? null;
  }

  /** 对每个到期任务仅 claim 最近一次；更早 occurrence 作为 missed 落库并同样消费。 */
  ClaimDue(now = GetNow()): any[] {
    const transaction = this.db.transaction(() => {
      const dueTasks = this.db.prepare("SELECT * FROM cron_tasks WHERE state='active' AND next_run_at IS NOT NULL AND next_run_at <= ? ORDER BY next_run_at").all(now);
      const claims: any[] = [];
      for (const row of dueTasks) {
        const schedule = JSON.parse(row.schedule_json) as CronSchedule;
        const previousRunning = Boolean(this.db.prepare("SELECT 1 FROM cron_runs WHERE cron_task_id=? AND state='running' LIMIT 1").get(row.id));
        const { due, runnable, consumed, next } = PlanDueCronRuns(schedule, row.consumed_occurrences, now, previousRunning);
        if (!due.length) continue;
        for (const item of due) {
          const isRunnable = runnable?.occurrence === item.occurrence;
          this.db.prepare('INSERT OR IGNORE INTO cron_runs(id,cron_task_id,occurrence,scheduled_at,state,reason,started_at,created_at) VALUES(?,?,?,?,?,?,?,?)')
            .run(`cron-run-${randomUUID()}`, row.id, item.occurrence, item.scheduledAt, isRunnable ? 'running' : 'missed', isRunnable ? null : (previousRunning ? 'previous_run_active' : 'superseded_by_latest'), isRunnable ? now : null, now);
        }
        this.db.prepare('UPDATE cron_tasks SET consumed_occurrences=?,next_run_at=?,updated_at=? WHERE id=?').run(consumed, next, now, row.id);
        if (runnable) {
          const runRow = this.db.prepare('SELECT * FROM cron_runs WHERE cron_task_id=? AND occurrence=?').get(row.id, runnable.occurrence);
          const task = ToTask({ ...row, consumed_occurrences: consumed, next_run_at: next });
          const conversationId = task.execution?.resultMode === 'same' ? this.LatestConversationId(task.id) : undefined;
          claims.push({ task, run: ToRun(runRow), ...(conversationId ? { conversationId } : {}) });
        } else if (next === null) {
          this.db.prepare("UPDATE cron_tasks SET state='completed',updated_at=? WHERE id=?").run(now, row.id);
        }
      }
      return claims;
    });
    return transaction();
  }

  AttachConversation(runId: string, conversationId: string): void {
    this.db.prepare("UPDATE cron_runs SET conversation_id=? WHERE id=? AND state='running'").run(conversationId, runId);
  }

  FinishRun(runId: string, state: Exclude<CronRunState, 'running'>, reason?: string): any {
    const run = this.db.prepare('SELECT cron_task_id FROM cron_runs WHERE id=?').get(runId);
    if (!run) throw new Error('CronRun was not found.');
    this.db.prepare("UPDATE cron_runs SET state=?,reason=?,completed_at=? WHERE id=? AND state='running'").run(state, reason ?? null, GetNow(), runId);
    const task = this.db.prepare('SELECT consumed_occurrences,total_occurrences,next_run_at,state FROM cron_tasks WHERE id=?').get(run.cron_task_id);
    if (task && task.state === 'active' && task.consumed_occurrences >= task.total_occurrences && task.next_run_at === null) {
      this.db.prepare("UPDATE cron_tasks SET state='completed',updated_at=? WHERE id=?").run(GetNow(), run.cron_task_id);
    }
    return ToRun(this.db.prepare('SELECT * FROM cron_runs WHERE id=?').get(runId));
  }

  RecoverInterruptedRuns(): number {
    const transaction = this.db.transaction(() => {
      const now = GetNow();
      const result = this.db.prepare("UPDATE cron_runs SET state='needsAttention',reason='application_restarted',completed_at=? WHERE state='running'").run(now);
      // 最后一次 occurrence 在应用退出前已经被 claim；恢复时必须同时收口父任务，避免永远停在 active。
      this.db.prepare("UPDATE cron_tasks SET state='completed',updated_at=? WHERE state='active' AND consumed_occurrences>=total_occurrences AND next_run_at IS NULL").run(now);
      return result.changes;
    });
    return transaction();
  }
}
