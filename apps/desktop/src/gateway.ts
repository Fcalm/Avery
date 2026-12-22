import { app, clipboard, ipcMain, shell } from 'electron';
import { release } from 'node:os';
import type { BrowserWindow, IpcMain, IpcMainInvokeEvent } from 'electron';
import { FunctionRouteChannels, MethodRoutes, WriteCommandChannels } from '@avery/backend/dist/router';
import { ErrorCode, WriteCommandEnvelopeSchema } from '@avery/contracts';
import type { MimoAccountService } from './mimo-account';
import { CreateTaskCompletionHandler, type TaskCompletionNotice, type NoticeIdentity } from './task-completion';

export const MaxGatewayPayloadBytes = 10 * 1024 * 1024;
export const WindowControlChannels = ['window:minimize', 'window:toggle-maximize', 'window:is-maximized', 'window:close'] as const;
export const GeneralControlChannels = ['app:get-workspace-directory', 'app:open-workspace-directory', 'app:set-login-item'] as const;

type ResultEnvelope = { ok: boolean; data?: unknown; error?: { code: string; message: string; retryable: boolean; details?: unknown } };
type BackendHostPort = { Command: (channel: string, idempotencyKey: string | undefined, ...args: unknown[]) => Promise<unknown>; OnEvent: (listener: (event: unknown) => void) => void; state: () => string };
type IpcMainPort = Pick<IpcMain, 'handle'>;

/** 单窗口/通道令牌桶：允许短时突发，避免 Renderer 错误循环压垮 Backend。 */
export function CreateGatewayLimiter({ burst = 30, refillPerSecond = 20 }: { burst?: number; refillPerSecond?: number } = {}) {
  const buckets = new Map<string, { tokens: number; at: number }>();
  return {
    Allow(key: string, now = Date.now()): boolean {
      const previous = buckets.get(key) ?? { tokens: burst, at: now };
      const tokens = Math.min(burst, previous.tokens + Math.max(0, now - previous.at) / 1000 * refillPerSecond);
      if (tokens < 1) { buckets.set(key, { tokens, at: now }); return false; }
      buckets.set(key, { tokens: tokens - 1, at: now });
      return true;
    },
  };
}

/** 只接受主窗口当前页面：file 生产页或与已加载页面同源的开发页。 */
export function ValidateSender(event: IpcMainInvokeEvent, getWindow: () => BrowserWindow | undefined): boolean {
  const window = getWindow();
  if (!window || window.isDestroyed() || event.sender !== window.webContents || !event.senderFrame) return false;
  const frameUrl = String(event.senderFrame.url || '');
  const loadedUrl = String(window.webContents.getURL() || '');
  if (frameUrl.startsWith('file://') && loadedUrl.startsWith('file://')) return true;
  try { return new URL(frameUrl).origin === new URL(loadedUrl).origin; } catch { return false; }
}

