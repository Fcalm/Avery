import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { JobLibraryCollectionService } from '../application/job-library-collection-service';
import type { AtsCollectionOptions, CollectionStore, JobCollectionWorkspace, JobLibraryCollectionOptions } from '../application/job-collection-ports';
import type { AtsSource, SourceResult } from '../domain/ats-source';
import { AtsFactStore, AtsSourceRunner, CreateSource } from './ats/source-runner';
import { BuiltinRecruitmentSources } from './recruitment-sources';
import { CampusRecruitmentSource } from './campus-recruitment-source';
import { CreateFeishuPageReader, FeishuBrowserCollector } from './feishu-browser-collection';

interface WorkspaceJobCollectionOptions extends Omit<JobLibraryCollectionOptions, 'openWorkspace' | 'sources'> {
  sources?: JobLibraryCollectionOptions['sources'];
  runner?: { Run(source: AtsSource, signal: AbortSignal, options?: AtsCollectionOptions): Promise<SourceResult> };
  campus?: Pick<CampusRecruitmentSource, 'Discover'>;
  feishu?: Pick<FeishuBrowserCollector, 'Run' | 'HasCachedQuery'>;
}

/** 组合采集用例与独立的工作空间存储、公开来源协议和浏览器驱动。 */
export function CreateWorkspaceJobCollection(options: WorkspaceJobCollectionOptions): JobLibraryCollectionService {
  function Open(workspacePath: string): JobCollectionWorkspace {
    const root = join(workspacePath, 'job-collection');
    const path = join(root, 'state.json');
    const runner = options.runner ?? new AtsSourceRunner(undefined, new AtsFactStore(join(root, 'ats-facts.json')));
    const campus = options.campus ?? new CampusRecruitmentSource(join(root, 'campus-cache.json'));
    const feishu = options.feishu ?? new FeishuBrowserCollector(join(root, 'feishu-browser-cache.json'));
    return {
      async Read() {
        try {
          const state = JSON.parse(await readFile(path, 'utf8')) as CollectionStore;
          if (state.schemaVersion !== 1 || !Array.isArray(state.tasks) || !Array.isArray(state.customSources) || !state.sourceOverrides) {
            throw Object.assign(new Error('采集存储格式无效。'), { code: 'STORAGE_ERROR' });
          }
          return state;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
          throw error;
        }
      },
      async Write(snapshot) {
        await mkdir(dirname(path), { recursive: true });
        const temporary = `${path}.${randomUUID()}.tmp`;
        try {
          await writeFile(temporary, JSON.stringify(snapshot), 'utf8');
          // Windows 上索引器等进程可短暂占用目标文件。只重试同一份临时文件的原子替换，不重放采集和入库。
          for (let attempt = 0; ; attempt++) {
            try { await rename(temporary, path); break; }
            catch (error) {
              const code = (error as NodeJS.ErrnoException).code;
              if (attempt >= 5 || !code || !['EBUSY', 'EPERM', 'EACCES'].includes(code)) throw error;
              await delay(25 * 2 ** attempt);
            }
          }
        }
        finally { await unlink(temporary).catch(() => undefined); }
      },
      RunAts: (source, signal, execution) => runner.Run({
        ...CreateSource({ url: source.url, company: source.company, ats: source.platform, maxPages: execution.firstPageOnly ? 1 : 20 }),
        id: source.sourceId, companyId: source.companyId,
      }, signal, execution),
      DiscoverCampus: (request, signal) => campus.Discover(request, signal),
      HasCachedFeishuQuery: (source, request) => feishu.HasCachedQuery(source, request),
      RunFeishu: ({ browser, ...input }) => feishu.Run({ ...input,
        readPage: CreateFeishuPageReader(browser, input.request.channel === 'campus_aggregator' ? 30_000 : undefined),
      }),
    };
  }
  return new JobLibraryCollectionService({ ...options, sources: options.sources ?? BuiltinRecruitmentSources, openWorkspace: Open });
}
