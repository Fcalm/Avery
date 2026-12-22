import type { CollectedJob, JobImportResult, JobDto, JobQueryInput, JobQueryResult } from '@avery/contracts';

/** 用例持有的存储端口。 */
interface JobRepositoryPort {
  ListAll(): JobDto[];
  Query(input: JobQueryInput): JobQueryResult;
  QueryForAgent(input: JobQueryInput): JobQueryResult;
  ImportCollectedJobs(batch: CollectedJob[]): JobImportResult;
  Upsert(job: unknown, expectedRevision?: number): { id: string; revision: number };
  SetFavorite(id: string, favorite: boolean, expectedRevision?: number): { id: string; isFavorite: boolean; revision: number };
  Delete(id: string): { id: string };
  DeleteMany(ids: string[]): { ids: string[] };
}

/** 岗位库的应用服务：封装岗位 Repository，提供查询、CRUD 与收藏管理。 */
export class JobService {
  private readonly repository: JobRepositoryPort;

  constructor({ repository }: { repository: JobRepositoryPort }) {
    this.repository = repository;
  }

  /** 读取全部未删除岗位，供工作空间聚合视图使用。 */
  ListAll(): JobDto[] {
    return this.repository.ListAll();
  }

  /** 页面与后续 Agent 共用同一岗位查询入口。 */
  Query(input: JobQueryInput): JobQueryResult { return this.repository.Query(input); }
  QueryForAgent(input: JobQueryInput): JobQueryResult { return this.repository.QueryForAgent(input); }
  ImportCollectedJobs(batch: CollectedJob[]): JobImportResult { return this.repository.ImportCollectedJobs(batch); }

  /** 创建或编辑岗位；透传期望版本供冲突检测。 */
  Upsert(job: unknown, expectedRevision?: number): { id: string; revision: number } {
    return this.repository.Upsert(job, expectedRevision);
  }

  /** 切换岗位收藏状态；透传期望版本供冲突检测。 */
  SetFavorite(id: string, favorite: boolean, expectedRevision?: number): { id: string; isFavorite: boolean; revision: number } {
    return this.repository.SetFavorite(id, favorite, expectedRevision);
  }

  /** 逻辑删除岗位。 */
  Delete(id: string): { id: string } {
    return this.repository.Delete(id);
  }

  /** 批量逻辑删除，不变更投递记录。 */
  DeleteMany(ids: string[]): { ids: string[] } {
    return this.repository.DeleteMany(ids);
  }
}
