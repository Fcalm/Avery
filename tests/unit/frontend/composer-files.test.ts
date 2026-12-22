import { describe, expect, it } from 'vitest';
import { IsFileTransfer, MaxComposerAttachments, PlanComposerFiles, ReadDroppedFiles } from '../../../src/features/assistant/composerFiles';

const resume = new File(['resume'], '简历.pdf', { type: 'application/pdf' });
const notes = new File(['notes'], '岗位.txt', { type: 'text/plain' });

describe('对话附件拖入', () => {
  it('保护模式下即使不能读取文件列表，仍能识别文件拖拽；文本和链接不触发上传', () => {
    expect(IsFileTransfer({ types: ['Files'] })).toBe(true);
    expect(IsFileTransfer({ types: ['text/plain', 'text/uri-list'] })).toBe(false);
    expect(IsFileTransfer({ types: [] })).toBe(false);
  });

  it('混合拖入目录、文件和链接时，只保留原始 File 对象并提示目录被跳过', () => {
    const result = ReadDroppedFiles({ items: [
      { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }), getAsFile: () => { throw new Error('目录不应读取'); } },
      { kind: 'string', getAsFile: () => null },
      { kind: 'file', getAsFile: () => resume },
      { kind: 'file', getAsFile: () => notes },
    ], files: [] });
    expect(result.hasDirectories).toBe(true);
    expect(result.files).toEqual([resume, notes]);
    expect(result.files[0]).toBe(resume);
  });

  it('没有拖拽条目接口时回退文件列表，不包装 File 以保证 preload 可读取原文件', () => {
    expect(ReadDroppedFiles({ items: [], files: [resume] })).toEqual({ files: [resume], hasDirectories: false });
  });

  it('无法读取的文件条目被跳过，目录不会成为上传附件', () => {
    expect(ReadDroppedFiles({ items: [
      { kind: 'file', getAsFile: () => null },
      { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }), getAsFile: () => null },
    ], files: [] })).toEqual({ files: [], hasDirectories: true });
  });

  it('包含正在上传的附件时，连续批次也只能使用剩余名额', () => {
    const first = PlanComposerFiles([resume, notes], MaxComposerAttachments - 1);
    expect(first).toEqual({ acceptedFiles: [resume], exceededLimit: true });
    const second = PlanComposerFiles([notes], MaxComposerAttachments - 1 + first.acceptedFiles.length);
    expect(second).toEqual({ acceptedFiles: [], exceededLimit: true });
  });

  it('一次拖入过多文件按顺序接收前十个，已有附件超过上限时不再追加', () => {
    const files = Array.from({ length: 12 }, (_, index) => new File(['content'], `${index}.txt`));
    expect(PlanComposerFiles(files, 0)).toEqual({ acceptedFiles: files.slice(0, 10), exceededLimit: true });
    expect(PlanComposerFiles([resume], 11)).toEqual({ acceptedFiles: [], exceededLimit: true });
    expect(PlanComposerFiles([], 0)).toEqual({ acceptedFiles: [], exceededLimit: false });
  });
});
