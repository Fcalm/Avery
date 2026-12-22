import type { BrowserTaskCleanupOutcome, BrowserWorkspaceScope } from '../application/browser-session-port';
import { VerifyRedrawnSelect } from '../domain/form-verification';
import { createHash, randomUUID } from 'node:crypto';
import { promises as dns } from 'node:dns';
import { existsSync, realpathSync, statSync } from 'node:fs';
import { mkdir, readFile, unlink } from 'node:fs/promises';
import { isIP } from 'node:net';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as Delay } from 'node:timers/promises';
import type { BrowserActionProposal, BrowserAutomationPort, BrowserEngine, BrowserToolName } from '@avery/agent-sdk';
import {
  PersonalBrowserCdpError,
  type PersonalBrowserRuntimePort,
} from './personal-browser-cdp-runtime';
import { BrowserExtensionBridge, BrowserExtensionBridgeError } from './browser-extension-bridge';
import { CreatePersonalBrowserExtensionRuntime } from './personal-browser-extension-runtime';
import { EgoBrowserRuntimeProvider, type EgoBrowserProvider, type EgoWorkspaceRuntime } from './ego-browser-runtime';
import {
  AgentBrowserError,
  BrowserFormService,
  FormFields,
  type FormField,
  type FormFillOperation,
  type FormFillPlan,
  type BrowserFormPreparation,
} from '../application/browser-form-service';
import { BrowserFormDriver } from './browser-form-driver';
import type { FormHighlightResult } from '../domain/form-model';
import { BrowserFormReviewService, FindOperationField, OperationValueMatches, type FormSelection } from '../application/browser-form-review';

export { AgentBrowserError } from '../application/browser-form-service';

// 浏览器命令和 BrowserFillForm 使用同一 120 秒上限；动态控件不能再被额外的短字段超时提前截断。
const DefaultCommandTimeoutMs = 120_000;
const BrowserTaskCleanupTimeoutMs = 5_000;
const FormFillCleanupReserveMs = 5_000;
const MaxUploadBytes = 25 * 1024 * 1024;
const MaxScreenshotBytes = 16 * 1024 * 1024;
const FixedSessionId = 'avery-default';
const BossActionIntervalMs = 2_000;
const BossActionTools = new Set<BrowserToolName>([
  'BrowserNavigate', 'BrowserClick', 'BrowserFill', 'BrowserFillForm', 'BrowserSelect', 'BrowserSetChecked', 'BrowserPressKey', 'BrowserUploadFile', 'BrowserSwitchTab', 'BrowserGoBack',
]);
const BrowserObservationTools = new Set<BrowserToolName>([
  'BrowserScreenshot', 'BrowserSnapshot', 'BrowserReadPage', 'BrowserInspectForm', 'BrowserValidateForm', 'BrowserWait',
]);

async function AwaitBeforeDeadline<T>(work: Promise<T>, deadline: number, now: () => number): Promise<T> {
  const remaining = deadline - now();
  if (remaining <= 0) throw new AgentBrowserError('BROWSER_COMMAND_TIMEOUT', 'Browser task cleanup exceeded its deadline.', true);
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new AgentBrowserError('BROWSER_COMMAND_TIMEOUT', 'Browser task cleanup exceeded its deadline.', true)), remaining);
  });
  try { return await Promise.race([work, timeout]); }
  finally { if (timer) clearTimeout(timer); }
}

function MergeCleanupOutcome(left: BrowserTaskCleanupOutcome, right: BrowserTaskCleanupOutcome): BrowserTaskCleanupOutcome {
  const status = left.status === 'status_unknown' || right.status === 'status_unknown'
    ? 'status_unknown'
    : left.status === 'failed' || right.status === 'failed' ? 'failed' : 'confirmed';
  return {
    ...left,
    status,
    ...(left.code || right.code ? { code: left.code ?? right.code } : {}),
    ...(left.message || right.message ? { message: left.message ?? right.message } : {}),
    closedTabs: left.closedTabs + right.closedTabs,
    ...(left.retainedTabs !== undefined || right.retainedTabs !== undefined ? { retainedTabs: (left.retainedTabs ?? 0) + (right.retainedTabs ?? 0) } : {}),
    unknownTabs: left.unknownTabs === null || right.unknownTabs === null ? null : left.unknownTabs + right.unknownTabs,
  };
}

type BrowserCommandEnvelope = { success?: boolean; data?: any; error?: string; message?: string };

/** BOSS 只匹配主域及其子域，避免相似域名获得站点特殊权限或策略。 */
export function IsBossBrowserUrl(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    return hostname === 'zhipin.com' || hostname.endsWith('.zhipin.com');
  } catch {
    return false;
  }
}

/** 只识别强特征风险信号；普通 JD 中孤立出现“验证码”等词不能触发熔断。 */
export function DetectBossRisk(value: { url?: unknown; pageText?: unknown }): 'verification' | 'rate_limit' | 'account_restriction' | null {
  const url = typeof value.url === 'string' ? value.url : '';
  if (!IsBossBrowserUrl(url)) return null;
  const normalizedUrl = url.toLowerCase();
  if (/\/web\/user\/safe|captcha|verify|security[-_]?check/.test(normalizedUrl)) return 'verification';
  const text = typeof value.pageText === 'string' ? value.pageText : '';
  if (/访问过于频繁|操作过于频繁|请求过于频繁|访问频率过高/.test(text)) return 'rate_limit';
  if (/请完成安全验证|检测到异常访问|当前访问存在风险|请拖动滑块完成验证|账号(?:存在)?异常|账号访问受限/.test(text)) {
    return /账号/.test(text) ? 'account_restriction' : 'verification';
  }
  return null;
}

function IsPrivateIpv4(address: string): boolean {
  const parts = address.split('.').map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127 || a >= 224
    || (a === 100 && b >= 64 && b <= 127)
    || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 198 && (b === 18 || b === 19));
}

function IsPrivateIp(address: string): boolean {
  const normalized = address.toLowerCase().split('%')[0];
  if (isIP(normalized) === 4) return IsPrivateIpv4(normalized);
  if (isIP(normalized) !== 6) return true;
  if (normalized === '::' || normalized === '::1' || normalized.startsWith('fc') || normalized.startsWith('fd') || normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) return true;
  const mapped = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1];
  return mapped ? IsPrivateIpv4(mapped) : false;
}

/** 只接受可公开解析的 http/https 地址；这是应用层校验，不等同于进程级网络隔离。 */
export async function NormalizePublicBrowserUrl(value: unknown, lookup: typeof dns.lookup = dns.lookup): Promise<string> {
  if (typeof value !== 'string' || !value.trim() || value.length > 2_048) throw new AgentBrowserError('BROWSER_NAVIGATION_DENIED', 'Browser URL is invalid.');
  const candidate = value.includes('://') ? value.trim() : `https://${value.trim()}`;
  let url: URL;
  try { url = new URL(candidate); } catch { throw new AgentBrowserError('BROWSER_NAVIGATION_DENIED', 'Browser URL is invalid.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) {
    throw new AgentBrowserError('BROWSER_NAVIGATION_DENIED', 'Only public http/https URLs without embedded credentials are allowed.');
  }
  const hostname = url.hostname.replace(/^\[(.*)\]$/, '$1').toLowerCase();
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) throw new AgentBrowserError('BROWSER_NAVIGATION_DENIED', 'Local browser addresses are not allowed.');
  if (isIP(hostname)) {
    if (IsPrivateIp(hostname)) throw new AgentBrowserError('BROWSER_NAVIGATION_DENIED', 'Private browser addresses are not allowed.');
  } else {
    let records: Array<{ address: string }>;
    try { records = await lookup(hostname, { all: true, verbatim: true }); } catch { throw new AgentBrowserError('BROWSER_NAVIGATION_DENIED', 'Browser host could not be resolved.'); }
    if (!records.length || records.some((record) => IsPrivateIp(record.address))) throw new AgentBrowserError('BROWSER_NAVIGATION_DENIED', 'Browser host resolves to a private address.');
  }
  url.hash = '';
  return url.toString();
}

/** 个人浏览器允许访问用户可达的内网招聘站，但仍拒绝特殊协议与地址内嵌凭据。 */
export async function NormalizePersonalBrowserUrl(value: unknown): Promise<string> {
  if (typeof value !== 'string' || !value.trim() || value.length > 2_048) throw new AgentBrowserError('BROWSER_NAVIGATION_DENIED', 'Browser URL is invalid.');
  const candidate = value.includes('://') ? value.trim() : `https://${value.trim()}`;
  let url: URL;
  try { url = new URL(candidate); } catch { throw new AgentBrowserError('BROWSER_NAVIGATION_DENIED', 'Browser URL is invalid.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !url.hostname) {
    throw new AgentBrowserError('BROWSER_NAVIGATION_DENIED', 'Only http/https URLs without embedded credentials are allowed.');
  }
  // Moka 等招聘站通过 hash 路由定位申请表；删除片段会把用户带回招聘首页。
  return url.toString();
}

function StableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(StableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, child]) => [key, StableValue(child)]));
}

function HashProposal(toolName: BrowserToolName, args: Record<string, unknown>, pageRevision: number, url?: string): string {
  return createHash('sha256').update(JSON.stringify(StableValue({ toolName, args, pageRevision, url: url ?? null }))).digest('hex');
}

function RequireString(value: unknown, field: string, maxLength = 20_000): string {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength) throw new AgentBrowserError('BROWSER_ARGUMENT_INVALID', `${field} is invalid.`);
  return value.trim();
}

