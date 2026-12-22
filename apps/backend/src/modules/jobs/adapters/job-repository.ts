import { GetNow, WriteAudit, AssertRevision } from '../../../infra/sqlite/helpers';
import { JobToStorage, JobToDisplay, ApplicationStatusDisplay } from '../../../infra/sqlite/enum-map';
import { createHash } from 'node:crypto';
import { CanExclude } from '../domain/job-decision';
import { EvaluateJobsSchema, type EvaluateJobsInput, type EvaluateJobsResult, CandidateQuerySchema, JobCollectionLimits, type JobCandidate, type CandidatePage, type CandidateQuery, type CandidateWriteResult, ParseJobQuery, type CollectedJob, type JobImportResult, type JobQueryInput, type JobQueryResult } from '@avery/contracts';
import { BuildJobQueryWhere } from './job-query';
import { JobCityMatches, MonthlySalaryMinimum, NormalizeJobFilterValue } from '../domain/job-filter';

/** 仅相同来源正文的排除结论可在补采时复用。 */
function CandidateFingerprint({ job, sourceStatus, longTerm, publishedAt }: JobCandidate): string {
  return createHash('sha256').update(JSON.stringify([job.title, job.jd, job.deadline, sourceStatus, longTerm, publishedAt])).digest('hex');
}

/** 岗位行 → 契约 Job ViewModel；枚举映射为稳定英文值，created_at / deadline 由投影列回填。 */
function ToJobViewModel(row: any): any {
  return JobToDisplay({
    ...JSON.parse(row.payload_json), revision: row.revision, createdAt: row.created_at,
    deadline: row.deadline ?? undefined,
  });
}

/** 岗位库的独立事实源；写入基于应用层 ID 幂等 upsert，删除走逻辑墓碑。 */
export class JobRepository {
  private db: any;
  private queryFunctionsRegistered = false;

  constructor({ db }: { db: any }) {
    this.db = db;
  }

  /**
   * 读取全部未删除岗位，按最近更新倒序。
   * 读取前先清理已到截止时间的岗位，使列表结果与数据库的到期事实保持一致。
   */
  ListAll(now: number = GetNow()): any[] {
    this.DeleteExpired(now);
    return this.db.prepare('SELECT payload_json, revision, created_at, deadline FROM jobs WHERE deleted_at IS NULL ORDER BY updated_at DESC').all()
      .map(ToJobViewModel);
  }

  /** 在业务 Worker 内完成筛选和分页；仅返回当前页，排序始终以 ID 破除同时间歧义。 */
  Query(input: JobQueryInput): JobQueryResult {
    const query = ParseJobQuery(input);
    if (!this.queryFunctionsRegistered) {
      this.db.function('avery_job_lower', { deterministic: true }, (value: string) => value.toLowerCase());
      this.db.function('avery_job_monthly_salary', { deterministic: true }, MonthlySalaryMinimum);
      this.db.function('avery_job_filter_value', { deterministic: true }, NormalizeJobFilterValue);
      this.db.function('avery_job_city', { deterministic: true }, JobCityMatches);
      this.queryFunctionsRegistered = true;
    }
    this.DeleteExpired();
    const { sql, values } = BuildJobQueryWhere(query);
    // 方向经共享枚举校验；不可解析月薪在两个方向都置后，同值以入库时间和 ID 保持分页稳定。
    const direction = query.sortDirection === 'asc' ? 'ASC' : 'DESC';
    const salary = "avery_job_monthly_salary(json_extract(j.payload_json, '$.salary'))";
    const score = "json_extract(j.payload_json, '$.assessment.matchScore')";
    const order = query.sort === 'matchScore'
      ? `(${score} IS NULL) ASC, ${score} ${direction}, j.created_at DESC, j.id ASC`
      : query.sort === 'salary'
      ? `(${salary} IS NULL) ASC, ${salary} ${direction}, j.created_at DESC, j.id ASC`
      : `j.created_at ${direction}, j.id ASC`;
    // 总数与页内容在同一读事务中产生，避免其他连接的写入使一次响应自相矛盾。
    return this.db.transaction(() => {
      const total = this.db.prepare(`SELECT COUNT(*) AS total FROM jobs j WHERE ${sql}`).get(...values).total as number;
      const pageCount = Math.ceil(total / query.pageSize);
      const page = Math.min(query.page, Math.max(1, pageCount));
      const items = this.db.prepare(`SELECT j.payload_json, j.revision, j.created_at, j.deadline FROM jobs j WHERE ${sql} ORDER BY ${order} LIMIT ? OFFSET ?`)
        .all(...values, query.pageSize, (page - 1) * query.pageSize).map(ToJobViewModel);
      return { items, total, page, pageSize: query.pageSize, pageCount };
    })();
  }

