import type { AgentMessage, BrowserToolName, ToolCallFragment, ToolContext, ToolExecutionResult } from '@avery/agent-sdk';
import { BrowserScriptArgumentCounts, BrowserScriptError, BrowserScriptMethods, RunBrowserScript, type BrowserScriptMethod, type ScriptValue } from './browser-script';

type Payload = Record<string, ScriptValue>;
type ValidateStep = (toolName: BrowserToolName, args: Record<string, unknown>) => boolean;
const RefMethods = new Set<BrowserScriptMethod>(['fill', 'click', 'select', 'setChecked', 'uploadFile']);

class ScriptStopped {
  constructor(readonly result: ToolExecutionResult, readonly payload: Payload) {}
}

/** 静态步骤先检查整批参数和工具权限，避免执行前半批后才发现后半批格式有误。 */
function ReadBatchSteps(input: unknown, allowedTools: ReadonlySet<string>, validateStep: ValidateStep): Array<{ action: BrowserScriptMethod; args: ScriptValue[] }> {
  if (!Array.isArray(input) || input.length < 1 || input.length > 30 || JSON.stringify(input).length > 16000) {
    throw new BrowserScriptError('BROWSER_SCRIPT_INVALID', 'Provide 1 to 30 steps within the batch size limit.');
  }
  return input.map((step) => {
    if (!step || typeof step !== 'object' || typeof step.action !== 'string' || !Object.hasOwn(BrowserScriptMethods, step.action) || (step.args !== undefined && !Array.isArray(step.args))) {
      throw new BrowserScriptError('BROWSER_SCRIPT_INVALID', 'Each step must use a documented action and positional args.');
    }
    const action = step.action as BrowserScriptMethod;
    const args: ScriptValue[] = step.args ?? [];
    if (!allowedTools.has(BrowserScriptMethods[action])) {
      throw new BrowserScriptError('TOOL_NOT_ALLOWED', `${BrowserScriptMethods[action]} is unavailable in this Run.`);
    }
    // 引用版本运行时绑定，结构校验使用合法占位值。
    if (!validateStep(BrowserScriptMethods[action], BrowserStepArguments(action, args, 1))) {
      throw new BrowserScriptError('BROWSER_SCRIPT_INVALID', `Invalid arguments for action ${action}.`);
    }
    return { action, args };
  });
}

function BrowserStepArguments(method: BrowserScriptMethod, values: ScriptValue[], revision: number | undefined): Record<string, unknown> {
  const invalid = (message: string): never => { throw new BrowserScriptError('BROWSER_SCRIPT_INVALID', message); };
  if (!BrowserScriptArgumentCounts[method].includes(values.length)) invalid(`Wrong argument count for page.${method}.`);
  const string = (index: number): string => typeof values[index] === 'string' ? values[index] : invalid('Expected a string argument.');
  const options = (index: number): Payload => {
    const value = values[index];
    return value && typeof value === 'object' && !Array.isArray(value) ? value : invalid('Expected an options object.');
  };
  switch (method) {
    case 'navigate': return { url: string(0) };
    case 'fill': return { ref: string(0), pageRevision: revision, text: string(1) };
    case 'click': return { ref: string(0), pageRevision: revision };
    case 'select': return { ref: string(0), pageRevision: revision, value: string(1) };
    case 'setChecked': return { ref: string(0), pageRevision: revision, checked: values[1] };
    case 'uploadFile': return { ...(values.length === 3 ? options(2) : {}), ref: string(0), pageRevision: revision, fileId: string(1) };
    case 'press': return { key: string(0) };
    case 'switchTab': return { tabId: string(0) };
    case 'snapshot': case 'fillForm': case 'wait': return values.length ? options(0) : {};
    default: return {};
  }
}

