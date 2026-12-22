import { CanonicalFormField, FormFields, FormTextSimilarity } from '../application/browser-form-service';
import { AgentBrowserError, type FormField, type FormFillOperation, type FormOptionObservation, type FormSelectionProof, type FormHighlightReview, type FormHighlightResult } from '../domain/form-model';
import { ParseFormSelectionProof } from '../domain/form-selection-proof';
import { EncodedFormFieldPrefix } from '../domain/form-markers';
import { FormValuesMatch, NormalizeFormLabel } from '../domain/form-values';
import { FindOperationField } from '../domain/form-verification';
import type { BrowserFormCommandEnvelope, BrowserFormDriverPort } from '../application/browser-form-driver-port';
import { BrowserDateAdapterSelectionScript } from './browser-date-adapters';
import { BeisenRegionOptionsExpression } from './browser-region-form';
import { FeishuSelectOptionsExpression } from './browser-feishu-form';
import { GenericDateRangeEditorExpression } from './browser-generic-form';
import { MokaDateOptionRevealExpression, MokaDatePreparationExpression, MokaFormTargetRevealExpression, MokaSearchOptionsWaitExpression } from './browser-moka-form';
import { FormSemanticEnrichmentExpression, FormSemanticCleanupExpression, FormOperationTransactionExpression, FormRetainedValuesExpression, FormMissingFieldsExpression } from './browser-form-observation';
import { DateEditorEnrichmentExpression, DateEditorCleanupExpression, ParseDateTarget, DynamicDateRef } from './browser-date-controls';
import { DynamicOptionEnrichmentFor, DynamicOptionCleanupExpression, DynamicOptionObservationExpression, DismissTransientOverlayExpression, DynamicOptionMatch, DynamicSearchMatch, DynamicConfirmationMatch } from './browser-select-options';
import { DynamicSelectionVerificationExpression, DynamicOverlayDismissExpression } from './browser-form-verification';
import { CanUsePhoenixScalarSelect,PhoenixConstantOptionsWaitExpression } from './browser-phoenix-select';
import { FormStructureObservationExpression,FormStructureCleanupExpression } from './browser-form-structure';
import type { FormStructureRequest } from '../domain/form-model';

// 保留既有调用入口；新实现按职责直接依赖对应模块。
export { FormSemanticEnrichmentExpression, FormSemanticCleanupExpression, FormRetainedValuesExpression, FormMissingFieldsExpression } from './browser-form-observation';
export { DateEditorEnrichmentExpression, DateEditorCleanupExpression, ParseDateTarget, DynamicDateRef } from './browser-date-controls';
export { DynamicOptionEnrichmentFor, DynamicOptionEnrichmentExpression, DynamicOptionCleanupExpression, DynamicOptionObservationExpression, DismissTransientOverlayExpression, DynamicOptionMatch, DynamicSearchMatch, DynamicConfirmationMatch } from './browser-select-options';
export { DynamicSelectionVerificationExpression, DynamicOverlayDismissExpression } from './browser-form-verification';
export type { BrowserFormCommandEnvelope, BrowserFormDriverPort } from '../application/browser-form-driver-port';

const DynamicPollIntervalMs = 60;
const DynamicTransitionDelayMs = 60;
const DynamicConfirmationDelayMs = 180;
const OverlayTransitionDelayMs = 240;

export function MatchingDynamicFormFields(fields: FormField[], operation: FormFillOperation): FormField[] {
  const dynamic = fields.filter((field) => field.control === 'select' && !field.options?.length);
  const semantic = dynamic.filter((field) => field.semantic.concept === operation.concept);
  if (operation.targetOccurrence !== undefined) {
    return semantic.filter((field) => NormalizeFormLabel(field.label) === NormalizeFormLabel(operation.label)
      && (operation.targetRecordIndex === undefined || field.context.recordIndex === operation.targetRecordIndex));
  }
  return semantic.length ? semantic : dynamic.filter((field) => CanonicalFormField(field.label) === operation.key);
}

function DynamicFormTarget(fields: FormField[], operation: FormFillOperation): FormField | undefined {
  if (operation.targetNodeIdentity || operation.targetRecordIdentity) {
    const target = FindOperationField(fields, operation);
    return target?.control === 'select' && !target.options?.length ? target : undefined;
  }
  const matches = MatchingDynamicFormFields(fields, operation);
  if (operation.targetRecordIndex !== undefined) return matches.length === 1 ? matches[0] : undefined;
  return operation.targetOccurrence === undefined ? matches[operation.occurrence] : matches[operation.targetOccurrence];
}

/** 只处理表单 DOM 和控件状态机，不持有浏览器进程、Agent 提案或用户资料。 */
export class BrowserFormDriver {
  private readonly pendingStructureClicks=new Map<string,number>();
  constructor(private readonly port: BrowserFormDriverPort) {}

  /** 新增空白记录后立即使旧计划失效；每次点击须观察到严格增加一条，结果不明时禁止重放。 */
  async PrepareStructure(requests:FormStructureRequest[],options:{signal?:AbortSignal;deadline?:number}):Promise<{changed:boolean;addedRecords:number}> {
    let addedRecords=0;
    const evaluate=async(expression:string)=>{
      const response=await this.port.runCommand(['eval','-b',Buffer.from(expression,'utf8').toString('base64')],options);
      return response.data?.result;
    };
    for(const request of requests) {
      if(!Number.isSafeInteger(request.targetRecordCount)||request.targetRecordCount<1||request.targetRecordCount>100)throw new AgentBrowserError('BROWSER_ARGUMENT_INVALID','Invalid source record count.');
      for(let step=0;step<request.targetRecordCount;step++) {
        const observation=await evaluate(FormStructureObservationExpression(request,true));
        if(observation?.stale)throw new AgentBrowserError('BROWSER_STALE_PAGE_REF','The document changed before preparing records. Request a new plan.');
        const pendingKey=request.documentIdentity+':'+request.section;
        const pendingCount=this.pendingStructureClicks.get(pendingKey);
        if(pendingCount!==undefined) {
          if(observation?.supported&&observation.count===pendingCount+1)this.pendingStructureClicks.delete(pendingKey);
          else {
            await evaluate(FormStructureCleanupExpression);
            throw new AgentBrowserError('BROWSER_FORM_STRUCTURE_UNCONFIRMED','A prior add-record click is unresolved. Observe the page before attempting another add.',true);
          }
        }
        if(!observation?.supported||!observation.ready)break;
        let clicked=false;
        try {
          const snapshot=await this.port.runCommand(['snapshot','-i','-c','--urls'],options);
          const candidates=Object.entries(snapshot.data?.refs??{}).filter(([,ref])=>(ref as {name?:string}).name===observation.marker);
          if(candidates.length!==1)throw new AgentBrowserError('BROWSER_STALE_PAGE_REF','The add-record control changed. Request a new plan.');
          this.pendingStructureClicks.set(pendingKey,observation.count);
          try {await this.port.runCommand(['click','@'+candidates[0]![0].replace(/^@/,'')],options);clicked=true;}
          catch(error) {
            if(error instanceof AgentBrowserError&&!error.statusUnknown)this.pendingStructureClicks.delete(pendingKey);
            throw error;
          }
          const stopAt=Math.min(options.deadline??Date.now()+3000,Date.now()+3000);
          let confirmed=false;
          while(Date.now()<stopAt) {
            const after=await evaluate(FormStructureObservationExpression(request,false));
            if(after?.supported&&after.count===observation.count+1){confirmed=true;break;}
            if(!after?.supported||after.count!==observation.count)break;
            await this.port.delay(40,options.signal);
          }
          if(!confirmed)throw new AgentBrowserError('BROWSER_FORM_STRUCTURE_UNCONFIRMED','An add-record click was sent but its result is unconfirmed. Observe and replan; do not replay the click.',true);
          this.pendingStructureClicks.delete(pendingKey);addedRecords++;
        } finally {
          // 保留原生点击的未知结果语义；清理失败也不能恢复旧字段引用。
          try{await evaluate(FormStructureCleanupExpression);}catch(error){if(!clicked)throw error;}
        }
      }
    }
    return {changed:addedRecords>0,addedRecords};
  }