/** 所有命令先通过来源、频率、大小和写信封校验，再进入 Backend Utility Process。 */
export function RegisterGateway({ backendHost, webContentsGetter, onTaskNotice, onTaskNoticeResolved, onSettingsChanged, ipcMainApi = ipcMain }: { backendHost: BackendHostPort; webContentsGetter: () => BrowserWindow | undefined; onTaskNotice?: (notice: TaskCompletionNotice) => void; onTaskNoticeResolved?: (identity: NoticeIdentity) => void; onSettingsChanged?: () => Promise<void>; ipcMainApi?: IpcMainPort }): void {
  const limiter = CreateGatewayLimiter();
  const notifyCompleted = CreateTaskCompletionHandler({
    isForeground: () => {
      const window = webContentsGetter();
      return !window || window.isDestroyed() || (window.isVisible() && window.isFocused());
    },
    readSettings: () => ReadGeneralSettings(backendHost),
    readTitle: (id) => ResolveConversationTitle(backendHost, id),
    show: (notice) => onTaskNotice?.(notice),
    dismissInteractions: (identity) => onTaskNoticeResolved?.(identity),
    log: (error) => console.error('[task-notification]', error),
  });
  for (const channel of [...Object.keys(MethodRoutes), ...FunctionRouteChannels]) {
    ipcMainApi.handle(channel, async (event, ...args: unknown[]): Promise<ResultEnvelope> => {
      if (!ValidateSender(event, webContentsGetter)) return { ok: false, error: { code: 'PERMISSION_DENIED', message: 'IPC sender is invalid.', retryable: false } };
      if (!limiter.Allow(`${event.sender.id}:${channel}`)) return { ok: false, error: { code: 'WORKSPACE_BUSY', message: '请求过于频繁，请稍后重试。', retryable: true } };
      let serialized: string | undefined;
      try { serialized = JSON.stringify(args); } catch { return { ok: false, error: { code: 'VALIDATION_ERROR', message: 'IPC payload is not serializable.', retryable: false } }; }
      if (serialized && Buffer.byteLength(serialized, 'utf8') > MaxGatewayPayloadBytes) return { ok: false, error: { code: 'VALIDATION_ERROR', message: 'IPC payload is too large.', retryable: false } };
      let commandArgs = args;
      let idempotencyKey: string | undefined;
      if (WriteCommandChannels.has(channel)) {
        if (args.length !== 1) return { ok: false, error: { code: 'VALIDATION_ERROR', message: 'IPC write command envelope is invalid.', retryable: false } };
        const parsed = WriteCommandEnvelopeSchema.safeParse(args[0]);
        if (!parsed.success) return { ok: false, error: { code: 'VALIDATION_ERROR', message: 'IPC write command envelope is invalid.', retryable: false } };
        commandArgs = parsed.data.payload;
        idempotencyKey = parsed.data.idempotencyKey;
      }
      try {
        const result = await backendHost.Command(channel, idempotencyKey, ...commandArgs);
        if (result && typeof result === 'object' && typeof (result as { ok?: unknown }).ok === 'boolean') {
          if ((result as ResultEnvelope).ok && channel === 'workspace:save-settings') {
            void onSettingsChanged?.().catch(error => console.error('[app-update] preferences', error));
          }
          return result as ResultEnvelope;
        }
        return { ok: false, error: { code: 'INTERNAL_ERROR', message: 'Backend returned an invalid result.', retryable: true } };
      } catch (error) {
        if ((error as { code?: string })?.code === ErrorCode.WORKSPACE_VERSION_UNSUPPORTED) {
          return { ok: false, error: { code: ErrorCode.WORKSPACE_VERSION_UNSUPPORTED, message: '此工作区需要更高版本的 Avery。', retryable: false } };
        }
        return { ok: false, error: { code: 'INTERNAL_ERROR', message: error instanceof Error ? error.message : 'Backend is unavailable.', retryable: true, details: { backendState: backendHost.state() } } };
      }
    });
  }
  backendHost.OnEvent((event) => {
    void notifyCompleted(event);
    const window = webContentsGetter();
    if (!window || window.isDestroyed()) return;
    // 既有订阅按 workspace 前缀刷新聚合视图和分页岗位列表。
    if (event && typeof event === 'object' && ['conversations_changed','external_workspace_changed'].includes(String((event as { type?: unknown }).type))) {
      window.webContents.send('workspace:conversations-changed');
      return;
    }
    if (event && typeof event === 'object' && (event as { type?: unknown }).type === 'evaluation_event') {
      window.webContents.send('evaluation:event', (event as { event?: unknown }).event);
      return;
    }
    window.webContents.send('agent:stream', event);
  });
}

type SettingsReader = { Command: (channel: string, idempotencyKey: string | undefined, ...args: unknown[]) => Promise<unknown> };

