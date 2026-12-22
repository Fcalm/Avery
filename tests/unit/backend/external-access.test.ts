import { describe, expect, it, vi } from 'vitest';
import { ExternalAccess, type AccessPorts } from '../../../apps/backend/src/modules/external/access';
import { ExternalFormSession } from '../../../apps/backend/src/modules/external/form-session';
import { AgentTools } from '../../../apps/backend/src/modules/external/tools';
import { MergeProfile, ProfileVersion } from '../../../apps/backend/src/modules/profiles/application/profile-change';
import { ApplicationService } from '../../../apps/backend/src/modules/applications/application/application-service';
import type { BrowserAutomationPort } from '@avery/agent-sdk';
import { VerifyRedrawnSelect } from '../../../apps/backend/src/modules/browser/domain/form-verification';
import { BrowserFormReviewService } from '../../../apps/backend/src/modules/browser/application/browser-form-review';
import {
  FormFields,
  type FormFillOperation,
  type FormFillPlan,
} from '../../../apps/backend/src/modules/browser/application/browser-form-service';

function fixture() {
  const data = {
    resumes: [{ id: 'r', name: '简历', content: 'hidden' }],
    jobs: [{ id: 'j' }],
    applications: [],
    conversations: [{ content: 'hidden' }],
  };
  const command = vi.fn<AccessPorts['command']>(async (channel) => ({
    ok: true,
    data:
      channel === 'workspace:get-view-model'
        ? data
        : channel === 'workspace:get-profiles'
          ? { items: [{ id: 'p', title: '档案', content: 'hidden' }] }
          : { revision: 1 },
  }));
  const changed = vi.fn();
  const ports: AccessPorts = {
    command,
    changed,
    workspace: () => 'local',
    checkAvailable: async () => {},
    createBrowser: vi.fn(),
  };
  return { command, changed, ports, access: new ExternalAccess(ports) };
}