  async HighlightMissingFields(expectedUrl: string, options: { signal?: AbortSignal; deadline?: number }, review?: FormHighlightReview): Promise<FormHighlightResult | undefined> {
    const expression = FormMissingFieldsExpression(expectedUrl,review);
    const response = await this.port.runCommand(['eval', '-b', Buffer.from(expression, 'utf8').toString('base64')], options);
    const count = response.data?.result?.unfilledFieldCount;
    if(!Number.isSafeInteger(count) || count<0)return undefined;
    const data=response.data?.result;
    return {unfilledFieldCount:count,pendingConfirmationCount:data.pendingConfirmationCount??0,
      referenceSkippedFieldCount:data.referenceSkippedFieldCount??0,unresolvedFieldCount:data.unresolvedFieldCount??count};
  }

  /** 不生成新快照引用，避免为上传建立基线时把刚观察到的 file-input 引用作废。 */
  async CaptureResumeForm(options: { signal?: AbortSignal; deadline?: number }): Promise<{ fields: FormField[]; url: string }> {
    const expression = `(() => {
      try {
        ${FormSemanticEnrichmentExpression};
        const values = ${FormRetainedValuesExpression};
        if (values.some(value=>value.truncated)) return {error:'pre_upload_value_truncated'};
        const byId = new Map(values.map(value => [value.nodeIdentity, value]));
        const refs = {};
        for (const element of document.querySelectorAll('[data-avery-form-semantic]')) {
          const name = element.getAttribute('aria-label') || '';
          if (!name.startsWith('${EncodedFormFieldPrefix}')) continue;
          const identity = window.__averyFormIdentities?.nodes.get(element), retained = byId.get(identity);
          const custom = element.getAttribute('data-avery-form-semantic') === 'custom-select';
          const role = custom || element.tagName === 'SELECT' ? 'combobox' : element.type === 'checkbox' ? 'checkbox' : element.type === 'radio' ? 'radio' : 'textbox';
          refs['e' + (Object.keys(refs).length + 1)] = {name,role,tag:element.tagName.toLowerCase(),type:element.type,
            ...(retained && !retained.truncated ? {currentValue:retained.value,valueLength:retained.value.length,selectionProof:retained.selectionProof} : {}),
            ...(element.tagName === 'SELECT' ? {options:[...element.options].map(o=>({label:o.text,value:o.value,selected:o.selected}))} : {})};
          if (Object.keys(refs).length > 300) return {error:'pre_upload_form_too_large'};
        }
        return {refs,url:location.href};
      } finally { ${FormSemanticCleanupExpression}; }
    })()`;
    const response = await this.port.runCommand(['eval','-b',Buffer.from(expression,'utf8').toString('base64')],options);
    const data = response.data?.result as {refs?:Record<string,unknown>;url?:string} | undefined;
    if (!data?.refs || typeof data.url !== 'string') throw new AgentBrowserError('BROWSER_RESUME_BASELINE_UNAVAILABLE','Cannot read the form before uploading; no file was uploaded.');
    return {fields:FormFields(data.refs,this.port.pageRevision()),url:data.url};
  }

  async StartResumeImport(id: string, options: { signal?: AbortSignal; deadline?: number }): Promise<void> {
    await this.port.runCommand(['eval','-b',Buffer.from(`(() => {
      window.__averyResumeImport = {id:${JSON.stringify(id)},startedAt:Date.now(),lastChangedAt:Date.now(),signature:null,sawBusy:false};
      return {started:true};
    })()`,'utf8').toString('base64')],options);
  }

  /** 页面内有界等待，只回传最终状态；安静窗口只能证明观察稳定，不能保证服务器永远不会再次解析。 */
  async WaitForResumeImport(id: string, options: { signal?: AbortSignal; deadline?: number }): Promise<{parseStatus:'stable'|'pending'|'failed';completionObserved:boolean;readyForFill:boolean;reason:string}> {
    const timeoutMs = Math.max(0,Math.min(30_000,(options.deadline ?? Date.now()+31_000)-Date.now()-1_000));
    const expression = `(async () => {
      const state = window.__averyResumeImport;
      if (!state || state.id !== ${JSON.stringify(id)}) return {parseStatus:'pending',completionObserved:false,readyForFill:false,reason:'upload_watch_unavailable'};
      const stopAt = Date.now()+${timeoutMs};
      const visible = e => {const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
      while(Date.now()<stopAt){
        const text = document.body.innerText.slice(0,80_000);
        const busy = /正在(?:上传|解析|识别)|(?:简历)?解析中|上传中|parsing\\s+(?:your\\s+)?resume|extracting\\s+resume/i.test(text)
          || [...document.querySelectorAll('[aria-busy="true"],[role="progressbar"]')].some(visible);
        if (busy) state.sawBusy=true;
        const failed = /简历解析失败|解析失败|简历上传失败|上传失败|resume\\s+(?:parsing|upload)\\s+failed/i.test(text);
        const completion = /解析完成|解析成功|已完成解析|resume\\s+parsed|parsing\\s+completed/i.test(text);
        const signature = JSON.stringify([...document.querySelectorAll('input,textarea,select,[contenteditable="true"],[class*="sd-Input-display-value-"],.atsx-date-picker-period-month-label')].slice(0,1200)
          .map(e=>[e.type,e.value??e.textContent,e.checked,e.disabled]));
        if (signature!==state.signature){state.signature=signature;state.lastChangedAt=Date.now();}
        if (failed) return {parseStatus:'failed',completionObserved:false,readyForFill:false,reason:'website_reported_failure'};
        if (!busy && Date.now()-state.startedAt>=3500 && Date.now()-state.lastChangedAt>=1500)
          return {parseStatus:'stable',completionObserved:completion||state.sawBusy,readyForFill:true,reason:completion?'completion_message':state.sawBusy?'busy_then_quiet':'quiet_window_only'};
        await new Promise(resolve=>setTimeout(resolve,200));
      }
      return {parseStatus:'pending',completionObserved:false,readyForFill:false,reason:'observation_timeout'};
    })()`;
    const response = await this.port.runCommand(['eval','-b',Buffer.from(expression,'utf8').toString('base64')],options);
    const data = response.data?.result as {parseStatus?:string;completionObserved?:boolean;readyForFill?:boolean;reason?:string} | undefined;
    if (!data || !['stable','pending','failed'].includes(data.parseStatus ?? '')) throw new AgentBrowserError('BROWSER_OUTPUT_INVALID','Resume parsing observation returned an invalid result; do not repeat the upload.');
    return {parseStatus:data.parseStatus as 'stable'|'pending'|'failed',completionObserved:data.completionObserved===true,readyForFill:data.readyForFill===true,reason:data.reason??'unknown'};
  }

