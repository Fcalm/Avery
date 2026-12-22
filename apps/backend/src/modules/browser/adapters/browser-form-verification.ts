import type { FormFillOperation } from '../domain/form-model';
import { FormOptionAliases, NormalizeFormLabel, NormalizeFormOption } from '../domain/form-values';
import { BrowserDateAdapters } from './browser-date-adapters';
import { MokaFormValueScript } from './browser-moka-form';
import { FeishuSelectValueScript } from './browser-feishu-form';
import { FormLabelScript, GenericFormValueScript } from './browser-generic-form';
import { RegionSelectionProofScript } from './browser-region-proof';

export function DynamicSelectionVerificationExpression(operation: FormFillOperation, selectedLabels: string[]): string {
  const selected = selectedLabels.map(NormalizeFormLabel).filter(Boolean);
  return `(() => {
    ${MokaFormValueScript}
    ${FeishuSelectValueScript}
    ${FormLabelScript}
    ${GenericFormValueScript}
    ${RegionSelectionProofScript}
    const normalize = (value) => String(value || '').toLowerCase().replace(/[\\s_\\-—–·:：()（）[\\]【】*＊]/g, '');
    const triggers = [...document.querySelectorAll('[data-avery-form-semantic="custom-select"]')]
      .filter((element) => element.getAttribute('data-avery-form-key') === ${JSON.stringify(operation.key)});
    const identity = ${JSON.stringify(operation.targetNodeIdentity)};
    const identityTrigger = identity ? triggers.find(element => window.__averyFormIdentities?.nodes.get(element) === identity) : undefined;
    if (identity && !identityTrigger) return {filled:false};
    if (${operation.adapter === 'feishu'}) {
      const identity = ${JSON.stringify(operation.targetNodeIdentity)};
      const target = typeof identity === 'string' && identity ? triggers.find(element => window.__averyFormIdentities?.nodes.get(element) === identity) : undefined;
      const value = target && feishuSelectedValue(target);
      return {filled: value !== undefined && normalize(value) === normalize(${JSON.stringify(operation.value)})};
    }
    if (${JSON.stringify(operation.adapter === 'moka' && operation.targetOccurrence !== undefined)}) {
      const candidates = triggers.filter((element) => element.getAttribute('data-avery-form-section') === ${JSON.stringify(operation.concept.split('.')[0])}
        && normalize(element.getAttribute('data-avery-form-label')) === normalize(${JSON.stringify(operation.label)})
        && (${operation.targetRecordIndex === undefined} || element.getAttribute('data-avery-form-record') === ${JSON.stringify(String(operation.targetRecordIndex))}));
      const target = identityTrigger ?? candidates[${operation.targetRecordIndex === undefined ? operation.targetOccurrence ?? 0 : 0}];
      if (!(target instanceof HTMLElement)) return { filled: false };
      if (${operation.kind === 'custom_date'}) {
        const parse = (value) => String(value || '').match(/^(\\d{4})[-/.年](\\d{1,2})(?:[-/.月](\\d{1,2}))?[月日]?$/);
        const actual = parse(mokaSelectedValue(target)), desired = parse(${JSON.stringify(operation.value)});
        return { filled: Boolean(actual && desired && Number(actual[1]) === Number(desired[1]) && Number(actual[2]) === Number(desired[2])
          && (!desired[3] || (${operation.targetValuePrecision==='yearMonth'} && !actual[3]) || Number(actual[3])===Number(desired[3]))) };
      }
      return { filled: normalize(mokaSelectedValue(target)) === normalize(${JSON.stringify(operation.value)}) };
    }
    // 日期只比较本次字段的真实值；禁止从另一端、相邻经历或仍打开的日历文本中借用目标日期。
    if (${JSON.stringify(operation.kind === 'custom_date' && operation.targetOccurrence !== undefined)}) {
      const candidates = triggers.filter((element) => element.getAttribute('data-avery-form-section') === ${JSON.stringify(operation.concept.split('.')[0])}
        && normalize(element.getAttribute('data-avery-form-label')) === normalize(${JSON.stringify(operation.label)}));
      const target = identityTrigger ?? candidates[${operation.targetOccurrence ?? 0}];
      if (!(target instanceof HTMLElement)) return { filled: false };
      const input = target.querySelector('input');
      const value = target.matches(${JSON.stringify(BrowserDateAdapters.feishu.rangeEdge)}) ? target.textContent : input?.value;
      const parse = (raw) => String(raw || '').trim().match(/^(\\d{4})[-/.年](\\d{1,2})(?:[-/.月](\\d{1,2}))?[月日]?$/);
      const desired = parse(${JSON.stringify(operation.value)});
      const actual = parse(value);
      return { filled: Boolean(desired && actual && Number(desired[1]) === Number(actual[1])
        && Number(desired[2]) === Number(actual[2]) && (!desired[3]
          || (${JSON.stringify(['startDate', 'endDate'].includes(operation.key))} && !actual[3])
          || Number(desired[3]) === Number(actual[3]))) };
    }
    const candidates = triggers.filter(element =>
      (!${JSON.stringify(operation.targetLabel ?? operation.label)} || normalize(element.getAttribute('data-avery-form-label')) === normalize(${JSON.stringify(operation.targetLabel ?? operation.label)}))
      && (${operation.targetSection === undefined} || element.getAttribute('data-avery-form-section') === ${JSON.stringify(operation.targetSection)})
      && (${operation.targetRecordIndex === undefined} || element.getAttribute('data-avery-form-record') === ${JSON.stringify(String(operation.targetRecordIndex))}));
    const trigger = identity ? triggers.find(element => window.__averyFormIdentities?.nodes.get(element) === identity)
      : candidates.length === 1 ? candidates[0] : undefined;
    if (!(trigger instanceof HTMLElement)) return { filled: false };
    // 仅回读当前触发器的业务展示值，禁止从父容器、相邻字段或仍打开的菜单借用目标文字。
    // Phoenix 内部 input 是搜索词，不代表选中；只接受明确的选中内容区域。
    const phoenix = trigger.matches('.phoenix-select') ? trigger.querySelector('.phoenix-select__content') : null;
    const input = trigger.querySelector('input');
    const displayText = String(phoenix ? phoenix.innerText ?? phoenix.textContent ?? ''
      : trigger.matches('.phoenix-select') ? ''
      : trigger.matches('input') ? trigger.value
      : ${operation.kind === 'custom_date'} ? input?.value ?? ''
      : genericCustomValue(trigger)).trim();
    const display = normalize(displayText);
    const selected = ${JSON.stringify(selected)};
    const aliases = ${JSON.stringify(FormOptionAliases[operation.key] ?? [])};
    const optionValue = raw => {
      const value = normalize(raw);
      if (${operation.key === 'ethnicity'}) return value.replace(/族$/, '');
      return aliases.find(group => group.includes(value))?.[0] ?? value;
    };
    const geographic = (value) => value.replace(/特别行政区|自治区|省|市|区|县|[\\/><>,，]/g, '');
    const dateParts = (value) => {
      const match = String(value || '').trim().match(/^(\\d{4})[-/.年](\\d{1,2})(?:[-/.月](\\d{1,2}))?[月日]?$/);
      return match ? [Number(match[1]), Number(match[2]), match[3] ? Number(match[3]) : undefined] : undefined;
    };
    const geographicField = ${JSON.stringify(['nativePlace', 'residence', 'hukou', 'targetProvince', 'targetCity'].includes(operation.key))};
    const exactValue = !geographicField && optionValue(displayText) === ${JSON.stringify(NormalizeFormOption(operation.key, operation.value))};
    const geographicDisplay = geographic(display);
    const desiredGeographic = geographic(normalize(${JSON.stringify(operation.value)}));
    const selectedLeaf = geographic(selected[selected.length - 1] || '');
    const selectedPath = geographic(selected.join(''));
    const geographicMatch = geographicField
      && desiredGeographic.length >= 2
      && (geographicDisplay === desiredGeographic
        || (selectedLeaf.length >= 2
          && selectedPath === desiredGeographic
          && desiredGeographic.endsWith(selectedLeaf) && geographicDisplay === selectedLeaf));
    const desiredDate = dateParts(${JSON.stringify(operation.value)});
    const observedDate = dateParts(displayText);
    const dateMatch = ${JSON.stringify(['birthDate', 'startDate', 'endDate', 'availability'].includes(operation.key))}
      && desiredDate && observedDate && desiredDate[0] === observedDate[0] && desiredDate[1] === observedDate[1]
      && (desiredDate[2] === undefined || (${JSON.stringify(['startDate', 'endDate'].includes(operation.key))} && observedDate[2] === undefined)
        || desiredDate[2] === observedDate[2]);
    const filled = Boolean(display && display !== '请选择' && (exactValue || geographicMatch || dateMatch));
    return { filled, ...(filled && identity && geographicMatch && selectedPath === desiredGeographic
      ? {selectionProof:issueRegionProof(trigger,${JSON.stringify(selectedLabels)},displayText)} : {}) };
  })()`;
}