async function ReadGeneralSettings(backendHost: SettingsReader): Promise<{ notifyOnComplete?: boolean; notifySound?: boolean } | undefined> {
  const envelope = await backendHost.Command('workspace:get-settings', undefined) as { ok?: boolean; data?: { notifyOnComplete?: boolean; notifySound?: boolean } } | undefined;
  return envelope?.ok === true ? envelope.data : undefined;
}

async function ResolveConversationTitle(backendHost: SettingsReader, sessionId: string): Promise<string> {
  const envelope = await backendHost.Command('workspace:get-view-model', undefined) as { ok?: boolean; data?: { conversations?: Array<{ id?: string; title?: string }> } } | undefined;
  const conversation = envelope?.ok === true ? envelope.data?.conversations?.find((item) => item.id === sessionId) : undefined;
  return conversation?.title ?? 'Avery 任务';
}

/** 系统能力通道：文本复制、外部网页、工作空间目录与开机自启；均校验请求来源。 */
export function RegisterGeneralControls({ webContentsGetter, workspacePath, ipcMainApi = ipcMain, mimoAccount }: { webContentsGetter: () => BrowserWindow | undefined; workspacePath: string; ipcMainApi?: IpcMainPort; mimoAccount?: Pick<MimoAccountService, 'ReadUsage' | 'OpenLogin' | 'Disconnect'> }): void {
  const clipboardLimiter = CreateGatewayLimiter();
  // 账户登录和会话读取只向可信主窗口开放，无参数接口不接收 Cookie、URL 或请求头。
  const accountActions: Record<string, () => Promise<unknown>> = {
    'app:mimo-account-usage': async () => mimoAccount!.ReadUsage(),
    'app:mimo-account-login': async () => mimoAccount!.OpenLogin(),
    'app:mimo-account-disconnect': async () => { await mimoAccount!.Disconnect(); return true; },
  };
  for (const [channel, action] of Object.entries(accountActions)) {
    ipcMainApi.handle(channel, async (event, ...args: unknown[]): Promise<ResultEnvelope> => {
      if (!ValidateSender(event, webContentsGetter)) return { ok: false, error: { code: 'PERMISSION_DENIED', message: '账户请求来源无效。', retryable: false } };
      if (args.length) return { ok: false, error: { code: 'VALIDATION_ERROR', message: '此账户操作不接受参数。', retryable: false } };
      if (!mimoAccount) return { ok: false, error: { code: 'INTERNAL_ERROR', message: 'MiMo 账户服务尚未就绪，请重启 Avery。', retryable: true } };
      if (!clipboardLimiter.Allow(`${event.sender.id}:${channel}`)) return { ok: false, error: { code: 'WORKSPACE_BUSY', message: '账户操作过于频繁，请稍后重试。', retryable: true } };
      try { return { ok: true, data: await action() }; }
      catch { return { ok: false, error: { code: 'INTERNAL_ERROR', message: 'MiMo 账户操作失败，请稍后重试。', retryable: true } }; }
    });
  }
  // 只接收供应商 ID，URL 由主进程固定；不允许 Renderer 或外置模块指定外链地址。
  ipcMainApi.handle('app:open-provider-dashboard', async (event, ...args: unknown[]): Promise<ResultEnvelope> => {
    if (!ValidateSender(event, webContentsGetter)) return { ok: false, error: { code: 'PERMISSION_DENIED', message: '外部链接请求来源无效。', retryable: false } };
    const dashboards: Record<string, string> = { DeepSeek: 'https://platform.deepseek.com/usage', MIMO: 'https://platform.xiaomimimo.com/#/console/balance', 'Z.AI': 'https://open.bigmodel.cn/finance-center/finance/overview' };
    const provider = args[0];
    if (args.length !== 1 || typeof provider !== 'string' || !Object.hasOwn(dashboards, provider)) return { ok: false, error: { code: 'VALIDATION_ERROR', message: '不支持该供应商的控制台入口。', retryable: false } };
    if (!clipboardLimiter.Allow(`${event.sender.id}:provider-dashboard`)) return { ok: false, error: { code: 'WORKSPACE_BUSY', message: '打开链接过于频繁，请稍后重试。', retryable: true } };
    try { await shell.openExternal(dashboards[provider]); return { ok: true, data: true }; }
    catch { return { ok: false, error: { code: 'INTERNAL_ERROR', message: '无法打开系统浏览器，请稍后重试。', retryable: true } }; }
  });
  // 只开放引导需要的固定 HTTPS 页面，不接受 Renderer 提供任意 URL 或协议。
  ipcMainApi.handle('app:open-deepseek-api-keys', async (event, ...args: unknown[]): Promise<ResultEnvelope> => {
    if (!ValidateSender(event, webContentsGetter)) return { ok: false, error: { code: 'PERMISSION_DENIED', message: '外部链接请求来源无效。', retryable: false } };
    if (args.length) return { ok: false, error: { code: 'VALIDATION_ERROR', message: '此链接不接受参数。', retryable: false } };
    if (!clipboardLimiter.Allow(`${event.sender.id}:deepseek-link`)) return { ok: false, error: { code: 'WORKSPACE_BUSY', message: '打开链接过于频繁，请稍后重试。', retryable: true } };
    try {
      await shell.openExternal('https://platform.deepseek.com/api_keys');
      return { ok: true, data: true };
    } catch {
      return { ok: false, error: { code: 'INTERNAL_ERROR', message: '无法打开系统浏览器，请稍后重试。', retryable: true } };
    }
  });
  // 岗位链接来自岗位库，只有主窗口可请求打开普通网页，避免触发文件或系统协议。
  ipcMainApi.handle('app:open-job-link', async (event, ...args: unknown[]): Promise<ResultEnvelope> => {
    const window = webContentsGetter();
    if (!ValidateSender(event, webContentsGetter) || !window || event.senderFrame !== window.webContents.mainFrame) {
      return { ok: false, error: { code: 'PERMISSION_DENIED', message: '岗位链接请求来源无效。', retryable: false } };
    }
    const [input] = args;
    const value = args.length === 1 && typeof input === 'string' && input.length <= 2048 ? input.trim() : '';
    const url = /^https?:\/\//i.test(value) ? URL.parse(value) : null;
    if (!url || url.username || url.password) return { ok: false, error: { code: 'VALIDATION_ERROR', message: '岗位链接无效，请编辑岗位并填写完整的 HTTP 或 HTTPS 地址。', retryable: false } };
    if (!clipboardLimiter.Allow(`${event.sender.id}:job-link`)) return { ok: false, error: { code: 'WORKSPACE_BUSY', message: '打开链接过于频繁，请稍后重试。', retryable: true } };
    try { await shell.openExternal(url.href); return { ok: true, data: true }; }
    catch { return { ok: false, error: { code: 'INTERNAL_ERROR', message: '无法打开系统浏览器，请稍后重试。', retryable: true } }; }
  });
  // 网页剪贴板权限默认拒绝；只向可信应用窗口开放有界的纯文本写入，不开放读取或任意格式。
  ipcMainApi.handle('app:write-clipboard-text', (event, ...args: unknown[]): ResultEnvelope => {
    if (!ValidateSender(event, webContentsGetter)) return { ok: false, error: { code: 'PERMISSION_DENIED', message: '剪贴板请求来源无效。', retryable: false } };
    if (!clipboardLimiter.Allow(`${event.sender.id}:clipboard`)) return { ok: false, error: { code: 'WORKSPACE_BUSY', message: '复制操作过于频繁，请稍后重试。', retryable: true } };
    if (args.length !== 1 || typeof args[0] !== 'string' || !args[0].length || Buffer.byteLength(args[0], 'utf8') > 64 * 1024) {
      return { ok: false, error: { code: 'VALIDATION_ERROR', message: '复制内容必须是非空文本，且不超过64KB。', retryable: false } };
    }
    try {
      clipboard.writeText(args[0]);
      return { ok: true, data: true };
    } catch {
      return { ok: false, error: { code: 'INTERNAL_ERROR', message: '无法写入系统剪贴板，请稍后重试。', retryable: true } };
    }
  });
  const handlers: Record<(typeof GeneralControlChannels)[number], (input: unknown) => Promise<unknown> | unknown> = {
    'app:get-workspace-directory': () => workspacePath,
    'app:open-workspace-directory': async () => {
      const error = await shell.openPath(workspacePath);
      if (error) throw new Error(error);
      return true;
    },
    'app:set-login-item': (openAtLogin: unknown) => {
      // 布尔之外一律按关闭处理，防止 Renderer 传入意外结构改写系统登录项。
      app.setLoginItemSettings({ openAtLogin: openAtLogin === true });
      return true;
    },
  };
  for (const channel of GeneralControlChannels) {
    ipcMainApi.handle(channel, async (event, ...args: unknown[]) => {
      if (!ValidateSender(event, webContentsGetter)) return false;
      if (channel === 'app:set-login-item' && args.length !== 1) return false;
      return handlers[channel](args[0]);
    });
  }
}