/** 每个脚本调用独立运行，暂停时只保留已发生的事实，不保存可自动重放的脚本续体。 */
export async function ExecuteBrowserScript(input: {
  context: ToolContext; callId: string; args: Record<string, unknown>;
  validateStep: ValidateStep;
  execute: (call: ToolCallFragment, context: ToolContext) => Promise<ToolExecutionResult>;
  trace?: (payload: Record<string, unknown>) => void;
}): Promise<ToolExecutionResult> {
  const { context, callId, args } = input;
  const steps: Array<{ index: number; tool: string; ok: boolean; code?: string }> = [];
  const observations: Array<{ step: number; data: ScriptValue }> = [];
  const formResults: Array<{ step: number; data: ScriptValue }> = [];
  const followups: AgentMessage[] = [];
  let revision = typeof args.pageRevision === 'number' ? args.pageRevision : undefined;
  let needsObservation = context.requiresBrowserSnapshot === true;
  let snapshotInScript = false;
  let lastUrl: string | undefined;
  const result = (payload: Record<string, unknown>, extra: Partial<ToolExecutionResult> = {}): ToolExecutionResult => ({
    role: 'tool', tool_call_id: callId,
    content: JSON.stringify({ ...payload, steps, observations, ...(formResults.length ? { formResults } : {}), replay: 'Never replay completed steps. After user confirmation or takeover, observe again and plan only the remaining work.' }),
    ...(followups.length ? { followupMessages: followups } : {}), ...extra,
  });
  try {
    if (!context.allowedToolNames || !context.ports.browser) return result({ ok: false, code: 'BROWSER_SCRIPT_UNAVAILABLE', message: 'Script requires a browser and the frozen Run tool whitelist.' });
    const call = async (method: BrowserScriptMethod, values: ScriptValue[]): Promise<ScriptValue> => {
      context.signal?.throwIfAborted();
      if (Date.now() >= (context.deadline ?? Infinity)) throw new BrowserScriptError('BROWSER_SCRIPT_LIMIT', 'Batch deadline exhausted.');
      if (steps.length >= 30) throw new BrowserScriptError('BROWSER_SCRIPT_LIMIT', 'At most 30 browser operations are allowed per script.');
      const toolName: BrowserToolName = BrowserScriptMethods[method];
      if (!context.allowedToolNames!.has(toolName)) throw new BrowserScriptError('TOOL_NOT_ALLOWED', `${toolName} is unavailable in this Run.`);
      if (lastUrl === undefined) lastUrl = (await context.ports.browser!.GetStatus()).currentUrl;
      const executesForm = method === 'fillForm' && (values[0] as Payload | undefined)?.mode === 'execute';
      if ((RefMethods.has(method) && revision === undefined) || (needsObservation && (RefMethods.has(method) || method === 'press' || executesForm))) {
        throw new BrowserScriptError('BROWSER_SNAPSHOT_CONTEXT_LOST', 'Call page.snapshot() before using page references or keys.');
      }
      const childArgs = BrowserStepArguments(method, values, revision);
      const index = steps.length + 1;
      if (context.consumeBrowserScriptStep?.() === false) throw new BrowserScriptError('TOOL_CALL_BUDGET_EXHAUSTED', 'The Run tool budget is exhausted. Completed script actions must not be repeated.');
      const childId = `${callId}:browser:${index}`;
      const activity = (toolStatus: 'running' | 'succeeded' | 'failed' | 'waiting' | 'paused', summary: string) => context.emit({
        type: 'conversation_activity', requestId: context.requestId,
        activity: { kind: 'tool', toolCallId: childId, name: toolName, toolStatus, summary },
      });
      activity('running', `脚本第 ${index} 步`);
      const childContext: ToolContext = {
        ...context, requiresBrowserSnapshot: needsObservation, browserSnapshotResultId: callId,
        hasToolResultInContext: (id) => (id === callId && snapshotInScript) || context.hasToolResultInContext?.(id) === true,
      };
      const child = await input.execute({ id: childId, type: 'function', function: { name: toolName, arguments: JSON.stringify(childArgs) } }, childContext);
      const payload = JSON.parse(child.content) as Payload;
      const ok = payload.ok === true;
      steps.push({ index, tool: toolName, ok, ...(typeof payload.code === 'string' ? { code: payload.code } : {}) });
      input.trace?.({ parentToolCallId: callId, toolCallId: childId, index, name: toolName, ok, code: payload.code });
      // 截图仅保留脚本里最新一张供下一轮视觉判断，避免脚本内累计重复图像。
      if (child.followupMessages?.length) { followups.length = 0; followups.push(...child.followupMessages); }
      const data = payload.data && typeof payload.data === 'object' && !Array.isArray(payload.data) ? payload.data as Payload : undefined;
      const currentUrl = typeof data?.currentUrl === 'string' ? data.currentUrl : undefined;
      const navigated = Boolean(lastUrl && currentUrl && currentUrl !== lastUrl);
      if (currentUrl) lastUrl = currentUrl;
      if (typeof data?.pageRevision === 'number') revision = data.pageRevision;
      if (method === 'snapshot' && ok) {
        needsObservation = false; snapshotInScript = true;
        observations.push({ step: index, data: payload.data });
        if (JSON.stringify(observations).length > 96000) throw new BrowserScriptError('BROWSER_SCRIPT_LIMIT', 'Snapshot output budget exhausted. Stop and use the observations already collected.');
      }
      const waiting = child.disposition === 'wait_confirmation' || child.disposition === 'wait_user_input';
      activity(waiting ? 'waiting' : child.disposition === 'pause' ? 'paused' : ok ? 'succeeded' : 'failed', `脚本第 ${index} 步${ok ? '完成' : '停止'}`);
      if (!ok || waiting || child.disposition === 'pause') {
        // 宿主 checkpoint 对应的是外层模型调用；确认仍只执行冻结的那一个子动作。
        const confirmationId = payload.confirmationId;
        if (typeof confirmationId === 'string') {
          const pending = context.pendingBrowserActions?.get(confirmationId);
          if (pending && typeof pending === 'object') Object.assign(pending, { toolCallId: callId });
          await context.persistSessionState();
        }
        throw new ScriptStopped(child, payload);
      }
      if ((method==='uploadFile' || method==='wait') && data?.readyForFill===false) {
        throw new ScriptStopped(child,{...payload,ok:false,code:data.parseStatus==='failed'?'BROWSER_RESUME_PARSE_FAILED':'BROWSER_RESUME_PARSE_PENDING',message:'Upload is not ready for form filling. Review the existing import; do not blindly repeat the upload.'});
      }
      // 导航后只允许先观察。普通按键会废弃元素引用，但连续按键本身仍可按计划顺序执行。
      if (['navigate', 'switchTab', 'goBack'].includes(method) || (navigated && method !== 'snapshot')) { needsObservation = true; revision = undefined; }
      if (['click', 'select', 'uploadFile'].includes(method) || (method === 'press' && data?.referencesPreserved !== true)) revision = undefined;
      return (payload.data ?? payload) as ScriptValue;
    };
    if (args.steps !== undefined) {
      let value: ScriptValue = null;
      const batch = ReadBatchSteps(args.steps, context.allowedToolNames, input.validateStep);
      for (const step of batch) {
        value = await call(step.action, step.args);
        if (step.action === 'fillForm' || step.action === 'validateForm') {
          formResults.push({ step: steps.length, data: value });
          if (JSON.stringify(formResults).length > 96000) {
            formResults.pop();
            throw new BrowserScriptError('BROWSER_SCRIPT_LIMIT', 'Form output budget exhausted. Reobserve before continuing.');
          }
        }
      }
      return result({ ok: true, code: 'BROWSER_SCRIPT_COMPLETED', browserState: { requiresSnapshot: needsObservation },
        ...(!['snapshot', 'fillForm', 'validateForm'].includes(batch[batch.length - 1].action) ? { value } : {}) });
    }
    const executed = await RunBrowserScript({ script: String(args.script ?? ''), signal: context.signal, deadline: context.deadline, call });
    return result({ ok: true, code: 'BROWSER_SCRIPT_COMPLETED', browserState: { requiresSnapshot: needsObservation }, ...executed });
  } catch (error) {
    const browserState = needsObservation ? { browserState: { requiresSnapshot: true } } : {};
    if (error instanceof ScriptStopped) {
      // 动态脚本剩余分支尚未求值，不能猜测其执行次数或保存可重放的命令。
      const remainingSteps = Array.isArray(args.steps) ? args.steps.length - steps.length : null;
      return result({ ...browserState, ...error.payload, failedStep: steps.length,
        completedSteps: steps.filter(step => step.ok).length, remainingSteps,
      }, { disposition: error.result.disposition, receipt: error.result.receipt });
    }
    return result({ ok: false, ...browserState, code: error instanceof BrowserScriptError ? error.code : context.signal?.aborted ? 'CANCELLED' : 'BROWSER_SCRIPT_FAILED', message: error instanceof Error ? error.message : 'Script stopped.', completedSteps: steps.filter((step) => step.ok).length });
  }
}