export interface AgentBrowserRuntimeOptions {
  runtimeRoot: string;
  resolveUploadFile: (fileId: string) => Promise<string | null>;
  now?: () => number;
  /** 测评可注入精确 origin；生产允许用户浏览器访问 http/https 招聘站。 */
  normalizeNavigationUrl?: (value: unknown) => Promise<string>;
  /** 仅供节流测试替换等待；生产始终使用可取消的异步定时器。 */
  delay?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  browserExtensionBridge: BrowserExtensionBridge;
  /** 评测复用生产 Bridge 时仅释放自己的任务页。 */
  closeBridgeOnClose?: boolean;
  externalBrowserPaths?: Partial<Record<'chrome' | 'edge' | 'ego', string>>;
  /** 仅供契约测试替换扩展任务驱动。 */
  createExtensionRuntime?: (input: { bridge: BrowserExtensionBridge; engine: 'chrome' | 'edge' | 'ego'; now: () => number; delay: NonNullable<AgentBrowserRuntimeOptions['delay']> }) => PersonalBrowserRuntimePort;
  /** ego 原生工作区驱动；检测只握手，首个任务命令才创建独立空间。 */
  egoBrowserProvider?: EgoBrowserProvider;
  /** 仅记录表单字段阶段、耗时和错误码，不得包含填写值。 */
  recordLog?: (level: 'INFO' | 'WARN', event: string, detail: string) => void;
}

/** 浏览器任务串行 Runtime；页面引用、文件解析、取消与收尾策略均由此边界持有。 */
export class AgentBrowserRuntime implements BrowserAutomationPort {
  private workspaceScope?: BrowserWorkspaceScope;
  private readonly runtimeRoot: string;
  private readonly resolveUploadFile: AgentBrowserRuntimeOptions['resolveUploadFile'];
  private readonly now: () => number;
  private readonly normalizeNavigationUrl: (value: unknown) => Promise<string>;
  private readonly delay: NonNullable<AgentBrowserRuntimeOptions['delay']>;
  private readonly formDriver: BrowserFormDriver;
  private readonly createExtensionRuntime: NonNullable<AgentBrowserRuntimeOptions['createExtensionRuntime']>;
  private readonly browserExtensionBridge: BrowserExtensionBridge;
  private readonly egoBrowserProvider: EgoBrowserProvider;
  private readonly closeBridgeOnClose: boolean;
  private readonly externalBrowserPaths: Partial<Record<'chrome' | 'edge' | 'ego', string>>;
  private readonly recordLog?: AgentBrowserRuntimeOptions['recordLog'];
  private commandTail: Promise<void> = Promise.resolve();
  private running = false;
  private pageRevision = 0;
  private currentUrl: string | undefined;
  private refs = new Map<string, Record<string, unknown>>();
  /** 仅成功填写后的下一次 Enter 可保留引用；实际文档与节点身份仍由驱动逐次校验。 */
  private lastFilledInputRevision: number | undefined;
  /** 表单服务独立保存短寿命计划；Runtime 不持有资料正文或语义匹配状态。 */
  private readonly formService = new BrowserFormService();
  private readonly formReviews = new BrowserFormReviewService();
  private tabs = new Set<string>();
  private lastRuntimeError: { code: string; message: string } | null = null;
  private unattended = false;
  private browserEngine: BrowserEngine = 'edge';
  private lastBossActionAt = 0;
  private personalBrowserRuntime: PersonalBrowserRuntimePort | null = null;
  /** 原生空间断线/被接管后，当前任务不得通过重建空间绕过停止；只在任务边界解除。 */
  private egoTaskError: { code: string; message: string } | null = null;
  private closeTaskTabs = true;
  /** 策略随任务身份冻结；运行中修改设置仅影响下一次新任务，不能改变旧任务的断线清理。 */
  private readonly runtimeClosePolicies = new WeakMap<PersonalBrowserRuntimePort, boolean>();
  private readonly retiredBrowserTaskIds = new Set<string>();

  constructor(options: AgentBrowserRuntimeOptions) {
    this.runtimeRoot = resolve(options.runtimeRoot);
    this.resolveUploadFile = options.resolveUploadFile;
    this.now = options.now ?? Date.now;
    this.normalizeNavigationUrl = options.normalizeNavigationUrl ?? NormalizePersonalBrowserUrl;
    this.delay = options.delay ?? ((milliseconds, signal) => Delay(milliseconds, undefined, signal ? { signal } : undefined));
    this.createExtensionRuntime = options.createExtensionRuntime ?? CreatePersonalBrowserExtensionRuntime;
    this.browserExtensionBridge = options.browserExtensionBridge;
    this.egoBrowserProvider = options.egoBrowserProvider ?? new EgoBrowserRuntimeProvider();
    this.closeBridgeOnClose = options.closeBridgeOnClose !== false;
    this.externalBrowserPaths = options.externalBrowserPaths ?? {};
    this.recordLog = options.recordLog;
    this.formDriver = new BrowserFormDriver({
      runCommand: (command, commandOptions) => this.RunCommand(command, commandOptions),
      delay: this.delay,
      pageRevision: () => this.pageRevision,
    });
  }

  /** 区分后台任务与交互会话的工作区管理能力。 */
  SetUnattended(value: boolean): void {
    this.unattended = value;
  }

  /** 切换浏览器时收回旧任务页和引用。 */
  async SetEngine(value: BrowserEngine): Promise<void> {
    if (value !== 'chrome' && value !== 'edge' && value !== 'ego') throw new AgentBrowserError('BROWSER_ARGUMENT_INVALID', 'Browser engine is invalid.');
    if (this.browserEngine === value) return;
    if (this.personalBrowserRuntime) await this.RetireBrowserInstance();
    this.browserEngine = value;
    this.egoTaskError = null;
    this.lastRuntimeError = null;
    this.InvalidateRefs();
  }

  SetCloseTaskTabs(value: boolean): void {
    if (typeof value !== 'boolean') throw new AgentBrowserError('BROWSER_ARGUMENT_INVALID', 'closeTaskTabs must be a boolean.');
    this.closeTaskTabs = value;
  }

  /** ego 首个命令创建专属空间；Chrome/Edge 只建立扩展连接，标签页按需创建。 */
  private async EnsurePersonalBrowserRuntime(options: { signal?: AbortSignal; deadline?: number } = {}, resumeWorkspace = false): Promise<PersonalBrowserRuntimePort> {
    const scope = this.workspaceScope;
    const workspace = scope?.read();
    if (this.browserEngine === 'ego' && this.egoTaskError && !workspace) throw new AgentBrowserError(this.egoTaskError.code, this.egoTaskError.message);
    if (workspace && workspace.state !== 'agent' && !resumeWorkspace) {
      throw new AgentBrowserError('BROWSER_WORKSPACE_RESUME_REQUIRED', 'Use BrowserWorkspace resume to continue on the original workspace.');
    }
    if (this.personalBrowserRuntime?.IsConnected() && !this.egoTaskError) return this.personalBrowserRuntime;
    if (this.personalBrowserRuntime) {
      const lostEgoSpace = this.browserEngine === 'ego';
      const cleanup = lostEgoSpace && workspace
        ? await this.RetireBrowserInstance(undefined, true)
        : await this.ReleasePersonalBrowserRuntime(this.personalBrowserRuntime, this.now() + BrowserTaskCleanupTimeoutMs);
      if (cleanup.status !== 'confirmed') {
        this.recordLog?.('WARN', 'browser.task_cleanup', `status=${cleanup.status} task=${cleanup.browserTaskId ?? 'none'} code=${cleanup.code ?? 'none'} closedTabs=${cleanup.closedTabs} unknownTabs=${cleanup.unknownTabs ?? 'unknown'}`);
      }
      this.personalBrowserRuntime = null;
      if (lostEgoSpace && !workspace) {
        this.egoTaskError = { code: 'BROWSER_EGO_UNAVAILABLE', message: 'ego 任务工作区连接已断开，请结束当前任务后重新开始。' };
        throw new AgentBrowserError(this.egoTaskError.code, this.egoTaskError.message);
      }
    }
    try {
      const closeTabs = this.closeTaskTabs;
      let runtime: PersonalBrowserRuntimePort;
      if (this.browserEngine === 'ego') {
        // 原生传输的目标枚举、导航和清理均限定在新建空间，绝不回退到个人标签页。
        runtime = await this.egoBrowserProvider.CreateRuntime({
          closeTabs, ...(scope ? { recoverable: true } : {}),
          ...(workspace ? { workspace, reclaimWorkspace: resumeWorkspace } : {}),
        });
      } else {
        await this.browserExtensionBridge.EnsureConnected(this.browserEngine, options);
        runtime = this.createExtensionRuntime({ bridge: this.browserExtensionBridge, engine: this.browserEngine, now: this.now, delay: this.delay });
      }
      this.runtimeClosePolicies.set(runtime, closeTabs);
      const browserTaskId = runtime.GetBrowserTaskId?.();
      if (browserTaskId && this.retiredBrowserTaskIds.has(browserTaskId)) {
        await runtime.Close();
        throw new AgentBrowserError('BROWSER_TASK_RETIRED', 'A retired browserTaskId cannot be reused.');
      }
      try { await runtime.Connect(options); }
      catch (error) {
        // 原生握手已经返回空间时，即使首次目标查询失败，也要保留原绑定供下一轮重连。
        try { await this.SaveEgoWorkspace(runtime); }
        finally { await runtime.Close(); }
        // 原生创建超时不允许自动重建第二个空间；迟到创建由原进程负责收尾。
        if (this.browserEngine === 'ego' && error instanceof PersonalBrowserCdpError && ['BROWSER_COMMAND_FAILED', 'BROWSER_COMMAND_TIMEOUT', 'BROWSER_START_FAILED'].includes(error.code)) {
          throw new PersonalBrowserCdpError('BROWSER_EGO_UNAVAILABLE', error.message, error.statusUnknown);
        }
        throw error;
      }
      this.personalBrowserRuntime = runtime;
      this.running = true;
      this.egoTaskError = null;
      this.lastRuntimeError = null;
      await this.SaveEgoWorkspace(runtime);
      return runtime;
    } catch (error) {
      if (error instanceof BrowserExtensionBridgeError) throw new AgentBrowserError(error.code, error.message, error.statusUnknown);
      if (error instanceof PersonalBrowserCdpError) throw new AgentBrowserError(error.code, error.message, error.statusUnknown, error.writeEvidence);
      throw error;
    }
  }

