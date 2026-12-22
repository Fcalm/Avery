import { randomUUID } from 'node:crypto';
import type { BrowserAutomationPort, BrowserToolName } from '@avery/agent-sdk';
import type { ToolArgs } from './tools';
import { ParseFormDateValue } from '../browser/domain/form-values';

interface Review {
  continuationId: string;
  extraction: unknown;
  structurePreparation: unknown[];
  fields: Array<{
    fieldId: string;
    label: string;
    control: string;
    section?: string;
    recordIndex?: number;
    filled: boolean;
    editable: boolean;
    required?: boolean;
    suggestedFactId?: string;
  }>;
  facts: Array<{ factId: string; field: string; value: string; source: string }>;
}

/** 月份精度的到岗日期在当月仍可用。跨日执行也要重新判断，避免把过期日期写回网页。 */
function suggestionFor(review: Review, field: Review['fields'][number]) {
  if (!field.editable || field.filled || !field.suggestedFactId) return;
  const fact = review.facts.find((item) => item.factId === field.suggestedFactId);
  if (fact?.field === 'availability') {
    const date = ParseFormDateValue(fact.value);
    if (date) {
      const expires =
        date.day === undefined ? new Date(date.year, date.month, 1) : new Date(date.year, date.month - 1, date.day + 1);
      if (expires.getTime() <= Date.now()) return;
    }
  }
  return fact;
}

/** 绑定一次授权的来源和站点。只对当前计划的建议开放选择，页面变化与来源核验仍由 BrowserFillForm 负责。 */
export class ExternalFormSession {
  readonly id = randomUUID();
  private review?: Review;
  constructor(
    private readonly browser: BrowserAutomationPort,
    private readonly origin: string,
    private readonly sources: Record<string, unknown>,
  ) {}

  private async Run(toolName: BrowserToolName, args: Record<string, unknown>) {
    const proposal = await this.browser.Prepare({ toolName, arguments: args });
    if (proposal.forceConfirmation) throw new Error('此操作需在 Avery 内确认。');
    if (toolName !== 'BrowserNavigate' && (!proposal.url || new URL(proposal.url).origin !== this.origin)) {
      throw new Error('页面跳转到其他站点，请重新确认目标。');
    }
    const result = await this.browser.Execute({ proposal, deadline: Date.now() + 120000 });
    if (result.status !== 'succeeded') {
      // 操作可能已生效，保留逐项证据让调用方复核，绝不自动重发。
      if (toolName === 'BrowserFillForm' && args.mode === 'execute') {
        const data = result.data as { code?: string; fieldProgress?: unknown };
        return {
          status: 'status_unknown',
          code: data?.code,
          fieldProgress: data?.fieldProgress,
          requiresNewPlan: true,
          instruction: '先用 form_plan 和 form_validate 核对已写入项，禁止重放旧计划。',
        };
      }
      throw new Error('浏览器操作结果未知，请先核对页面。');
    }
    return result.data;
  }

  async Open(url: string) {
    if (new URL(url).origin !== this.origin) throw new Error('站点不匹配。');
    await this.Run('BrowserNavigate', { url });
  }

  async Plan() {
    this.review = undefined;
    const review = (await this.Run('BrowserFillForm', { mode: 'plan', __formSources: this.sources })) as Review;
    this.review = review;
    return {
      sessionId: this.id,
      phase: 'plan',
      executed: false,
      continuationId: review.continuationId,
      extraction: review.extraction,
      sourceFactCount: review.facts.length,
      ...(review.facts.length
        ? {}
        : { sourceHint: '资料未解析出可用字段。用 profiles 按分类查看模板，确认正文包含正确分区标题，再重新打开。' }),
      structurePreparation: review.structurePreparation,
      fields: review.fields.map((field) => {
        const { fieldId, label, section, recordIndex, filled, required, control, editable } = field;
        const fact = suggestionFor(review, field);
        return {
          fieldId,
          control,
          editable,
          label,
          section,
          recordIndex,
          filled,
          required,
          ...(fact ? { suggestion: { value: fact.value, source: fact.source } } : {}),
        };
      }),
    };
  }

  async Execute({ continuationId, fieldIds }: ToolArgs<'form_execute'>) {
    const review = this.review;
    if (!review || review.continuationId !== continuationId) throw new Error('请先调用 form_plan 获取最新计划。');
    if (new Set(fieldIds).size !== fieldIds.length || (!fieldIds.length && !review.structurePreparation.length))
      throw new Error('选择为空或有重复。');
    const selections = fieldIds.map((fieldId) => {
      const field = review.fields.find((f) => f.fieldId === fieldId);
      const fact = field && suggestionFor(review, field);
      if (!fact) throw new Error('仅能填写有有效来源建议的可编辑空白字段。');
      return { fieldId, factId: fact.factId };
    });
    this.review = undefined;
    return this.Run('BrowserFillForm', { mode: 'execute', continuationId, selections });
  }

  async Validate() {
    const { currentUrl: _url, ...checks } = (await this.Run('BrowserValidateForm', {})) as Record<string, unknown>;
    return checks;
  }
  async Close() {
    this.review = undefined;
    await this.browser.Close();
  }
}
