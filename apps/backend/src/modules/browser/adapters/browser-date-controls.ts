import { BrowserDateAdapterSelectionScript } from './browser-date-adapters';
import { MokaDateControlsScript } from './browser-moka-form';
import { ParseFormDateValue } from '../domain/form-values';

/** 将当前日期浮层的编辑器、年/月/日与确认动作临时编码为稳定语义，不读取或返回日期值。 */
export const DateEditorEnrichmentExpression = `(() => {
  ${BrowserDateAdapterSelectionScript}
  const visible = (element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0
      && rect.width > 0 && rect.height > 0;
  };
  const text = (element) => String(element?.innerText || element?.textContent || '').replace(/\\s+/g, '').trim();
  const roots = new Set([...document.querySelectorAll('[class*="calendar" i],[class*="datepicker" i],[class*="date-picker" i],[class*="month-picker" i],[role="dialog"]')]
    .filter((element) => element instanceof HTMLElement && visible(element)
      && dateAdapterFor(element) !== 'feishu'
      && (element.querySelector('[role="grid"],[role="gridcell"],[class*="year-panel" i],[class*="month-panel" i]')
        || element.matches('[class*="calendar" i]')
        || (dateAdapterFor(element) === 'generic' && element.matches('[class*="picker" i][class*="panel" i]') && element.querySelector('table td')))));
  // 哈希类名日期浮层：定位层中同时出现年份或月份动作时才纳入，避免扫描表单正文。
  for (const root of document.querySelectorAll('body *')) {
    if (!(root instanceof HTMLElement) || !visible(root)) continue;
    const position = getComputedStyle(root).position;
    if (!['absolute', 'fixed'].includes(position)) continue;
    if (dateAdapterFor(root) === 'feishu') continue;
    const labels = [...root.querySelectorAll('[role="button"],[role="gridcell"],button,a')].slice(0, 200).map(text);
    if (labels.some((label) => /^\\d{4}年?$/.test(label))
      && labels.some((label) => /^(?:\\d{1,2}|[一二三四五六七八九十]{1,3})月$/.test(label))) roots.add(root);
  }
  const preserve = (element) => {
    if (element.hasAttribute('data-avery-date-editor')) return false;
    element.setAttribute('data-avery-date-editor', '1');
    element.setAttribute('data-avery-date-original-label', element.getAttribute('aria-label') || '');
    element.setAttribute('data-avery-date-had-label', element.hasAttribute('aria-label') ? '1' : '0');
    element.setAttribute('data-avery-date-original-role', element.getAttribute('role') || '');
    element.setAttribute('data-avery-date-had-role', element.hasAttribute('role') ? '1' : '0');
    return true;
  };
  const annotate = (element, role, label) => {
    if (!(element instanceof HTMLElement) || !visible(element) || !preserve(element)) return false;
    element.setAttribute('role', role);
    element.setAttribute('aria-label', label);
    return true;
  };
  const monthNumber = (label) => {
    const numeric = label.match(/^(\\d{1,2})月$/);
    if (numeric) return Number(numeric[1]);
    const chinese = { 一月: 1, 二月: 2, 三月: 3, 四月: 4, 五月: 5, 六月: 6, 七月: 7, 八月: 8, 九月: 9, 十月: 10, 十一月: 11, 十二月: 12 };
    if (chinese[label]) return chinese[label];
    const english = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    const index = english.findIndex((value) => label.toLowerCase().startsWith(value));
    return index < 0 ? undefined : index + 1;
  };
  let annotated = 0;
  // 飞书年月面板是年、月两个滚动列表，选中月份即提交，不应继续等待日网格或确认按钮。
  ${MokaDateControlsScript}
  for (const panel of document.querySelectorAll(dateAdapters.feishu.monthPanel)) {
    if (!(panel instanceof HTMLElement) || !visible(panel)) continue;
    if (dateAdapterFor(panel) !== 'feishu') continue;
    if (annotate(panel, 'group', '__avery_date_month_only__')) annotated += 1;
    for (const item of panel.querySelectorAll(dateAdapters.feishu.option)) {
      if (dateAdapterFor(item) !== 'feishu') continue;
      if (item.getAttribute('aria-disabled') === 'true' || item.hasAttribute('disabled') || /disabled/i.test(String(item.className))) continue;
      const label = text(item);
      const prefix = /^\\d{4}$/.test(label) ? '__avery_date_year_option__:' : /^0?[1-9]$|^1[0-2]$/.test(label) ? '__avery_date_month_option__:' : '';
      if (prefix && annotate(item, 'option', prefix + Number(label))) annotated += 1;
    }
  }
  for (const root of roots) {
    if (dateAdapterFor(root) === 'generic' && root.querySelector('table td,[role="gridcell"]')) {
      const headerSelects = root.querySelectorAll('[class*="controller-year" i],[class*="controller-month" i],[class*="year-select" i],[class*="month-select" i]');
      for (const header of headerSelects) {
        if (dateAdapterFor(header) !== 'generic') continue;
        const displayed = String(header.querySelector('input[readonly]')?.value || text(header)).replace(/\\s+/g, '');
        const axis = /year/i.test(String(header.className)) ? 'year' : 'month';
        const value = axis === 'year' ? Number(displayed.match(/^\\d{4}(?=年?$)/)?.[0]) : monthNumber(displayed) ?? Number(displayed);
        if (axis === 'year' ? value >= 1900 && value <= 2200 : value >= 1 && value <= 12) {
          if (annotate(header, 'button', '__avery_date_' + axis + '_header__:' + value)) annotated += 1;
        }
      }
      for (const cell of root.querySelectorAll('td,[role="gridcell"]')) {
        const name = text(cell), marker = String(cell.className || '');
        if (!/^\\d{1,2}$/.test(name) || Number(name) < 1 || Number(name) > 31 || cell.getAttribute('aria-disabled') === 'true'
          || /additional|outside|disabled|(?:last|next)[-_].*month/i.test(marker)) continue;
        if (!/(?:day|date|calendar)/i.test(marker) || /month[-_]?(?:panel|cell)|year[-_]?(?:panel|cell)/i.test(marker)) continue;
        if (annotate(cell, 'option', '__avery_date_day_option__:' + Number(name))) annotated += 1;
      }
    }
    for (const input of root.querySelectorAll('input')) {
      if (['feishu', 'moka'].includes(dateAdapterFor(input))) continue;
      // Phoenix 的 unText input 只是选择器的事件入口，直接 fill 会被组件判为无效并保持弹层打开。
      // 将它交给后面的年/月/日点选状态机，避免先做一轮必然失败的写入与提交轮询。
      if ((dateAdapterFor(input) === 'beisen' && (input.matches(dateAdapters.beisen.auxiliaryInput)
        || input.matches('.phoenix-calendar-input'))) || input.readOnly || input.type === 'hidden') continue;
      if (annotate(input, 'textbox', '__avery_date_editor__')) annotated += 1;
    }
    const candidates = root.querySelectorAll('[role="button"],[role="gridcell"],button,a,select,[class*="year-select" i],[class*="month-select" i]');
    for (const element of [...candidates].slice(0, 500)) {
      if (!(element instanceof HTMLElement) || !visible(element)) continue;
      if (['feishu', 'moka'].includes(dateAdapterFor(element))) continue;
      // Phoenix 把文字 a 放在可点击 td 内；只标记事件实际绑定的 gridcell，避免同一动作产生两个 ref。
      const containingCell = element.closest('[role="gridcell"],[data-avery-date-original-role="gridcell"]');
      if (containingCell && containingCell !== element) continue;
      const beisen = dateAdapterFor(element) === 'beisen';
      const monthOnlyCalendar = beisen && Boolean(element.closest(dateAdapters.beisen.monthCalendar));
      // 月选择器同时渲染通用日历头和月面板头；前者不会驱动当前月面板，不能作为年份入口。
      if (monthOnlyCalendar && element.matches(dateAdapters.beisen.calendarHeaders)) continue;
      // 年份按钮的文字 span 也会命中 class*=year-select；只标记实际绑定点击行为的父按钮。
      const monthPanelYearButton = beisen ? element.closest(dateAdapters.beisen.monthYearButton) : null;
      if (monthPanelYearButton && monthPanelYearButton !== element) continue;
      const monthPanelYear = beisen && element.matches(dateAdapters.beisen.monthYearButton)
        ? text(element.querySelector(dateAdapters.beisen.monthYearText))
        : '';
      const label = monthPanelYear || text(element);
      const marker = String(element.className || '').toLowerCase();
      const inYearPanel = Boolean(element.closest('[class*="year-panel" i]'));
      const inMonthPanel = Boolean(element.closest('[class*="month-panel" i]'));
      const disabled = element.getAttribute('aria-disabled') === 'true' || element.hasAttribute('disabled')
        || /(^|[-_\\s])disabled([-_\\s]|$)/i.test(marker);
      if (disabled) continue;
      if (/^\\d{4}年?$/.test(label)) {
        const year = label.match(/\\d{4}/)?.[0];
        const option = inYearPanel || element.getAttribute('role') === 'gridcell';
        const headerPrefix = monthOnlyCalendar ? '__avery_date_month_year_header__:' : '__avery_date_year_header__:';
        if (year && annotate(element, option ? 'option' : 'button', option ? '__avery_date_year_option__:' + year : headerPrefix + year)) annotated += 1;
        continue;
      }
      const month = monthNumber(label);
      if (month && (inMonthPanel || /month/.test(marker))) {
        const header = /month-select/.test(marker) && !inMonthPanel;
        if (annotate(element, header ? 'button' : 'option', header ? '__avery_date_month_header__:' + month : '__avery_date_month_option__:' + month)) annotated += 1;
        continue;
      }
      if (/^\\d{1,2}日?$/.test(label) && element.getAttribute('role') === 'gridcell'
        && !inYearPanel && !inMonthPanel && !/(last|next).*(month)|month.*(last|next)/i.test(marker)) {
        const day = Number(label.replace(/\\D/g, ''));
        if (day >= 1 && day <= 31 && annotate(element, 'option', '__avery_date_day_option__:' + day)) annotated += 1;
        continue;
      }
      if (/^(确定|确认|完成|ok)$/i.test(label) && annotate(element, 'button', '__avery_date_confirmation__')) annotated += 1;
    }
  }
  if ([...roots].some(root => dateAdapterFor(root) === 'generic' && root.querySelector('table td,[role="gridcell"]'))) {
    for (const option of document.querySelectorAll('[role="option"],[class*="select-option" i]')) {
      if (!visible(option) || option.closest('nav,header,footer,[role="navigation"]') || option.getAttribute('aria-disabled') === 'true'
        || /disabled/i.test(String(option.className))) continue;
      const value = text(option);
      const year = value.match(/^(19\\d{2}|20\\d{2}|21\\d{2}|2200)年?$/)?.[1];
      const month = monthNumber(value);
      if (year && annotate(option, 'option', '__avery_date_year_option__:' + Number(year))) annotated += 1;
      else if (month && annotate(option, 'option', '__avery_date_month_option__:' + month)) annotated += 1;
    }
  }
  return { found: annotated > 0, annotated, ats, dateAdapters: matchedAdapters };
})()`;

