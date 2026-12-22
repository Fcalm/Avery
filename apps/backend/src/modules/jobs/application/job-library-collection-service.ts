import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as Delay } from 'node:timers/promises';
import { EvaluateJobsSchema, CampusJobCollectionTimeoutMs, JobCollectionInputSchema, JobCollectionLimits, type CollectedJob, type JobCollectionInput, type JobCollectionTask, type CandidateWriteResult, type CandidatePage, type CandidateQuery, type JobCandidate, type RecruitmentSource } from '@avery/contracts';
import { JobCityMatches, NormalizeJobFilterValue } from '../domain/job-filter';
import { MatchesCollectionKeyword } from '../domain/job-collection-keyword';
import { ConflictsWithCohort } from '../domain/campus-recruitment';
import { ClassifyCandidate } from '../domain/job-validity';
import type { NormalizedJob } from '../domain/ats-source';
import type { CollectionStore, JobCollectionExecution, JobCollectionWorkspace, JobLibraryCollectionOptions } from './job-collection-ports';

const CampusAtsSegmentTimeoutMs = 75_000;
const CampusFeishuSourceTimeoutMs = 180_000;

function Failure(message: string, code = 'VALIDATION_ERROR'): Error { return Object.assign(new Error(message), { code }); }
function Message(error: unknown): string { return (error instanceof Error ? error.message : String(error)).slice(0, 500); }
/** ATS可能返回HTML或纯文本；只保留正文和段落，不渲染远端HTML，也不压平原有换行。 */
function PlainText(value?: string): string {
  return (value ?? '').replace(/\r\n?/g, '\n')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<br\b[^>]*>/gi, '\n').replace(/<\/?(?:p|div|li|ul|ol|h[1-6]|section|article)\b[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '').replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&')
    .replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** 共用来源身份；同一租户岗位出现在多个入口时仍只写入一次。 */
export function NormalizeCollectedAtsJob(job: NormalizedJob): CollectedJob {
  const identity = `${job.ats}:${job.tenant}:${job.atsJobId}`;
  return {
    identity, platform: job.ats, sourceId: job.sourceId, originalJobId: job.atsJobId,
    sourceUrl: job.sourceUrl, collectedAt: job.lastSeenAt, publishedAt: job.publishedAt,
    sourceStatus: job.status, longTerm: job.longTerm,
    job: {
      // 沿用已有 ATS 候选保存的 ID，兼容此前保存的岗位。
      id: `job-ats-${createHash('sha256').update(job.id).digest('hex').slice(0, 32)}`,
      company: job.company, title: job.title, city: job.locations.join(' / '), salary: job.salary,
      experience: job.experience ?? '', education: job.education, jobSeekingType: job.jobType,
      channel: 'company_website', favorite: false, url: job.applicationUrl, deadline: job.deadline,
      jd: [PlainText(job.description), PlainText(job.requirements)].filter(Boolean).join('\n\n'),
    },
  };
}

/** 后端独立长任务：不依赖模型/会话，业务写入与事实快照分离，进度只统计确认落盘批次。 */
export class JobLibraryCollectionService {
  private state: CollectionStore = { schemaVersion: 1, customSources: [], sourceOverrides: {}, tasks: [] };
  private initialized?: Promise<void>;
  private persistTail: Promise<void> = Promise.resolve();
  private active?: { task: JobCollectionTask; controller: AbortController; work: Promise<void> };
  private starting = false;
  private closing = false;
  private workspace: JobCollectionWorkspace;

  constructor(private readonly options: JobLibraryCollectionOptions) {
    this.workspace = options.openWorkspace(options.workspacePath);
  }
  Initialize(): Promise<void> { return this.initialized ??= this.Load(); }
  private async Load(): Promise<void> {
    const state = await this.workspace.Read();
    if (state) this.state = state;
    // 未正常退出的任务不会在重启后继续后台执行或冒充完成。
    for (const task of this.state.tasks) if (task.status === 'running') {
      task.status = 'interrupted'; task.finishedAt = task.updatedAt = Date.now();
      task.warnings.push('应用退出中断采集；已保存的结果保留。');
    }
    await this.Persist();
  }
  private Persist(): Promise<void> {
    const workspace = this.workspace;
    const snapshot = structuredClone(this.state);
    const operation = this.persistTail.catch(() => undefined).then(() => workspace.Write(snapshot));
    this.persistTail = operation;
    return operation;
  }
  HasActiveTask(): boolean { return this.starting || Boolean(this.active); }
  HasActiveBrowserTask(): boolean { return Boolean(this.active && (this.active.task.request.channel === 'boss_zhipin' || this.active.task.request.browserFallback)); }
  async ListRecruitmentSources(): Promise<RecruitmentSource[]> {
    await this.Initialize();
    return [...this.options.sources, ...this.state.customSources].map((source) => ({ ...source, ...this.state.sourceOverrides[source.sourceId] }));
  }
  async SetRecruitmentSourceEnabled(sourceId: string, enabled: boolean): Promise<RecruitmentSource> {
    const source = (await this.ListRecruitmentSources()).find((entry) => entry.sourceId === sourceId);
    if (!source) throw Failure('企业来源不存在。');
    this.state.sourceOverrides[sourceId] = { ...this.state.sourceOverrides[sourceId], enabled };
    await this.Persist(); return { ...source, enabled };
  }
  /** 跨重启按任务读取候选，正式岗位查询始终保持隔离。 */
  QueryCandidates(query: CandidateQuery): Promise<CandidatePage> { return this.options.queryCandidates(query); }
  async EvaluateJobs(raw: unknown) {
    const input = EvaluateJobsSchema.parse(raw);
    const task = await this.GetJobCollectionTask(input.taskId);
    if (!task || task.destination !== 'candidate_pool' || task.status === 'running') throw Failure('请使用已结束采集的候选任务。');
    if (!this.options.evaluateJobs) throw Failure('当前工作区未配置岗位分析。');
    return this.options.evaluateJobs(input);
  }
  async GetJobCollectionTask(taskId?: string): Promise<JobCollectionTask | null> {
    await this.Initialize();
    const task = (taskId ? this.state.tasks.find((task) => task.taskId === taskId) : this.state.tasks[0]) ?? null;
    // 终态只有在最终记录保存、任务锁释放后才对外发布，防止“已完成”后立即启动被误判占用。
    if (task && task.status !== 'running' && this.active?.task === task) await this.active.work;
    return structuredClone(task);
  }
  /** Agent等待同一个持久任务收尾；重放只复用任务，不重新采集或重复写入。 */
  async CollectAndWait(input: JobCollectionInput, execution: JobCollectionExecution): Promise<JobCollectionTask> {
    await this.Initialize();
    const existing = execution.idempotencyKey ? this.state.tasks.find((task) => task.idempotencyKey === execution.idempotencyKey) : undefined;
    if (!existing && execution.reconcileOnly) throw Failure('原采集任务记录不可用，请先读取候选池核对，不自动重新采集。', 'JOB_COLLECTION_TASK_MISSING');
    // 旧任务可能缺少新增的缺省字段；两侧统一规范化，升级后重放不能误判参数冲突。
    if (existing && JSON.stringify(JobCollectionInputSchema.parse(existing.request)) !== JSON.stringify(JobCollectionInputSchema.parse(input))) throw Failure('采集幂等键对应的参数不一致。');
    const task = existing ?? await this.StartJobCollection(input, execution);
    if (this.active?.task.taskId === task.taskId) await this.active.work;
    return (await this.GetJobCollectionTask(task.taskId))!;
  }
  async StartJobCollection(input: JobCollectionInput, execution: JobCollectionExecution = {}): Promise<JobCollectionTask> {
    if (this.active && this.active.task.status !== 'running') await this.active.work;
    if (this.closing || this.HasActiveTask()) throw Failure('已有采集任务正在运行，请等待或取消。', 'RESOURCE_LOCKED');
    this.starting = true;
    try {
      await this.Initialize();
      const parsed = JobCollectionInputSchema.safeParse(input);
      if (!parsed.success) throw Failure(parsed.error.issues.map((issue) => issue.message).join('；'));
      const request = parsed.data;
      if (execution.signal?.aborted || (execution.deadline ?? Infinity) <= Date.now()) throw Failure('采集开始前已取消或超时。', execution.signal?.aborted ? 'CANCELLED' : 'TIMEOUT');
      const catalog = await this.ListRecruitmentSources();
      const selected = request.channel === 'company_website'
        ? catalog.filter((source) => source.enabled && (!request.sourceIds?.length || request.sourceIds.includes(source.sourceId))) : [];
      if (request.sourceIds?.some((id) => !selected.some((source) => source.sourceId === id))) throw Failure('指定来源不存在或已停用。');
      if (request.channel === 'company_website' && !selected.length) throw Failure('没有可用的企业招聘来源。');
      const now = Date.now();
      const defaultTimeout = request.channel === 'campus_aggregator' ? CampusJobCollectionTimeoutMs : Math.min(30 * 60_000, 120_000 + request.targetCount * 5000);
      const task: JobCollectionTask = {
        taskId: `collection-${randomUUID()}`, request, status: 'running', createdAt: now, updatedAt: now,
        ...(execution.idempotencyKey ? { idempotencyKey: execution.idempotencyKey } : {}),
        deadline: Math.min(execution.deadline ?? Infinity, now + (this.options.taskTimeoutMs?.(request.targetCount) ?? defaultTimeout)),
        destination: 'candidate_pool', uncertain: 0, skippedLibrary: 0,
        scanned: 0, collected: 0, inserted: 0, existing: 0, skippedDeleted: 0, failedWrites: 0,
        sources: selected.map((source) => ({ sourceId: source.sourceId, company: source.company, status: 'pending', segments: 0, received: 0 })), warnings: [],
      };
      const dropped = this.state.tasks[99];
      this.state.tasks = [task, ...this.state.tasks].slice(0, 100);
      if (dropped) await this.options.withdrawCandidates([], dropped.taskId);
      await this.Persist();
      const controller = new AbortController();
      // 先占有任务锁再启动异步工作；避免快速重复点击在首次 await 期间创建第二个任务。
      const active = { task, controller, work: Promise.resolve() };
      this.active = active;
      const abort = () => controller.abort(Date.now() >= task.deadline ? 'timed_out' : 'cancelled');
      if (execution.signal?.aborted) abort();
      else execution.signal?.addEventListener('abort', abort, { once: true });
      active.work = this.Run(task, selected, controller, execution.collectBoss, execution.withBrowser).finally(() => {
        execution.signal?.removeEventListener('abort', abort);
        if (this.active === active) this.active = undefined;
      });
      // 运行期存储失败仍保留内存错误进度，避免未处理 rejection 破坏 Utility Process。
      void active.work.catch((error) => { task.status = 'failed'; task.warnings.push(`采集记录保存失败：${Message(error)}`); });
      return structuredClone(task);
    } finally { this.starting = false; }
  }
  async CancelJobCollection(taskId: string): Promise<JobCollectionTask> {
    await this.Initialize();
    if (this.active?.task.taskId === taskId) {
      this.active.controller.abort('cancelled');
      // 不提前声明取消完成；等待已经提交 Worker 的批次落盘并计数。
      await this.active.work;
    }
    const task = await this.GetJobCollectionTask(taskId);
    if (!task) throw Failure('采集任务不存在。');
    return task;
  }
  async Close(): Promise<void> {
    this.closing = true;
    while (this.starting) await Delay(10);
    this.active?.controller.abort('interrupted');
    await this.active?.work;
    await this.persistTail;
  }
  async SetWorkspacePath(workspacePath: string): Promise<void> {
    if (this.HasActiveTask()) throw Failure('采集任务运行时不能切换工作空间。', 'RESOURCE_LOCKED');
    await this.persistTail;
    this.workspace = this.options.openWorkspace(workspacePath);
    this.state = { schemaVersion: 1, customSources: [], sourceOverrides: {}, tasks: [] };
    this.initialized = undefined;
    await this.Initialize();
  }
  private async Update(task: JobCollectionTask): Promise<void> { task.updatedAt = Date.now(); await this.Persist(); }
  private async Run(task: JobCollectionTask, sources: RecruitmentSource[], controller: AbortController, collectBoss = this.options.collectBoss, withBrowser = this.options.withBrowser): Promise<void> {
    const isCampus = task.request.channel === 'campus_aggregator';
    const timer = setTimeout(() => controller.abort('timed_out'), Math.max(1, task.deadline - Date.now()));
    const seen = new Set<string>(), inspected = new Set<string>();
    const filtered = { excluded: 0, expired: 0, closed: 0, city: 0, company: 0, cohort: 0, keyword: 0, jobSeekingType: 0, education: 0, unknownJobType: 0, unknownEducation: 0 };
    task.filtered = filtered;
    const batch: JobCandidate[] = [];
    const withdrawn = new Set<string>();
    const Check = () => {
      if (Date.now() >= task.deadline) controller.abort('timed_out');
      if (controller.signal.aborted) throw Failure('采集已停止。', 'CANCELLED');
    };
    const Flush = async (settleOnTimeout = false) => {
      if (!settleOnTimeout) Check();
      if (withdrawn.size) {
        await this.options.withdrawCandidates([...withdrawn]);
        withdrawn.clear();
        if (!settleOnTimeout) Check();
      }
      if (!batch.length) return;
      const pending = batch.splice(0);
      const uncertain = new Set(pending.filter(c => c.validity === 'uncertain').map(c => c.identity));
      let result: CandidateWriteResult;
      try { result = await this.options.stageCandidates(pending, task.taskId); }
      catch (error) {
        task.failedWrites += pending.length;
        await this.Update(task);
        throw error;
      }
      for (const item of result.items) {
        if ((item.status === 'inserted' || item.status === 'existing') && uncertain.has(item.identity)) task.uncertain!++;
        if (item.status === 'inserted') task.inserted++;
        else if (item.status === 'library') task.skippedLibrary!++;
        else if (item.status === 'excluded') filtered.excluded++;
        else if (item.status === 'expired') filtered.expired++;
        else if (item.status === 'existing') task.existing++;
        else if (item.status === 'deleted') task.skippedDeleted++;
        else { task.failedWrites++; if (task.warnings.length < 50) task.warnings.push(`岗位写入失败：${item.error ?? item.jobId}`); }
      }
      task.collected = task.inserted + task.existing;
      await this.Update(task);
      if (!settleOnTimeout) Check();
    };
    const Accept = async (entry: CollectedJob): Promise<boolean> => {
      Check();
      const firstInspection = !inspected.has(entry.identity);
      if (firstInspection) { inspected.add(entry.identity); task.scanned++; }
      if (seen.has(entry.identity)) return task.collected < task.request.targetCount;
      const candidate = ClassifyCandidate(entry, Date.now());
      if (typeof candidate === 'string') {
        if (firstInspection) filtered[candidate]++;
        withdrawn.add(entry.identity);
        return task.collected < task.request.targetCount;
      }
      const fields = task.request.keywordScope === 'title' ? entry.job.title : [entry.job.title, entry.job.company, entry.job.jd];
      if (!MatchesCollectionKeyword(fields, task.request.keyword)) {
        if (firstInspection) filtered.keyword++;
        return task.collected < task.request.targetCount;
      }
      if (task.request.city && task.request.city !== '全国' && !JobCityMatches(entry.job.city, task.request.city)) {
        if (firstInspection) filtered.city++;
        return task.collected < task.request.targetCount;
      }
      if (task.request.company && !entry.job.company.toLowerCase().includes(task.request.company.toLowerCase())) {
        if (firstInspection) filtered.company++;
        return task.collected < task.request.targetCount;
      }
      // 公告届别仅用于发现，官网岗位明确标出其他届别时排除。
      if (task.request.graduationYear && ConflictsWithCohort(entry.job.title + '\n' + entry.job.jd, task.request.graduationYear)) {
        if (firstInspection) filtered.cohort++;
        return task.collected < task.request.targetCount;
      }
      // 明确标为实习生的岗位不能因门户归类为校园招聘而混入全职校招。
      if (task.request.jobSeekingTypes.length && (!task.request.jobSeekingTypes.some((type) => type === entry.job.jobSeekingType)
        || (entry.job.jobSeekingType !== 'intern' && /实习生|实习岗|实习[）)】]|实习$/.test(entry.job.title)))) {
        if (firstInspection) { filtered.jobSeekingType++; if (!entry.job.jobSeekingType) filtered.unknownJobType++; }
        return task.collected < task.request.targetCount;
      }
      if (task.request.educations.length) {
        const education = NormalizeJobFilterValue('education', entry.job.education);
        if (!task.request.educations.some((value) => value === education)) {
          if (firstInspection) { filtered.education++; if (!education) filtered.unknownEducation++; }
          return task.collected < task.request.targetCount;
        }
      }
      seen.add(entry.identity); batch.push(candidate);
      // BOSS 逐页读取较慢，通过筛选即等待入池确认，不能让不足一批的结果在超时或取消时丢失。
      if (task.request.channel === 'boss_zhipin' || batch.length >= Math.min(JobCollectionLimits.batchSize, task.request.targetCount - task.collected)) await Flush();
      return task.collected < task.request.targetCount;
    };
    try {
      if (task.request.channel === 'campus_aggregator') {
        const result = await this.workspace.DiscoverCampus(task.request, controller.signal);
        Check(); sources = result.sources; task.discovery = result.discovery;
        task.sources = sources.map((source) => ({ sourceId: source.sourceId, company: source.company, status: 'pending', segments: 0, received: 0 }));
        task.warnings.push('汇总公告仅用于发现入口；届别/批次来自第三方，需以官网岗位说明核实，未复制第三方摘要或截止日期。');
        if (result.discovery.skipped) task.warnings.push(`跳过 ${result.discovery.skipped} 条公告：${Object.entries(result.discovery.reasons).map(([reason, count]) => `${reason} ${count}`).join('，')}。来源：${result.discovery.url}`);
        await this.Update(task);
      }
      if (task.request.channel === 'boss_zhipin') {
        task.sources.push({ sourceId: 'boss_zhipin', company: 'BOSS直聘', status: 'running', segments: 1, received: 0 });
        await this.Update(task);
        await collectBoss({ engine:task.request.engine, keyword: task.request.keyword, city: task.request.city!, jobSeekingTypes: task.request.jobSeekingTypes,
          educations: task.request.educations, signal: controller.signal, deadline: task.deadline, accept: Accept });
        task.sources[0].received = task.scanned; task.sources[0].status = task.collected >= task.request.targetCount ? 'partial' : 'completed';
      } else {
        // 批量发现时先使用通常可后台读取的来源，浏览器受限来源放后，减少冷启动时串行导航。
        if (task.request.browserFallback) sources = sources.slice().sort((a,b) => Number(a.platform === 'feishu') - Number(b.platform === 'feishu'));
        for (const source of sources) {
          Check(); if (task.collected >= task.request.targetCount) break;
          const progress = task.sources.find((entry) => entry.sourceId === source.sourceId)!;
          progress.status = 'running'; await this.Update(task);
          try {
            const Hybrid = async () => {
              if (!withBrowser) throw Failure('当前宿主未提供飞书浏览器辅助采集，请连接浏览器后重试。', 'BROWSER_UNAVAILABLE');
              progress.browserAssisted = true; await this.Update(task);
              const note = '浏览器辅助读取官网原生关键词搜索结果，完成状态只代表该查询范围，不代表企业全部岗位。';
              if (!task.warnings.includes(note)) task.warnings.push(note);
              const report = await withBrowser((browser) => this.workspace.RunFeishu({ browser, source, request: task.request, signal: controller.signal,
                deadline: Math.min(task.deadline, Date.now() + (isCampus ? CampusFeishuSourceTimeoutMs : 60_000)),
                accept: (job) => Accept(NormalizeCollectedAtsJob(job)) }),task.request.engine);
              progress.received = report.received; progress.segments++;
              progress.status = report.errors.length ? 'failed' : report.complete ? 'completed' : 'partial';
              if (report.errors.length) { progress.error = report.errors.join('；').slice(0,500); task.warnings.push(`${source.company}：${progress.error}`); }
              await Flush();
            };
            if (source.platform === 'feishu' && task.request.browserFallback && await this.workspace.HasCachedFeishuQuery(source, task.request)) {
              await Hybrid(); await this.Update(task); continue;
            }
            let previousCursor = '', stalled = 0;
            while (task.collected < task.request.targetCount) {
              Check();
              const result = await this.workspace.RunAts(source, controller.signal, {
                firstPageOnly: progress.segments === 0 && task.request.targetCount - task.collected <= 25 && ['beisen', 'moka'].includes(source.platform),
                useCache: progress.segments === 0, refresh: task.request.refresh, reusePartial: true,
                ...(isCampus ? { segmentTimeoutMs: CampusAtsSegmentTimeoutMs } : {}),
              });
              if (result.cacheHit && result.snapshotStatus === 'partial' && !task.warnings.includes('复用了近期已读取的部分官网岗位；该缓存不代表企业岗位已完整遍历。')) task.warnings.push('复用了近期已读取的部分官网岗位；该缓存不代表企业岗位已完整遍历。');
              Check(); progress.segments++; progress.received = Math.max(progress.received, result.receivedCount);
              if (source.platform === 'feishu' && task.request.browserFallback && result.errors.some(error => error.code === 'SOURCE_BROWSER_REQUIRED')) {
                await Hybrid(); break;
              }
              for (const id of result.closedIdentities ?? []) withdrawn.add(id);
              for (const job of result.jobs) {
                if (!await Accept(NormalizeCollectedAtsJob(job))) break;
              }
              // 每段结束即落盘，部分失败和取消不依赖整个来源遍历完毕。
              await Flush();
              const warning = result.errors.map((error) => `${error.code}: ${error.message}`).join('；');
              if (task.request.channel !== 'campus_aggregator') this.state.sourceOverrides[source.sourceId] = { ...this.state.sourceOverrides[source.sourceId],
                ...(result.jobs.length ? { lastValidatedAt: result.finishedAt } : {}), lastError: warning || undefined };
              if (task.collected >= task.request.targetCount) { progress.status = result.snapshotStatus === 'complete' ? 'completed' : 'partial'; break; }
              if (result.snapshotStatus === 'complete') { progress.status = 'completed'; break; }
              if (result.scope === 'single_job' && !result.errors.length) { progress.status = 'partial'; break; }
              if (!result.continuation) throw Failure(warning || '来源未能完成遍历，且没有可继续执行的检查点。');
              const cursor = `${result.continuation.nextPage}:${result.continuation.pendingRows?.length ?? 0}:${result.jobs.length}`;
              stalled = cursor === previousCursor ? stalled + 1 : 0; previousCursor = cursor;
              if (stalled >= 3) throw Failure(warning || '来源连续三段未取得进展。');
              if (stalled) await Delay(1000, undefined, { signal: controller.signal });
              await this.Update(task);
            }
          } catch (error) {
            if (controller.signal.aborted) throw error;
            progress.status = 'failed'; progress.error = Message(error);
            if (task.request.channel !== 'campus_aggregator') this.state.sourceOverrides[source.sourceId] = { ...this.state.sourceOverrides[source.sourceId], lastError: progress.error };
            if (task.warnings.length < 50) task.warnings.push(`${source.company}：${progress.error}`);
            await Flush();
          }
          await this.Update(task);
        }
      }
      await Flush();
      task.status = task.collected >= task.request.targetCount ? 'completed'
        : task.sources.length > 0 && task.sources.every((source) => source.status === 'failed') && !task.collected ? 'failed' : 'completed_with_shortage';
      if (task.status === 'completed_with_shortage') task.warnings.push(`来源耗尽或部分失败，实际采集 ${task.collected}/${task.request.targetCount} 个岗位。`);
    } catch (error) {
      // 校招汇总总超时后仅结算已通过筛选的尾批；用户取消或应用退出时不新增写入。
      const settleCampusTimeout = isCampus && controller.signal.reason === 'timed_out';
      if (!controller.signal.aborted || settleCampusTimeout) {
        try { await Flush(settleCampusTimeout); }
        catch (writeError) { task.warnings.push(`最后批次保存失败：${Message(writeError)}`); }
      }
      if (settleCampusTimeout && task.collected >= task.request.targetCount) task.status = 'completed';
      else task.status = controller.signal.aborted ? (controller.signal.reason === 'interrupted' ? 'interrupted' : controller.signal.reason === 'timed_out' ? 'timed_out' : 'cancelled') : 'failed';
      task.warnings.push(controller.signal.aborted ? '采集停止，已保存的结果保留。' : Message(error));
      for (const source of task.sources) if (source.status === 'running') { source.status = controller.signal.aborted ? 'partial' : 'failed'; source.error = Message(error); }
    } finally {
      if (task.request.channel === 'boss_zhipin' && task.sources[0]) task.sources[0].received = task.scanned;
      // 按首次检查时的第一个不满足条件计数，重复来源/累计快照不会放大筛除数量。
      if (filtered.expired || filtered.closed) task.warnings.push(`跳过已过期 ${filtered.expired} 个、已关闭 ${filtered.closed} 个岗位。`);
      if (filtered.city || filtered.company || filtered.cohort) task.warnings.push(`筛除城市不符 ${filtered.city} 个、企业不符 ${filtered.company} 个、届别冲突 ${filtered.cohort} 个。`);
      if (filtered.keyword + filtered.jobSeekingType + filtered.education) task.warnings.push(`检查过程筛除：关键词 ${filtered.keyword}，求职类型 ${filtered.jobSeekingType}（未知 ${filtered.unknownJobType}），学历 ${filtered.education}（未知 ${filtered.unknownEducation}）。`);
      clearTimeout(timer); task.finishedAt = Date.now(); await this.Update(task);
    }
  }
}
