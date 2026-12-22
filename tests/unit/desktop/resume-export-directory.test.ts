import { mkdtemp, rmdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { CreateBackend } from '../../../apps/backend/src/router';
import { CreateDesktopAdapters } from '../../../apps/desktop/src/adapters';

const { openPath } = vi.hoisted(() => ({ openPath: vi.fn() }));
vi.mock('electron', () => ({ BrowserWindow: {}, dialog: {}, safeStorage: {}, shell: { openPath } }));

it('打开工作空间的简历导出文件夹，拒绝自定义路径并反馈打开失败', async () => {
  const workspacePath = await mkdtemp(join(tmpdir(), 'avery-resume-directory-'));
  const directory = join(workspacePath, 'exports');
  try {
    const desktop = CreateDesktopAdapters({ getWindow: () => undefined, userDataPath: workspacePath });
    const backend = CreateBackend({ container: { desktop: { OpenResumeExportDirectory: () => desktop.OpenResumeExportDirectory({ workspacePath }) } } });
    const channel = 'workspace:open-resume-export-directory';

    await expect(backend.HandleCommand(channel, 'invalid-directory', undefined, workspacePath)).resolves.toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(openPath).not.toHaveBeenCalled();

    openPath.mockResolvedValueOnce('');
    await expect(backend.HandleCommand(channel, 'open-directory', undefined)).resolves.toEqual({ ok: true, data: true });
    expect((await stat(directory)).isDirectory()).toBe(true);
    expect(openPath).toHaveBeenCalledExactlyOnceWith(directory);

    openPath.mockResolvedValueOnce('系统无法打开目录');
    await expect(backend.HandleCommand(channel, 'failed-directory', undefined)).resolves.toMatchObject({ ok: false, error: { message: '无法打开简历导出文件夹，请稍后重试。' } });
  } finally {
    await rmdir(directory).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
    await rmdir(workspacePath);
  }
});