export const DateEditorCleanupExpression = `(() => {
  for (const element of document.querySelectorAll('[data-avery-date-editor]')) {
    if (element.getAttribute('data-avery-date-had-label') === '1') element.setAttribute('aria-label', element.getAttribute('data-avery-date-original-label') || '');
    else element.removeAttribute('aria-label');
    if (element.getAttribute('data-avery-date-had-role') === '1') element.setAttribute('role', element.getAttribute('data-avery-date-original-role') || '');
    else element.removeAttribute('role');
    element.removeAttribute('data-avery-date-editor');
    element.removeAttribute('data-avery-date-original-label');
    element.removeAttribute('data-avery-date-had-label');
    element.removeAttribute('data-avery-date-original-role');
    element.removeAttribute('data-avery-date-had-role');
  }
  return { cleaned: true };
})()`;

type DateTarget = { year: number; month: number; day?: number };

export function ParseDateTarget(value: string): DateTarget | undefined {
  return ParseFormDateValue(value);
}

export function DynamicDateRef(
  data: Record<string, any>,
  predicate: (label: string, role: string) => boolean,
): { ref: string; label: string; role: string } | undefined {
  const refs = data?.refs && typeof data.refs === 'object' ? data.refs as Record<string, Record<string, unknown>> : {};
  const clickable = new Set<string>();
  const snapshot = String(data?.snapshot ?? '');
  for (const match of snapshot.matchAll(/\[[^\]\r\n]*\bref=(e\d+)\b[^\]\r\n]*\][^\r\n]*\bclickable\b/g)) clickable.add(match[1]);
  const matches = Object.entries(refs).flatMap(([rawRef, metadata]) => {
    const role = String(metadata?.role ?? '').toLowerCase();
    const label = String(metadata?.name ?? '').replace(/\s+/g, '').trim();
    if (!predicate(label, role)) return [];
    if (!clickable.has(rawRef.replace(/^@/, '')) && !['button', 'gridcell', 'option', 'listitem'].includes(role)) return [];
    return [{ ref: `@${rawRef.replace(/^@/, '')}`, label, role }];
  });
  return matches.length === 1 ? matches[0] : undefined;
}
