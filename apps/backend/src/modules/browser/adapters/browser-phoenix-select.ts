import { FormOptionAliases, NormalizeFormLabel, NormalizeFormOption } from '../domain/form-values';

const ScalarKeys = new Set(['politicalStatus','educationType','degreeLevel','degree','englishLevel','ranking','maritalStatus','targetRole','availability']);
export type PhoenixSelectRequest = { nodeIdentity: string; recordIdentity?: string; label: string; key: string; value: string; timeoutMs: number };

/** 需要原生单选图标及确认按钮的常量面板交给原生状态机，不进入即时提交的单选快路径。 */
export function CanUsePhoenixScalarSelect(operation: { adapter?: string; targetNodeIdentity?: string; key: string }): boolean {
  return operation.adapter === 'beisen' && Boolean(operation.targetNodeIdentity) && ScalarKeys.has(operation.key);
}

/** 常量面板异步挂载时先等待真实候选，避免把尚未展开的只读焦点输入当成搜索框。 */
export function PhoenixConstantOptionsWaitExpression(identity:string,value:string,timeoutMs:number):string {
  return `new Promise(resolve=>{
    const trigger=[...document.querySelectorAll('.phoenix-select')].find(e=>window.__averyFormIdentities?.nodes.get(e)===${JSON.stringify(identity)});
    if(!trigger?.isConnected){resolve({ready:false});return;}
    const normalize=value=>String(value||'').trim().replace(/族$/,'');
    const visible=e=>{const r=e.getBoundingClientRect(),s=getComputedStyle(e);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden';};
    const state=()=>{
      const roots=[...document.querySelectorAll('.constant-main-selector-container')].filter(visible);
      if(roots.length!==1)return {ready:false,reason:roots.length?'ambiguous_constant_menus':'constant_menu_unavailable'};
      const root=roots[0];
      if([...root.querySelectorAll('.psd_page-loading-mask,[aria-busy="true"],[role="progressbar"]')].some(visible))return {ready:false,reason:'constant_options_loading'};
      const hasRequested=[...root.querySelectorAll('[class*="item-text-label"],span')].some(e=>visible(e)&&normalize(e.textContent)===normalize(${JSON.stringify(value)}));
      // 虚拟列表可能只渲染其他民族；确认有真实数据后才允许使用菜单内的搜索框。
      const hasData=[...root.querySelectorAll('.left-container [class*="item"],.left-container [role="option"],.left-container li')].some(visible);
      return {ready:hasRequested||hasData,reason:'constant_options_not_ready'};
    };
    if(state().ready){resolve({ready:true});return;}
    const observer=new MutationObserver(()=>{if(state().ready)finish({ready:true});});
    const finish=result=>{observer.disconnect();clearTimeout(timer);resolve(result);};
    const timer=setTimeout(()=>finish(state()),${Math.max(0,Math.floor(timeoutMs))});
    observer.observe(document.body,{subtree:true,childList:true,attributes:true,characterData:true});
  })`;
}

/** 内部快路径只接受审阅计划中的真实节点、业务标题和有限枚举键，不接受 selector 或脚本。 */
export function ParsePhoenixSelectRequest(raw: unknown): PhoenixSelectRequest | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const input = raw as Record<string, unknown>;
  if (Object.keys(input).some(key=>!['nodeIdentity','recordIdentity','label','key','value','timeoutMs'].includes(key))) return undefined;
  if (typeof input.nodeIdentity!=='string' || !/^[a-zA-Z0-9_-]+:\d+$/.test(input.nodeIdentity)
    || (input.recordIdentity!==undefined && (typeof input.recordIdentity!=='string'||input.recordIdentity.length>200))
    || typeof input.label!=='string' || !input.label || input.label.length>180
    || typeof input.key!=='string' || !ScalarKeys.has(input.key)
    || typeof input.value!=='string' || !input.value.trim() || input.value.length>2000
    || !Number.isSafeInteger(input.timeoutMs) || Number(input.timeoutMs)<1 || Number(input.timeoutMs)>1500) return undefined;
  return input as PhoenixSelectRequest;
}

/**
 * 已知 Phoenix 单选菜单在一个有界写事务内完成打开、精确选择和回读。
 * 每个点击仍检查真实节点、记录祖先、业务标题、禁用状态和命中；任何不支持情况交回常规驱动。
 * 此表达式只能由 form-select 内部命令执行，其 CDP 请求必须标记为有副作用。
 */