  /** 按创建时冻结的策略关闭或交还当前任务页面，并撤销权限；共享 Bridge 保持在线。 */
  private async ReleasePersonalBrowserRuntime(runtime: PersonalBrowserRuntimePort, deadline: number): Promise<BrowserTaskCleanupOutcome> {
    const browserTaskId = runtime.GetBrowserTaskId?.() ?? null;
    const workspace = this.workspaceScope?.read();
    const closeTabs = (this.runtimeClosePolicies.get(runtime) ?? true) && !workspace?.keep;
    if (browserTaskId) this.retiredBrowserTaskIds.add(browserTaskId);
    let outcome: BrowserTaskCleanupOutcome = { status: 'confirmed', browserTaskId, closedTabs: 0, unknownTabs: 0 };
    if (runtime.CloseTask) {
      try { outcome = await runtime.CloseTask({ deadline, closeTabs }); }
      catch (error) { outcome = { status: 'status_unknown', browserTaskId, code: 'BROWSER_TASK_CLEANUP_UNKNOWN', message: error instanceof Error ? error.message : 'Browser task cleanup could not be confirmed.', closedTabs: 0, unknownTabs: null }; }
    } else if (browserTaskId) {
      outcome = await this.browserExtensionBridge.CloseTask(this.browserEngine, browserTaskId, { deadline, closeTabs });
    }
    try { await AwaitBeforeDeadline(runtime.Close(), deadline, this.now); }
    catch (error) {
      const cleanupError = error instanceof Error ? error : new Error('Personal browser runtime close failed.');
      const statusUnknown = error instanceof AgentBrowserError && error.statusUnknown
        || error instanceof BrowserExtensionBridgeError && error.statusUnknown;
      outcome = MergeCleanupOutcome(outcome, {
        status: statusUnknown ? 'status_unknown' : 'failed', browserTaskId,
        code: error && typeof error === 'object' && 'code' in error ? String(error.code) : 'BROWSER_RUNTIME_CLOSE_FAILED',
        message: cleanupError.message.slice(0, 300), closedTabs: 0, unknownTabs: statusUnknown ? null : 0,
      });
    }
    if (outcome.status === 'confirmed' && workspace && this.workspaceScope) {
      await this.workspaceScope.save((outcome.retainedTabs ?? 0) > 0 || !closeTabs ? { ...workspace, state: 'released' } : undefined);
    }
    return outcome;
  }

  GetBrowserTaskId(): string | undefined {
    return this.personalBrowserRuntime?.GetBrowserTaskId?.();
  }

  /** 只释放当前任务页；Bridge 的归属由构造期决定。 */
  private async RetireBrowserInstance(deadline = this.now() + BrowserTaskCleanupTimeoutMs, preserve = false): Promise<BrowserTaskCleanupOutcome> {
    const runtime = this.personalBrowserRuntime;
    const browserTaskId = runtime?.GetBrowserTaskId?.() ?? null;
    this.personalBrowserRuntime = null;
    this.running = false;
    this.currentUrl = undefined;
    this.tabs.clear();
    this.InvalidateRefs();
    this.formService.Clear();
    this.formReviews.Clear();
    if (runtime && preserve) await AwaitBeforeDeadline(runtime.Close(), deadline, this.now);
    const outcome = runtime && !preserve
      ? await this.ReleasePersonalBrowserRuntime(runtime, deadline)
      : { status: 'confirmed' as const, browserTaskId, closedTabs: 0, unknownTabs: 0 };
    if (outcome.status !== 'confirmed') {
      this.recordLog?.('WARN', 'browser.task_cleanup', `status=${outcome.status} task=${browserTaskId ?? 'none'} code=${outcome.code ?? 'none'} closedTabs=${outcome.closedTabs} unknownTabs=${outcome.unknownTabs ?? 'unknown'}`);
    }
    return outcome;
  }

  private async RunNow(command: string[], options: { signal?: AbortSignal; deadline?: number; json?: boolean; stdin?: string } = {}): Promise<BrowserCommandEnvelope> {
    if (options.signal?.aborted) throw new AgentBrowserError('CANCELLED', 'Browser command was cancelled.');
    const runtime = await this.EnsurePersonalBrowserRuntime(options);
    try {
      return await runtime.Run(command, options);
    }
    catch (error) {
      if (this.browserEngine === 'ego' && error instanceof PersonalBrowserCdpError && ['BROWSER_VISIBLE_USER_ACTION_REQUIRED', 'BROWSER_TASK_RETIRED', 'BROWSER_EGO_UNAVAILABLE'].includes(error.code)) {
        this.egoTaskError = { code: error.code, message: error.message };
      }
      if (error instanceof PersonalBrowserCdpError) throw new AgentBrowserError(error.code, error.message, error.statusUnknown, error.writeEvidence);
      throw error;
    } finally { await this.SaveEgoWorkspace(runtime); }
  }
  private RunCommand(command: string[], options: { signal?: AbortSignal; deadline?: number; json?: boolean; stdin?: string } = {}): Promise<BrowserCommandEnvelope> {
    const task = this.commandTail.then(() => this.RunNow(command, options));
    this.commandTail = task.then(() => undefined, () => undefined);
    return task;
  }