  /** Agent只读取当前页及其投递状态；单岗位详情也复用可见性、到期及逻辑删除条件。 */
  QueryForAgent(input: JobQueryInput): JobQueryResult {
    return this.db.transaction(() => {
      const result = this.Query(input);
      const statuses = this.db.prepare('SELECT DISTINCT status FROM applications WHERE job_id = ?');
      return { ...result, items: result.items.map((job) => ({ ...job,
        applicationStatuses: statuses.all(job.id).map((row: { status: string }) => ApplicationStatusDisplay[row.status] ?? row.status),
      })) };
    })();
  }

  /**
   * 按 ID 读取岗位原始行，不受岗位库可见性影响（含已到期与已删除的墓碑）。
   * 投递跟踪等关联链路必须拿到存储版本与既有字段，否则到期岗位会在无关写入中被当作新岗位
   * 重新插入，从而丢掉截止时间并让已自动删除的岗位重新出现在岗位库。
   */
  FindById(id: string): any | undefined {
    if (typeof id !== 'string' || id.length === 0 || id.length > 200) return undefined;
    const row = this.db.prepare('SELECT payload_json, revision, created_at, deadline FROM jobs WHERE id = ?').get(id);
    return row ? ToJobViewModel(row) : undefined;
  }

  /** 仅 Worker 可以落盘。与正式库共享来源身份和删除保护，已入库/已跟踪项不占采集名额。 */
  StageCandidates(batch: JobCandidate[], taskId: string): CandidateWriteResult {
    if (!taskId || batch.length > JobCollectionLimits.batchSize) throw new Error('候选批次无效。');
    return this.db.transaction(() => {
      const now = GetNow();
      this.db.prepare('DELETE FROM job_candidates WHERE deadline <= ?').run(now);
      const library = this.db.prepare(`SELECT deleted_at FROM jobs WHERE id = ? OR json_extract(payload_json, '$.collectionIdentity') = ?
        OR (channel = ? AND json_extract(payload_json, '$.url') = ?) ORDER BY deleted_at DESC LIMIT 1`);
      // 补录了明确截止日期时，旧任务不能在新快照到期后重新显示无期限的同一岗位。
      const constrain = this.db.prepare('UPDATE job_candidates SET deadline = ? WHERE identity = ? AND (deadline IS NULL OR deadline > ?)');
      const existing = this.db.prepare('SELECT 1 FROM job_candidates WHERE identity = ? LIMIT 1');
      const write = this.db.prepare(`INSERT INTO job_candidates(task_id, identity, job_id, channel, url, deadline, validity, payload_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(task_id, identity) DO NOTHING`);
      const items: CandidateWriteResult['items'] = [];
      for (const candidate of batch) {
        const { identity, job, validity } = candidate;
        const key = { identity, jobId: job.id };
        try {
          if (!identity || !job.id || !job.title || !job.company || !job.url) throw new Error('候选岗位缺少来源或身份。');
          if (job.deadline !== undefined && !Number.isSafeInteger(job.deadline)) throw new Error('候选截止时间无效。');
          if (job.deadline !== undefined) constrain.run(job.deadline, identity, job.deadline);
          if (candidate.sourceStatus === 'closed' || candidate.sourceStatus === 'stale' || (job.deadline !== undefined && job.deadline <= now)) {
            items.push({ ...key, status: 'expired' }); continue;
          }
          const channel = JobToStorage(job).channel;
          const saved = library.get(job.id, identity, channel, job.url);
          if (saved) { items.push({ ...key, status: saved.deleted_at === null ? 'library' : 'deleted' }); continue; }
          if (this.db.prepare('SELECT 1 FROM job_decisions WHERE identity = ? AND fingerprint = ? AND valid = 0').get(identity, CandidateFingerprint(candidate))) {
            items.push({ ...key, status: 'excluded' }); continue;
          }
          const known = existing.get(identity);
          write.run(taskId, identity, job.id, channel, job.url, job.deadline ?? null, validity, JSON.stringify(candidate));
          items.push({ ...key, status: known ? 'existing' : 'inserted' });
        } catch (error) {
          items.push({ ...key, status: 'failed', error: error instanceof Error ? error.message.slice(0, 300) : '候选写入失败。' });
        }
      }
      return { items };
    })();
  }

