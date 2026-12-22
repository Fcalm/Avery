import type { ConversationPresentation } from '@avery/agent-sdk';
import type { ChatMessageInput, ConversationDto } from '@avery/contracts';

type CreateConversation = Pick<ConversationDto, 'id' | 'title' | 'scenarioId'> & { projectId?: string; projectName?: string };
type ConversationSnapshots = { sessionSnapshotJson?: string | null; toolSnapshotJson?: string | null };

interface ConversationRepositoryPort {
  ListAll(): ConversationDto[];
  Create(conversation: CreateConversation): ConversationDto;
  Rename(id: string, title: string, expectedRevision?: number): { id: string; title: string; revision: number };
  Delete(id: string): { id: string };
  SetPinned(id: string, pinned: boolean, expectedRevision?: number): { id: string; pinned: boolean; revision: number };
  SetArchived(id: string, archived: boolean, expectedRevision?: number): { id: string; archived: boolean; revision: number; archivedAt: number | null; autoDeleteAt: number | null };
  AppendMessages(conversationId: string, messages: ChatMessageInput[]): { conversationId: string; count: number };
  SavePresentation(conversationId: string, presentation: ConversationPresentation): { saved: boolean };
  CompleteMessage(conversationId: string, messageId: string, content: string, thinkingContent?: string): { conversationId: string; messageId: string };
  RemoveMessage(conversationId: string, messageId: string): { conversationId: string; messageId: string };
  SetSnapshots(conversationId: string, snapshots: ConversationSnapshots): { conversationId: string };
  GetSessionSnapshot(conversationId: string): string | null;
  GetToolSnapshot(conversationId: string): string | null;
}

/** 会话与消息的应用服务：封装会话 Repository，同时组合会话上下文与 Tool Array 快照的读写。 */
export class ConversationService {
  private readonly repository: ConversationRepositoryPort;

  constructor({ repository }: { repository: ConversationRepositoryPort }) {
    this.repository = repository;
  }

  /** 读取全部会话与其消息，供工作空间聚合视图使用。 */
  ListAll(): ConversationDto[] {
    return this.repository.ListAll();
  }

  /** 新建会话；调用方提供应用层生成的 ID。 */
  Create(conversation: CreateConversation): ConversationDto {
    return this.repository.Create(conversation);
  }

  /** 重命名会话；透传期望版本供冲突检测。 */
  Rename(id: string, title: string, expectedRevision?: number) {
    return this.repository.Rename(id, title, expectedRevision);
  }

  /** 删除会话并级联清理其消息。 */
  Delete(id: string): { id: string } {
    return this.repository.Delete(id);
  }

  /** 设置会话置顶标记；透传期望版本供冲突检测。 */
  SetPinned(id: string, pinned: boolean, expectedRevision?: number) {
    return this.repository.SetPinned(id, pinned, expectedRevision);
  }

  /** 设置会话归档标记；透传期望版本供冲突检测。 */
  SetArchived(id: string, archived: boolean, expectedRevision?: number) {
    return this.repository.SetArchived(id, archived, expectedRevision);
  }

  /** 向会话追加消息，按消息 ID 幂等写入。 */
  AppendMessages(conversationId: string, messages: ChatMessageInput[]) {
    return this.repository.AppendMessages(conversationId, messages);
  }

  /** 写入流式占位消息的最终正文。 */
  SavePresentation(conversationId: string, presentation: ConversationPresentation): { saved: boolean } {
    return this.repository.SavePresentation(conversationId, presentation);
  }

  /** 写入流式占位消息的最终正文。 */
  CompleteMessage(conversationId: string, messageId: string, content: string, thinkingContent?: string) {
    return this.repository.CompleteMessage(conversationId, messageId, content, thinkingContent);
  }

  /** 移除未完成请求的临时占位消息。 */
  RemoveMessage(conversationId: string, messageId: string) {
    return this.repository.RemoveMessage(conversationId, messageId);
  }

  /** 在单次事务内同时写入会话上下文与 Tool Array 两类快照，供 /reload-session 原子更新。 */
  SetSnapshots(conversationId: string, snapshots: ConversationSnapshots) {
    return this.repository.SetSnapshots(conversationId, snapshots);
  }

  /** 读取会话上下文与 Tool Array 快照，供重启后恢复与原子重载基线。 */
  GetSnapshots(conversationId: string): { sessionSnapshotJson: string | null; toolSnapshotJson: string | null } {
    return {
      sessionSnapshotJson: this.repository.GetSessionSnapshot(conversationId),
      toolSnapshotJson: this.repository.GetToolSnapshot(conversationId),
    };
  }
}
