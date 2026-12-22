import type { RegisteredAgentTool, ToolCallFragment, ToolExecutionResult } from '@avery/agent-sdk';

const FailureLimit = 3;
// 这些工具在调度器里不写业务数据，但会改变核对所依赖的窗口或文档。
const ChangesBrowserContext = new Set(['BrowserNavigate', 'BrowserGoBack', 'BrowserSwitchTab', 'BrowserWorkspace']);
type Failure = { code: string; attempts: number };
type Payload = Record<string, unknown>;

function FailureResult(call: ToolCallFragment, code: string, message: string): ToolExecutionResult {
  return { role: 'tool', tool_call_id: call.id, content: JSON.stringify({ ok: false, code, message }) };
}

function TargetKey(call: ToolCallFragment): string {
  let args = call.function.arguments;
  try {
    // 对象属性顺序不影响目标。保留数组顺序、页面版本和字段引用，避免误伤其他操作。
    args = JSON.stringify(JSON.parse(args), (_, value) =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  } catch { /* 参数不合法时以原文区分不同的修复尝试。 */ }
  return call.function.name + '\n' + args;
}

/** 每次 Run 独立计数，参数只用于内存比较，不写入故障日志。仅隔离工具调用，模型、持久化和取消错误仍由内核处理。 */
export class ToolRecovery {
  private readonly failures = new Map<string, Failure>();
  private uncertainWrite = false;

  async Execute(call: ToolCallFragment, meta: RegisteredAgentTool, signal: { readonly aborted: boolean },
    invoke: () => Promise<ToolExecutionResult>): Promise<ToolExecutionResult> {
    const key = TargetKey(call);
    const previous = this.failures.get(key);
    const readOnly = meta.sideEffect === 'none';
    if (this.uncertainWrite && (!readOnly || ChangesBrowserContext.has(call.function.name))) {
      return { ...FailureResult(call, 'WRITE_RECONCILIATION_REQUIRED',
        'An earlier write is unresolved. Only read-only verification is available. Ask the user to verify before further writes.'), disposition: 'pause' };
    }
    if (previous && previous.attempts >= FailureLimit) {
      return { role: 'tool', tool_call_id: call.id, content: JSON.stringify({
        ok: false, code: 'TOOL_RECOVERY_EXHAUSTED', effect: 'none',
        message: 'This target failed three times. Skip it, use another approach or report the blocker. No action was executed.',
        recovery: { action: 'skip', replayAllowed: false, limit: FailureLimit },
      }) };
    }
    let result: ToolExecutionResult;
    try {
      result = await invoke();
    } catch (error) {
      if (signal.aborted) throw error;
      // 未经工具适配器处理的异常可能包含令牌、网址或表单内容，禁止原样交给模型。
      result = readOnly
        ? FailureResult(call, 'TOOL_EXECUTION_FAILED', 'Tool raised an exception. Replan or use another tool.')
        : FailureResult(call, 'STATUS_UNKNOWN', 'Tool raised an exception after dispatch. Verify the outcome. Do not repeat the action.');
    }
    let payload: Payload;
    try { payload = JSON.parse(result.content); } catch { return result; }
    const unknown = payload?.code === 'STATUS_UNKNOWN' || payload?.status === 'status_unknown';
    if (payload?.ok === true && !unknown) {
      this.failures.delete(key);
      // 页面切换后无参快照指向新的目标，旧页面的失败次数不能阻止读取新文档。
      if (ChangesBrowserContext.has(call.function.name)) {
        for (const target of this.failures.keys()) if (target.startsWith('Browser')) this.failures.delete(target);
      }
      return result;
    }
    if (!payload || (result.disposition && result.disposition !== 'continue') || payload.awaitingUser ||
      payload.code === 'CONFIRMATION_REQUIRED' || payload.code === 'PAUSED') return result;
    if (!unknown && payload.ok !== false) return result;
    const code = String(payload.code ?? 'TOOL_EXECUTION_FAILED');
    const attempts = previous?.code === code ? previous.attempts + 1 : 1;
    this.failures.set(key, { code, attempts });
    const uncertain = unknown && !readOnly;
    if (uncertain) this.uncertainWrite = true;
    const prior: Payload = payload.recovery && typeof payload.recovery === 'object' ? payload.recovery as Payload : {};
    const action = uncertain ? 'verify' : attempts >= FailureLimit ? 'skip' : attempts > 1 ? 'change_strategy' : prior.action ?? 'replan';
    const recovery = { ...prior, action, attempt: attempts, limit: FailureLimit,
      ...(uncertain || attempts >= FailureLimit ? { replayAllowed: false } : {}) };
    return { ...result, ...(uncertain && meta.risk === 'high' && !result.disposition ? { disposition: 'pause' as const } : {}),
      content: JSON.stringify({ ...payload, ...(unknown ? { ok: false, code: 'STATUS_UNKNOWN' } : {}),
        effect: uncertain ? 'possible' : readOnly ? 'none' : payload.effect ?? 'unconfirmed', recovery }) };
  }
}