  /** 收到明确关停证据后跨任务撤下。仅在任务淘汰时清理其快照。 */
  WithdrawCandidates(identities: string[], expiredTask?: string): void {
    this.db.transaction(() => {
      if (expiredTask) {
        this.db.prepare('DELETE FROM job_candidates WHERE task_id = ?').run(expiredTask);
        this.db.prepare('DELETE FROM job_decisions WHERE task_id = ?').run(expiredTask);
      }
      const remove = this.db.prepare('DELETE FROM job_candidates WHERE identity = ?');
      for (const identity of identities) remove.run(identity);
    })();
  }

  /** 按任务回读快照，未传任务时每个身份只展示最近一条。翻页也要重新判断到期与已入库。 */
  QueryCandidates(input: CandidateQuery): CandidatePage {
    const { taskId, validity, jobId, page, pageSize } = CandidateQuerySchema.parse(input);
    const where = [taskId ? 'task_id = ?' : 'c.rowid IN (SELECT MAX(rowid) FROM job_candidates GROUP BY identity)',
      '(c.deadline IS NULL OR c.deadline > ?)',
      `NOT EXISTS (SELECT 1 FROM jobs j WHERE j.id = c.job_id OR json_extract(j.payload_json, '$.collectionIdentity') = c.identity
        OR (j.channel = c.channel AND json_extract(j.payload_json, '$.url') = c.url))`];
    const args: (string | number)[] = [...(taskId ? [taskId] : []), GetNow()];
    if (jobId) { where.push('job_id = ?'); args.push(jobId); }
    if (validity) { where.push('validity = ?'); args.push(validity); }
    const from = 'FROM job_candidates c WHERE ' + where.join(' AND ');
    return this.db.transaction(() => {
      const { total, uncertain } = this.db.prepare(`SELECT COUNT(*) total, COUNT(*) FILTER (WHERE validity = 'uncertain') uncertain ${from}`).get(...args);
      const rows = this.db.prepare(`SELECT payload_json, deadline, task_id ${from} ORDER BY c.rowid ${taskId ? 'ASC' : 'DESC'} LIMIT ? OFFSET ?`).all(...args, pageSize, (page - 1) * pageSize);
      const progress = taskId ? this.db.prepare('SELECT COUNT(*) FILTER (WHERE valid=1) saved, COUNT(*) FILTER (WHERE valid=0) excluded FROM job_decisions WHERE task_id=?').get(taskId) : undefined;
      return { progress, items: rows.map((row: { payload_json: string; deadline: number | null; task_id: string }) => {
        const item: JobCandidate = JSON.parse(row.payload_json);
        if (row.deadline !== null) item.job.deadline = row.deadline;
        return { ...item, taskId: row.task_id };
      }), total, uncertain, page, pageSize, pageCount: Math.ceil(total / pageSize) };
    })();
  }

