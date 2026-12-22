import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CronOccurrenceAt } from '../../../apps/backend/src/modules/automation/domain/cron-schedule';
import { CronTaskRepository } from '../../../apps/backend/src/modules/automation/adapters/cron-task-repository';

function CreateRepository() {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE audit_events(id TEXT PRIMARY KEY,actor_type TEXT,action TEXT,entity_type TEXT,entity_id TEXT,metadata_json TEXT,created_at INTEGER);
    CREATE TABLE conversations(id TEXT PRIMARY KEY, archived INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE cron_tasks(id TEXT PRIMARY KEY,title TEXT NOT NULL,message TEXT NOT NULL,scenario_id TEXT NOT NULL,resume_id TEXT,browser_authorized INTEGER NOT NULL DEFAULT 0,browser_task_grant_json TEXT,schedule_json TEXT NOT NULL,state TEXT NOT NULL,consumed_occurrences INTEGER NOT NULL,total_occurrences INTEGER NOT NULL,next_run_at INTEGER,revision INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,cancelled_at INTEGER);
    CREATE TABLE cron_runs(id TEXT PRIMARY KEY,cron_task_id TEXT NOT NULL REFERENCES cron_tasks(id),occurrence INTEGER NOT NULL,scheduled_at INTEGER NOT NULL,state TEXT NOT NULL,reason TEXT,conversation_id TEXT REFERENCES conversations(id),started_at INTEGER,completed_at INTEGER,created_at INTEGER NOT NULL,UNIQUE(cron_task_id,occurrence));
  `);
  db.exec(readFileSync(new URL('../../../migrations/business/v21-cron-task-execution.sql', import.meta.url), 'utf8'));
  return { db, repository: new CronTaskRepository(db) };
}

describe('CronTask 调度与领取', () => {
  it('按 IANA 本地日历跨 DST 保持 09:00，而不是固定增加 24 小时', () => {
    const schedule = { type: 'daily' as const, startAt: '2026-03-07T09:00:00-05:00', timeZone: 'America/New_York', intervalDays: 1, occurrences: 3 };
    const first = CronOccurrenceAt(schedule, 1)!;
    const second = CronOccurrenceAt(schedule, 2)!;
    expect(second - first).toBe(23 * 60 * 60 * 1000);
    expect(new Intl.DateTimeFormat('en-US', { timeZone: schedule.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(second)).toBe('09:00');
  });

  it('工作日计划按指定星期生成 occurrence', () => {
    const schedule = { type: 'weekly' as const, startAt: '2026-08-31T09:30:00+08:00', timeZone: 'Asia/Shanghai', daysOfWeek: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'] as const, intervalWeeks: 1, occurrences: 7 };
    const labels = [1, 2, 3, 4, 5, 6, 7].map((occurrence) => new Intl.DateTimeFormat('en-US', { timeZone: schedule.timeZone, weekday: 'short' }).format(CronOccurrenceAt(schedule, occurrence)!));
    expect(labels).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Mon', 'Tue']);
  });

  it('长周期保留首周的部分执行日，并支持表单允许的完整次数范围', () => {
    const schedule = { type: 'weekly' as const, startAt: '2030-01-02T09:30:00Z', timeZone: 'UTC', daysOfWeek: ['monday', 'friday'] as const, intervalWeeks: 52, occurrences: 3650 };
    expect(CronOccurrenceAt(schedule, 1)).toBe(Date.parse('2030-01-04T09:30:00Z'));
    expect(CronOccurrenceAt(schedule, 2)).toBe(Date.parse('2030-12-30T09:30:00Z'));
    expect(CronOccurrenceAt(schedule, 3650)).toBeGreaterThan(Date.UTC(3800, 0, 1));
  });

  it('纯岗位搜索的投递任务允许不绑定简历', () => {
    const { db, repository } = CreateRepository();
    const task = repository.Create({
      title: '读取岗位', message: '打开招聘网站搜索岗位并读取 JD', scenarioId: 'application',
      schedule: { type: 'once', executeAt: '2030-01-01T09:00:00+08:00', timeZone: 'Asia/Shanghai' },
    });

    expect(task).toMatchObject({ scenarioId: 'application' });
    expect(task).not.toHaveProperty('resumeId');
    db.close();
  });

  it('旧权限记录不再影响任务编辑与调度，简历绑定保留', () => {
    const { db, repository } = CreateRepository();
    const task = repository.Create({
      title: '搜索岗位', message: '只读取岗位', scenarioId: 'application',
      schedule: { type: 'once', executeAt: '2030-01-01T09:00:00+08:00', timeZone: 'Asia/Shanghai' },
    }, { resumeId: 'resume-1' });
    db.prepare('UPDATE cron_tasks SET browser_authorized=1,browser_task_grant_json=? WHERE id=?')
      .run(JSON.stringify({ mode: 'personal_browser_extension', purpose: 'job_search', allowNavigation: true, allowFormFill: false, allowFileUpload: false, allowExternalSend: false, resourceIds: [], grantedAt: '2026-09-23T02:00:00.000Z' }), task.id);

    expect(repository.Update({ cronTaskId: task.id, message: '在 BOSS 搜索产品岗位' }))
      .toMatchObject({ id: task.id, revision: 2, message: '在 BOSS 搜索产品岗位', resumeId: 'resume-1' });
    const [claim] = repository.ClaimDue(Date.parse('2030-01-01T01:00:00Z'));
    expect(claim.task).toMatchObject({ id: task.id, message: '在 BOSS 搜索产品岗位', resumeId: 'resume-1' });
    expect(claim.task).not.toHaveProperty('browserAuthorized');
    expect(claim.task).not.toHaveProperty('browserTaskGrant');
    db.close();
  });

  it('多个过期 occurrence 只 claim 最近一次，其余标记 missed 并全部消费', () => {
    const { db, repository } = CreateRepository();
    const task = repository.Create({ title: '工作日投递', message: '投递合适岗位', scenarioId: 'application', schedule: { type: 'daily', startAt: '2026-08-25T09:00:00+08:00', timeZone: 'Asia/Shanghai', intervalDays: 1, occurrences: 4 } }, { resumeId: 'resume-1' });
    const claims = repository.ClaimDue(Date.parse('2026-08-28T10:00:00+08:00'));
    expect(claims).toHaveLength(1);
    expect(claims[0].run.occurrence).toBe(4);
    expect(repository.Read(task.id)).toMatchObject({ consumedOccurrences: 4, nextRunAt: null, resumeId: 'resume-1' });
    expect(db.prepare('SELECT occurrence,state,reason FROM cron_runs ORDER BY occurrence').all()).toEqual([
      { occurrence: 1, state: 'missed', reason: 'superseded_by_latest' },
      { occurrence: 2, state: 'missed', reason: 'superseded_by_latest' },
      { occurrence: 3, state: 'missed', reason: 'superseded_by_latest' },
      { occurrence: 4, state: 'running', reason: null },
    ]);
    repository.FinishRun(claims[0].run.id, 'completed');
    expect(repository.Read(task.id)?.state).toBe('completed');
    db.close();
  });

  it('一次性任务拒绝过去时间，Schema 拒绝重复星期', () => {
    const { db, repository } = CreateRepository();
    expect(() => repository.Create({ title: '过去', message: '无效', scenarioId: 'default', schedule: { type: 'once', executeAt: '2020-01-01T00:00:00Z', timeZone: 'UTC' } })).toThrow(/future/);
    expect(() => repository.Create({ title: '重复', message: '无效', scenarioId: 'default', schedule: { type: 'weekly', startAt: '2026-09-01T09:00:00+08:00', timeZone: 'Asia/Shanghai', daysOfWeek: ['monday', 'monday'], occurrences: 2 } })).toThrow();
    db.close();
  });

  it('应用重启恢复最后一次 running 时，同时收口父任务状态', () => {
    const { db, repository } = CreateRepository();
    const task = repository.Create({ title: '最后一次', message: '执行', scenarioId: 'default', schedule: { type: 'daily', startAt: '2026-08-30T09:00:00+08:00', timeZone: 'Asia/Shanghai', intervalDays: 1, occurrences: 1 } });
    const claims = repository.ClaimDue(Date.parse('2026-08-30T10:00:00+08:00'));
    expect(claims).toHaveLength(1);
    expect(repository.RecoverInterruptedRuns()).toBe(1);
    expect(repository.ListRuns(task.id)[0]).toMatchObject({ state: 'needsAttention', reason: 'application_restarted' });
    expect(repository.Read(task.id)?.state).toBe('completed');
    db.close();
  });

  it('保存执行配置，复用最近的可用会话并在删除任务后保留执行记录', () => {
    const { db, repository } = CreateRepository();
    const execution = { resultMode: 'same', model: { provider: 'MIMO', name: 'mimo-test' }, reasoningEffort: 'high' };
    const task = repository.Create({ title: '每日报告', message: '汇总', scenarioId: 'default', execution, schedule: { type: 'daily', startAt: '2030-01-01T09:00:00Z', timeZone: 'UTC', intervalDays: 1, occurrences: 3 } });
    expect(repository.Read(task.id)?.execution).toEqual(execution);
    const [first] = repository.ClaimDue(Date.parse('2030-01-01T09:00:00Z'));
    expect(first.conversationId).toBeUndefined();
    db.prepare('INSERT INTO conversations(id) VALUES(?)').run('result-1');
    repository.AttachConversation(first.run.id, 'result-1');
    repository.FinishRun(first.run.id, 'completed');
    expect(repository.ListWithLatestRuns()).toMatchObject([{ id: task.id, conversationId: 'result-1', latestRun: { state: 'completed' } }]);
    const [second] = repository.ClaimDue(Date.parse('2030-01-02T09:00:00Z'));
    expect(second.conversationId).toBe('result-1');
    repository.FinishRun(second.run.id, 'completed');
    db.prepare('UPDATE conversations SET archived=1 WHERE id=?').run('result-1');
    expect(repository.ClaimDue(Date.parse('2030-01-03T09:00:00Z'))[0].conversationId).toBeUndefined();
    expect(() => repository.Delete(task.id, task.revision + 1)).toThrow();
    repository.Delete(task.id, task.revision);
    expect(repository.ListWithLatestRuns()).toEqual([]);
    expect(repository.ListRuns(task.id)).toHaveLength(3);
    db.close();
  });
});