  private async ExecuteFormFillPlan(
    plan: FormFillPlan,
    options: { signal?: AbortSignal; deadline?: number },
  ): Promise<{ data: unknown; status: 'succeeded' | 'status_unknown' }> {
    const completed: FormFillOperation[] = [];
    const skipped = [...plan.skipped];
    const hardDeadline = options.deadline ?? this.now() + 120_000;
    if(plan.structurePreparation?.length) {
      const structure=await this.formDriver.PrepareStructure(plan.structurePreparation,options);
      if(structure.changed) {
        this.InvalidateRefs();
        return {status:'succeeded',data:{phase:'execute',completionScope:'structure_preparation_only',filledCount:0,
          addedRecords:structure.addedRecords,requiresNewPlan:true,continuationId:plan.continuationId,
          instruction:'Source-backed empty records were added. Request mode:plan with this continuationId, then review the newly observed fields before writing values.'}};
      }
    }
    if (this.formReviews.resumeImport.Current(this.currentUrl) && plan.continuationId) {
      await this.RefreshCurrentUrl(options.signal,hardDeadline);
      const current = await this.formDriver.InspectForm(options);
      this.formReviews.AssertCurrent(plan.continuationId,FormFields(current.data?.refs ?? {},this.pageRevision),this.now(),this.currentUrl ?? '');
    }
    const softDeadline = Math.max(this.now(), hardDeadline - FormFillCleanupReserveMs);
    const LogField = (phase: string, operation: FormFillOperation, startedAt: number, code = '') => {
      const elapsedMs = Math.max(0, this.now() - startedAt);
      this.recordLog?.(code ? 'WARN' : 'INFO', 'browser.form_field',
        `phase=${phase} continuation=${plan.continuationId ?? 'none'} field=${operation.concept}:${operation.occurrence} kind=${operation.kind} ref=${operation.ref} elapsedMs=${elapsedMs}${code ? ` code=${code}` : ''}`);
    };
    const FieldProgress = (operation: FormFillOperation, state: 'write_acknowledged' | 'verified' | 'needs_verification' | 'not_executed') => ({
      fieldId: `field-${operation.ref.replace(/^@/, '')}`, label: operation.label, concept: operation.concept,
      section: operation.targetSection, recordIndex: operation.targetRecordIndex, state,
    });
    const Interrupted = (error: AgentBrowserError, fieldProgress: Array<ReturnType<typeof FieldProgress>>) => ({
      status: 'status_unknown' as const,
      data: { code: error.code, message: error.message, documentId: error.writeEvidence?.documentId,
        continuationId: plan.continuationId, requiresNewPlan: true, fieldProgress, skipped: skipped.slice(0, 100) },
    });
    const DismissSafely = async (operation?: FormFillOperation) => {
      if (this.now() >= hardDeadline) return;
      try {
        await this.formDriver.DismissTransientOverlay(
          { ...options, deadline: Math.min(hardDeadline, this.now() + 3_000) },
          operation,
        );
      } catch (error) {
        if (options.signal?.aborted || (error instanceof AgentBrowserError && error.code === 'CANCELLED')) throw error;
        this.recordLog?.('WARN', 'browser.form_cleanup',
          `continuation=${plan.continuationId ?? 'none'} code=${error instanceof AgentBrowserError ? error.code : 'cleanup_failed'}`);
      }
    };
    const ordinary = plan.operations.filter((operation) => operation.kind !== 'custom_select' && operation.kind !== 'custom_date');
    const allDynamic = plan.operations.filter((candidate) => candidate.kind === 'custom_select' || candidate.kind === 'custom_date');
    if (ordinary.length) {
      const successful: FormFillOperation[] = [];
      // 传输层每批最多处理 30 条命令，但填写计划不设总数上限，超出部分继续发送下一批。
      for (let offset = 0; offset < ordinary.length; offset += 30) {
        const batch = ordinary.slice(offset, offset + 30);
        if (this.now() >= softDeadline) {
          for (const operation of ordinary.slice(offset)) {
            skipped.push({ fieldId: `field-${operation.ref.replace(/^@/, '')}`, label: operation.label, reason: 'execution_budget_deferred' });
          }
          break;
        }
        const startedAt = this.now();
        let attempted = batch;
        for (const operation of batch) LogField('start', operation, startedAt);
        try {
          const stdin = JSON.stringify(batch.map((operation) => operation.kind === 'check'
            ? ['check', operation.ref]
            : [operation.kind, operation.ref, operation.value]));
          const response = await this.RunCommand(['batch'], {
            ...options,
            deadline: Math.min(softDeadline, this.now() + 30_000),
            stdin,
          });
          const results = Array.isArray(response.data?.results)
            ? response.data.results as Array<Record<string, unknown>>
            : Array.isArray(response.data) ? response.data as Array<Record<string, unknown>> : [];
          for (const [index, operation] of batch.entries()) {
            const result = results[index];
            if (result && result.success !== false && !result.error) {
              successful.push(operation);
              LogField('written', operation, startedAt);
            } else {
              const reason = results.length && (!result || result.code === 'BROWSER_STALE_PAGE_REF')
                ? 'reinspect_after_page_change' : 'command_failed';
              skipped.push({ fieldId: `field-${operation.ref.replace(/^@/, '')}`, label: operation.label, reason });
              LogField('failed', operation, startedAt, reason);
            }
          }
        } catch (error) {
          if (options.signal?.aborted || (error instanceof AgentBrowserError && error.code === 'CANCELLED')) throw error;
          if (error instanceof AgentBrowserError && error.statusUnknown) {
            // 串行驱动知道哪一项中断；连接失联时只确认前序批次的回执。
            const count = error.writeEvidence?.completedBatchCommands;
            const interruptedAt = typeof count === 'number' && Number.isInteger(count) && count >= 0 && count < batch.length ? count : undefined;
            if (interruptedAt !== undefined) attempted = batch.slice(0, interruptedAt + 1);
            return Interrupted(error, [
              ...successful.map(operation => FieldProgress(operation, 'write_acknowledged')),
              ...batch.map((operation, index) => FieldProgress(operation, interruptedAt === undefined || index === interruptedAt
                ? 'needs_verification' : index < interruptedAt ? 'write_acknowledged' : 'not_executed')),
              ...[...ordinary.slice(offset + batch.length), ...allDynamic].map(operation => FieldProgress(operation, 'not_executed')),
            ]);
          }
          const reason = error instanceof AgentBrowserError && error.code === 'BROWSER_COMMAND_TIMEOUT'
            ? 'field_timeout'
            : 'batch_failed';
          for (const operation of batch) {
            skipped.push({ fieldId: `field-${operation.ref.replace(/^@/, '')}`, label: operation.label, reason });
            LogField(reason === 'field_timeout' ? 'timeout' : 'failed', operation, startedAt,
              error instanceof AgentBrowserError ? error.code : reason);
          }
          await DismissSafely();
        } finally {
          this.formService.RecordAttempted(plan, attempted);
        }
      }
      if (successful.length) {
        let verifiedFields: FormField[] | undefined;
        try {
          const verificationOptions = { ...options, deadline: Math.min(hardDeadline, this.now() + 10_000) };
          // 所有浏览器都必须使用与规划阶段相同的字段语义快照验证；普通快照无法稳定恢复
          // ATS 中相邻标签与自定义输入框的对应关系，会把已写入字段误报为失败。
          const verification = await this.formDriver.InspectForm(verificationOptions);
          verifiedFields = FormFields(verification.data?.refs && typeof verification.data.refs === 'object' ? verification.data.refs : {}, this.pageRevision);
        } catch (error) {
          if (options.signal?.aborted || (error instanceof AgentBrowserError && error.code === 'CANCELLED')) throw error;
        }
        if (verifiedFields) {
          for (const operation of successful) {
            const verified = FindOperationField(verifiedFields, operation) ?? VerifyRedrawnSelect(verifiedFields,operation);
            if (verified && OperationValueMatches(verified, operation)) {
              if (operation.targetSelectId && verified.nodeIdentity) operation.targetNodeIdentity=verified.nodeIdentity;
              completed.push(operation);
              LogField('completed', operation, this.now());
            } else {
              skipped.push({ fieldId: `field-${operation.ref.replace(/^@/, '')}`, label: operation.label, reason: 'postcondition_failed' });
              LogField('failed', operation, this.now(), 'postcondition_failed');
            }
          }
        } else {
          for (const operation of successful) {
            skipped.push({ fieldId: `field-${operation.ref.replace(/^@/, '')}`, label: operation.label, reason: 'verification_timeout' });
            LogField('timeout', operation, this.now(), 'verification_timeout');
          }
        }
      }
    }
    for (const [index, operation] of allDynamic.entries()) {
      if (this.now() >= softDeadline) {
        skipped.push({ fieldId: `field-${operation.ref.replace(/^@/, '')}`, label: operation.label, reason: 'execution_budget_deferred' });
        continue;
      }
      const startedAt = this.now();
      LogField('start', operation, startedAt);
      // 单字段共享本次工具剩余预算。北森的日期和地区控件包含多次快照与级联交互，
      // 额外的 12 秒字段 deadline 会在控件即将提交时将其误判为超时。
      const fieldOptions = { ...options, deadline: softDeadline };
      try {
        await this.formDriver.DismissTransientOverlay(fieldOptions);
        const result: Awaited<ReturnType<BrowserFormDriver['ExecuteCustomSelect']>> = operation.kind === 'custom_date'
          ? await this.formDriver.ExecuteCustomDate(operation, fieldOptions)
          : await this.formDriver.ExecuteCustomSelect(operation, fieldOptions);
        if (result.filled) {
          completed.push({...operation,...(result.selectionProof ? {selectionProof:result.selectionProof} : {})});
          LogField('completed', operation, startedAt);
        } else {
          const reason = result.reason ?? 'option_not_found';
          if (reason === 'option_not_found' || reason === 'ambiguous_options') operation.confirmationRequired = true;
          skipped.push({ fieldId: `field-${operation.ref.replace(/^@/, '')}`, label: operation.label, reason,
            ...('observedOptions' in result ? { requestedValue: result.requestedValue, observedOptions: result.observedOptions,
              optionsTruncated: result.optionsTruncated, observationScope: result.observationScope,
              selectedPath: result.selectedPath, searchAttempted: result.searchAttempted, optionsBeforeSearch:result.optionsBeforeSearch } : {}) });
          LogField('skipped', operation, startedAt, reason);
        }
      } catch (error) {
        if (options.signal?.aborted || (error instanceof AgentBrowserError && error.code === 'CANCELLED')) throw error;
        if (error instanceof AgentBrowserError && error.statusUnknown) {
          this.formService.RecordCompleted(plan, completed);
          this.formReviews.RecordExecution(plan, this.currentUrl ?? '', completed);
          return Interrupted(error, [
            ...completed.map(field => FieldProgress(field, 'verified')),
            FieldProgress(operation, 'needs_verification'),
            ...allDynamic.slice(index + 1).map(field => FieldProgress(field, 'not_executed')),
          ]);
        }
        if (error instanceof AgentBrowserError && error.code === 'BROWSER_COMMAND_TIMEOUT') {
          skipped.push({ fieldId: `field-${operation.ref.replace(/^@/, '')}`, label: operation.label, reason: 'field_timeout' });
          LogField('timeout', operation, startedAt, error.code);
          await DismissSafely(operation);
          continue;
        }
        const reason = error instanceof AgentBrowserError && error.code === 'BROWSER_FORM_MENU_NOT_READY' ? 'menu_not_ready'
          : error instanceof AgentBrowserError && /covered by/i.test(error.message) ? 'element_covered' : 'dynamic_action_failed';
        skipped.push({ fieldId: `field-${operation.ref.replace(/^@/, '')}`, label: operation.label, reason });
        const code = error instanceof AgentBrowserError ? error.code : reason;
        LogField('failed', operation, startedAt, code);
        const message = error instanceof Error ? error.message.replace(/\s+/g, ' ').slice(0, 180) : '';
        this.recordLog?.('WARN', 'browser.form_dynamic_error',
          `continuation=${plan.continuationId ?? 'none'} field=${operation.concept}:${operation.occurrence} kind=${operation.kind} code=${code}${message ? ` message=${message}` : ''}`);
        await DismissSafely(operation);
      } finally {
        this.formService.RecordAttempted(plan, [operation]);
      }
    }
    this.formReviews.RecordExecution(plan, this.currentUrl ?? '', completed);
    const highlights = await this.HighlightMissingFormFields({ ...options, deadline: hardDeadline });
    // URL 刷新仅用于补充结果，不能让已完成的填写因收尾读取超时而变成整次工具失败。
    if (this.now() < hardDeadline) {
      try {
        await this.RefreshCurrentUrl(options.signal, Math.min(hardDeadline, this.now() + 5_000));
      } catch (error) {
        if (options.signal?.aborted || (error instanceof AgentBrowserError && error.code === 'CANCELLED')) throw error;
        this.recordLog?.('WARN', 'browser.form_finalize',
          `continuation=${plan.continuationId ?? 'none'} code=${error instanceof AgentBrowserError ? error.code : 'url_refresh_failed'}`);
      }
    }
    this.formService.RecordCompleted(plan, completed);
    this.formReviews.RecordExecution(plan, this.currentUrl ?? '', completed);
    if (plan.operations.some((operation) => operation.kind !== 'fill')) this.InvalidateRefs();
    const needsContinuation = plan.ambiguous.length > 0
      || plan.missingFields.length > 0
      || skipped.length > 0;
    this.formService.Finish(plan, needsContinuation);
    return {
      data: {
        filledCount: completed.length,
        phase: 'execute',
        requiresNewPlan: true,
        completionScope: 'selected_fields_only',
        filled: completed.map((operation) => ({
          fieldId: `field-${operation.ref.replace(/^@/, '')}`,
          label: operation.label,
          concept: operation.concept,
          strategy: operation.strategy,
          expected: operation.expectedValue ?? operation.value,
          section: operation.targetSection,
          recordIndex: operation.targetRecordIndex,
          source: operation.sourceTitle,
          control: operation.kind === 'fill' ? 'text' : operation.kind === 'check' ? 'radio' : 'select',
        })),
        skipped: skipped.slice(0, 100),
        pendingConfirmation: skipped.filter(item=>item.reason==='option_not_found' || item.reason==='ambiguous_options'),
        missingFields: plan.missingFields,
        ...highlights,
        ambiguous: plan.publicAmbiguous ?? [],
        unmatched: plan.unmatched,
        remainingCount: skipped.filter((item) => item.reason === 'reinspect_after_selection' || item.reason === 'reinspect_after_page_change' || item.reason === 'execution_budget_deferred').length,
        done: !needsContinuation,
        ...(plan.continuationId ? { continuationId: plan.continuationId } : {}),
        pageRevision: this.pageRevision,
        currentUrl: this.currentUrl,
      },
      status: 'succeeded',
    };
  }