  /** 校验整个批次后原子提交。候选原文是唯一事实源，失效、已入库或墓碑记录均不覆盖。 */
  EvaluateJobs(input: EvaluateJobsInput): EvaluateJobsResult {
    const { taskId, items } = EvaluateJobsSchema.parse(input);
    if (new Set(items.map(item => item.jobId)).size !== items.length) throw new Error('同一批次中岗位 ID 重复。');
    return this.db.transaction(() => {
      const now = GetNow();
      const results: EvaluateJobsResult['items'] = [];
      for (const decision of items) {
        const { jobId } = decision;
        const previous = this.db.prepare('SELECT decision_json FROM job_decisions WHERE task_id=? AND job_id=?').get(taskId, jobId);
        if (previous) {
          if (previous.decision_json !== JSON.stringify(decision)) throw new Error('该候选已处理，请重新读取剩余候选。');
          results.push({ jobId, status: 'unchanged' }); continue;
        }
        const candidate = this.QueryCandidates({ taskId, jobId }).items[0];
        if (!candidate) { results.push({ jobId, status: 'unavailable' }); continue; }
        const { identity, job } = candidate;
        if (job.id !== jobId || !job.url || !identity || candidate.sourceStatus === 'closed' || candidate.sourceStatus === 'stale') throw new Error('岗位来源无效。');
        const fingerprint = CandidateFingerprint(candidate);
        const latest = this.db.prepare('SELECT payload_json FROM job_candidates WHERE identity=? ORDER BY rowid DESC LIMIT 1').get(identity);
        const snapshot: JobCandidate = JSON.parse(latest.payload_json);
        if (snapshot.job.title !== job.title || snapshot.job.jd !== job.jd || snapshot.job.url !== job.url) {
          results.push({ jobId, status: 'unavailable' });
          this.db.prepare('DELETE FROM job_candidates WHERE task_id=? AND job_id=?').run(taskId, jobId);
          continue;
        }
        if (decision.valid) {
          const result = this.ImportCollectedJobs([candidate]).items[0];
          if (result.status !== 'inserted') throw new Error(result.error || '来源岗位已变化。');
          const assessment = { matchScore: decision.matchScore, recommendation: decision.recommendation, evaluatedAt: now };
          this.db.prepare("UPDATE jobs SET payload_json = json_set(payload_json, '$.assessment', json(?)) WHERE id = ?").run(JSON.stringify(assessment), jobId);
        } else if (!CanExclude(candidate, decision.reason, decision.evidence, now)) {
          throw new Error('无效依据不足，请引用原文中的明确停招或已过期日期。专业和届别差异仅影响匹配度。');
        }
        this.db.prepare('INSERT INTO job_decisions VALUES (?, ?, ?, ?, ?, ?, ?)').run(taskId, jobId, identity, fingerprint, JSON.stringify(decision), Number(decision.valid), now);
        this.db.prepare('DELETE FROM job_candidates WHERE identity=?').run(identity);
        results.push({ jobId, status: decision.valid ? 'saved' : 'excluded' });
      }
      const page = this.QueryCandidates({ taskId, pageSize: 1 });
      return { items: results, ...page.progress!, remaining: page.total };
    })();
  }