/** 仅在动态弹层仍可见时切换本次字段的触发器；固定字段语义由 Host 生成，模型不能提供选择器。 */
export function DynamicOverlayDismissExpression(operation: FormFillOperation): string {
  return `(() => {
    const visible = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0
        && rect.width > 0 && rect.height > 0;
    };
    if (${operation.adapter==='moka'}) {
      const trigger=[...document.querySelectorAll('[data-avery-form-semantic="custom-select"]')]
        .find(element=>window.__averyFormIdentities?.nodes.get(element)===${JSON.stringify(operation.targetNodeIdentity)});
      const menu=trigger?.closest('[class*="sd-Dropdown-container-"]')?.querySelector(${JSON.stringify(BrowserDateAdapters.moka.menu)});
      // Moka 的菜单不声明 aria-expanded，需用同一 Dropdown 内的实际弹层判定，不能切换别的字段。
      if(trigger instanceof HTMLElement && menu instanceof HTMLElement && visible(menu)) {
        trigger.click();return {toggled:true};
      }
      return {toggled:false};
    }
    const overlays = [...document.querySelectorAll('[role="listbox"],[role="menu"],[class*="dropdown" i],[class*="cascader" i],[class*="picker" i],[class*="calendar" i],[class*="popover" i],[class*="popup" i],[class*="layer" i],[class*="selectList" i],[class*="area-selector-container" i]')]
      .filter((element) => element instanceof HTMLElement && visible(element)
        && (element.matches('[role="listbox"],[role="menu"],[class*="calendar" i],[class*="selectList" i],[class*="area-selector-container" i]')
          || ['absolute', 'fixed'].includes(getComputedStyle(element).position))
        && (element.matches('[role="listbox"],[role="menu"]') || element.querySelector('li,[role="option"],[role="gridcell"],[role="radio"],button,[class*="area-item" i]')));
    if (!overlays.length) return { toggled: false };
    const triggers = [...document.querySelectorAll('[data-avery-form-semantic="custom-select"]')]
      .filter((element) => element.getAttribute('data-avery-form-key') === ${JSON.stringify(operation.key)});
    const trigger = triggers[${operation.occurrence}] || triggers[0];
    if (!(trigger instanceof HTMLElement)) return { toggled: false };
    let branch = trigger;
    let active = trigger.getAttribute('aria-expanded') === 'true';
    for (let depth = 0; branch && depth < 4 && !active; depth += 1, branch = branch.parentElement) {
      const marker = String(branch.className || '').toLowerCase();
      active = /(select|picker|cascader|dropdown).*(active|open)|(active|open).*(select|picker|cascader|dropdown)/.test(marker);
    }
    if (!active) return { toggled: false };
    trigger.click();
    return { toggled: true };
  })()`;
}