describe('Avery 外部访问边界', () => {
  it('单项档案合并保留其他条目和附加数据，冲突和空更新不允许覆盖', () => {
    const item = {
      id: 'a',
      title: '甲',
      category: 'application' as const,
      content: '[个人信息]\n姓名：张三',
      extra: '保留',
    };
    const other = { ...item, id: 'b', title: '乙' };
    const original = [item, other];
    const version = ProfileVersion(item);
    const next = MergeProfile(original, { id: 'a', version, title: '改名' });
    expect(next.items).toEqual([{ ...item, title: '改名', updatedAt: expect.any(Number) }, other]);
    expect(ProfileVersion(next.item)).not.toBe(version);
    expect(() => MergeProfile(next.items, { id: 'a', version, title: '旧版' })).toThrow();
    expect(() => MergeProfile(original, { id: 'a', version })).toThrow();
    expect(() => MergeProfile(original, { id: 'a', category: 'other', title: '重复', content: 'x' })).toThrow();
    expect(
      MergeProfile(original, { id: 'c', title: '新增', category: 'work', content: '[工作经历]' }).items,
    ).toHaveLength(3);
  });
  it('档案按分类返回模板，只有指定 ID 时返回单条正文', async () => {
    const { access, command } = fixture();
    const row = { id: 'p', title: '测试', category: 'application', content: 'hidden', privatePath: '不应披露' };
    command.mockResolvedValue({ ok: true, data: { items: [row] } });
    const list = await access.Call('profiles', { category: 'application', keyword: '测试' });
    expect(list).toMatchObject({ total: 1, template: expect.stringContaining('[个人信息]') });
    expect(JSON.stringify(list)).not.toContain('hidden');
    const detail = await access.Call('profiles', { id: 'p' });
    expect(detail).toMatchObject({ content: 'hidden', version: expect.any(String) });
    expect(detail).not.toHaveProperty('privatePath');
    await expect(
      access.Call('update_profile', { id: 'p', version: 'a'.repeat(64), requestId: 'test-edit', force: true }),
    ).rejects.toThrow();
  });
  it('仅接收评分和建议，禁止通过 MCP 改写采集原文或绕开有效性判断', async () => {
    const { access, command } = fixture();
    const taskId = 'collection-050c71aa-6c5f-409c-b3f5-410000000000';
    const item = { jobId: 'test-1', valid: true, matchScore: 86, recommendation: '项目经历符合测试要求，建议补充真实的自动化回归测试数据后优先投递。' };
    const args = { requestId: 'test-eval', taskId, items: [item] };
    for (const illegal of [{ ...item, jd: '篡改' }, { ...item, matchScore: -1 }, { ...item, valid: false }]) {
      await expect(access.Call('evaluate_jobs', { ...args, items: [illegal] })).rejects.toThrow();
    }
    expect(command).not.toHaveBeenCalled();
    command.mockResolvedValueOnce({ ok: true, data: { saved: 1, remaining: 0 } });
    expect(await access.Call('evaluate_jobs', args)).toMatchObject({ saved: 1, remaining: 0 });
    expect(command).toHaveBeenCalledWith('workspace:jobs-evaluate', expect.any(String), { taskId, items: [item] });
  });
  it('异步采集共用渠道约束，重放启动后回读最新任务，剔除内部幂等键', async () => {
    const { access, command } = fixture();
    const requestId = 'collection-test';
    const taskId = 'collection-050c71aa-6c5f-409c-b3f5-410000000000';
    for (const input of [
      { channel: 'boss_zhipin', keyword: '产品' },
      { channel: 'company_website', company: '企业' },
      { channel: 'campus_aggregator', sourceIds: ['a'] },
      { channel: 'company_website', targetCount: 0 },
    ]) {
      await expect(access.Call('collect_jobs', { requestId, ...input })).rejects.toThrow();
    }
    expect(command).not.toHaveBeenCalled();
    const task = {
      taskId,
      status: 'running',
      idempotencyKey: 'secret',
      sources: [],
      warnings: [],
      request: { channel: 'company_website', targetCount: 2 },
    };
    command
      .mockResolvedValueOnce({ ok: true, data: task })
      .mockResolvedValueOnce({ ok: true, data: { ...task, status: 'completed', inserted: 2 } });
    const receipt = await access.Call('collect_jobs', {
      requestId,
      channel: 'company_website',
      sourceIds: ['source'],
      targetCount: 2,
    });
    expect(receipt).toMatchObject({ taskId, status: 'completed', inserted: 2 });
    expect(receipt).not.toHaveProperty('idempotencyKey');
    expect(command.mock.calls[0]).toEqual([
      'workspace:job-collection-start',
      expect.any(String),
      expect.objectContaining({ sourceIds: ['source'], targetCount: 2 }),
    ]);
    expect(command.mock.calls[1]).toEqual(['workspace:job-collection-task', undefined, taskId]);
    command.mockResolvedValueOnce({ ok: true, data: { ...task, status: 'cancelled' } });
    await expect(access.Call('cancel_collection', { requestId: 'test-stop', taskId })).resolves.toMatchObject({
      status: 'cancelled',
    });
    expect(command).toHaveBeenLastCalledWith('workspace:job-collection-cancel', expect.any(String), taskId);
    command.mockResolvedValueOnce({ ok: true, data: null });
    await expect(access.Call('collection_status', {})).resolves.toEqual({ found: false });
    expect(command).toHaveBeenLastCalledWith('workspace:job-collection-task', undefined, undefined);
  });
  it('新工作区无需简历即可跟踪，更新只改指定属性且校验真实日期和版本', async () => {
    const { access, command } = fixture();
    await access.Call('track', { requestId: 'no-resume', jobId: 'j', status: 'applied' });
    expect(command).toHaveBeenLastCalledWith(
      'workspace:applications-upsert',
      expect.any(String),
      expect.objectContaining({ resumeId: '', status: 'applied' }),
      0,
    );
    const args = { requestId: 'update-test', id: 'a', revision: 2 };
    await expect(access.Call('update_application', { ...args, appliedAt: '2026-02-31' })).rejects.toThrow();
    await expect(access.Call('update_application', { ...args, jobId: 'j2' })).rejects.toThrow();
    const Upsert = vi.fn().mockReturnValue({ id: 'a', revision: 3 });
    const service = new ApplicationService({
      repository: {
        Upsert,
        Delete: vi.fn(),
        MoveStatus: vi.fn(),
        ListAll: () => [
          {
            id: 'a',
            jobId: 'j',
            resumeId: '',
            revision: 2,
            note: '原备注',
            status: 'applied',
            nextStepAt: '2026-12-23',
          },
        ],
      },
    });
    const change = { id: 'a', patch: { status: 'written_test', nextStepAt: null } };
    expect(() => service.Upsert(change, 1)).toThrow();
    service.Upsert(change, 2);
    expect(Upsert).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ status: 'written_test', nextStepAt: undefined, note: '原备注' }),
      2,
    );
    expect(Object.keys(AgentTools).some((name) => /resume|cron/.test(name))).toBe(false);
  });
  it('真实 Lever 必填标记可匹配合成档案，不将其他联系人的手机误当本人', () => {
    const fields = FormFields(
      Object.fromEntries(
        ['Full name✱', 'Email✱', 'Phone ✱', 'Reference phone ✱'].map((name, i) => [
          'e' + i,
          { role: 'textbox', name, valueLength: 0 },
        ]),
      ),
      1,
    );
    const review = new BrowserFormReviewService().Plan(
      fields,
      {
        profiles: [
          {
            id: 'p',
            category: 'application',
            title: '测试',
            content: '[个人信息]\n姓名：Avery Example\n邮箱：avery.qa@example.com\n手机号码：+12025550146',
          },
        ],
      },
      Date.now(),
      'https://jobs.lever.co',
    ) as { fields: Array<{ suggestedFactId?: string }> };
    expect(review.fields.map((f) => Boolean(f.suggestedFactId))).toEqual([true, true, true, false]);
  });
  it('索引不含正文，不能透传路由、脚本、文件或未授权来源', async () => {
    const { access, ports } = fixture();
    expect(JSON.stringify(await access.Call('workspace', {}))).not.toContain('hidden');
    for (const [name, input] of [
      ['workspace:save-settings', {}],
      ['toString', {}],
      ['form_open', { url: 'file:///a', resumeId: 'r' }],
      ['form_open', { url: 'https://example.org', script: 'no', resumeId: 'r' }],
      ['form_open', { url: 'https://example.org', profileIds: ['unknown'] }],
      ['form_open', { url: 'https://example.org' }],
      ['track', { requestId: 'track-job', jobId: 'j', resumeId: 'unknown' }],
    ] as const)
      await expect(access.Call(name, input)).rejects.toThrow();
    expect(ports.createBrowser).not.toHaveBeenCalled();
  });
  it('创建重试使用稳定请求键和 ID，写入通过真实路由契约，失败不广播变更', async () => {
    const { access, command, changed } = fixture();
    const input = { requestId: 'one-request', company: 'A', title: 'B' };
    await access.Call('add_job', input);
    await access.Call('add_job', input);
    expect(command.mock.calls[0]).toEqual(command.mock.calls[1]);
    expect(command.mock.calls[0]).toEqual([
      'workspace:jobs-upsert',
      expect.any(String),
      expect.objectContaining({ company: 'A', favorite: false }),
      0,
    ]);
    await access.Call('track', { requestId: 'new-track', jobId: 'j', resumeId: 'r' });
    expect(command).toHaveBeenLastCalledWith(
      'workspace:applications-upsert',
      expect.any(String),
      expect.objectContaining({ status: 'saved' }),
      0,
    );
    command.mockResolvedValueOnce({ ok: false, error: { code: 'REVISION_CONFLICT', message: 'conflict' } });
    await expect(
      access.Call('move', { requestId: 'move-test', id: 'a', revision: 3, status: 'applied' }),
    ).rejects.toMatchObject({ code: 'REVISION_CONFLICT' });
    expect(command).toHaveBeenLastCalledWith(
      'workspace:applications-move-status',
      expect.any(String),
      'a',
      'applied',
      3,
    );
    expect(changed).toHaveBeenCalledTimes(3);
  });

  it('执行仅接受本次审核建议，已填写、未授权和消费后的句柄都不能重放', async () => {
    const Execute = vi
      .fn()
      .mockResolvedValueOnce({
        status: 'succeeded',
        data: {
          continuationId: 'review',
          structurePreparation: [],
          fields: [
            { fieldId: 'f1', editable: true, suggestedFactId: 's1' },
            { fieldId: 'f2', editable: true, suggestedFactId: 's1', filled: true },
            { fieldId: 'f3', editable: true },
          ],
          facts: [{ factId: 's1', value: '允许值', source: '授权资料' }],
          sources: [{ content: 'hidden' }],
        },
      })
      .mockResolvedValueOnce({ status: 'status_unknown', data: { fieldProgress: [{ state: 'needs_verification' }] } });
    const runtime = {
      Execute,
      Prepare: vi.fn(async () => ({ url: 'https://example.org/path' })),
    } as unknown as BrowserAutomationPort;
    const session = new ExternalFormSession(runtime, 'https://example.org', {});
    const plan = await session.Plan();
    expect(JSON.stringify(plan)).not.toContain('hidden');
    const execute = (...fieldIds: string[]) =>
      session.Execute({ sessionId: session.id, continuationId: plan.continuationId, fieldIds });
    await expect(execute('f1', 'f1')).rejects.toThrow();
    await expect(execute('f2')).rejects.toThrow();
    await expect(execute('f3')).rejects.toThrow();
    await expect(execute('f1')).resolves.toMatchObject({
      status: 'status_unknown',
      requiresNewPlan: true,
      fieldProgress: [{ state: 'needs_verification' }],
    });
    await expect(execute('f1')).rejects.toThrow();
    expect(Execute).toHaveBeenCalledTimes(2);
  });
  it('过期到岗时间和缺失来源的建议既不能返回也不能直接按字段 ID 执行', async () => {
    const facts = [
      { factId: 'old', field: 'availability', value: '2001-01-01', source: '档案' },
      { factId: 'month', field: 'availability', value: '2001-02', source: '档案' },
      { factId: 'birth', field: 'birthDate', value: '2001-01-01', source: '档案' },
    ];
    const Execute = vi.fn().mockResolvedValueOnce({
      status: 'succeeded',
      data: {
        continuationId: 'review',
        structurePreparation: [],
        facts,
        fields: ['old', 'month', 'missing', 'birth'].map((suggestedFactId, i) => ({
          fieldId: 'f' + (i + 1),
          editable: true,
          suggestedFactId,
        })),
      },
    });
    const runtime = {
      Execute,
      Prepare: async () => ({ url: 'https://example.org/path' }),
    } as unknown as BrowserAutomationPort;
    const session = new ExternalFormSession(runtime, 'https://example.org', {});
    const plan = await session.Plan();
    expect(plan.fields.map((f) => f.suggestion?.value)).toEqual([undefined, undefined, undefined, '2001-01-01']);
    for (const id of ['f1', 'f2', 'f3'])
      await expect(
        session.Execute({ sessionId: session.id, continuationId: plan.continuationId, fieldIds: [id] }),
      ).rejects.toThrow();
    expect(Execute).toHaveBeenCalledTimes(1);
  });
  it('页面跨站后拒绝继续操作', async () => {
    const Execute = vi.fn();
    const runtime = {
      Execute,
      Prepare: async () => ({ url: 'https://other.example.org/path' }),
    } as unknown as BrowserAutomationPort;
    const session = new ExternalFormSession(runtime, 'https://example.org', {});
    await expect(session.Plan()).rejects.toThrow('其他站点');
    expect(Execute).not.toHaveBeenCalled();
  });
  it('回读允许必填标记变化，仍核对唯一控件、标签正文和真实值', () => {
    const service = new BrowserFormReviewService();
    const url = 'https://example.org/';
    const [field] = FormFields(
      {
        e1: { role: 'textbox', name: '英语成绩 *', id: 'score', currentValue: '512', valueLength: 3 },
      },
      1,
    );
    field.nodeIdentity = 'doc:2';
    const op = {
      kind: 'fill',
      targetNodeIdentity: 'doc:1',
      reviewControlId: 'score',
      targetLabel: '英语成绩 选填',
      targetSection: field.context.section,
      targetConcept: field.semantic.concept,
      expectedValue: '512',
      key: 'englishScore',
    } as FormFillOperation;
    service.RecordExecution({ continuationId: 'demo', operations: [op] } as FormFillPlan, url, [op]);
    expect(service.Validate([field], url).businessValid).toBe(true);
    expect(service.Validate([{ ...field, currentValue: '513' }], url).businessValid).toBe(false);
    expect(service.Validate([{ ...field, label: '其他英语成绩 *' }], url).businessValid).toBeNull();
    expect(service.Validate([field, field], url).businessValid).toBeNull();
  });

  it('重绘后的原生下拉必须是同文档、唯一、同选项和同业务值', () => {
    const [field] = FormFields(
      {
        e1: {
          role: 'combobox',
          tag: 'select',
          name: '意向城市',
          id: 'city',
          currentValue: '杭州',
          options: [{ value: 'hz', label: '杭州', selected: true }],
        },
      },
      1,
    );
    field.nodeIdentity = 'doc:2';
    const op = {
      kind: 'select',
      targetNodeIdentity: 'doc:1',
      targetSelectId: 'city',
      targetLabel: field.label,
      targetSection: field.context.section,
      targetConcept: field.semantic.concept,
      expectedValue: '杭州',
      value: 'hz',
      key: 'targetCity',
    } as FormFillOperation;
    expect(VerifyRedrawnSelect([field], op)).toBe(field);
    expect(VerifyRedrawnSelect([field, field], op)).toBeUndefined();
    expect(VerifyRedrawnSelect([{ ...field, nodeIdentity: 'other:2' }], op)).toBeUndefined();
    expect(VerifyRedrawnSelect([{ ...field, currentValue: '广州' }], op)).toBeUndefined();
  });

  it('续填时不挪用首段资料，不把档案标题当作学校', () => {
    const fields = FormFields(
      {
        e1: { role: 'textbox', name: 'GPA', section: 'education', valueLength: 3, currentValue: '3.7' },
        e2: { role: 'textbox', name: 'GPA', section: 'education', valueLength: 0 },
        e3: { role: 'textbox', name: '学校名称', section: 'education', valueLength: 0 },
      },
      1,
    );
    const review = new BrowserFormReviewService().Plan(
      fields,
      {
        profiles: [
          { id: 'p1', title: '教育1', category: 'education', content: '## 教育经历\nGPA：3.7' },
          { id: 'p2', title: '教育2', category: 'education', content: '' },
        ],
      },
      Date.now(),
      'https://example.org',
    ) as { fields: Array<{ suggestedFactId?: string }> };
    expect(review.fields[0].suggestedFactId).toBeDefined();
    expect(review.fields[1].suggestedFactId).toBeUndefined();
    expect(review.fields[2].suggestedFactId).toBeUndefined();
  });
});
