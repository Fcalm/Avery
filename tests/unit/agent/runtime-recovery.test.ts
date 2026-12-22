import { describe, expect, it, vi } from 'vitest';
import type { RegisteredAgentTool, ToolCallFragment } from '../../../packages/agent-sdk/src';
import { RunAgentLoop } from '../../../packages/agent-core/src/kernel';
import { CreateKernelHarness } from './test-helpers';

function tool(name: string, sideEffect: RegisteredAgentTool['sideEffect'] = 'none'): RegisteredAgentTool {
  return { definition: { type: 'function', function: { name, description: name, parameters: {} } },
    sideEffect, timeoutMs: 1000, isConcurrencySafe: sideEffect === 'none' };
}
function call(id: string, name = 'AlwaysFails', args = '{}'): ToolCallFragment {
  return { id, type: 'function', function: { name, arguments: args } };
}
const done = { content: '已通过备用工具完成。', toolCalls: [] };
const ok = (id: string) => ({ role: 'tool' as const, tool_call_id: id, content: '{"ok":true}' });
const tools = [tool('AlwaysFails'), tool('ReadBackup'), tool('Write', 'external_action')];

describe('Agent Runtime 异常隔离验收', () => {
  it('必抛异常的工具失败后，同一 Run 保留并行回执、跳过依赖写入并让模型改用备用工具', async () => {
    const fail = vi.fn(() => { throw new Error('fixture-private-data'); });
    const h = CreateKernelHarness({ tools, executeTool: async c => c.function.name === 'AlwaysFails' ? fail() : ok(c.id),
      completions: [{ content: '', toolCalls: [call('bad'), call('parallel', 'ReadBackup'), call('unsafe', 'Write')] },
        { content: '', toolCalls: [call('fallback', 'ReadBackup')] }, done] });
    const result = await RunAgentLoop(h.input);
    expect(result.outcome).toBe('completed');
    expect(fail).toHaveBeenCalledOnce();
    expect(vi.mocked(h.modules.tools.ExecuteToolCall).mock.calls.map(([c]) => c.id)).toEqual(['bad', 'parallel', 'fallback']);
    const history = vi.mocked(h.modules.modelProvider.StreamCompletion).mock.calls[1][0].history;
    expect(history.filter(m => m.role === 'tool').map(m => [m.tool_call_id, JSON.parse(m.content).code])).toEqual([
      ['bad', 'TOOL_EXECUTION_FAILED'], ['parallel', undefined], ['unsafe', 'SKIPPED_AFTER_FAILURE'],
    ]);
    expect(JSON.stringify(result.transcript)).not.toContain('fixture-private-data');
    expect(result.transcript.at(-1)?.content).toBe(done.content);
    expect(h.events.some(e => ['paused', 'error', 'cancelled'].includes(e.type))).toBe(false);
  });

  it('同一目标持续失败只执行三次，允许更换目标和独立任务', async () => {
    const h = CreateKernelHarness({ tools, executeTool: async c => {
      if (c.function.name === 'AlwaysFails') throw new Error('deterministic failure');
      return ok(c.id);
    }, completions: [...[call('1'), call('2'), call('3'), call('4'), call('5', 'AlwaysFails', '{"target":"b"}'), call('6','ReadBackup')]
      .map(item => ({ content: '', toolCalls: [item] })), done] });
    const result = await RunAgentLoop(h.input);
    expect(result.outcome).toBe('completed');
    expect(vi.mocked(h.modules.tools.ExecuteToolCall).mock.calls.map(([c]) => c.id)).toEqual(['1','2','3','5','6']);
    const errors = result.transcript.filter(m => m.role === 'tool').map(m => JSON.parse(m.content));
    expect(errors.slice(0, 3).map(e => e.recovery.attempt)).toEqual([1, 2, 3]);
    expect(errors[3].code).toBe('TOOL_RECOVERY_EXHAUSTED');
  });

  it('只读 STATUS_UNKNOWN 保留显式继续，模型接收错误后可继续', async () => {
    const h = CreateKernelHarness({ tools, executeTool: async c => ({ ...ok(c.id), disposition: 'continue',
      content: '{"ok":false,"code":"STATUS_UNKNOWN"}' }), completions: [{ content: '', toolCalls: [call('u')] }, done] });
    const result = await RunAgentLoop(h.input);
    expect(result.outcome).toBe('completed');
    const receipt = result.transcript.find(m => m.tool_call_id === 'u')!;
    expect(JSON.parse(receipt.content)).toMatchObject({ code: 'STATUS_UNKNOWN', effect: 'none', recovery: { action: 'replan' } });
  });

  it('写工具抛错后允许核对，换参数或调用 ID 也不能重放写操作', async () => {
    const h = CreateKernelHarness({ tools, executeTool: async c => {
      if (c.function.name === 'Write') throw new Error('写入后失联');
      return ok(c.id);
    }, completions: [call('w','Write'), call('read','ReadBackup'), call('w2','Write','{"changed":true}')]
      .map(c => ({ content: '', toolCalls: [c] })) });
    const result = await RunAgentLoop(h.input);
    expect(result.outcome).toBe('paused');
    expect(vi.mocked(h.modules.tools.ExecuteToolCall).mock.calls.map(([c]) => c.id)).toEqual(['w', 'read']);
    expect(result.transcript.at(-1)?.content).toContain('WRITE_RECONCILIATION_REQUIRED');
  });

  it('用户主动取消后，工具抛错不再请求下一轮模型', async () => {
    const controller = new AbortController();
    const h = CreateKernelHarness({ tools, signal: controller.signal, executeTool: async () => {
      controller.abort();
      throw new Error('取消执行');
    }, completions: [{ content: '', toolCalls: [call('stop')] }, done] });
    expect((await RunAgentLoop(h.input)).outcome).toBe('cancelled');
    expect(h.modules.modelProvider.StreamCompletion).toHaveBeenCalledOnce();
  });
});
