import { useCallback, useRef, useState, type SetStateAction } from 'react';
import { ImportAttachmentFile } from './api/agentQueries';
import { PlanComposerFiles } from './composerFiles';

export type ComposerAttachment =
  | { id: string; name: string; status: 'uploading' }
  | { id: string; name: string; path: string; status: 'ready' };

/** 附件与异步导入结果绑定来源会话；切换页面后不会将旧上传结果放进另一条对话。 */
export function useComposerAttachments(sessionId: string | null, onLimitReached: () => void) {
  const [bySession, setBySession] = useState<Record<string, ComposerAttachment[]>>({});
  const snapshots = useRef(bySession);
  const [errorsBySession, setErrorsBySession] = useState<Record<string, string[]>>({});
  const key = sessionId ?? '__draft__';

  const setAttachmentsForSession = useCallback((owner: string | null, update: SetStateAction<ComposerAttachment[]>) => {
    const ownerKey = owner ?? '__draft__';
    const current = snapshots.current[ownerKey] ?? [];
    const next = typeof update === 'function' ? update(current) : update;
    // 先同步预留名额，连续拖入不依赖 React 下一次渲染，避免并发批次超过附件上限。
    snapshots.current = { ...snapshots.current, [ownerKey]: next };
    setBySession(snapshots.current);
  }, []);
  const setAttachments = useCallback((update: SetStateAction<ComposerAttachment[]>) => {
    setAttachmentsForSession(sessionId, update);
  }, [sessionId, setAttachmentsForSession]);

  function AddFiles(files: readonly File[]) {
    const owner = sessionId;
    const ownerKey = key;
    const { acceptedFiles, exceededLimit } = PlanComposerFiles(files, snapshots.current[ownerKey]?.length ?? 0);
    if (exceededLimit) onLimitReached();
    if (!acceptedFiles.length) return;
    const pending = acceptedFiles.map((file) => ({ id: crypto.randomUUID(), name: file.name, status: 'uploading' as const }));
    setAttachmentsForSession(owner, (current) => [...current, ...pending]);
    // 占位提交后再启动桥接导入；用户在等待期间移除的文件不再进入队列。
    window.setTimeout(() => {
      void Promise.all(acceptedFiles.map(async (file, index) => {
        const item = pending[index];
        const Exists = () => snapshots.current[ownerKey]?.some((attachment) => attachment.id === item.id);
        if (!Exists()) return;
        try {
          const attachment = await ImportAttachmentFile(file);
          if (!Exists()) return;
          setAttachmentsForSession(owner, (current) => current.map((entry) => entry.id === item.id
            ? { id: item.id, name: attachment.name, path: attachment.uri, status: 'ready' } : entry));
        } catch (error) {
          if (!Exists()) return;
          setAttachmentsForSession(owner, (current) => current.filter((entry) => entry.id !== item.id));
          const reason = error instanceof Error && error.message.trim() ? error.message : '未知错误';
          setErrorsBySession((current) => ({ ...current, [ownerKey]: [...(current[ownerKey] ?? []), `${file.name} 上传失败：${reason}`] }));
        }
      }));
    }, 0);
  }

  function DismissAttachmentError() {
    setErrorsBySession((current) => ({ ...current, [key]: (current[key] ?? []).slice(1) }));
  }
  function RemoveAttachment(id: string) {
    setAttachments((current) => current.filter((attachment) => attachment.id !== id));
  }

  return { attachments: bySession[key] ?? [], attachmentErrors: errorsBySession[key] ?? [], setAttachments,
    setAttachmentsForSession, AddFiles, DismissAttachmentError, RemoveAttachment };
}
