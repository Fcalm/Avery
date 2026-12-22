import { createHash } from 'node:crypto';
import {
  JobCollectionInputSchema,
  ProfileTemplateForCategory,
  type JobCollectionTask,
  type RecruitmentSource,
  type ProfileItemDto,
  type WorkspaceViewModel,
  type JobQueryResult,
} from '@avery/contracts';
import { setTimeout as delay } from 'node:timers/promises';
import { ProfileVersion } from '../profiles/application/profile-change';
import type { BrowserAutomationPort } from '@avery/agent-sdk';
import { AgentTools, type ToolName } from './tools';
import { ExternalFormSession } from './form-session';

export interface AccessPorts {
  command(
    channel: string,
    key: string | undefined,
    ...args: unknown[]
  ): Promise<{ ok: boolean; data?: unknown; error?: { code: string; message: string } }>;
  changed(): void;
  createBrowser(engine?: 'ego' | 'edge' | 'chrome', keepPage?: boolean): Promise<BrowserAutomationPort>;
  checkAvailable(): Promise<void>;
  workspace(): string;
}

/** 同一个幂等键对应稳定的实体 ID。即使重放缓存失效，创建时的 revision=0 也不会覆盖已有行。 */
function digest(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

function paginate<T>(rows: T[], { page, pageSize }: { page: number; pageSize: number }) {
  return { total: rows.length, page, pageSize, items: rows.slice((page - 1) * pageSize, page * pageSize) };
}

/** 文件系统错误可能包含本机工作区绝对路径。只提供错误类别和恢复提示。 */
export function publicDiagnostic(message: string) {
  if (/[a-z]:[\\/]/i.test(message.replace(/https?:\/\//gi, ''))) {
    const code = message.match(/\b(?:EPERM|EACCES|EBUSY|ENOENT|ENOSPC|EIO)\b/)?.[0];
    return (code ?? 'STORAGE_ERROR') + ' 本机文件读写失败，请核对已保存的结果。';
  }
  return message.slice(0, 350);
}

/** 大型校招任务仅返回摘要和有限的来源诊断，避免把内部幂等键和海量日志交给模型。 */
function collectionResult(task: JobCollectionTask | null) {
  if (!task) return { found: false };
  const {
    taskId,
    status,
    scanned,
    collected,
    inserted,
    existing,
    skippedDeleted,
    failedWrites,
    createdAt,
    updatedAt,
    finishedAt,
    sources,
    warnings,
    request,
  } = task;
  return {
    found: true,
    destination: task.destination, uncertain: task.uncertain, skippedLibrary: task.skippedLibrary,
    filtered: task.filtered, discovery: task.discovery,
    taskId,
    status,
    scanned,
    collected,
    inserted,
    existing,
    skippedDeleted,
    failedWrites,
    createdAt,
    updatedAt,
    finishedAt,
    channel: request.channel,
    targetCount: request.targetCount,
    sourceCount: sources.length,
    sources: sources
      .slice(0, 20)
      .map((source) => ({ ...source, error: source.error ? publicDiagnostic(source.error) : undefined })),
    warnings: warnings.slice(-10).map(publicDiagnostic),
  };
}

/** 通过真实路由器校验版本和重试。只返回调用所需的投影，隔离聊天、配置和凭据。 */
export class ExternalAccess {
  private form?: ExternalFormSession;
  private timer?: NodeJS.Timeout;
  private busy = false;
  constructor(private readonly ports: AccessPorts) {}

  private async Read<T>(channel: string, ...args: unknown[]): Promise<T> {
    const result = await this.ports.command(channel, undefined, ...args);
    if (!result.ok) throw Object.assign(new Error(result.error?.message), { code: result.error?.code });
    return result.data as T;
  }

  async Call(name: string, raw: unknown): Promise<unknown> {
    if (!Object.hasOwn(AgentTools, name)) throw new Error('未知工具。');
    // 等待采集进度不持有写锁，保证另一条连接随时可以取消采集。
    if (name === 'collection_status') {
      await this.ports.checkAvailable();
      return this.Dispatch(name, raw);
    }
    if (this.busy)
      throw Object.assign(new Error('Avery 正在处理其他外部操作，请稍后重试。'), { code: 'WORKSPACE_BUSY' });
    this.busy = true;
    clearTimeout(this.timer);
    try {
      await this.ports.checkAvailable();
      return await this.Dispatch(name as ToolName, raw);
    } finally {
      this.busy = false;
      if (this.form) {
        this.timer = setTimeout(() => {
          void this.Close().catch(() => undefined);
        }, 600000);
        this.timer.unref();
      }
    }
  }

  private async Dispatch(name: ToolName, raw: unknown) {
    const view = () => this.Read<WorkspaceViewModel>('workspace:get-view-model');
    const profiles = () => this.Read<{ items: ProfileItemDto[] }>('workspace:get-profiles');
    const key = (id: string) => 'external-' + digest(JSON.stringify([this.ports.workspace(), name, id]));
    const write = async (channel: string, requestId: string, ...args: unknown[]) => {
      const result = await this.ports.command(channel, key(requestId), ...args);
      if (!result.ok) throw Object.assign(new Error(result.error?.message), { code: result.error?.code });
      this.ports.changed();
      return result.data;
    };
    switch (name) {
      case 'profiles': {
        const query = AgentTools.profiles.schema.parse(raw);
        const { items } = await profiles();
        if (query.id) {
          const item = items.find((row) => row.id === query.id);
          if (!item) throw new Error('未找到指定档案。');
          const { id, category, title, content, updatedAt } = item;
          return { id, category, title, content, updatedAt, version: ProfileVersion(item) };
        }
        const rows = items.filter(
          (row) =>
            (!query.category || query.category === row.category) &&
            (!query.keyword || (row.title + '\n' + row.content).toLowerCase().includes(query.keyword.toLowerCase())),
        );
        return {
          ...paginate(
            rows.map(({ id, title, category, updatedAt }) => ({ id, title, category, updatedAt })),
            query,
          ),
          ...(query.category ? { template: ProfileTemplateForCategory(query.category) } : {}),
        };
      }
      case 'create_profile': {
        const { requestId, ...item } = AgentTools.create_profile.schema.parse(raw);
        return write('workspace:profiles-save', requestId, { id: 'profile-' + key(requestId), ...item });
      }
      case 'update_profile': {
        const { requestId, ...item } = AgentTools.update_profile.schema.parse(raw);
        if (item.category === undefined && item.content === undefined && item.title === undefined)
          throw new Error('缺少修改内容。');
        return write('workspace:profiles-save', requestId, item);
      }
      case 'job_sources': {
        const query = AgentTools.job_sources.schema.parse(raw);
        const catalog = await this.Read<RecruitmentSource[]>('workspace:job-collection-sources');
        return paginate(
          catalog
            .filter(
              (row) =>
                (!query.company || row.company.toLowerCase().includes(query.company.toLowerCase())) &&
                (!query.platform || row.platform === query.platform) &&
                (query.enabled === undefined || row.enabled === query.enabled),
            )
            .map(({ sourceId, company, platform, category, enabled, url }) => ({
              sourceId,
              company,
              platform,
              category,
              enabled,
              url,
            })),
          query,
        );
      }
      case 'collect_jobs': {
        const { requestId, ...input } = AgentTools.collect_jobs.schema.parse(raw);
        const parsed = JobCollectionInputSchema.safeParse(input);
        if (!parsed.success) throw new Error(parsed.error.issues.map((i) => i.message).join('，'));
        if (this.form && (input.channel === 'boss_zhipin' || input.browserFallback))
          throw new Error('请先释放网申会话，再采集浏览器岗位。');
        const task = (await write('workspace:job-collection-start', requestId, parsed.data)) as JobCollectionTask;
        // 幂等重放的启动回执可能仍为 running，优先返回持久任务的最新状态。
        return collectionResult(
          (await this.Read<JobCollectionTask | null>('workspace:job-collection-task', task.taskId)) ?? task,
        );
      }
      case 'evaluate_jobs': {
        const { requestId, ...input } = AgentTools.evaluate_jobs.schema.parse(raw);
        return write('workspace:jobs-evaluate', requestId, input);
      }
      case 'job_candidates':
        return this.Read('workspace:job-candidates', AgentTools.job_candidates.schema.parse(raw));
      case 'collection_status': {
        const { taskId, waitMs } = AgentTools.collection_status.schema.parse(raw);
        const until = Date.now() + waitMs;
        // 与 preload 保持一致。路由元组即使查询最近任务也需要一个显式的 undefined 参数。
        let task = await this.Read<JobCollectionTask | null>('workspace:job-collection-task', taskId);
        while (task?.status === 'running' && Date.now() < until) {
          await delay(Math.min(800, until - Date.now()));
          task = await this.Read<JobCollectionTask | null>('workspace:job-collection-task', task.taskId);
        }
        return collectionResult(task);
      }
      case 'cancel_collection': {
        const { requestId, taskId } = AgentTools.cancel_collection.schema.parse(raw);
        return collectionResult(
          (await write('workspace:job-collection-cancel', requestId, taskId)) as JobCollectionTask,
        );
      }
      case 'workspace': {
        AgentTools.workspace.schema.parse(raw);
        const data = await view();
        return {
          jobs: data.jobs.length,
          applications: data.applications.length,
          resumes: data.resumes.map(({ id, name }) => ({ id, name })),
          profiles: (await profiles()).items.map(({ id, title, category }) => ({ id, title, category })),
        };
      }
      case 'jobs': {
        const query = AgentTools.jobs.schema.parse(raw);
        const page = await this.Read<JobQueryResult>('workspace:jobs-query', query);
        return {
          ...page,
          items: page.items.map(
            ({
              id,
              company,
              title,
              city,
              channel,
              url,
              salary,
              jd,
              revision,
              education,
              experience,
              jobSeekingType,
              companySize,
              favorite,
              createdAt,
              assessment,
              deadline,
            }) => ({
              id,
              company,
              title,
              city,
              channel,
              url,
              salary,
              education,
              experience,
              jobSeekingType,
              companySize,
              favorite,
              createdAt,
              assessment,
              deadline,
              revision,
              ...(query.jobId ? { jd } : {}),
            }),
          ),
        };
      }
      case 'add_job': {
        const { requestId, ...job } = AgentTools.add_job.schema.parse(raw);
        return write('workspace:jobs-upsert', requestId, { ...job, id: 'job-' + key(requestId), favorite: false }, 0);
      }
      case 'applications': {
        const query = AgentTools.applications.schema.parse(raw);
        const data = await view();
        const jobs = new Map(data.jobs.map((j) => [j.id, j]));
        const rows = data.applications
          .filter(
            (a) =>
              (!query.jobId || a.jobId === query.jobId) &&
              (!query.id || a.id === query.id) &&
              (!query.status || a.status === query.status),
          )
          .map(({ id, jobId, resumeId, status, revision, appliedAt, nextStepAt, note }) => {
            const job = jobs.get(jobId);
            return {
              id,
              jobId,
              resumeId,
              status,
              revision,
              appliedAt,
              nextStepAt,
              company: job?.company,
              title: job?.title,
              ...(query.id ? { note } : {}),
            };
          })
          .filter(
            (row) =>
              !query.keyword || [row.company, row.title].join(' ').toLowerCase().includes(query.keyword.toLowerCase()),
          );
        return paginate(rows, query);
      }
      case 'track': {
        const { requestId, ...record } = AgentTools.track.schema.parse(raw);
        const data = await view();
        if (
          !data.jobs.some((j) => j.id === record.jobId) ||
          (record.resumeId && !data.resumes.some((r) => r.id === record.resumeId))
        )
          throw new Error('请核对岗位与简历 ID。');
        return write(
          'workspace:applications-upsert',
          requestId,
          { ...record, resumeId: record.resumeId ?? '', id: 'app-' + key(requestId) },
          0,
        );
      }
      case 'update_application': {
        const { requestId, id, revision, ...patch } = AgentTools.update_application.schema.parse(raw);
        if (!Object.keys(patch).length) throw new Error('缺少修改内容。');
        return write('workspace:applications-upsert', requestId, { id, patch }, revision);
      }
      case 'move': {
        const { requestId, id, revision, status } = AgentTools.move.schema.parse(raw);
        return write('workspace:applications-move-status', requestId, id, status, revision);
      }
      case 'form_open': {
        if (this.form) throw new Error('请先释放上一份表单，空闲 10 分钟将自动释放。');
        const { url, resumeId, profileIds, engine, keepPage } = AgentTools.form_open.schema.parse(raw);
        const resume = resumeId ? (await view()).resumes.find((r) => r.id === resumeId) : undefined;
        const items = profileIds.length ? (await profiles()).items : [];
        const selected = profileIds.map((id) => items.find((p) => p.id === id));
        if (
          (!resume && (resumeId || !selected.length)) ||
          selected.some((p) => !p) ||
          new Set(profileIds).size !== profileIds.length
        )
          throw new Error('请指定有效且不重复的授权资料。');
        const browser = await this.ports.createBrowser(engine, keepPage);
        this.form = new ExternalFormSession(browser, new URL(url).origin, { resume, profiles: selected });
        try {
          await this.form.Open(url);
          return await this.form.Plan();
        } catch (error) {
          await this.Close();
          throw error;
        }
      }
      default: {
        const args = AgentTools[name].schema.parse(raw);
        if (!this.form || this.form.id !== args.sessionId) throw new Error('表单会话无效或已过期。');
        if (name === 'form_plan') return this.form.Plan();
        if (name === 'form_validate') return this.form.Validate();
        if (name === 'form_execute') return this.form.Execute(AgentTools.form_execute.schema.parse(raw));
        await this.Close();
        return { released: true };
      }
    }
  }

  async Close() {
    clearTimeout(this.timer);
    const form = this.form;
    this.form = undefined;
    await form?.Close();
  }
}
