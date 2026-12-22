import type { ProfileSnapshotItem } from '@avery/agent-sdk';
import type { ProfileItemDto } from '@avery/contracts';

/** 档案用例定义冲突处理、操作日志及附件关联所需的出站能力。 */
interface ProfilePorts {
  repository: {
    Load(fallback: ProfileSnapshotItem[]): { items: ProfileSnapshotItem[]; hash: string | null };
    GetHash(): string | null;
    IsModified(): boolean;
    ReadSnapshot(): Promise<ProfileSnapshotItem[]>;
    Save(items: ProfileSnapshotItem[] | ProfileItemDto[], force: boolean): { count: number; hash: string };
    Reload(fallback: ProfileSnapshotItem[]): { items: ProfileSnapshotItem[]; hash: string | null };
  };
  workspaceOperations: {
    RequireWritable(): void;
    Begin(type: 'save_profiles', payload: { itemCount: number | null }): string;
    Advance(id: string, state: 'file_written' | 'db_committed' | 'completed'): void;
    MarkRollback(id: string, code: string): void;
  };
  synchronizeAttachments(items: ProfileSnapshotItem[] | ProfileItemDto[]): void;
  audit(action: 'profile_keep' | 'profile_reload', change: { from: string | null; to: string | null }): void;
}

/** 档案的应用服务：封装 profile.json Repository，维护哈希基线并编排外部修改冲突的审计。 */
export class ProfileService {
  private profileHash: string | null = null;

  constructor(private readonly ports: ProfilePorts) {}

  /** 读取档案唯一事实源；缺失或损坏时返回安全回退值，并认可磁盘内容为哈希基线。 */
  Load(fallback: ProfileSnapshotItem[]): ProfileSnapshotItem[] {
    const { items } = this.ports.repository.Load(fallback);
    this.profileHash = this.ports.repository.GetHash();
    this.SynchronizeAttachmentLinks(items);
    return items;
  }

  /** 读取档案及外部修改状态，供启动恢复与冲突界面使用。 */
  Get(): any {
    const result = this.ports.repository.Load([]);
    this.profileHash = this.ports.repository.GetHash();
    this.SynchronizeAttachmentLinks(result.items);
    return { items: result.items, hash: result.hash, modified: this.ports.repository.IsModified() };
  }

  /** Agent 写入统计读取原文，不改变冲突基线和附件关联。 */
  ReadSnapshot(): Promise<ProfileSnapshotItem[]> { return this.ports.repository.ReadSnapshot(); }

  /** 原子写入档案；检测到外部修改时除非强制覆盖（保留应用版本）否则拒绝。 */
  Save(items: ProfileSnapshotItem[] | ProfileItemDto[], force = false): any {
    this.ports.workspaceOperations.RequireWritable();
    const operationId = this.ports.workspaceOperations.Begin('save_profiles', { itemCount: Array.isArray(items) ? items.length : null });
    const before = this.ports.repository.GetHash();
    try {
      const result = this.ports.repository.Save(items, force);
      this.ports.workspaceOperations.Advance(operationId, 'file_written');
      this.profileHash = this.ports.repository.GetHash();
      this.SynchronizeAttachmentLinks(items);
      this.ports.workspaceOperations.Advance(operationId, 'db_committed');
      if (force) this.ports.audit('profile_keep', { from: before, to: result.hash });
      this.ports.workspaceOperations.Advance(operationId, 'completed');
      return result;
    } catch (error) {
      this.ports.workspaceOperations.MarkRollback(operationId, 'SAVE_PROFILES_FAILED');
      throw error;
    }
  }

  /** 重新加载磁盘档案版本并更新基线，供冲突界面「重新加载磁盘版本」使用。 */
  Reload(fallback: ProfileSnapshotItem[] = []): any {
    const before = this.ports.repository.GetHash();
    const result = this.ports.repository.Reload(fallback);
    this.profileHash = this.ports.repository.GetHash();
    this.SynchronizeAttachmentLinks(result.items);
    this.ports.audit('profile_reload', { from: before, to: result.hash });
    return { items: result.items, hash: result.hash };
  }

  /** 返回档案最近一次读写维护的哈希基线，供外部修改检测使用。 */
  GetHash(): string | null {
    return this.profileHash;
  }

  SynchronizeAttachmentLinks(items: ProfileSnapshotItem[] | ProfileItemDto[]): void {
    this.ports.synchronizeAttachments(items);
  }
}