  async InspectForm(
    options: { signal?: AbortSignal; deadline?: number },
    retainSemantics = false,
    target?: FormFillOperation,
  ): Promise<BrowserFormCommandEnvelope> {
    const cleanup = ['eval', '-b', Buffer.from(FormSemanticCleanupExpression, 'utf8').toString('base64')];
    const prepare = `(() => { ${FormSemanticCleanupExpression}; return ${FormSemanticEnrichmentExpression}; })()`;
    await this.port.runCommand(['eval', '-b', Buffer.from(prepare, 'utf8').toString('base64')], options);
    if (target?.adapter === 'moka') await this.port.runCommand(['eval', '-b', Buffer.from(MokaFormTargetRevealExpression(target), 'utf8').toString('base64')], options);
    try {
      const snapshot = await this.port.runCommand(['snapshot', '-i', '-c', '--urls', '--form'], options);
      const readback = await this.port.runCommand(['eval', '-b', Buffer.from(FormRetainedValuesExpression, 'utf8').toString('base64')], options);
      const values = Array.isArray(readback.data?.result) ? readback.data.result as Array<{nodeIdentity:string;value:string;truncated?:boolean;selectionProof?:unknown}> : [];
      const byIdentity = new Map(values.map(v => [v.nodeIdentity,v]));
      const refs = snapshot.data?.refs as Record<string, Record<string, unknown>> | undefined;
      if (refs) for (const field of FormFields(refs, this.port.pageRevision())) {
        const value = field.nodeIdentity ? byIdentity.get(field.nodeIdentity) : undefined;
        const metadata = refs[field.ref.slice(1)] ?? refs[field.ref];
        if (value && metadata && !value.truncated) {
          metadata.currentValue = value.value;
          metadata.selectionProof = ParseFormSelectionProof(value.selectionProof);
        }
      }
      return snapshot;
    } finally {
      if (!retainSemantics) {
        try { await this.port.runCommand(cleanup, options); } catch { /* 快照结果优先，临时属性会在下次 Inspect 前再次清理。 */ }
      }
    }
  }

  private async SnapshotDynamicOptions(options: { signal?: AbortSignal; deadline?: number }, operation?: FormFillOperation): Promise<BrowserFormCommandEnvelope> {
    const beisenRegion = operation?.adapter === 'beisen' && ['nativePlace','residence','hukou','targetProvince','targetCity'].includes(operation.key);
    const expression = beisenRegion
      ? BeisenRegionOptionsExpression(Math.max(0, Math.min(8_000, (options.deadline ?? Date.now()+9_000)-Date.now()-500)))
      : operation?.adapter === 'feishu' ? FeishuSelectOptionsExpression(operation)
      : DynamicOptionEnrichmentFor(operation?.adapter === 'moka', operation?.adapter ? undefined : operation?.targetNodeIdentity);
    // 清理与重新标记必须顺序执行，但可放在同一次页面事务，避免每层级联多一次往返。
    const prepare = `(async () => { ${DynamicOptionCleanupExpression}; return await ${expression}; })()`;
    const enrichment = await this.port.runCommand(['eval', '-b', Buffer.from(prepare, 'utf8').toString('base64')], options);
    if ((operation?.adapter === 'feishu' || beisenRegion) && enrichment.data?.result?.ready !== true) {
      const reason = String(enrichment.data?.result?.reason ?? 'unknown');
      throw new AgentBrowserError('BROWSER_FORM_MENU_NOT_READY', `The select menu is not ready (${reason}). Observe the field before selecting; do not fill the selector display input.`);
    }
    // 个人浏览器的 ref 包含严格语义指纹；标记必须保留到本次点击完成，下次快照会先清理。
    const snapshot = await this.port.runCommand(['snapshot', '-i', '-c', '--urls', '--form'], options);
    if (Array.isArray(enrichment.data?.result?.observedOptions)) snapshot.data = {...snapshot.data,optionObservation:enrichment.data.result};
    return snapshot;
  }

  async DismissTransientOverlay(
    options: { signal?: AbortSignal; deadline?: number },
    operation?: FormFillOperation,
  ): Promise<void> {
    let toggled = false;
    if (operation) {
      try {
        const expression = FormOperationTransactionExpression(operation,DynamicOverlayDismissExpression(operation));
        const response = await this.port.runCommand(['eval', '-b', Buffer.from(expression, 'utf8').toString('base64')], options);
        const value = response.data?.result ?? response.data;
        toggled = value?.toggled === true;
      } catch { /* 关闭失败时继续使用通用取消事件，不覆盖字段本身的执行结果。 */ }
    }
    if (!toggled) {
      try { await this.port.runCommand(['press', 'Escape'], options); } catch { /* 部分组件不消费 Escape，继续发送固定的页面外点击事件。 */ }
      try {
        await this.port.runCommand(['eval', '-b', Buffer.from(DismissTransientOverlayExpression, 'utf8').toString('base64')], options);
      } catch { /* 页面导航或卸载时无需继续清理旧弹层。 */ }
    }
    if (!options.signal?.aborted) {
      // Phoenix 等组件使用退出动画；过早处理下一字段会让正在消失的弹层继续遮挡页面。
      try { await this.port.delay(toggled ? OverlayTransitionDelayMs : 30, options.signal); } catch { /* 清理等待不覆盖原工具结果。 */ }
    }
  }

  /** 优先使用原生可操作性检查；仅在固定页头/页尾遮挡时做两次有界滚动重试。 */
  private async ClickDynamicRef(ref: string, options: { signal?: AbortSignal; deadline?: number }): Promise<void> {
    // click 已含滚动、节点身份与命中检查；避免先 scrollintoview 再重复相同定位。
    try {
      await this.port.runCommand(['click', ref], options);
      return;
    } catch (error) {
      if (!(error instanceof AgentBrowserError) || !/covered by/i.test(error.message)) throw error;
    }
    await this.DismissTransientOverlay(options);
    await this.port.runCommand(['scroll', 'down', '240'], options);
    try {
      await this.port.runCommand(['click', ref], options);
      return;
    } catch (error) {
      if (!(error instanceof AgentBrowserError) || !/covered by/i.test(error.message)) throw error;
    }
    await this.port.runCommand(['scroll', 'up', '480'], options);
    await this.port.runCommand(['click', ref], options);
  }

  /** 重新定位原字段并只返回布尔后置条件，所选资料值不会进入工具结果或 Trace。 */
  private async VerifyDynamicSelection(
    operation: FormFillOperation,
    selectedLabels: string[],
    options: { signal?: AbortSignal; deadline?: number },
  ): Promise<boolean> {
      // 搜索输入可能就是组合框本身。先撤销最内层的候选标记，防止把临时 aria-label 当作原始值恢复。
      const verify = FormOperationTransactionExpression(operation,DynamicSelectionVerificationExpression(operation, selectedLabels));
      const expression = operation.adapter ? verify : `(() => { ${DynamicOptionCleanupExpression}; return ${verify}; })()`;
      const response = await this.port.runCommand(['eval', '-b', Buffer.from(expression, 'utf8').toString('base64')], options);
      const value = response.data?.result ?? response.data;
      if (value?.filled === true) operation.selectionProof = ParseFormSelectionProof(value.selectionProof);
      return value?.filled === true;
  }