  /** 标红失败只影响页面提示，不能使已经完成的写入重新变成未知结果。 */
  private async HighlightMissingFormFields(options: { signal?: AbortSignal; deadline?: number }, observedFields?: FormField[]): Promise<FormHighlightResult | undefined> {
    const url = this.currentUrl;
    const deadline = Math.min(options.deadline ?? Infinity, this.now() + 3_000);
    if (!url || IsBossBrowserUrl(url) || options.signal?.aborted || this.now() >= deadline) return;
    try {
      let review;
      if (this.formReviews.HasExpectedValues(url)) {
        const fields = observedFields ?? FormFields((await this.formDriver.InspectForm({...options,deadline})).data?.refs ?? {},this.pageRevision);
        review = this.formReviews.HighlightReview(fields,url);
      }
      return await this.formDriver.HighlightMissingFields(url, { ...options, deadline },review);
    } catch (error) {
      this.recordLog?.('WARN', 'browser.form_highlight',
        `code=${error instanceof AgentBrowserError ? error.code : 'highlight_failed'}`);
    }
  }

  private InvalidateRefs(): void {
    this.lastFilledInputRevision = undefined;
    this.pageRevision += 1;
    this.refs.clear();
    this.formService.ClearPlans();
    this.personalBrowserRuntime?.ResetReferences();
  }

