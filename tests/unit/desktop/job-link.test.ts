import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { openExternal } = vi.hoisted(() => ({ openExternal: vi.fn() }));
vi.mock('electron', () => ({ app: {}, clipboard: {}, ipcMain: {}, shell: { openExternal } }));
vi.mock('@avery/backend/dist/router', () => ({ FunctionRouteChannels: [], MethodRoutes: {}, WriteCommandChannels: new Set() }));
import { RegisterGeneralControls } from '../../../apps/desktop/src/gateway';

function Setup() {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
  const url = 'file:///D:/Avery/project/dist/index.html';
  const mainFrame = { url };
  const contents = { id: 1, getURL: () => url, mainFrame };
  const window = { isDestroyed: () => false, webContents: contents } as unknown as BrowserWindow;
  RegisterGeneralControls({ webContentsGetter: () => window, workspacePath: 'D:/test', ipcMainApi: { handle: (channel, handler) => { handlers.set(channel, handler); } } });
  const event = { sender: contents, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
  return { open: handlers.get('app:open-job-link')!, event };
}

beforeEach(() => openExternal.mockReset());

describe('岗位链接', () => {
  it.each(['https://example.com/jobs/1?a=b#details', 'http://example.com/jobs/1'])('通过系统默认浏览器打开合法地址 %s', async (url) => {
    const { open, event } = Setup();
    await expect(open(event, ` ${url} `)).resolves.toEqual({ ok: true, data: true });
    expect(openExternal).toHaveBeenCalledExactlyOnceWith(url);
  });

  it.each(['file:///C:/data', 'javascript:void(0)', 'mailto:hr@example.com', 'https://user:pass@example.com', 'https://', 'example.com', `https://example.com/${'a'.repeat(2048)}`, 123])('拒绝不合规地址 %j', async (url) => {
    const { open, event } = Setup();
    await expect(open(event, url)).resolves.toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(openExternal).not.toHaveBeenCalled();
  });

  it('拒绝子框架请求，并反馈系统打开失败', async () => {
    const { open, event } = Setup();
    const url = 'https://example.com/jobs/2';
    await expect(open({ ...event, senderFrame: { ...event.senderFrame } } as IpcMainInvokeEvent, url)).resolves.toMatchObject({ ok: false, error: { code: 'PERMISSION_DENIED' } });
    expect(openExternal).not.toHaveBeenCalled();
    openExternal.mockRejectedValueOnce(new Error('unavailable'));
    await expect(open(event, url)).resolves.toMatchObject({ ok: false, error: { code: 'INTERNAL_ERROR', retryable: true } });
  });
});
