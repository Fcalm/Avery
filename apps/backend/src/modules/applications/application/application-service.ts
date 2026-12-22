import type { ApplicationDto } from '@avery/contracts';
import { ApplicationChange } from './application-change';

/** 用例持有的存储端口。 */
interface ApplicationRepositoryPort {
  ListAll(): ApplicationDto[];
  Upsert(application: unknown, expectedRevision?: number): { id: string; revision: number };
  MoveStatus(id: string, status: string, expectedRevision?: number): { id: string; status: string; revision: number };
  Delete(id: string): { id: string };
}

/** 投递看板的应用服务：封装投递 Repository，提供 CRUD 与状态迁移（自动记录事件）。 */
export class ApplicationService {
  private readonly repository: ApplicationRepositoryPort;

  constructor({ repository }: { repository: ApplicationRepositoryPort }) {
    this.repository = repository;
  }

  /** 读取全部投递，供工作空间聚合视图使用。 */
  ListAll(): ApplicationDto[] {
    return this.repository.ListAll();
  }

  /** 创建或编辑投递；透传期望版本供冲突检测，状态变化自动追加事件。 */
  Upsert(application: unknown, expectedRevision?: number): { id: string; revision: number } {
    // 在业务 Worker 内合并。路由层只对原始补丁做幂等校验，重试不会受后续编辑影响。
    if (application && typeof application === 'object' && 'patch' in application && !('jobId' in application)) {
      const { id, patch } = ApplicationChange.parse(application);
      const current = this.repository.ListAll().find(item => item.id === id);
      if (!current || expectedRevision === undefined || current.revision !== expectedRevision) {
        throw Object.assign(new Error('投递记录已变更或不存在，请重新查询。'), {code:'REVISION_CONFLICT'});
      }
      const { revision: _revision, ...stored } = current;
      return this.repository.Upsert({
        ...stored, ...patch,
        appliedAt: patch.appliedAt === null ? undefined : patch.appliedAt ?? current.appliedAt,
        nextStepAt: patch.nextStepAt === null ? undefined : patch.nextStepAt ?? current.nextStepAt,
      }, expectedRevision);
    }
    return this.repository.Upsert(application, expectedRevision);
  }

  /** 推进投递到看板的下一阶段；透传期望版本供冲突检测，记录状态迁移事件。 */
  MoveStatus(id: string, status: string, expectedRevision?: number): { id: string; status: string; revision: number } {
    return this.repository.MoveStatus(id, status, expectedRevision);
  }

  /** 删除投递并级联清理事件。 */
  Delete(id: string): { id: string } {
    return this.repository.Delete(id);
  }
}
