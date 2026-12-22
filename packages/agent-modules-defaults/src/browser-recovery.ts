import type { BrowserActionProposal, BrowserAutomationPort, BrowserToolName, ToolContext } from '@avery/agent-sdk';

const ReadRetryTools = new Set<BrowserToolName>(['BrowserSnapshot', 'BrowserReadPage', 'BrowserInspectForm', 'BrowserValidateForm']);
const TransientErrors = new Set(['BROWSER_COMMAND_TIMEOUT', 'BROWSER_COMMAND_FAILED', 'BROWSER_EXTENSION_DISCONNECTED']);

export function IsTransientBrowserError(code: unknown): code is string {
  return typeof code === 'string' && TransientErrors.has(code);
}

/** 预检和执行共享一次只读重连机会。既不能刷新总截止时间，也不能跨浏览器任务采用另一页的结果。 */
export function BrowserAttempt(browser: BrowserAutomationPort, context: ToolContext, name: BrowserToolName,
  trace: (code: string) => void, deadline = context.deadline) {
  const taskId = browser.GetBrowserTaskId?.();
  let retried = false;
  const retry = (code: unknown): boolean => {
    if (retried || !taskId || !ReadRetryTools.has(name) || !IsTransientBrowserError(code)
      || context.signal?.aborted || Date.now() >= (deadline ?? Infinity)
      || browser.GetBrowserTaskId?.() !== taskId || context.consumeBrowserScriptStep?.() === false) return false;
    retried = true;
    trace(code);
    return true;
  };
  const checkTask = () => {
    if (retried && browser.GetBrowserTaskId?.() !== taskId) {
      throw Object.assign(new Error('Browser task changed during recovery. Observe the active task again.'), { code: 'BROWSER_STALE_PAGE_REF' });
    }
  };
  return {
    async Prepare(args: Record<string, unknown>) {
      const prepare = () => browser.Prepare({ toolName: name, arguments: args });
      try { return await prepare(); }
      catch (error) {
        if (!retry((error as { code?: unknown } | null)?.code)) throw error;
        const proposal = await prepare();
        checkTask();
        return proposal;
      }
    },
    async Execute(proposal: BrowserActionProposal) {
      const run = () => browser.Execute({ proposal, signal: context.signal, deadline });
      try {
        const outcome = await run();
        checkTask();
        if (outcome.status === 'succeeded' || !retry((outcome.data as { code?: unknown } | null)?.code)) return outcome;
      } catch (error) {
        const cause = error as { code?: string; statusUnknown?: boolean; writeEvidence?: { documentId?: string } } | null;
        if (!retry(cause?.code)) {
          // 有些驱动以异常携带丢失回执的证据，统一走只读核对和账本路径。
          if (!ReadRetryTools.has(name) && cause?.statusUnknown && IsTransientBrowserError(cause.code)) {
            return { status: 'status_unknown' as const, data: { code: cause.code, documentId: cause.writeEvidence?.documentId } };
          }
          throw error;
        }
      }
      const outcome = await run();
      checkTask();
      return outcome;
    },
  };
}
