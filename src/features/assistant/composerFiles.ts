export const MaxComposerAttachments = 10;

/** 拖入过程中文件列表处于保护模式，使用类型标记判断，不能依赖 files.length。 */
export function IsFileTransfer(transfer: Pick<DataTransfer, 'types'>): boolean {
  return Array.from(transfer.types).includes('Files');
}

type DroppedFileItem = {
  kind: string;
  getAsFile: () => File | null;
  webkitGetAsEntry?: () => { isDirectory: boolean } | null;
};

/** 仅接收文件；混合拖入文件和目录时保留文件，目录不递归读取。 */
export function ReadDroppedFiles(transfer: { items: ArrayLike<DroppedFileItem>; files: ArrayLike<File> }) {
  const items = Array.from(transfer.items).filter((item) => item.kind === 'file');
  if (!items.length) return { files: Array.from(transfer.files), hasDirectories: false };
  const files: File[] = [];
  let hasDirectories = false;
  for (const item of items) {
    if (item.webkitGetAsEntry?.()?.isDirectory) {
      hasDirectories = true;
      continue;
    }
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  return { files, hasDirectories };
}

/** 上传占位也占用名额；选择文件和拖入文件沿用同一个附件上限。 */
export function PlanComposerFiles(files: readonly File[], attachmentCount: number) {
  const availableSlots = Math.max(0, MaxComposerAttachments - attachmentCount);
  return { acceptedFiles: files.slice(0, availableSlots), exceededLimit: files.length > availableSlots };
}
