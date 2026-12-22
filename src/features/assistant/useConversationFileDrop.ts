import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { IsFileTransfer, ReadDroppedFiles } from './composerFiles';

/** 拖拽事件只由可见的对话页面接收；全局兜底阻止文件在窗口内被浏览器直接打开。 */
export function useConversationFileDrop({ enabled, contextKey, onFiles }: {
  enabled: boolean; contextKey: string; onFiles: (files: File[], hasDirectories: boolean) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const depth = useRef(0);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const Reset = useCallback(() => { depth.current = 0; setIsDraggingFiles(false); }, []);
  useEffect(Reset, [contextKey, Reset]);

  useEffect(() => {
    function GuardNavigation(event: globalThis.DragEvent) {
      const root = rootRef.current;
      if (!root || root.closest('[hidden]') || !event.dataTransfer || !IsFileTransfer(event.dataTransfer)) return;
      event.preventDefault();
      if (!(event.target instanceof Node) || !root.contains(event.target)) event.dataTransfer.dropEffect = 'none';
    }
    function EndDrop(event: globalThis.DragEvent) { GuardNavigation(event); Reset(); }
    function OnEscape(event: KeyboardEvent) { if (event.key === 'Escape') Reset(); }
    window.addEventListener('dragover', GuardNavigation);
    window.addEventListener('drop', EndDrop);
    window.addEventListener('dragend', Reset);
    window.addEventListener('blur', Reset);
    window.addEventListener('keydown', OnEscape);
    return () => {
      window.removeEventListener('dragover', GuardNavigation);
      window.removeEventListener('drop', EndDrop);
      window.removeEventListener('dragend', Reset);
      window.removeEventListener('blur', Reset);
      window.removeEventListener('keydown', OnEscape);
    };
  }, [Reset]);

  function IsInside(event: DragEvent<HTMLDivElement>) {
    return event.target instanceof Node && event.currentTarget.contains(event.target);
  }
  function OnDragEnter(event: DragEvent<HTMLDivElement>) {
    if (!IsInside(event) || !IsFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    depth.current++;
    setIsDraggingFiles(true);
  }
  function OnDragOver(event: DragEvent<HTMLDivElement>) {
    if (!IsInside(event) || !IsFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = enabled ? 'copy' : 'none';
    if (!depth.current) depth.current = 1;
    setIsDraggingFiles(true);
  }
  function OnDragLeave(event: DragEvent<HTMLDivElement>) {
    if (!IsInside(event) || !depth.current) return;
    depth.current = Math.max(0, depth.current - 1);
    if (!depth.current) setIsDraggingFiles(false);
  }
  function OnDrop(event: DragEvent<HTMLDivElement>) {
    if (!IsInside(event) || !IsFileTransfer(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    Reset();
    if (!enabled) return;
    const { files, hasDirectories } = ReadDroppedFiles(event.dataTransfer);
    onFiles(files, hasDirectories);
  }

  return { rootRef, isDraggingFiles, dropHandlers: {
    onDragEnterCapture: OnDragEnter, onDragOverCapture: OnDragOver,
    onDragLeaveCapture: OnDragLeave, onDropCapture: OnDrop,
  } };
}