  /**
   * 批量采集走独立写入口：墓碑不复活，事实更新不覆盖用户编辑或投递状态。
   * 每条使用嵌套事务隔离坏记录；整个批次由 Worker 串行提交后才报告数量。
   */
  ImportCollectedJobs(batch: CollectedJob[]): JobImportResult {
    if (!Array.isArray(batch) || batch.length > 25) throw new Error('采集写入批次无效。');
    const factKeys = ['company', 'title', 'city', 'salary', 'experience', 'education', 'companySize', 'jobSeekingType', 'channel', 'url', 'jd', 'deadline'] as const;
    return this.db.transaction(() => {
      this.DeleteExpired();
      const items: JobImportResult['items'] = [];
      for (const entry of batch) {
        try {
          const result = this.db.transaction(() => {
            if (!entry.identity || !entry.job?.title || !entry.job.company) throw new Error('来源岗位缺少稳定身份、名称或企业。');
            const existing = this.db.prepare(`SELECT id, payload_json, revision, deleted_at FROM jobs
              WHERE id = ? OR json_extract(payload_json, '$.collectionIdentity') = ?
              OR (? != '' AND channel = ? AND json_extract(payload_json, '$.url') = ?)
              ORDER BY (deleted_at IS NOT NULL) DESC, (id = ?) DESC LIMIT 1`)
              .get(entry.job.id, entry.identity, entry.job.url ?? '', JobToStorage(entry.job).channel, entry.job.url ?? '', entry.job.id);
            if (existing?.deleted_at !== null && existing?.deleted_at !== undefined) {
              return { identity: entry.identity, jobId: existing.id, status: 'deleted' as const };
            }
            const old = existing ? JobToDisplay(JSON.parse(existing.payload_json)) : undefined;
            const next = { ...(old ?? {}), id: existing?.id ?? entry.job.id };
            const facts: Record<string, unknown> = {};
            const edited = new Set<string>(old?.collectionUserEditedFields ?? []);
            for (const key of factKeys) {
              const incoming = entry.job[key];
              if (old && (old.collectionFacts ? key in old.collectionFacts && old[key] !== old.collectionFacts[key] : old[key] !== undefined && old[key] !== '')) edited.add(key);
              // 来源缺失不清空已有事实；旧记录首次采集只补空字段，不猜测用户意图。
              if (incoming === undefined || incoming === '') continue;
              facts[key] = incoming;
              if (!edited.has(key)) next[key] = incoming;
            }
            if (!old) Object.assign(next, { favorite: false, city: next.city ?? '', experience: next.experience ?? '', jd: next.jd ?? '' });
            Object.assign(next, {
              collectionFacts: { ...(old?.collectionFacts ?? {}), ...facts }, collectionIdentity: entry.identity, collectionUserEditedFields: [...edited],
              platform: entry.platform, sourceId: entry.sourceId, originalJobId: entry.originalJobId,
              sourceUrl: entry.sourceUrl, collectedAt: entry.collectedAt,
            });
            this.Upsert(next, existing?.revision);
            return { identity: entry.identity, jobId: next.id, status: existing ? 'existing' as const : 'inserted' as const };
          })();
          items.push(result);
        } catch (error) {
          items.push({ identity: entry.identity, jobId: entry.job?.id ?? '', status: 'failed', error: error instanceof Error ? error.message.slice(0, 300) : '岗位写入失败。' });
        }
      }
      return { items };
    })();
  }

  /**
   * 清理已到截止时间的岗位；写逻辑墓碑而非物理删除，保证被投递引用的岗位快照仍可追溯。
   * deadline 已建部分索引，代价与到期数量成正比，因此可以直接在每个读取路径前调用。
   */
  DeleteExpired(now: number = GetNow()): number {
    const result = this.db.prepare('UPDATE jobs SET deleted_at = ?, updated_at = ? WHERE deleted_at IS NULL AND deadline IS NOT NULL AND deadline <= ?')
      .run(now, now, now);
    if (result.changes > 0) WriteAudit(this.db, 'system', 'cleanup', 'job', null, { expired: result.changes });
    return result.changes;
  }