/** 无边框窗口控制也必须经过相同来源验证，绝不把 BrowserWindow 暴露给 Renderer。 */
export function RegisterWindowControls({ webContentsGetter, ipcMainApi = ipcMain, frameSize }: { webContentsGetter: () => BrowserWindow | undefined; ipcMainApi?: IpcMainPort; frameSize?: () => { width: number; height: number; unit: 'physical' } | undefined }): void {
  // 只返回当前主窗口的尺寸；不接收窗口标识或几何参数，避免 Renderer 扩大系统能力范围。
  ipcMainApi.handle('window:get-frame-size', (event, ...args: unknown[]) => {
    if (args.length || !ValidateSender(event, webContentsGetter)) throw new Error('Invalid window frame request');
    const window = webContentsGetter();
    if (!window || window.isDestroyed()) throw new Error('Window unavailable');
    const zoom = window.webContents.getZoomFactor();
    // Windows 11 原生窗口圆角为 8 DIP，最大化、全屏和贴靠时不使用圆角。
    // 单独返回 CSS 半径，避免页面缩放改变描边弧度；旧版 Windows 与其他平台保持原样。
    const supportsRoundedCorners = process.platform === 'win32' && Number(release().split('.')[2]) >= 22000;
    const cornerRadius = supportsRoundedCorners && !window.isMaximized() && !window.isFullScreen() && !window.isSnapped() ? 8 / zoom : 0;
    const physicalSize = frameSize?.();
    if (physicalSize) return { ...physicalSize, cornerRadius };
    // 原生窗口边界使用 DIP，页面布局使用 CSS 像素；必须扣除页面缩放而非复用 Renderer 已取整的视口。
    const bounds = window.getContentBounds();
    return { width: bounds.width / zoom, height: bounds.height / zoom, unit: 'css', cornerRadius };
  });
  const actions: Record<(typeof WindowControlChannels)[number], (window: BrowserWindow) => boolean> = {
    'window:minimize': (window) => { window.minimize(); return true; },
    // 系统负责当前显示器、还原位置与窗口动画；切换后的最终状态由原生事件通知 Renderer。
    'window:toggle-maximize': (window) => { if (window.isMaximized()) window.unmaximize(); else window.maximize(); return window.isMaximized(); },
    'window:is-maximized': (window) => window.isMaximized(),
    'window:close': (window) => { window.close(); return true; },
  };
  for (const channel of WindowControlChannels) {
    ipcMainApi.handle(channel, (event) => {
      if (!ValidateSender(event, webContentsGetter)) return false;
      const window = webContentsGetter();
      return Boolean(window && !window.isDestroyed() && actions[channel](window));
    });
  }
}