  private RefMetadata(value: unknown, expectedRevision: unknown): { ref: string; metadata: Record<string, unknown> } {
    const ref = RequireString(value, 'ref', 100).replace(/^@/, '');
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== this.pageRevision) throw new AgentBrowserError('BROWSER_STALE_PAGE_REF', 'The page changed after this element reference was observed. Take a new snapshot.');
    const metadata = this.refs.get(ref);
    if (!metadata) throw new AgentBrowserError('BROWSER_STALE_PAGE_REF', 'The browser element reference is unavailable. Take a new snapshot.');
    return { ref: `@${ref}`, metadata };
  }

  private async RefreshCurrentUrl(signal?: AbortSignal, deadline?: number): Promise<string | undefined> {
    const response = await this.RunCommand(['get', 'url'], { signal, deadline });
    const value = response.data?.url ?? response.data?.value ?? response.data;
    if (typeof value !== 'string' || !value) return this.currentUrl;
    const nextUrl = await this.normalizeNavigationUrl(value);
    if (this.currentUrl && this.currentUrl !== nextUrl) this.InvalidateRefs();
    this.currentUrl = nextUrl;
    this.ThrowIfBossRisk();
    return this.currentUrl;
  }

  private ThrowIfBossRisk(pageText?: unknown): void {
    const risk = DetectBossRisk({ url: this.currentUrl, pageText: typeof pageText === 'string' ? pageText : JSON.stringify(pageText ?? '') });
    if (!risk) return;
    const message = risk === 'rate_limit'
      ? 'BOSS reported excessive request frequency. Browser automation has stopped; wait before trying again.'
      : risk === 'account_restriction'
        ? 'BOSS reported an account restriction. Browser automation has stopped for manual review.'
        : 'BOSS requires security verification. Complete it in the visible browser before continuing.';
    this.lastRuntimeError = { code: 'BROWSER_SITE_RISK_DETECTED', message };
    throw new AgentBrowserError('BROWSER_SITE_RISK_DETECTED', message);
  }

  private async PaceBossAction(proposal: BrowserActionProposal, signal?: AbortSignal): Promise<void> {
    if (!BossActionTools.has(proposal.toolName)) return;
    const targetUrl = proposal.toolName === 'BrowserNavigate' ? proposal.canonicalArguments.url : proposal.url ?? this.currentUrl;
    if (!IsBossBrowserUrl(targetUrl)) return;
    const elapsed = this.lastBossActionAt ? this.now() - this.lastBossActionAt : BossActionIntervalMs;
    const waitMs = Math.max(0, BossActionIntervalMs - elapsed);
    if (waitMs) {
      try { await this.delay(waitMs, signal); }
      catch { throw new AgentBrowserError('CANCELLED', 'Browser action was cancelled while waiting for the BOSS safety interval.', true); }
    }
    this.lastBossActionAt = this.now();
  }

  /** FillForm 自行获取当前表单快照；DOM 引用和 pageRevision 不再由模型在两次工具间搬运。 */
  private async InspectCurrentFormForFill(): Promise<FormField[]> {
    const response = await this.formDriver.InspectForm({});
    this.ThrowIfBossRisk(response.data);
    this.pageRevision += 1;
    const rawRefs = response.data?.refs && typeof response.data.refs === 'object' ? response.data.refs as Record<string, unknown> : {};
    this.refs = new Map(Object.entries(rawRefs).map(([key, value]) => [key.replace(/^@/, ''), value && typeof value === 'object' ? value as Record<string, unknown> : {}]));
    await this.RefreshCurrentUrl();
    return FormFields(rawRefs, this.pageRevision);
  }

  async Prepare({ toolName, arguments: raw }: { toolName: BrowserToolName; arguments: Record<string, unknown> }): Promise<BrowserActionProposal> {
    const args: Record<string, unknown> = { ...raw };
    let metadata: Record<string, unknown> = {};
    if (toolName === 'BrowserNavigate') {
      args.url = await this.normalizeNavigationUrl(args.url);
    }
    else if (this.running) await this.RefreshCurrentUrl();
    if (toolName === 'BrowserFillForm') {
      const existingPlanId = typeof args.planId === 'string' ? args.planId : '';
      if (existingPlanId) {
        const existing = this.formService.GetPlan(existingPlanId, this.pageRevision, this.now());
        metadata = { labels: existing.operations.map((operation) => operation.label), sourceTitles: existing.sourceTitles };
      } else {
        if (Number.isSafeInteger(args.pageRevision) && args.pageRevision !== this.pageRevision) throw new AgentBrowserError('BROWSER_STALE_PAGE_REF', 'The form changed after it was inspected.');
        const privateSources = args.__formSources;
        const fields = await this.InspectCurrentFormForFill();
        const mode = args.mode ?? 'plan';
        if (mode !== 'plan' && mode !== 'execute') throw new AgentBrowserError('BROWSER_ARGUMENT_INVALID', 'mode must be plan or execute.');
        let prepared: BrowserFormPreparation;
        if (mode === 'plan') {
          const review = this.formReviews.Plan(fields,
            privateSources && typeof privateSources === 'object' && !Array.isArray(privateSources) ? privateSources as Record<string, unknown> : undefined,
            this.now(), this.currentUrl ?? '', typeof args.continuationId === 'string' ? args.continuationId : undefined);
          prepared = this.formService.StoreReviewedPlan({ review, operations: [], skipped: [], missingFields: [], ambiguous: [], unmatched: [], sourceTitles: [],
            pageRevision: this.pageRevision, createdAt: this.now(), continuationId: String(review.continuationId) });
        } else {
          if (typeof args.continuationId !== 'string' || !Array.isArray(args.selections)) throw new AgentBrowserError('BROWSER_FORM_REVIEW_REQUIRED', 'Execute requires a reviewed continuationId and explicit selections. Request mode:plan first.');
          prepared = this.formService.StoreReviewedPlan(this.formReviews.Compile(args.continuationId, args.selections as FormSelection[], fields, this.now(), this.currentUrl ?? '', this.pageRevision));
        }
        const { plan, planId, planHash, continuationId } = prepared;
        delete args.__formSources;
        delete args.__formDecisions;
        delete args.decisions;
        delete args.mappings;
        delete args.selections;
        delete args.pageRevision;
        args.planId = planId;
        args.continuationId = continuationId;
        args.planHash = planHash;
        args.matchedRefs = plan.operations.slice(0, 30).map((operation) => operation.ref);
        args.operationCount = plan.operations.length;
        metadata = { labels: plan.operations.map((operation) => operation.label), sourceTitles: plan.sourceTitles };
      }
    }
    if (['BrowserClick', 'BrowserFill', 'BrowserSelect', 'BrowserSetChecked', 'BrowserUploadFile'].includes(toolName)) {
      const resolved = this.RefMetadata(args.ref, args.pageRevision);
      args.ref = resolved.ref;
      metadata = resolved.metadata;
    }
    if (toolName === 'BrowserFill') args.text = RequireString(args.text, 'text');
    if (toolName === 'BrowserSelect') args.value = RequireString(args.value, 'value', 2_000);
    if (toolName === 'BrowserSetChecked' && typeof args.checked !== 'boolean') throw new AgentBrowserError('BROWSER_ARGUMENT_INVALID', 'checked must be boolean.');
    if (toolName === 'BrowserPressKey') args.key = RequireString(args.key, 'key', 50);
    if (toolName === 'BrowserUploadFile') {
      args.fileId = RequireString(args.fileId, 'fileId', 1_000);
      if (args.purpose !== undefined && !['resume','attachment'].includes(String(args.purpose))) throw new AgentBrowserError('BROWSER_ARGUMENT_INVALID','purpose must be resume or attachment.');
    }
    if (toolName === 'BrowserSwitchTab') {
      if (Object.keys(args).some((key) => key !== 'tabId')) throw new AgentBrowserError('BROWSER_ARGUMENT_INVALID', 'BrowserSwitchTab accepts only a task-owned tabId.');
      args.tabId = RequireString(args.tabId, 'tabId', 200);
      if (!this.tabs.has(args.tabId as string)) throw new AgentBrowserError('BROWSER_TAB_NOT_FOUND', 'The browser tab is not registered in this session.');
    }
    const targetText = toolName === 'BrowserFillForm'
      ? ((metadata.labels as string[] | undefined) ?? []).slice(0, 5).join('、')
      : [metadata.name, metadata.description, metadata.role, metadata.type].filter((value) => typeof value === 'string').join(' ');
    const strongAction = /submit|apply|send|authorize|delete|withdraw|agree|投递|提交|发送|授权|删除|撤回|同意/i.test(targetText);
    const agreement = toolName === 'BrowserSetChecked' && /terms|privacy|agreement|协议|隐私|条款/i.test(targetText);
    const enter = toolName === 'BrowserPressKey' && /^(enter|return)$/i.test(String(args.key));
    const formPlanning = toolName === 'BrowserFillForm' && (args.mode ?? 'plan') === 'plan';
    const forceConfirmation = !formPlanning && (toolName === 'BrowserUploadFile' || strongAction || agreement || enter);
    const risk: BrowserActionProposal['risk'] = formPlanning ? 'low' : forceConfirmation ? 'high'
      : ['BrowserFill', 'BrowserFillForm', 'BrowserSelect', 'BrowserSetChecked', 'BrowserClick'].includes(toolName) ? 'medium' : 'low';
    const summary = toolName === 'BrowserNavigate' ? `打开 ${String(args.url)}`
      : toolName === 'BrowserUploadFile' ? `向 ${targetText || String(args.ref)} 上传已授权文件`
        : toolName === 'BrowserFillForm' ? formPlanning ? '生成表单字段与资料匹配计划（不填写）' : `使用 ${((metadata.sourceTitles as string[] | undefined) ?? []).join('、') || '已授权资料'} 填写 ${((metadata.labels as string[] | undefined) ?? []).length} 个表单字段${targetText ? `：${targetText}` : ''}`
        : `${toolName} ${targetText || String(args.ref ?? args.key ?? args.tabId ?? '')}`.trim();
    const proposalHash = HashProposal(toolName, args, this.pageRevision, this.currentUrl);
    return {
      // 该 ID 与规范化参数/页面 revision 一一对应，Execute 的重新 Prepare
      // 可以复核 hash，同时 Confirm 仍绑定明确的 proposalId。
      proposalId: `proposal-${proposalHash}`,
      proposalHash,
      toolName,
      canonicalArguments: args,
      summary: summary.slice(0, 500),
      risk,
      forceConfirmation,
      pageRevision: this.pageRevision,
      ...(this.currentUrl ? { url: this.currentUrl } : {}),
      resourceIds: [`browser:${FixedSessionId}`],
    };
  }

  async Execute({ proposal, signal, deadline }: { proposal: BrowserActionProposal; signal?: AbortSignal; deadline?: number }): Promise<{ data: unknown; status: 'succeeded' | 'status_unknown' }> {
    const filledInputRevision = this.lastFilledInputRevision;
    // 任意中间动作、失败或取消都会消费这次资格，不能把独立 Enter 当成字段确认。
    this.lastFilledInputRevision = undefined;
    const refreshed = await this.Prepare({ toolName: proposal.toolName, arguments: proposal.canonicalArguments });
    if (refreshed.proposalHash !== proposal.proposalHash) {
      // SPA 可能在只读观察的准备与执行之间规范化 URL；重新冻结只读提案即可，写操作仍严格拒绝旧页面。
      if (['BrowserSnapshot', 'BrowserScreenshot', 'BrowserReadPage', 'BrowserInspectForm', 'BrowserValidateForm'].includes(proposal.toolName)) proposal = refreshed;
      else throw new AgentBrowserError('BROWSER_PROPOSAL_STALE', 'The browser page changed after the action was prepared.');
    }
    await this.PaceBossAction(proposal, signal);
    const args = proposal.canonicalArguments;
    let command: string[];
    let uploadMetadata: { fileId: string; fileName: string; fileSize: number; fileSha256: string } | undefined;
    switch (proposal.toolName) {
      case 'BrowserNavigate': command = ['open', String(args.url)]; break;
      case 'BrowserSnapshot': command = ['snapshot', '-i', '-c', '--urls']; break;
      case 'BrowserScreenshot': command = ['screenshot', join(this.runtimeRoot, 'screenshots', `${randomUUID()}.png`)]; break;
      case 'BrowserReadPage': command = ['read']; break;
      case 'BrowserInspectForm': command = ['snapshot', '-i', '-c', '--urls']; break;
      case 'BrowserClick': command = ['click', String(args.ref)]; break;
      case 'BrowserFill': command = ['fill', String(args.ref), String(args.text)]; break;
      case 'BrowserFillForm': {
        this.formService.GetPlan(String(args.planId ?? ''), this.pageRevision, this.now());
        command = [];
        break;
      }
      case 'BrowserValidateForm': command = ['snapshot', '-i', '-c', '--urls']; break;
      case 'BrowserSelect': command = ['select', String(args.ref), String(args.value)]; break;
      case 'BrowserSetChecked': command = [args.checked ? 'check' : 'uncheck', String(args.ref)]; break;
      case 'BrowserPressKey': command = ['press', String(args.key)]; break;
      case 'BrowserUploadFile': {
        const filePath = await this.resolveUploadFile(String(args.fileId));
        if (!filePath || !isAbsolute(filePath) || !existsSync(filePath)) throw new AgentBrowserError('BROWSER_FILE_NOT_AUTHORIZED', 'The upload file is unavailable or not authorized.');
        const authorizedPath = realpathSync(filePath);
        const fileStat = statSync(authorizedPath);
        if (!fileStat.isFile() || fileStat.size > MaxUploadBytes) throw new AgentBrowserError('BROWSER_FILE_NOT_AUTHORIZED', 'The upload file is not a regular file or exceeds the 25 MB limit.');
        uploadMetadata = {
          fileId: String(args.fileId),
          fileName: basename(authorizedPath),
          fileSize: fileStat.size,
          fileSha256: createHash('sha256').update(await readFile(authorizedPath)).digest('hex'),
        };
        command = ['upload', String(args.ref), authorizedPath];
        break;
      }
      case 'BrowserWait': {
        const kind = String(args.kind ?? 'load');
        const value = RequireString(args.value, 'value', 2_000);
        if (kind === 'resume_parse' && value === 'settled') command = [];
        else if (kind === 'selector') command = ['wait', value];
        else if (kind === 'text') command = ['wait', '--text', value];
        else if (kind === 'url') command = ['wait', '--url', value];
        else if (kind === 'load' && ['load', 'domcontentloaded', 'networkidle'].includes(value)) command = ['wait', '--load', value];
        else throw new AgentBrowserError('BROWSER_ARGUMENT_INVALID', 'Browser wait condition is invalid.');
        break;
      }
      case 'BrowserSwitchTab': command = ['tab', String(args.tabId)]; break;
      case 'BrowserGoBack': command = ['back']; break;
      default: throw new AgentBrowserError('BROWSER_COMMAND_NOT_ALLOWED', 'Browser command is not allowed.');
    }
    if (proposal.toolName === 'BrowserNavigate') {
      let lastError: unknown;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          const response = await this.RunCommand(command, { signal, deadline });
          this.running = true;
          this.InvalidateRefs();
          await this.RefreshCurrentUrl(signal, deadline);
          this.lastRuntimeError = null;
          return { data: { ...response.data, pageRevision: this.pageRevision, currentUrl: this.currentUrl }, status: 'succeeded' };
        } catch (error) {
          lastError = error;
          const code = error instanceof AgentBrowserError ? error.code : 'BROWSER_COMMAND_FAILED';
          this.lastRuntimeError = { code, message: error instanceof Error ? error.message : 'Browser navigation failed.' };
          // 导航可能已经完成。保留任务页供只读核对，不能在读取地址前销毁它或再次打开目标。
          if (error instanceof AgentBrowserError && error.statusUnknown && code !== 'BROWSER_SITE_RISK_DETECTED') {
            this.InvalidateRefs();
            const taskId = this.GetBrowserTaskId();
            let observedUrl: string | undefined;
            if (taskId && !signal?.aborted) {
              try {
                this.currentUrl = undefined;
                const url = await this.RefreshCurrentUrl(signal, Math.min(deadline ?? Infinity, this.now() + 3000));
                if (taskId === this.GetBrowserTaskId()) observedUrl = url;
              } catch (probeError) {
                if (probeError instanceof AgentBrowserError && ['BROWSER_SITE_RISK_DETECTED', 'CANCELLED'].includes(probeError.code)) throw probeError;
              }
            }
            return { data: { code, message: error.message, currentUrl: observedUrl, pageRevision: this.pageRevision }, status: 'status_unknown' };
          }
          // 风控页面必须留在可见窗口供用户核对，不能关闭后换新实例自动重试。
          if (code !== 'BROWSER_SITE_RISK_DETECTED' && !this.workspaceScope?.read()) await this.RetireBrowserInstance();
          // 导航不产生投递、上传或消息副作用；仅对传输/启动故障进行一次全新实例重试。
          const recoverable = error instanceof AgentBrowserError && !error.statusUnknown
            && ['BROWSER_COMMAND_FAILED', 'BROWSER_COMMAND_TIMEOUT', 'BROWSER_START_FAILED'].includes(error.code);
          if (attempt === 0 && recoverable && !signal?.aborted && !this.workspaceScope?.read()) continue;
          throw error;
        }
      }
      throw lastError;
    }
    const screenshotPath = proposal.toolName === 'BrowserScreenshot' ? command[1] : undefined;
    try {
      if (screenshotPath) await mkdir(join(this.runtimeRoot, 'screenshots'), { recursive: true });
      if (proposal.toolName === 'BrowserFillForm') {
        const plan = this.formService.GetPlan(String(args.planId ?? ''), this.pageRevision, this.now());
        if (plan.review) return { data: { ...plan.review, pageRevision: this.pageRevision, currentUrl: this.currentUrl }, status: 'succeeded' };
        // 私有提案也只能执行一次；不能通过重放 canonicalArguments 绕过审阅句柄消费检查。
        try { return await this.ExecuteFormFillPlan(plan, { signal, deadline }); }
        finally { this.formService.DeletePlan(String(args.planId ?? '')); }
      }
      if (proposal.toolName === 'BrowserWait' && args.kind === 'resume_parse') {
        const current = this.formReviews.resumeImport.Current(this.currentUrl);
        if (!current) throw new AgentBrowserError('BROWSER_RESUME_IMPORT_REQUIRED','No tracked resume upload is pending. Upload the authorized resume with purpose:resume first.');
        const parsing = await this.formDriver.WaitForResumeImport(current.id,{signal,deadline});
        this.formReviews.resumeImport.Complete(current.id,parsing.parseStatus);
        this.InvalidateRefs();
        return {status:'succeeded',data:{...parsing,resumeImportId:current.id,pageRevision:this.pageRevision,currentUrl:this.currentUrl}};
      }
      let resumeImportId: string | undefined;
      if (proposal.toolName === 'BrowserUploadFile' && args.purpose === 'resume') {
        const baseline = await this.formDriver.CaptureResumeForm({signal,deadline});
        this.formService.Clear();
        this.formReviews.ResetForResumeUpload();
        resumeImportId = this.formReviews.resumeImport.Begin(baseline.fields,baseline.url,this.now());
        await this.formDriver.StartResumeImport(resumeImportId,{signal,deadline});
      }
      const response = ['BrowserInspectForm', 'BrowserValidateForm'].includes(proposal.toolName)
        ? await this.formDriver.InspectForm({ signal, deadline })
        : await this.RunCommand(command, { signal, deadline });
      this.running = true;
      if (['BrowserSnapshot', 'BrowserReadPage', 'BrowserInspectForm', 'BrowserValidateForm'].includes(proposal.toolName)) this.ThrowIfBossRisk(response.data);
      if (screenshotPath) {
        const image = await readFile(screenshotPath);
        const pngSignature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
        if (image.length === 0 || image.length > MaxScreenshotBytes || !pngSignature.every((value, index) => image[index] === value)) {
          throw new AgentBrowserError('BROWSER_OUTPUT_INVALID', 'BrowserScreenshot did not produce a valid PNG image within the 16 MiB limit.');
        }
        return {
          data: {
            imageDataUrl: `data:image/png;base64,${image.toString('base64')}`,
            byteSize: image.length,
            pageRevision: this.pageRevision,
            currentUrl: this.currentUrl,
          },
          status: 'succeeded',
        };
      }
      if (proposal.toolName === 'BrowserUploadFile') {
        const upload = response.data && typeof response.data === 'object' ? response.data as Record<string, unknown> : null;
        if (!upload || upload.uploaded !== true || !uploadMetadata) {
          throw new AgentBrowserError('BROWSER_OUTPUT_INVALID', 'BrowserUploadFile did not confirm the uploaded file.');
        }
        const parsing = resumeImportId ? await this.formDriver.WaitForResumeImport(resumeImportId,{signal,deadline}) : undefined;
        if (resumeImportId && parsing) this.formReviews.resumeImport.Complete(resumeImportId,parsing.parseStatus);
        this.InvalidateRefs();
        return {
          data: {
            ...upload,
            ...uploadMetadata,
            ...(parsing ? {resumeImportId,...parsing,requiresNewPlan:true} : {}),
            pageRevision: this.pageRevision,
            currentUrl: this.currentUrl,
          },
          status: 'succeeded',
        };
      }
      if (['BrowserSnapshot', 'BrowserInspectForm', 'BrowserValidateForm'].includes(proposal.toolName)) {
        this.pageRevision += 1;
        const rawRefs = response.data?.refs && typeof response.data.refs === 'object' ? response.data.refs : {};
        this.refs = new Map(Object.entries(rawRefs).map(([key, value]) => [key.replace(/^@/, ''), value && typeof value === 'object' ? value as Record<string, unknown> : {}]));
        const fields = FormFields(rawRefs, this.pageRevision);
        if (proposal.toolName === 'BrowserInspectForm') {
          return { data: { fields, fieldCount: fields.length, truncated: response.data?.truncated === true, pageRevision: this.pageRevision, currentUrl: this.currentUrl }, status: 'succeeded' };
        }
        if (proposal.toolName === 'BrowserValidateForm') {
          const validationMetadataAvailable = fields.some((field) => field.required !== undefined || field.valid !== undefined);
          const verification = this.formReviews.Validate(fields, this.currentUrl ?? '', this.now());
          const highlights = await this.HighlightMissingFormFields({ signal, deadline },fields);
          const selectedGroups = new Set(fields.filter(f=>f.radioGroup && f.filled).map(f=>f.radioGroup));
          const reportedGroups = new Set<string>();
          const issues = fields.flatMap((field) => {
            if (field.disabled || field.readOnly) return [];
            // 原生单选组共用一次必填校验，同名但不同表单的控件不能互相满足。
            if (field.required && field.filled === false && !(field.radioGroup && selectedGroups.has(field.radioGroup))) {
              if (field.radioGroup && reportedGroups.has(field.radioGroup)) return [];
              if (field.radioGroup) reportedGroups.add(field.radioGroup);
              return [{ ref: field.ref, label: field.label, code: 'required' }];
            }
            if (field.valid === false) return [{ ref: field.ref, label: field.label, code: 'invalid', ...(field.validationMessage ? { message: field.validationMessage } : {}) }];
            return [];
          });
          return {
            data: {
              valid: validationMetadataAvailable ? issues.length === 0 : null,
              issues,
              inspectedFieldCount: fields.length,
              validationMetadataAvailable,
              ...verification,
              ...highlights,
              verificationScope: 'Retained values compared with Agent-reviewed sources and protected pre-upload values; native validity does not prove source semantics or application completeness.',
              pageRevision: this.pageRevision,
              currentUrl: this.currentUrl,
            },
            status: 'succeeded',
          };
        }
        const tabsResponse = await this.RunCommand(['tab'], { signal, deadline });
        const allTabs = Array.isArray(tabsResponse.data?.tabs) ? tabsResponse.data.tabs : Array.isArray(tabsResponse.data) ? tabsResponse.data : [];
        const rawTabs = allTabs;
        this.tabs = new Set(rawTabs.map((tab: any) => String(tab?.tabId ?? tab?.id ?? '')).filter(Boolean));
        return { data: { ...response.data, pageRevision: this.pageRevision, tabs: rawTabs, currentUrl: this.currentUrl }, status: 'succeeded' };
      }
      const referencesPreserved = proposal.toolName === 'BrowserPressKey' && args.key === 'Enter'
        && filledInputRevision === this.pageRevision && proposal.pageRevision === this.pageRevision;
      // Enter 确认输入后可继续操作同一批已观察节点；驱动仍检查文档、真实节点、名称、可见性与命中。
      // 页面导航会在下一次 Prepare 更新版本，同 URL 重载或节点替换由 EvaluateReference/Locate 拒绝。
      if (['BrowserClick', 'BrowserSelect', 'BrowserSwitchTab', 'BrowserGoBack'].includes(proposal.toolName)
        || (proposal.toolName === 'BrowserPressKey' && !referencesPreserved)) {
        this.InvalidateRefs();
      }
      if (proposal.toolName === 'BrowserFill' && response.data?.filled === true) this.lastFilledInputRevision = this.pageRevision;
      if (proposal.toolName === 'BrowserSwitchTab') await this.RefreshCurrentUrl(signal, deadline);
      this.lastRuntimeError = null;
      return { data: { ...response.data, pageRevision: this.pageRevision, currentUrl: this.currentUrl,
        ...(proposal.toolName === 'BrowserPressKey' ? { referencesPreserved } : {}),
      }, status: 'succeeded' };
    } catch (error) {
      // 观察超时只有读回执丢失，不存在需要用户核对的页面写入结果。
      if (error instanceof AgentBrowserError && error.code === 'BROWSER_COMMAND_TIMEOUT' && BrowserObservationTools.has(proposal.toolName)) {
        throw new AgentBrowserError(error.code, error.message);
      }
      const retireForFailure = error instanceof AgentBrowserError
        && (error.code === 'BROWSER_START_FAILED'
          || (error.code === 'BROWSER_COMMAND_TIMEOUT' && proposal.toolName !== 'BrowserFillForm'));
      if (retireForFailure && error instanceof AgentBrowserError && !this.workspaceScope?.read()) {
        this.lastRuntimeError = { code: error.code, message: error.message };
        await this.RetireBrowserInstance();
      }
      if (error instanceof AgentBrowserError && error.statusUnknown) return { data: { code: error.code, message: error.message, documentId: error.writeEvidence?.documentId }, status: 'status_unknown' };
      throw error;
    } finally {
      if (proposal.toolName === 'BrowserFillForm') this.formService.DeletePlan(String(args.planId ?? ''));
      if (screenshotPath) await unlink(screenshotPath).catch((error: any) => { if (error?.code !== 'ENOENT') throw error; });
    }
  }

  /**
   * 为 Host 内置站点适配器执行固定只读提取表达式。该入口不进入 Tool Registry，
   * 调用方只能是随应用发布的受信任代码，模型文本和网页内容不得构造 expression。
   */
  async EvaluateTrustedPage(input: { site: 'boss_zhipin' | 'feishu'; expression: string; expectedOrigin?: string; signal?: AbortSignal; deadline?: number }): Promise<unknown> {
    if (!['boss_zhipin', 'feishu'].includes(input.site) || typeof input.expression !== 'string' || !input.expression.trim()
      || Buffer.byteLength(input.expression, 'utf8') > 256_000) {
      throw new AgentBrowserError('BROWSER_ARGUMENT_INVALID', 'Trusted page extraction input is invalid.');
    }
    const currentUrl = await this.RefreshCurrentUrl(input.signal, input.deadline);
    if (input.site === 'boss_zhipin' && !IsBossBrowserUrl(currentUrl)) {
      throw new AgentBrowserError('BROWSER_NAVIGATION_DENIED', 'The BOSS collector can only inspect a zhipin.com page.');
    }
    if (input.site === 'feishu') {
      const current = new URL(currentUrl ?? 'about:blank');
      if (current.protocol !== 'https:' || !/(?:^|\.)(?:jobs\.feishu\.cn|jobs\.larkoffice\.com)$/.test(current.hostname) || current.origin !== input.expectedOrigin) {
        throw new AgentBrowserError('BROWSER_NAVIGATION_DENIED', 'The Feishu collector can only inspect the frozen recruitment origin.');
      }
    }
    const encoded = Buffer.from(input.expression, 'utf8').toString('base64');
    const response = await this.RunCommand(['eval', '-b', encoded], { signal: input.signal, deadline: input.deadline });
    this.running = true;
    this.ThrowIfBossRisk(response.data);
    return response.data?.result ?? response.data?.value ?? response.data;
  }

  /** 仅供本地测评控制器调用的固定同步入口，不向 Agent 暴露任意脚本执行权限。 */
  async FlushLocalEvaluationPage(input: { url: string; signal: AbortSignal }): Promise<void> {
    const expected = new URL(input.url);
    if (expected.protocol !== 'http:' || expected.hostname !== '127.0.0.1' || !/^\/runs\/[0-9a-f-]{36}\/$/.test(expected.pathname)) throw new AgentBrowserError('BROWSER_NAVIGATION_DENIED', 'Invalid local evaluation URL.');
    const deadline = this.now() + 65_000;
    const current = new URL(await this.RefreshCurrentUrl(input.signal, deadline) ?? 'about:blank');
    if (current.origin !== expected.origin || current.pathname !== expected.pathname) throw new AgentBrowserError('BROWSER_NAVIGATION_DENIED', 'The active page is not this evaluation run.');
    const expression = `(async () => {
      if (location.origin !== ${JSON.stringify(expected.origin)} || location.pathname !== ${JSON.stringify(expected.pathname)}) throw new Error('Benchmark page navigated before synchronization');
      if (!window.CareerBench || document.documentElement.dataset.ready !== 'true') throw new Error('Benchmark page is not ready');
      const until = Date.now() + 62000;
      do {
        await window.CareerBench.flush();
        if (document.documentElement.dataset.parserPending === 'false') return { synced: true };
        await new Promise(resolve => setTimeout(resolve, 200));
      } while (Date.now() < until);
      throw new Error('Benchmark parser did not finish');
    })()`;
    const response = await this.RunCommand(['eval', '-b', Buffer.from(expression, 'utf8').toString('base64')], { signal: input.signal, deadline });
    const data = response.data?.result ?? response.data?.value ?? response.data;
    if (!(data as { synced?: boolean })?.synced) throw new AgentBrowserError('BROWSER_COMMAND_FAILED', 'Benchmark page did not confirm synchronization.');
  }

  async GetStatus(probeConnection = false): Promise<{
    available: boolean;
    running: boolean;
    pageRevision: number;
    state: 'not_installed' | 'stopped' | 'ready' | 'unhealthy';
    engine: BrowserEngine;
    message?: string;
    currentUrl?: string;
    extension?: ReturnType<BrowserExtensionBridge['Status']>;
    connection?: { connected: boolean; state: 'online' | 'offline' };
  }> {
    if (this.browserEngine === 'ego') {
      const status = await this.egoBrowserProvider.GetStatus(probeConnection);
      if (status.connected && !this.egoTaskError && this.lastRuntimeError?.code !== 'BROWSER_SITE_RISK_DETECTED') this.lastRuntimeError = null;
      return {
        available: status.available, running: status.connected, pageRevision: this.pageRevision, engine: 'ego',
        state: !status.available ? 'not_installed' : this.lastRuntimeError || this.egoTaskError ? 'unhealthy' : status.connected ? 'ready' : 'stopped',
        connection: { connected: status.connected, state: status.connected ? 'online' : 'offline' },
        ...(this.egoTaskError ? { message: this.egoTaskError.message } : this.lastRuntimeError ? { message: this.lastRuntimeError.message } : status.message ? { message: status.message } : {}),
        ...(this.currentUrl ? { currentUrl: this.currentUrl } : {}),
      };
    }
    const browserPath = this.externalBrowserPaths[this.browserEngine];
    const available = Boolean(browserPath && existsSync(browserPath));
    try {
      await this.browserExtensionBridge.Start();
      if (probeConnection && !this.browserExtensionBridge.IsConnected(this.browserEngine)) {
        await this.browserExtensionBridge.EnsureConnected(this.browserEngine, { deadline: this.now() + DefaultCommandTimeoutMs });
      }
      if (this.browserExtensionBridge.IsConnected(this.browserEngine) && this.lastRuntimeError?.code !== 'BROWSER_SITE_RISK_DETECTED') this.lastRuntimeError = null;
    } catch (error) {
      this.lastRuntimeError = {
        code: error instanceof BrowserExtensionBridgeError ? error.code : 'BROWSER_EXTENSION_BRIDGE_UNAVAILABLE',
        message: error instanceof Error ? error.message : 'Avery browser bridge could not start.',
      };
    }
    const extension = this.browserExtensionBridge.Status(this.browserEngine);
    const running = extension.connected;
    const state = !available ? 'not_installed' : this.lastRuntimeError ? 'unhealthy' : running ? 'ready' : 'stopped';
    return {
      available, running, pageRevision: this.pageRevision, state, engine: this.browserEngine, extension,
      ...(this.lastRuntimeError ? { message: this.lastRuntimeError.message } : {}),
      ...(this.currentUrl ? { currentUrl: this.currentUrl } : {}),
    };
  }
  ResetPageReferences(): void {
    this.InvalidateRefs();
    this.formService.Clear();
    this.formReviews.Clear();
  }

  /** Host 绑定当前任务；模型只传工作区动作，原生 ID 由宿主独占。 */
  SetWorkspaceScope(scope?: BrowserWorkspaceScope): void { this.workspaceScope = scope; }

  private async SaveEgoWorkspace(runtime: PersonalBrowserRuntimePort): Promise<void> {
    const scope = this.workspaceScope;
    const next = (runtime as EgoWorkspaceRuntime).GetWorkspace?.();
    if (!scope || !next) return;
    const current = scope.read();
    if (current?.id === next.id && current.targetId === next.targetId && current.state === next.state
      && current.ownedTargetIds === next.ownedTargetIds) return;
    await scope.save({ ...next, ...(current?.keep ? { keep: true } : {}) });
  }

  SuspendWorkspace(): Promise<BrowserTaskCleanupOutcome> {
    this.egoTaskError = null;
    return this.RetireBrowserInstance(undefined, true);
  }

  ManageWorkspace(action: 'open' | 'handoff' | 'resume' | 'close' | 'keep', options: { signal?: AbortSignal; deadline?: number }): Promise<{ state: string }> {
    const task = this.commandTail.then(async () => {
      options.signal?.throwIfAborted();
      const scope = this.workspaceScope;
      if (this.browserEngine !== 'ego' || this.unattended || !scope) throw new AgentBrowserError('BROWSER_WORKSPACE_UNAVAILABLE', 'Workspace control is unavailable in this run.');
      let workspace = scope.read();
      if (!workspace && ['resume', 'keep', 'handoff'].includes(action)) {
        throw new AgentBrowserError('BROWSER_TASK_RETIRED', 'This operation requires an existing workspace.');
      }
      if (action === 'close' && !workspace) return { state: 'closed' };
      // 接管时重新核对原生归属和页面，普通页面命令不接管用户控制中的空间。
      if (action === 'resume') await this.SuspendWorkspace();
      const runtime: EgoWorkspaceRuntime = await this.EnsurePersonalBrowserRuntime(options, action === 'resume');
      workspace = scope.read();
      if (!workspace) throw new AgentBrowserError('BROWSER_EGO_UNAVAILABLE', 'Ego did not return a workspace identity.');
      if (action === 'keep') {
        await scope.save({ ...workspace, keep: true });
        return { state: 'keep_at_completion' };
      }
      if (action === 'handoff') {
        if (!runtime.HandoffWorkspace) throw new AgentBrowserError('BROWSER_WORKSPACE_UNAVAILABLE', 'Ego workspace handoff is unavailable.');
        try {
          await runtime.HandoffWorkspace(options.deadline ?? this.now() + BrowserTaskCleanupTimeoutMs);
          await scope.save({ ...workspace, state: 'delegated' });
        } finally { await this.SuspendWorkspace(); }
        return { state: 'delegated' };
      }
      if (action === 'close') {
        const outcome = await this.CloseTask(options);
        if (outcome.status !== 'confirmed') throw new AgentBrowserError(outcome.code ?? 'STATUS_UNKNOWN', outcome.message ?? 'Workspace cleanup outcome is unknown.');
        return { state: scope.read()?.state ?? 'closed' };
      }
      return { state: 'agent' };
    });
    this.commandTail = task.then(() => undefined, () => undefined);
    return task;
  }

  /** Host 在任务结束时调用；按冻结策略关闭或交还页面，不关闭共享扩展 Bridge。 */
  async CloseTask(options: { deadline?: number } = {}): Promise<BrowserTaskCleanupOutcome> {
    try { return await this.RetireBrowserInstance(options.deadline ?? this.now() + BrowserTaskCleanupTimeoutMs); }
    finally { this.egoTaskError = null; }
  }

  async Close(): Promise<void> {
    await this.RetireBrowserInstance(undefined, Boolean(this.workspaceScope?.read()));
    if (this.closeBridgeOnClose) await this.browserExtensionBridge.Close().catch(() => undefined);
    this.unattended = false;
    this.lastRuntimeError = null;
    this.egoTaskError = null;
    this.refs.clear();
    this.formService.Clear();
    this.formReviews.Clear();
    this.tabs.clear();
  }
}