  /** 创建或编辑岗位；已存在 ID 时校验期望版本、更新并清除逻辑删除标记；写入前将枚举映射为存储中文值。 */
  Upsert(job: any, expectedRevision?: number): any {
    if (!job || typeof job !== 'object') throw new Error('Job is invalid.');
    if (typeof job.id !== 'string' || job.id.length === 0 || job.id.length > 200) throw new Error('Job id is invalid.');
    if (typeof job.title !== 'string' || job.title.length === 0 || job.title.length > 300) throw new Error('Job title is invalid.');
    if (typeof job.channel !== 'string' || job.channel.length === 0 || job.channel.length > 100) throw new Error('Job channel is invalid.');
    // 缺省 deadline 表示长期有效；显式传入时必须是可比较的 UTC 毫秒，非法值直接拒绝而不是回退成长期有效。
    if (job.deadline !== undefined && job.deadline !== null && (typeof job.deadline !== 'number' || !Number.isSafeInteger(job.deadline) || job.deadline <= 0)) {
      throw new Error('Job deadline is invalid.');
    }
    const storageJob = JobToStorage(job);
    const now = GetNow();
    const existing = this.db.prepare('SELECT revision, payload_json FROM jobs WHERE id = ?').get(job.id);
    // 普通编辑不能注入评分。岗位正文变化后移除已经失去依据的建议。
    const original = existing && JSON.parse(existing.payload_json);
    delete storageJob.assessment;
    if (original?.assessment && ['company', 'title', 'jd', 'city', 'education', 'experience', 'jobSeekingType', 'salary'].every(key => original[key] === storageJob[key])) {
      storageJob.assessment = original.assessment;
    }
    if (existing) AssertRevision(existing, expectedRevision, 'job', job.id);
    const nextRevision = existing ? existing.revision + 1 : 1;
    this.db.prepare('INSERT INTO jobs(id, payload_json, is_favorite, channel, deadline, revision, created_at, updated_at, deleted_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, NULL) ON CONFLICT(id) DO UPDATE SET payload_json = excluded.payload_json, is_favorite = excluded.is_favorite, channel = excluded.channel, deadline = excluded.deadline, revision = excluded.revision, updated_at = excluded.updated_at, deleted_at = NULL')
      .run(job.id, JSON.stringify(storageJob), storageJob.favorite ? 1 : 0, storageJob.channel, storageJob.deadline ?? null, nextRevision, now, now);
    WriteAudit(this.db, 'user', 'save', 'job', job.id, {});
    return { id: job.id, revision: nextRevision };
  }

  /** 切换岗位收藏状态；校验期望版本，同步更新 payload 与投影列。 */
  SetFavorite(id: string, favorite: boolean, expectedRevision?: number): any {
    if (typeof id !== 'string' || id.length === 0 || id.length > 200) throw new Error('Job id is invalid.');
    const existing = this.db.prepare('SELECT payload_json, revision FROM jobs WHERE id = ?').get(id);
    if (!existing) throw new Error('Job was not found.');
    AssertRevision(existing, expectedRevision, 'job', id);
    const payload = JobToStorage(JSON.parse(existing.payload_json));
    payload.favorite = Boolean(favorite);
    const nextRevision = existing.revision + 1;
    this.db.prepare('UPDATE jobs SET is_favorite = ?, payload_json = ?, revision = ?, updated_at = ? WHERE id = ?').run(favorite ? 1 : 0, JSON.stringify(payload), nextRevision, GetNow(), id);
    WriteAudit(this.db, 'user', favorite ? 'favorite' : 'unfavorite', 'job', id, {});
    return { id, isFavorite: Boolean(favorite), revision: nextRevision };
  }

  /** 批量逻辑删除；更新与逐项审计同事务提交，不移除关联投递记录。 */
  DeleteMany(ids: string[]): { ids: string[] } {
    // 先整体校验再开启事务，避免非法 ID 造成部分删除；墓碑继续参与采集防重。
    if (!Array.isArray(ids) || ids.length === 0 || ids.length > 10000 || ids.some((id) => typeof id !== 'string' || id.length === 0 || id.length > 200)) {
      throw Object.assign(new Error('批量删除岗位参数无效。'), { code: 'VALIDATION_ERROR' });
    }
    return this.db.transaction(() => {
      const now = GetNow();
      const update = this.db.prepare('UPDATE jobs SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL');
      const deleted: string[] = [];
      for (const id of new Set(ids)) {
        if (update.run(now, now, id).changes > 0) {
          deleted.push(id);
          WriteAudit(this.db, 'user', 'delete', 'job', id, { batch: true });
        }
      }
      return { ids: deleted };
    })();
  }

  /** 逻辑删除岗位；被投递引用时保留墓碑以维持投递快照。 */
  Delete(id: string): any {
    if (typeof id !== 'string' || id.length === 0 || id.length > 200) throw new Error('Job id is invalid.');
    this.db.prepare('UPDATE jobs SET deleted_at = ?, updated_at = ? WHERE id = ?').run(GetNow(), GetNow(), id);
    WriteAudit(this.db, 'user', 'delete', 'job', id, {});
    return { id };
  }
}