  private async WaitForDynamicConfirmation(
    options: { signal?: AbortSignal; deadline?: number },
    operation?: FormFillOperation,
  ): Promise<{ ref: string; label: string } | undefined> {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const snapshot = await this.SnapshotDynamicOptions(options,operation);
      const confirmation = DynamicConfirmationMatch(snapshot.data ?? {});
      if (confirmation) return confirmation;
      if (attempt < 9) await this.port.delay(DynamicPollIntervalMs, options.signal);
    }
    return undefined;
  }

  private async WaitForDateRef(
    matcher: (data: Record<string, any>) => { ref: string; label: string; role: string } | undefined,
    options: { signal?: AbortSignal; deadline?: number },
  ): Promise<{ ref: string; label: string; role: string } | undefined> {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const snapshot = await this.SnapshotDateControls(options);
      const match = matcher(snapshot.data ?? {});
      if (match) return match;
      if (attempt < 9) await this.port.delay(DynamicPollIntervalMs, options.signal);
    }
    return undefined;
  }

  private async SnapshotDateControls(options: { signal?: AbortSignal; deadline?: number }): Promise<BrowserFormCommandEnvelope> {
    const prepare = `(() => { ${DateEditorCleanupExpression}; return ${DateEditorEnrichmentExpression}; })()`;
    await this.port.runCommand(['eval', '-b', Buffer.from(prepare, 'utf8').toString('base64')], options);
    return this.port.runCommand(['snapshot', '-i', '-c', '--urls', '--form'], options);
  }

  /** 滚动年月列表以显露目标项，再由快照与点击执行原有命中检查；不发布被裁剪或遮挡的引用。 */
  private async RevealDatePickerChoices(value: string, options: { signal?: AbortSignal; deadline?: number }, axis?: 'year' | 'month'): Promise<void> {
    const desired = ParseDateTarget(value);
    if (!desired) return;
    const expression = `(() => {
      ${BrowserDateAdapterSelectionScript}
      const desired = ${JSON.stringify(desired)};
      const axis = ${JSON.stringify(axis)};
      for (const panel of document.querySelectorAll(dateAdapters.feishu.monthPanel)) {
        if (!(panel instanceof HTMLElement) || panel.getBoundingClientRect().height <= 0) continue;
        if (dateAdapterFor(panel) !== 'feishu') continue;
        for (const list of panel.querySelectorAll(dateAdapters.feishu.optionList)) {
          const items = [...list.querySelectorAll(dateAdapters.feishu.option)];
          const isYear = items.some((item) => /^\\d{4}$/.test(item.textContent.trim()));
          const item = items.find((item) => Number(item.textContent.trim()) === (isYear ? desired.year : desired.month));
          if (!item) continue;
          const rect = item.getBoundingClientRect(), bounds = list.getBoundingClientRect();
          list.scrollTop += rect.top - bounds.top - (list.clientHeight - rect.height) / 2;
        }
      }
      if (axis && [...document.querySelectorAll('[class*="picker" i][class*="panel" i]')].some(panel =>
        dateAdapterFor(panel) === 'generic' && panel.getClientRects().length && panel.querySelector('table td,[role="gridcell"]'))) {
        const months = ['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
        const expected = axis === 'year' ? desired.year : desired.month;
        const options = [...document.querySelectorAll('[role="option"],[class*="select-option" i]')].filter(item => {
          if (!item.getClientRects().length || item.getAttribute('aria-disabled') === 'true' || /disabled/i.test(String(item.className))) return false;
          const value = String(item.innerText || item.textContent || '').trim().toLowerCase();
          if (axis === 'year') return value === String(expected) || value === expected + '年';
          return /^(?:0?[1-9]|1[0-2])\\s*月$/.test(value) ? parseInt(value, 10) === expected : value.slice(0, 3) === months[expected - 1];
        });
        const target = options.find(item => !options.some(other => other !== item && other.contains(item)));
        for (let container = target?.parentElement; container && !container.matches('html,body'); container = container.parentElement) {
          if (!['auto','scroll'].includes(getComputedStyle(container).overflowY) || container.scrollHeight <= container.clientHeight) continue;
          const rect = target.getBoundingClientRect(), bounds = container.getBoundingClientRect();
          if (rect.top < bounds.top || rect.bottom > bounds.bottom) container.scrollTop += rect.top - bounds.top - (bounds.height - rect.height) / 2;
          break;
        }
      }
      return { revealed: true };
    })()`;
    await this.port.runCommand(['eval', '-b', Buffer.from(expression, 'utf8').toString('base64')], options);
  }

  /** 等待日期弹层暴露可编辑输入框或年、月控件，避免在前端尚未完成渲染时读取空快照。 */
  private async WaitForDatePickerSnapshot(
    options: { signal?: AbortSignal; deadline?: number },
  ): Promise<BrowserFormCommandEnvelope> {
    let latest: BrowserFormCommandEnvelope = { success: true, data: {} };
    for (let attempt = 0; attempt < 10; attempt += 1) {
      latest = await this.SnapshotDateControls(options);
      const refs = latest.data?.refs && typeof latest.data.refs === 'object'
        ? latest.data.refs as Record<string, Record<string, unknown>>
        : {};
      const ready = Object.values(refs).some((metadata) => {
        const label = String(metadata?.name ?? '').replace(/\s+/g, '').trim();
        return label === '__avery_date_editor__'
          || label.startsWith('__avery_date_year_')
          || label.startsWith('__avery_date_month_')
          || label.startsWith('__avery_date_day_');
      });
      if (ready) return latest;
      if (attempt < 9) await this.port.delay(DynamicPollIntervalMs, options.signal);
    }
    return latest;
  }

  /** 日期组件提交可能晚于点击事件；在同一工具 deadline 内轮询原字段的最终显示值。 */
  private async WaitForDateSelectionCommit(
    operation: FormFillOperation,
    selectedLabels: string[],
    options: { signal?: AbortSignal; deadline?: number },
  ): Promise<boolean> {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      if (await this.VerifyDynamicSelection(operation, selectedLabels, options)) return true;
      if (attempt < 9) await this.port.delay(DynamicPollIntervalMs, options.signal);
    }
    return false;
  }

  private async ExecuteDatePickerChoices(
    operation: FormFillOperation,
    initialData: Record<string, any>,
    options: { signal?: AbortSignal; deadline?: number },
  ): Promise<{ filled: boolean; reason?: string }> {
    const desired = ParseDateTarget(operation.value);
    if (!desired) return { filled: false, reason: 'date_value_unsupported' };
    if (desired.day === undefined && !operation.adapter && Object.values(initialData.refs ?? {}).some(
      entry => String((entry as Record<string, unknown>)?.name ?? '').startsWith('__avery_date_day_option__:'),
    )) return { filled: false, reason: 'date_requires_day_precision' };
    const marker = (prefix: string, target?: number) => (data: Record<string, any>) => DynamicDateRef(
      data,
      (label) => label === `${prefix}${target ?? ''}`,
    );
    const desiredYearOption = marker('__avery_date_year_option__:', desired.year);
    let yearOption = desiredYearOption(initialData);
    const monthYearHeader = DynamicDateRef(initialData, (label) => label.startsWith('__avery_date_month_year_header__:'));
    const monthOnly = Boolean(monthYearHeader) || Object.values(initialData.refs ?? {}).some((entry) =>
      (entry as Record<string, unknown>)?.name === '__avery_date_month_only__');
    const yearHeader = yearOption ? undefined : monthYearHeader
      ?? DynamicDateRef(initialData, (label) => label.startsWith('__avery_date_year_header__:'))
      ?? await this.WaitForDateRef((data) => DynamicDateRef(data, (label) => label.startsWith('__avery_date_month_year_header__:')
        || label.startsWith('__avery_date_year_header__:')), options);
    const currentYear = yearHeader ? Number(yearHeader.label.split(':').pop()) : undefined;
    if (!yearOption && currentYear !== desired.year) {
      if (!yearHeader) return { filled: false, reason: 'date_year_control_not_found' };
      await this.ClickDynamicRef(yearHeader.ref, options);
      await this.port.delay(DynamicTransitionDelayMs, options.signal);
      if (!operation.adapter) await this.RevealDatePickerChoices(operation.value, options, 'year');
      yearOption = await this.WaitForDateRef(desiredYearOption, options);
      if (!yearOption) return { filled: false, reason: 'date_year_not_found' };
      await this.ClickDynamicRef(yearOption.ref, options);
      await this.port.delay(DynamicTransitionDelayMs, options.signal);
    } else if (yearOption) {
      await this.ClickDynamicRef(yearOption.ref, options);
      await this.port.delay(DynamicTransitionDelayMs, options.signal);
    }

    await this.RevealDatePickerChoices(operation.value, options);
    const monthControl = await this.WaitForDateRef(
      (data) => marker('__avery_date_month_option__:', desired.month)(data)
        ?? DynamicDateRef(data, (label) => label.startsWith('__avery_date_month_header__:')),
      options,
    );
    let monthOption = monthControl?.label === `__avery_date_month_option__:${desired.month}` ? monthControl : undefined;
    if (!monthOption) {
      const monthHeader = monthControl;
      if (!monthHeader) return { filled: false, reason: 'date_month_control_not_found' };
      await this.ClickDynamicRef(monthHeader.ref, options);
      await this.port.delay(DynamicTransitionDelayMs, options.signal);
      if (!operation.adapter) await this.RevealDatePickerChoices(operation.value, options, 'month');
      monthOption = await this.WaitForDateRef(
        marker('__avery_date_month_option__:', desired.month),
        options,
      );
    }
    if (!monthOption) return { filled: false, reason: 'date_month_not_found' };
    await this.ClickDynamicRef(monthOption.ref, options);
    await this.port.delay(DynamicTransitionDelayMs, options.signal);

    // 教育、工作和项目经历常使用纯年月面板；月份本身就是最终选择，不应继续等待不存在的日期网格。
    if (monthOnly) return { filled: true };

    // 北森的年月资料仍由完整日历承载；选择月份只切换视图，不会提交字段，因此在日面板存在时补选首日。
    const targetDay = desired.day ?? 1;
    const dayOption = await this.WaitForDateRef(
      marker('__avery_date_day_option__:', targetDay),
      options,
    );
    if (dayOption) {
      if (desired.day === undefined && !operation.adapter) return { filled: false, reason: 'date_requires_day_precision' };
      await this.ClickDynamicRef(dayOption.ref, options);
      await this.port.delay(DynamicTransitionDelayMs, options.signal);
    } else if (desired.day !== undefined) {
      return { filled: false, reason: 'date_day_not_found' };
    }
    const finalSnapshot = await this.SnapshotDateControls(options);
    const confirmation = marker('__avery_date_confirmation__')(finalSnapshot.data ?? {});
    if (confirmation) {
      await this.ClickDynamicRef(confirmation.ref, options);
      await this.port.delay(DynamicConfirmationDelayMs, options.signal);
    }
    return { filled: true };
  }

  /**
   * 自定义下拉和级联菜单在 Host 内部有限收敛；每层候选项都必须来自新快照，
   * 模型既不能提供 selector，也不会参与逐层 Click/Snapshot 编排。
   */
  async ExecuteCustomSelect(
    operation: FormFillOperation,
    options: { signal?: AbortSignal; deadline?: number },
  ): Promise<{ filled: boolean; reason?: string; selectionProof?: FormSelectionProof } & Partial<FormOptionObservation>> {
    if (CanUsePhoenixScalarSelect(operation)) {
      const timeoutMs = Math.min(1500, Math.max(1, (options.deadline ?? Date.now()+2000)-Date.now()-100));
      const response = await this.port.runCommand(['form-select', JSON.stringify({nodeIdentity:operation.targetNodeIdentity,
        recordIdentity:operation.targetRecordIdentity,label:operation.targetLabel??operation.label,key:operation.key,value:operation.value,timeoutMs})],options);
      if (response.data?.handled === true) return response.data as {filled:boolean;reason?:string} & Partial<FormOptionObservation>;
    }
    const formSnapshot = await this.InspectForm(options, true, operation);
    const fields = FormFields(formSnapshot.data?.refs && typeof formSnapshot.data.refs === 'object' ? formSnapshot.data.refs : {}, this.port.pageRevision());
    const target = DynamicFormTarget(fields, operation);
    if (target?.interaction.adapter) operation = { ...operation, adapter: target.interaction.adapter, targetNodeIdentity: target.nodeIdentity };
    const selectedLabels: string[] = [];
    const region = ['nativePlace', 'residence', 'hukou', 'targetProvince', 'targetCity'].includes(operation.key);
    let committed = false;
    let outcomeUnknown = false;
    let searchedDynamicList = false;
    let lastObservation: {observedOptions?:unknown;optionsTruncated?:boolean;settled?:boolean} | undefined;
    let optionsBeforeSearch: string[] | undefined;
    const failure = async (reason: string) => {
      const response = lastObservation ? undefined : await this.port.runCommand(['eval', '-b', Buffer.from(DynamicOptionObservationExpression, 'utf8').toString('base64')], options);
      const data = lastObservation ?? response?.data?.result as { observedOptions?: unknown; optionsTruncated?: boolean } | undefined;
      if (!Array.isArray(data?.observedOptions)) return {filled:false,reason,requestedValue:operation.value,selectedPath:[...selectedLabels],searchAttempted:searchedDynamicList};
      return { filled: false, reason, requestedValue: operation.value,
        observedOptions: Array.isArray(data?.observedOptions) ? data.observedOptions.filter((value): value is string => typeof value === 'string').slice(0, 40) : [],
        optionsTruncated: data?.optionsTruncated === true, observationScope: 'visible_options' as const,
        selectedPath: [...selectedLabels], searchAttempted: searchedDynamicList, ...(optionsBeforeSearch ? {optionsBeforeSearch} : {}) };
    };

    try {
      if (!target) return { filled: false, reason: 'dynamic_field_not_found' };
      if (target.disabled || target.readOnly) return { filled: false, reason: 'field_not_editable' };
      await this.ClickDynamicRef(target.ref, options);
      if(operation.adapter==='beisen'&&operation.key==='ethnicity'&&operation.targetNodeIdentity) {
        const timeoutMs=Math.max(0,Math.min(3000,(options.deadline??Date.now()+3500)-Date.now()-300));
        const response=await this.port.runCommand(['eval','-b',Buffer.from(PhoenixConstantOptionsWaitExpression(operation.targetNodeIdentity,operation.value,timeoutMs),'utf8').toString('base64')],options);
        if(response.data?.result?.ready!==true)throw new AgentBrowserError('BROWSER_FORM_MENU_NOT_READY',
          `The constant select menu is not ready (${String(response.data?.result?.reason??'constant_options_not_ready')}). Wait for real options before searching or selecting.`);
      }
      const visitedActions = new Set<string>();
      let selectedAny = false;
      let selectionControlUsed = false;
      let directSelectionCompleted = false;
      // 三层级联可能同时包含“展开文字”和“选择图标”，因此动作上限高于层级上限，但仍是固定小常数。
      for (let action = 0; action < 7; action += 1) {
        let option: ReturnType<typeof DynamicOptionMatch> = undefined;
        let previousOptions = '', stableOptions = 0;
        let latestOptionSnapshot: BrowserFormCommandEnvelope = { success: true, data: {} };
        for (let attempt = 0; attempt < 10 && !option; attempt += 1) {
          latestOptionSnapshot = await this.SnapshotDynamicOptions(options,operation);
          lastObservation = latestOptionSnapshot.data?.optionObservation;
          option = DynamicOptionMatch(latestOptionSnapshot.data ?? {}, operation.key, operation.value, visitedActions, operation.adapter === 'moka' && !region);
          const optionsKey = JSON.stringify(lastObservation?.observedOptions ?? null);
          stableOptions = optionsKey === previousOptions ? stableOptions + 1 : 0;
          previousOptions = optionsKey;
          // 已完整呈现且无加载/动画的 Phoenix 枚举连续三次相同，无匹配时不再重复扫描整张表。
          if (!option && operation.adapter === 'beisen' && !region && lastObservation?.settled
            && lastObservation.optionsTruncated === false && stableOptions >= 2) break;
          if (!option && !searchedDynamicList && ((operation.adapter === 'moka' && (region||['school','major'].includes(operation.key))) || (!operation.adapter && operation.key !== 'ethnicity'))) {
            const search = DynamicSearchMatch(latestOptionSnapshot.data ?? {});
            if (search) {
              if (Array.isArray(lastObservation?.observedOptions)) optionsBeforeSearch = lastObservation.observedOptions.filter((value):value is string=>typeof value==='string').slice(0,40);
              await this.port.runCommand(['fill', search.ref, operation.value], options);
              searchedDynamicList = true;
              if (operation.adapter === 'moka') {
                const timeoutMs = Math.max(0, Math.min(6000, (options.deadline ?? Date.now() + 6000) - Date.now() - 100));
                await this.port.runCommand(['eval', '-b', Buffer.from(MokaSearchOptionsWaitExpression(operation.value, timeoutMs), 'utf8').toString('base64')], options);
              }
            }
          }
          if (!option && attempt < 9) await this.port.delay(DynamicPollIntervalMs, options.signal);
        }
        if (!option) {
          if (operation.key === 'ethnicity' && !searchedDynamicList) {
            const search = DynamicSearchMatch(latestOptionSnapshot.data ?? {});
            if (search) {
              await this.port.runCommand(['fill', search.ref, operation.value], options);
              await this.port.delay(DynamicTransitionDelayMs, options.signal);
              searchedDynamicList = true;
              continue;
            }
          }
          if (region && selectedAny) break;
          return await failure(selectedAny ? 'cascade_incomplete' : 'option_not_found');
        }
        try {
          await this.port.runCommand(['click', option.ref], options);
        } catch (error) {
          // 虚拟列表可能在快照后立即重建候选节点；只在 ref 失效时重新生成一次候选快照，
          // 再按相同语义选择，避免重复执行已完成的级联步骤。
          if (!(error instanceof AgentBrowserError) || error.statusUnknown || error.code !== 'BROWSER_STALE_PAGE_REF') throw error;
          const refreshedSnapshot = await this.SnapshotDynamicOptions(options,operation);
          lastObservation = refreshedSnapshot.data?.optionObservation;
          const refreshed = DynamicOptionMatch(refreshedSnapshot.data ?? {}, operation.key, operation.value, visitedActions, operation.adapter === 'moka' && !region);
          if (!refreshed) throw error;
          option = refreshed;
          await this.port.runCommand(['click', option.ref], options);
        }
        selectedAny = true;
        visitedActions.add(option.actionKey);
        if (!selectedLabels.includes(option.label)) selectedLabels.push(option.label);
        if (option.role === 'radio') { selectionControlUsed = true; break; }
        if (option.complete) { directSelectionCompleted = true; break; }
        await this.port.delay(DynamicTransitionDelayMs, options.signal);
      }
      if (!selectionControlUsed && !directSelectionCompleted && !(region && selectedAny)) {
        return await failure('cascade_incomplete');
      }
      if (region) {
        // 自动提交型地区控件不需要确认；仍显示旧值时，确认是不可省略的提交步骤。
        committed = await this.VerifyDynamicSelection(operation, selectedLabels, options);
        if (committed) return { filled: true, selectionProof:operation.selectionProof };
        // 北森文字行负责进入下一级；末级仍可能要求点选同名圆点后再确认。
        const selectionSnapshot = await this.SnapshotDynamicOptions(options,operation);
        lastObservation = selectionSnapshot.data?.optionObservation;
        const selection = DynamicOptionMatch(selectionSnapshot.data ?? {}, operation.key, operation.value, visitedActions);
        if (selection?.role === 'radio' && selection.complete) {
          await this.port.runCommand(['click', selection.ref], options);
          visitedActions.add(selection.actionKey);
          if (!selectedLabels.includes(selection.label)) selectedLabels.push(selection.label);
          await this.port.delay(DynamicTransitionDelayMs, options.signal);
        }
        const confirmation = await this.WaitForDynamicConfirmation(options,operation);
        if (!confirmation) return await failure('confirmation_not_available');
        await this.port.runCommand(['click', confirmation.ref], options);
        await this.port.delay(DynamicConfirmationDelayMs, options.signal);
        committed = await this.VerifyDynamicSelection(operation, selectedLabels, options);
        return committed ? { filled: true, selectionProof:operation.selectionProof } : await failure('confirmation_not_committed');
      }
      committed = await this.VerifyDynamicSelection(operation, selectedLabels, options);
      if (!committed) {
        const selectionSnapshot = await this.SnapshotDynamicOptions(options,operation);
        lastObservation = selectionSnapshot.data?.optionObservation;
        const selection = DynamicOptionMatch(selectionSnapshot.data ?? {}, operation.key, operation.value, visitedActions);
        if (selection?.role === 'radio' && selection.complete) {
          await this.port.runCommand(['click', selection.ref], options);
          visitedActions.add(selection.actionKey);
          if (!selectedLabels.includes(selection.label)) selectedLabels.push(selection.label);
          await this.port.delay(DynamicTransitionDelayMs, options.signal);
        }
        const confirmation = await this.WaitForDynamicConfirmation(options,operation);
        if (confirmation) {
          await this.port.runCommand(['click', confirmation.ref], options);
          await this.port.delay(DynamicConfirmationDelayMs, options.signal);
          committed = await this.VerifyDynamicSelection(operation, selectedLabels, options);
        }
      }
      return committed ? { filled: true } : await failure('selection_not_committed');
    } catch (error) {
      outcomeUnknown = error instanceof AgentBrowserError && error.statusUnknown;
      // 单选提交后菜单会立即卸载；以同节点的真实保留值核验，不能将菜单已关闭误记为失败。
      if(!outcomeUnknown && !region && error instanceof AgentBrowserError && error.code==='BROWSER_FORM_MENU_NOT_READY') {
        committed=await this.VerifyDynamicSelection(operation,selectedLabels,options);
        if(committed)return {filled:true};
      }
      throw error;
    } finally {
      try { await this.port.runCommand(['eval', '-b', Buffer.from(DynamicOptionCleanupExpression, 'utf8').toString('base64')], options); } catch { /* 字段结果优先，下次候选快照仍会先清理。 */ }
      try { await this.port.runCommand(['eval', '-b', Buffer.from(FormSemanticCleanupExpression, 'utf8').toString('base64')], options); } catch { /* 下次 Inspect 会再次清理。 */ }
      // 地区确认成功后组件应自行关闭；再次切换触发器可能反而重开弹层。失败路径才执行恢复性收尾。
      if (!outcomeUnknown && (!committed || !region)) await this.DismissTransientOverlay(options, target ? operation : undefined);
    }
  }

  /** 日期控件优先使用编辑器；纯点选面板则按年、月、日逐步推进，每一步都使用新快照。 */
  async ExecuteCustomDate(
    operation: FormFillOperation,
    options: { signal?: AbortSignal; deadline?: number },
  ): Promise<{ filled: boolean; reason?: string }> {
    const formSnapshot = await this.InspectForm(options, true, operation);
    const fields = FormFields(formSnapshot.data?.refs && typeof formSnapshot.data.refs === 'object' ? formSnapshot.data.refs : {}, this.port.pageRevision());
    const matchingFields = MatchingDynamicFormFields(fields, operation);
    const target = operation.targetNodeIdentity || operation.targetRecordIdentity || operation.targetRecordIndex !== undefined ? DynamicFormTarget(fields, operation) : matchingFields[operation.targetOccurrence ?? operation.occurrence];
    let committed = false;
    let outcomeUnknown = false;

    try {
      if (!target) return { filled: false, reason: 'dynamic_field_not_found' };
      if (target.disabled || target.readOnly) return { filled: false, reason: 'field_not_editable' };
      if (operation.dateRange) return await this.ExecuteGenericDateRange(operation.dateRange, target, fields, options);
      if (operation.adapter === 'moka') return await this.ExecuteMokaDate(operation, target.ref, options);
      await this.ClickDynamicRef(target.ref, options);
      await this.port.delay(DynamicTransitionDelayMs, options.signal);
      await this.RevealDatePickerChoices(operation.value, options);
      let editorSnapshot: BrowserFormCommandEnvelope;
      const cleanupDateEditor = ['eval', '-b', Buffer.from(DateEditorCleanupExpression, 'utf8').toString('base64')];
      try {
        editorSnapshot = await this.WaitForDatePickerSnapshot(options);
      } catch (error) {
        try { await this.port.runCommand(cleanupDateEditor, options); } catch { /* 保留原始快照错误。 */ }
        throw error;
      }
      const refs = editorSnapshot.data?.refs && typeof editorSnapshot.data.refs === 'object'
        ? editorSnapshot.data.refs as Record<string, Record<string, unknown>>
        : {};
      const editorEntry = Object.entries(refs).find(([, metadata]) => metadata?.name === '__avery_date_editor__');
      let choiceData = editorSnapshot.data ?? {};
      if (editorEntry) {
        const editorRef = `@${editorEntry[0].replace(/^@/, '')}`;
        try {
          await this.port.runCommand(['fill', editorRef, operation.value], options);
          await this.port.runCommand(['press', 'Enter'], options);
          await this.port.delay(DynamicTransitionDelayMs, options.signal);
          committed = await this.WaitForDateSelectionCommit(operation, [operation.value], options);
        } catch (error) {
          if (options.signal?.aborted || (error instanceof AgentBrowserError && (error.statusUnknown
            || ['CANCELLED', 'BROWSER_COMMAND_TIMEOUT'].includes(error.code)))) throw error;
          // 部分日期面板暴露了不可实际操作的辅助输入框；明确失败后改走年份、月份点选状态机。
        } finally {
          try { await this.port.runCommand(cleanupDateEditor, options); } catch { /* 点选路径会重新获取页面快照。 */ }
        }
        if (committed) return { filled: true };
        // Phoenix 的无效输入不会关闭日历。优先复用当前弹层，避免再次点击被弹层覆盖的原字段。
        const existingPanel = await this.SnapshotDateControls(options);
        const existingRefs = existingPanel.data?.refs && typeof existingPanel.data.refs === 'object'
          ? existingPanel.data.refs as Record<string, Record<string, unknown>>
          : {};
        const panelStillOpen = Object.values(existingRefs).some((metadata) => {
          const label = String(metadata?.name ?? '');
          return label.startsWith('__avery_date_year_')
            || label.startsWith('__avery_date_month_')
            || label.startsWith('__avery_date_day_');
        });
        if (panelStillOpen) {
          choiceData = existingPanel.data ?? {};
        } else {
          try { await this.port.runCommand(cleanupDateEditor, options); } catch { /* 重新 Inspect 前尽力清理临时标记。 */ }
          const refreshedForm = await this.InspectForm(options, true);
          const refreshedFields = FormFields(refreshedForm.data?.refs && typeof refreshedForm.data.refs === 'object' ? refreshedForm.data.refs : {}, this.port.pageRevision());
          const refreshedMatches = MatchingDynamicFormFields(refreshedFields, operation);
          const refreshedTarget = operation.targetNodeIdentity || operation.targetRecordIdentity || operation.targetRecordIndex !== undefined ? DynamicFormTarget(refreshedFields, operation) : refreshedMatches[operation.targetOccurrence ?? operation.occurrence];
          if (!refreshedTarget) return { filled: false, reason: 'dynamic_field_not_found' };
          await this.ClickDynamicRef(refreshedTarget.ref, options);
          await this.port.delay(DynamicTransitionDelayMs, options.signal);
          choiceData = (await this.WaitForDatePickerSnapshot(options)).data ?? {};
        }
      }
      if (!committed) {
        const choiceResult = await this.ExecuteDatePickerChoices(operation, choiceData, options);
        if (!choiceResult.filled) return choiceResult;
        committed = await this.WaitForDateSelectionCommit(operation, [operation.value], options);
        return committed ? { filled: true } : { filled: false, reason: 'selection_not_committed' };
      }
      return { filled: true };
    } catch (error) {
      outcomeUnknown = error instanceof AgentBrowserError && error.statusUnknown;
      throw error;
    } finally {
      if (operation.adapter === 'moka') {
        try { await this.port.runCommand(['eval', '-b', Buffer.from("(() => { for (const element of document.querySelectorAll('[data-avery-moka-active-date]')) element.removeAttribute('data-avery-moka-active-date'); return { cleaned: true }; })()", 'utf8').toString('base64')], options); } catch { /* 不覆盖原字段结果。 */ }
      }
      try { await this.port.runCommand(['eval', '-b', Buffer.from(DateEditorCleanupExpression, 'utf8').toString('base64')], options); } catch { /* 下次日期操作仍会先清理。 */ }
      try { await this.port.runCommand(['eval', '-b', Buffer.from(FormSemanticCleanupExpression, 'utf8').toString('base64')], options); } catch { /* 下次 Inspect 会再次清理。 */ }
      if (!outcomeUnknown) await this.DismissTransientOverlay(options, target ? operation : undefined);
    }
  }

  /** 同一个日期区间一次性提交，完成后回读两端；第二个端点已匹配时无需再次写入。 */
  private async ExecuteGenericDateRange(
    range: NonNullable<FormFillOperation['dateRange']>,
    target: FormField,
    fields: FormField[],
    options: { signal?: AbortSignal; deadline?: number },
  ): Promise<{ filled: boolean; reason?: string }> {
    const edges = ['start', 'end'] as const;
    const matchesRange = (current: FormField[]) => edges.every(edge => {
      const field = current.find(item => item.interaction.dateRange?.id === range.id && item.interaction.dateRange.edge === edge);
      return field?.currentValue !== undefined && FormValuesMatch(edge === 'start' ? 'startDate' : 'endDate', range[edge], field.currentValue);
    });
    if (matchesRange(fields)) return { filled: true };
    const evaluate = (expression: string) => this.port.runCommand(['eval', '-b', Buffer.from(expression, 'utf8').toString('base64')], options);
    const observe = async () => {
      await evaluate(DateEditorCleanupExpression);
      const { data } = await evaluate(GenericDateRangeEditorExpression);
      const format: unknown = data?.result;
      if (typeof format !== 'string') return undefined;
      const snapshot = await this.port.runCommand(['snapshot', '-i', '-c', '--urls'], options);
      return { format, data: snapshot.data ?? {} };
    };
    await this.ClickDynamicRef(target.ref, options);
    await this.port.delay(DynamicTransitionDelayMs, options.signal);
    for (const edge of edges) {
      const controls = await observe();
      const refs = Object.entries(controls?.data.refs ?? {}).filter(([, metadata]) => {
        const field = metadata as { role?: string; name?: string };
        return field.role === 'textbox' && field.name === '__avery_range_' + edge + '__';
      });
      const ref = refs.length === 1 ? '@' + refs[0][0].replace(/^@/, '') : undefined;
      if (!controls || !ref) return { filled: false, reason: 'date_range_editor_not_found' };
      const date = ParseDateTarget(range[edge]);
      if (!date || (controls.format.endsWith('DD') && date.day === undefined)) return { filled: false, reason: 'date_value_unsupported' };
      const pieces = [String(date.year), String(date.month).padStart(2, '0')];
      if (controls.format.endsWith('DD')) pieces.push(String(date.day).padStart(2, '0'));
      await this.port.runCommand(['fill', ref, pieces.join(controls.format.includes('/') ? '/' : '-')], options);
    }
    const controls = await observe();
    const confirm = controls && DynamicDateRef(controls.data, name => name === '__avery_range_confirm__')?.ref;
    let confirmationRejected = !confirm;
    if (confirm) {
      try {
        await this.ClickDynamicRef(confirm, options);
      } catch (error) {
        // 部分组件在第二个输入提交后即保留日期并禁用确认键。以区间两端回读为准。
        if (!(error instanceof AgentBrowserError) || error.statusUnknown || error.code !== 'BROWSER_ARGUMENT_INVALID') throw error;
        confirmationRejected = true;
      }
    }
    await evaluate(DateEditorCleanupExpression);
    await this.port.delay(DynamicConfirmationDelayMs, options.signal);
    const snapshot = await this.InspectForm(options);
    const retained = FormFields(snapshot.data?.refs ?? {}, this.port.pageRevision());
    return matchesRange(retained) ? { filled: true } : { filled: false, reason: confirmationRejected ? 'confirmation_not_available' : 'selection_not_committed' };
  }

  /** Moka 就读时间必须分别选择年、月；输入搜索词或按 Tab 均不构成选中。 */
  private async ExecuteMokaDate(operation: FormFillOperation, ref: string, options: { signal?: AbortSignal; deadline?: number }): Promise<{ filled: boolean; reason?: string }> {
    const desired = ParseDateTarget(operation.value);
    if (!desired) return { filled: false, reason: 'date_value_unsupported' };
    const prepared = await this.port.runCommand(['eval', '-b', Buffer.from(MokaDatePreparationExpression(operation), 'utf8').toString('base64')], options);
    const data = prepared.data?.result;
    if (!data?.found) return { filled: false, reason: 'dynamic_field_not_found' };
    if (!data.range) {
      await this.ClickDynamicRef(ref, options);
      let snapshot = await this.WaitForDatePickerSnapshot(options);
      const header = DynamicDateRef(snapshot.data ?? {}, label => label.startsWith('__avery_date_year_header__:'));
      if (header && Number(header.label.split(':').pop()) !== desired.year) {
        await this.ClickDynamicRef(header.ref, options);
        // 年份面板每次展示一个十年区间，最多跨越 ParseDateTarget 允许的 1900—2200 年范围。
        for (let step = 0; step < 32; step += 1) {
          snapshot = await this.SnapshotDateControls(options);
          const year = DynamicDateRef(snapshot.data ?? {}, label => label === `__avery_date_year_option__:${desired.year}`);
          if (year) break;
          const refs = snapshot.data?.refs as Record<string, Record<string, unknown>> | undefined;
          const decade = Object.values(refs ?? {}).map(entry => String(entry.name ?? '')).find(label => label.startsWith('__avery_moka_decade__:'));
          if (!decade) return { filled: false, reason: 'date_year_control_not_found' };
          const [, start, end] = decade.split(':');
          const direction = desired.year < Number(start) ? '__avery_moka_previous_years__' : desired.year > Number(end) ? '__avery_moka_next_years__' : '';
          const navigation = DynamicDateRef(snapshot.data ?? {}, label => label === direction);
          if (!navigation) return { filled: false, reason: 'date_year_not_found' };
          await this.ClickDynamicRef(navigation.ref, options);
        }
      }
      const result = await this.ExecuteDatePickerChoices(operation, snapshot.data ?? {}, options);
      if (!result.filled) return result;
    } else {
      for (const [controlName, prefix, value] of [
        ['__avery_moka_year_control__', '__avery_date_year_option__:', desired.year],
        ['__avery_moka_month_control__', '__avery_date_month_option__:', desired.month],
      ] as const) {
        const control = await this.WaitForDateRef(snapshot => DynamicDateRef(snapshot, label => label === controlName), options);
        if (!control) return { filled: false, reason: 'date_control_not_found' };
        await this.ClickDynamicRef(control.ref, options);
        await this.port.runCommand(['eval', '-b', Buffer.from(MokaDateOptionRevealExpression(value), 'utf8').toString('base64')], options);
        const option = await this.WaitForDateRef(snapshot => DynamicDateRef(snapshot, label => label === `${prefix}${value}`), options);
        if (!option) return { filled: false, reason: 'date_option_not_found' };
        await this.ClickDynamicRef(option.ref, options);
      }
    }
    return await this.WaitForDateSelectionCommit(operation, [operation.value], options) ? { filled: true } : { filled: false, reason: 'selection_not_committed' };
  }

}