export function PhoenixSelectExpression(request: PhoenixSelectRequest): string {
  const aliases = (FormOptionAliases[request.key] ?? []).map(group=>group.map(NormalizeFormLabel));
  return `(async () => {
    const request=${JSON.stringify(request)}, aliases=${JSON.stringify(aliases)};
    const normal=value=>String(value||'').toLowerCase().replace(/[\\s_\\-—–·:：()（）[\\]【】]/g,'');
    const optionValue=value=>{const label=normal(value);return request.key==='ethnicity'?label.replace(/族$/,''):aliases.find(group=>group.includes(label))?.[0]??label;};
    const desired=${JSON.stringify(NormalizeFormOption(request.key,request.value))};
    const state=window.__averyFormIdentities;
    const targets=[...document.querySelectorAll('.phoenix-select')].filter(element=>state?.nodes.get(element)===request.nodeIdentity);
    if(targets.length!==1)return {handled:false};
    const target=targets[0];
    const title=target.closest('.form-item')?.querySelector(':scope > .form-item__title > .form-item__text');
    if(normal(title?.textContent)!==normal(request.label))return {handled:false};
    if(request.recordIdentity){let found=false;for(let parent=target;parent;parent=parent.parentElement)if(state.nodes.get(parent)===request.recordIdentity){found=true;break;}if(!found)return {handled:false};}
    if(target.matches('[disabled],[aria-disabled="true"]')||/disabled/i.test(target.className))return {handled:true,filled:false,reason:'field_not_editable'};
    const visible=element=>element instanceof HTMLElement&&element.isConnected&&element.getClientRects().length>0&&getComputedStyle(element).visibility==='visible'&&Number(getComputedStyle(element).opacity||1)>0;
    const list=()=>[...document.querySelectorAll('.phoenix-selectList__list')].filter(visible);
    // 已存在的其他菜单不能当作本字段的候选，也不能在不确定状态下继续写。
    if(list().length)return {handled:false};
    const end=performance.now()+request.timeoutMs;
    const wait=async test=>{do{const result=test();if(result)return result;await new Promise(resolve=>setTimeout(resolve,16));}while(performance.now()<end);return undefined;};
    const click=async element=>{
      if(!visible(element))return false;
      element.scrollIntoView({block:'center',inline:'nearest'});
      await new Promise(resolve=>requestAnimationFrame(resolve));
      const rect=element.getBoundingClientRect(),hit=document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2);
      if(!hit||!element.contains(hit))return false;
      element.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,cancelable:true,button:0,buttons:1}));
      // 可搜索单选由输入框的 focus 打开；保留浏览器点击时 mousedown → focus → mouseup 的顺序。
      if(element===target)target.querySelector('input:not([disabled])')?.focus({preventScroll:true});
      element.dispatchEvent(new MouseEvent('mouseup',{bubbles:true,cancelable:true,button:0}));
      element.click();return true;
    };
    let opened=false;
    try{
      if(!await click(target))return {handled:false};
      opened=true;
      const panel=await wait(()=>{const panels=list();return panels.length===1?panels[0]:undefined;});
      if(!panel)return {handled:true,filled:false,reason:'menu_not_ready'};
      const items=[...panel.querySelectorAll('.phoenix-selectList__listItem')].filter(element=>visible(element)&&element.getAttribute('aria-disabled')!=='true'&&!/disabled/i.test(element.className));
      const labels=items.map(element=>String(element.innerText||element.textContent||'').trim());
      const candidates=items.filter((element,index)=>optionValue(labels[index])===desired);
      if(candidates.length!==1)return {handled:true,filled:false,reason:candidates.length?'ambiguous_options':'option_not_found',requestedValue:request.value,observedOptions:[...new Set(labels)].slice(0,40),optionsTruncated:labels.length>40,observationScope:'visible_options'};
      if(!await click(candidates[0]))return {handled:true,filled:false,reason:'element_covered'};
      const committed=await wait(()=>{
        if(!target.isConnected||state.nodes.get(target)!==request.nodeIdentity||list().length)return false;
        const content=target.querySelector('.phoenix-select__content');
        return optionValue(content?.innerText||content?.textContent)===desired;
      });
      return {handled:true,filled:Boolean(committed),...(!committed?{reason:'selection_not_committed'}:{})};
    }finally{
      // 仅收起本次打开、仍存在的菜单；不会触发提交、上传或协议动作。
      if(opened&&target.isConnected&&list().length)target.click();
    }
  })()`;
}
