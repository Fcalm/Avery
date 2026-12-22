import { DynamicOptionPrefix } from '../domain/form-markers';
import { NormalizeFormLabel, NormalizeFormOption } from '../domain/form-values';
import { BrowserDateAdapters } from './browser-date-adapters';
import { MokaOptionEnrichmentScript } from './browser-moka-form';

/** 将门户式下拉/级联弹层中的真实可见条目临时暴露为 option，供原生 ref 点击。 */
export function DynamicOptionEnrichmentFor(onlyMoka = false, targetNodeIdentity?: string): string { return `(() => {
  const onlyMoka = ${JSON.stringify(onlyMoka)};
  const mokaMenu = ${JSON.stringify(BrowserDateAdapters.moka.menu)};
  const mokaScope = ${JSON.stringify(BrowserDateAdapters.moka.block + ',' + BrowserDateAdapters.moka.menu)};
  const mokaRelated = (element) => Boolean(element.closest(mokaScope) || element.querySelector(mokaScope));
  const visible = (element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0
      && rect.width > 0 && rect.height > 0;
  };
  const identity = ${JSON.stringify(targetNodeIdentity)};
  const target = identity && [...document.querySelectorAll('[data-avery-form-semantic="custom-select"]')]
    .find(element => window.__averyFormIdentities?.nodes.get(element) === identity);
  if (identity && !target) return { roots: 0, annotated: 0, scoped: true, observedOptions: [], optionsTruncated: false };
  // 使用控件声明的菜单关联，防止在其他展开的列表中点击同名选项。
  const menuIds = target ? [target, target.querySelector('input')].flatMap(element => [
    element?.getAttribute('aria-controls'), element?.getAttribute('aria-owns'),
  ]).join(' ').trim().split(/\\s+/).filter(Boolean) : [];
  const menuRoots = menuIds.length ? menuIds.map(id => document.getElementById(id))
    : target ? [...document.querySelectorAll('[role="listbox"],[role="tree"],[class*="select" i][class*="dropdown" i],[class*="select-popup" i],[class*="select-menu" i],[class*="cascader-menu" i]')]
    : [...document.querySelectorAll('[role="listbox"],[role="menu"],[class*="select-dropdown" i],[class*="dropdown-menu" i],[class*="cascader-menu" i],[class*="picker-panel" i],[class*="popup" i],[class*="popover" i],[class*="area-selector-container" i],[class*="constant-main-selector-container" i],[class*="constant-main-layer-container" i]')];
  const roots = new Set(menuRoots
    .filter((element) => !onlyMoka && element instanceof HTMLElement && visible(element) && !mokaRelated(element)
      && !element.closest('nav,header,footer,[role="navigation"]')));
  // 部分招聘站使用哈希类名和无 ARIA 的门户浮层；只把当前可见的定位层纳入候选范围，避免扫描整页正文。
  for (const element of [...document.body.querySelectorAll('*')].slice(0, 5000)) {
    if (onlyMoka || target) break;
    if (!(element instanceof HTMLElement) || !visible(element) || mokaRelated(element)) continue;
    const style = getComputedStyle(element);
    if (style.position !== 'absolute' && style.position !== 'fixed') continue;
    const text = String(element.innerText || element.textContent || '').replace(/\\s+/g, ' ').trim();
    if (text && text.length <= 5000 && element.querySelector('li,[role="option"],[role="menuitem"],[role="treeitem"],[class*="option" i],[class*="menu-item" i],[class*="area-item" i]')) roots.add(element);
  }
  // React/Vue 的 portal 根节点本身可能是 static；由实际候选节点向上寻找最小可见控件根，不能只依赖定位样式。
  for (const seed of document.querySelectorAll('[class*="area-item-container" i],[class*="area-text-label" i],[class*="list-item-container" i],[class*="item-text-label" i],[role="option"],[role="treeitem"],[class*="menu-item" i],[class*="option" i]')) {
    if (onlyMoka || target) break;
    if (!(seed instanceof HTMLElement) || !visible(seed) || mokaRelated(seed)) continue;
    let root = seed.parentElement;
    for (let depth = 0; root?.parentElement && depth < 8; depth += 1, root = root.parentElement) {
      if (root.matches('[class*="area-selector-container" i],[class*="constant-main-selector-container" i],[role="listbox"],[role="menu"],[class*="dropdown" i],[class*="popup" i],[class*="popover" i]')) break;
      if (root.querySelectorAll('[class*="area-item-container" i],[role="option"],[role="treeitem"],[class*="menu-item" i],[class*="option" i]').length > 300) break;
    }
    if (root instanceof HTMLElement && visible(root) && !mokaRelated(root) && !['BODY', 'HTML'].includes(root.tagName)) roots.add(root);
  }
  const candidateText = new Map();
  const confirmations = new Set();
  const addSearch = element => {
    if (!(element instanceof HTMLInputElement) || !visible(element) || element.readOnly || element.disabled
      || element.hasAttribute('data-avery-dynamic-search')) return;
    element.setAttribute('data-avery-dynamic-search', '1');
    for (const attribute of ['role', 'label', 'tabindex']) {
      const name = attribute === 'label' ? 'aria-label' : attribute;
      element.setAttribute('data-avery-option-had-' + attribute, element.hasAttribute(name) ? '1' : '0');
      element.setAttribute('data-avery-option-' + attribute, element.getAttribute(name) || '');
    }
    element.setAttribute('role', 'textbox');
    element.setAttribute('aria-label', '__avery_dynamic_search__');
  };
  if (target && roots.size && !/(^|[-_\\s])no-search([-_\\s]|$)/i.test(String(target.className || ''))) {
    const input = target.matches('input') ? target : target.querySelector('input');
    if (input?.matches('input[aria-autocomplete],input[type="search"],input[role="searchbox"],input[aria-label][placeholder],input[data-avery-form-semantic="auxiliary"][placeholder]')) addSearch(input);
  }
  ${MokaOptionEnrichmentScript}
  for (const root of roots) {
    // Moka 只使用已确认的候选行，不能再用通用扫描覆盖其标签或纳入“添加自定义值”。
    if (root.matches(mokaMenu)) continue;
    // 表单容器和导航不能冒充弹层，否则会把“首页”“提交”等误当作目标字段候选。
    if (root.closest('nav,header,footer,[role="navigation"]') || root.querySelector('[data-avery-form-semantic="label"],[data-avery-form-semantic="custom-select"]')) continue;
    // 北森民族等常量选择器采用虚拟列表；目标项未渲染时，后续可通过这个固定搜索入口收窄列表。
    for (const element of root.querySelectorAll('input[placeholder*="搜索"],input[placeholder*="search" i]')) {
      addSearch(element);
    }
    const elements = root.querySelectorAll('[role="option"],[role="menuitem"],[role="treeitem"],li,button,[tabindex],div,span,[class*="option" i],[class*="menu-item" i],[class*="menuitem" i],[class*="cascader-item" i]');
    for (const element of [...elements].slice(0, 500)) {
      if (!(element instanceof HTMLElement) || !visible(element)) continue;
      const text = String(element.innerText || element.textContent || '').replace(/\\s+/g, ' ').trim();
      if (!text || text.length > 80 || element.getAttribute('aria-disabled') === 'true' || element.hasAttribute('disabled')) continue;
      const role = element.getAttribute('role');
      const regionRow = (element.matches('[class*="area-item-container" i]')
          && Boolean(element.querySelector('[class*="area-item-name" i],[class*="icon-container" i]')))
        || (element.matches('[class*="area-item-name" i]')
          && Boolean(element.parentElement?.matches('[class*="area-item-container" i]')))
        || element.matches('[class*="area-text-label" i]');
      // 北森文字 span 的无障碍 ref 点击坐标不稳定；使用它的 area-item-name 父节点承载同一导航动作。
      if (element.matches('[class*="area-text-label" i]')
        && element.parentElement?.matches('[class*="area-item-name" i]')) continue;
      const interactive = element.tagName === 'LI' || element.tagName === 'BUTTON'
        || role === 'option' || role === 'menuitem' || role === 'treeitem'
        || element.hasAttribute('tabindex') || typeof element.onclick === 'function'
        || getComputedStyle(element).cursor === 'pointer' || regionRow;
      if (interactive) candidateText.set(element, text);
    }
    // 地区选择器常把“继续展开”和“选中当前项”拆成文字与无文本单选图标；为后者补上同级文字。
    for (const element of [...root.querySelectorAll('[role="radio"],input[type="radio"],[class*="radio" i],[class*="icon-container" i]')].slice(0, 300)) {
      if (!(element instanceof HTMLElement) || !visible(element)) continue;
      if (String(element.innerText || element.textContent || '').trim()) continue;
      const container = element.closest('[class*="item" i],li');
      const label = String(container?.innerText || container?.textContent || '').replace(/\s+/g, ' ').trim();
      if (!label || label.length > 80) continue;
      candidateText.set(element, label);
    }
    for (const element of [...root.querySelectorAll('button,div,span')].slice(0, 500)) {
      if (!(element instanceof HTMLElement) || !visible(element)) continue;
      const label = String(element.innerText || element.textContent || '').replace(/\s+/g, ' ').trim();
      const disabled = element.hasAttribute('disabled') || element.getAttribute('aria-disabled') === 'true'
        || /(^|[-_\s])(disabled|disable)([-_\s]|$)/i.test(String(element.className || ''));
      if (!disabled && /^(确定|确认|完成)$/.test(label)) {
        candidateText.set(element, label);
        confirmations.add(element);
      }
    }
  }
  const rawCandidates = [...candidateText].map(([element, text]) => ({
    element,
    text,
    selectionControl: !confirmations.has(element) && !String(element.innerText || element.textContent || '').trim(),
  }));
  // 容器和内部文字节点可能同时可点击；地区文字行和无文本单选图标用途不同，必须同时保留。
  const candidates = rawCandidates.filter((candidate, index) => !rawCandidates.some((other, otherIndex) => (
    otherIndex !== index && candidate.element.contains(other.element) && candidate.text === other.text
      && !(other.selectionControl && !candidate.selectionControl)
  )));
  let annotated = 0;
  for (const { element, text, selectionControl } of candidates.slice(0, 300)) {
    element.setAttribute('data-avery-dynamic-option', '1');
    element.setAttribute('data-avery-option-had-role', element.hasAttribute('role') ? '1' : '0');
    element.setAttribute('data-avery-option-role', element.getAttribute('role') || '');
    element.setAttribute('data-avery-option-had-label', element.hasAttribute('aria-label') ? '1' : '0');
    element.setAttribute('data-avery-option-label', element.getAttribute('aria-label') || '');
    element.setAttribute('data-avery-option-had-tabindex', element.hasAttribute('tabindex') ? '1' : '0');
    element.setAttribute('data-avery-option-tabindex', element.getAttribute('tabindex') || '');
    const confirmation = confirmations.has(element);
    // Phoenix Select 会把嵌套 option 从无障碍树折叠为空名称 listitem；button + tabindex 可稳定保留候选名称和 ref。
    // 原生候选按钮的事件委托可能依赖 [role=option]。改成 button 会让失焦先于选择发生。
    if (!element.matches('button[role="option"]')) {
      element.setAttribute('role', confirmation || !selectionControl ? 'button' : 'radio');
      element.setAttribute('tabindex', '0');
    }
    element.setAttribute('aria-label', confirmation ? '__avery_dynamic_confirmation__' : ${JSON.stringify(DynamicOptionPrefix)} + text.slice(0, 120));
    annotated += 1;
  }
  const observed = [...new Set(candidates.filter(candidate => !confirmations.has(candidate.element)).map(candidate => candidate.text.slice(0,120)))];
  const phoenixLists = [...document.querySelectorAll('.phoenix-selectList__list')].filter(visible);
  const settled = phoenixLists.length === 1 && !phoenixLists[0].querySelector('[aria-busy="true"],[role="progressbar"],[class*="loading" i]')
    && !phoenixLists[0].getAnimations({subtree:true}).some(animation => animation.playState === 'running' || animation.pending);
  const confirmedSingleChoice = [...roots].some(root=>root.matches('.constant-main-selector-container')
    && String(root.querySelector('.select-data-num-limit')?.textContent||'').trim()==='1');
  return { roots: roots.size, annotated, scoped:true, settled, selectionMode:confirmedSingleChoice?'single_confirmed':'direct', observedOptions:observed.slice(0,40), optionsTruncated:observed.length>40 };
})()`; }

export const DynamicOptionEnrichmentExpression = DynamicOptionEnrichmentFor();

export const DynamicOptionCleanupExpression = `(() => {
  for (const element of document.querySelectorAll('[data-avery-dynamic-option],[data-avery-dynamic-search]')) {
    if (element.getAttribute('data-avery-option-had-role') === '1') element.setAttribute('role', element.getAttribute('data-avery-option-role') || '');
    else element.removeAttribute('role');
    if (element.getAttribute('data-avery-option-had-label') === '1') element.setAttribute('aria-label', element.getAttribute('data-avery-option-label') || '');
    else element.removeAttribute('aria-label');
    if (element.getAttribute('data-avery-option-had-tabindex') === '1') element.setAttribute('tabindex', element.getAttribute('data-avery-option-tabindex') || '');
    else element.removeAttribute('tabindex');
    for (const attribute of ['data-avery-dynamic-option', 'data-avery-dynamic-search', 'data-avery-option-had-role', 'data-avery-option-role', 'data-avery-option-had-label', 'data-avery-option-label', 'data-avery-option-had-tabindex', 'data-avery-option-tabindex']) element.removeAttribute(attribute);
  }
  return { cleaned: true };
})()`;

/** 读取已由候选检查器标记的可见项；不能把整页按钮、正文或搜索词当成选项回传。 */
export const DynamicOptionObservationExpression = `(() => {
  const labels = [];
  for (const element of document.querySelectorAll('[data-avery-dynamic-option]')) {
    const rect = element.getBoundingClientRect(), style = getComputedStyle(element);
    if (!rect.width || !rect.height || style.visibility === 'hidden' || style.display === 'none') continue;
    const label = String(element.getAttribute('aria-label') || element.innerText || '').replace(/^${DynamicOptionPrefix}/,'').replace(/\\s+/g, ' ').trim();
    if (!label || label.startsWith('__avery_') || /^(确定|确认|完成|取消|关闭)$/.test(label) || labels.includes(label)) continue;
    labels.push(label.slice(0, 120));
    if (labels.length > 40) break;
  }
  return { observedOptions: labels.slice(0, 40), optionsTruncated: labels.length > 40 };
})()`;

/** 只向页面根节点发送取消交互事件；不会点击按钮、提交表单或修改字段值。 */
export const DismissTransientOverlayExpression = `(() => {
  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
  const root = document.documentElement;
  for (const type of ['pointerdown', 'mousedown', 'mouseup', 'click']) root.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 1, clientY: 1 }));
  return { dismissed: true };
})()`;

export function DynamicOptionMatch(
  data: Record<string, any>,
  fieldKey: string,
  desiredValue: string,
  visitedActions: Set<string>,
  exactOnly = false,
): { ref: string; label: string; complete: boolean; role: string; actionKey: string } | undefined {
  const refs = data?.refs && typeof data.refs === 'object' ? data.refs as Record<string, Record<string, unknown>> : {};
  const clickable = new Set<string>();
  const snapshot = String(data?.snapshot ?? '');
  for (const match of snapshot.matchAll(/\[[^\]\r\n]*\bref=(e\d+)\b[^\]\r\n]*\][^\r\n]*\bclickable\b/g)) clickable.add(match[1]);
  const normalizeOption = (value: unknown) => NormalizeFormOption(fieldKey, value);
  const desired = normalizeOption(desiredValue);
  const regionField = ['nativePlace', 'residence', 'hukou', 'targetProvince', 'targetCity'].includes(fieldKey);
  const geographic = (value: string) => value.replace(/特别行政区|自治区|省|市|区|县|[\/><>,，]/g, '');
  const desiredGeographic = geographic(desired);
  const candidates: Array<{ ref: string; label: string; score: number; complete: boolean; role: string; actionKey: string }> = [];
  for (const [rawRef, metadata] of Object.entries(refs)) {
    const role = String(metadata?.role ?? '').toLowerCase();
    const rawName = String(metadata?.name ?? '');
    // 生产快照必须来自当前候选观察器，正文里的同名按钮不能冒充下拉选项。
    if (data.optionObservation?.scoped === true && !rawName.startsWith(DynamicOptionPrefix)) continue;
    const label = (rawName.startsWith(DynamicOptionPrefix) ? rawName.slice(DynamicOptionPrefix.length) : rawName).replace(/\s+/g, ' ').trim().slice(0, 120);
    const normalized = normalizeOption(label);
    if (!normalized || normalized.length > 80 || /^(请选择|请输入|确定|取消|关闭)$/.test(normalized)) continue;
    // 这些枚举只接受确切同义项，不能把“非全日制”或不同周期凭子串相似选中。
    if (['educationType', 'availability'].includes(fieldKey) && normalized !== desired) continue;
    if (exactOnly && normalized !== desired) continue;
    // 浏览器快照可能沿用标记前的可访问性角色，因此已补为 option 的原生 li 仍会回报 listitem。
    if (!clickable.has(rawRef.replace(/^@/, '')) && !['button', 'option', 'listitem', 'menuitem', 'treeitem', 'radio'].includes(role)) continue;
    const actionKey = `${role}:${normalized}`;
    if (visitedActions.has(actionKey)) continue;
    const normalizedGeographic = geographic(normalized);
    let score = 0;
    let complete = false;
    if (normalized === desired) { score = 100; complete = true; }
    else if (regionField && normalizedGeographic && normalizedGeographic === desiredGeographic) { score = 95; complete = true; }
    else if (regionField && normalizedGeographic.length >= 2 && desiredGeographic.endsWith(normalizedGeographic)) { score = 90; complete = true; }
    // 只有地区允许逐层导航，普通枚举和学校名称不能靠子串猜测；学历也不能推导学位。
    else if (regionField && normalizedGeographic.length >= 2 && desiredGeographic.startsWith(normalizedGeographic)) score = 75;
    // 北森地区级联的中间层圆点只会选中当前级，不能展开下一级；仅允许在目标末级使用。
    if (score && !(regionField && role === 'radio' && !complete)) {
      candidates.push({ ref: `@${rawRef.replace(/^@/, '')}`, label, score, complete, role, actionKey });
    }
  }
  // 中间层点文字展开，来源要求的最终层优先点圆点选中；点城市文字可能只展开区县而不选中城市。
  const actionPriority = (candidate: typeof candidates[number]) => candidate.role === 'radio'
    ? (regionField && candidate.complete) || data.optionObservation?.selectionMode === 'single_confirmed' ? 3 : 0 : 2;
  candidates.sort((left, right) => right.score - left.score
    || actionPriority(right) - actionPriority(left)
    || left.label.length - right.label.length);
  if (!candidates.length) return undefined;
  const best = candidates[0];
  const tied = candidates.find((candidate) => candidate.score === best.score && NormalizeFormLabel(candidate.label) !== NormalizeFormLabel(best.label));
  return tied ? undefined : best;
}

export function DynamicSearchMatch(data: Record<string, any>): { ref: string } | undefined {
  const refs = data?.refs && typeof data.refs === 'object' ? data.refs as Record<string, Record<string, unknown>> : {};
  const matches = Object.entries(refs).flatMap(([rawRef, metadata]) => {
    const role = String(metadata?.role ?? '').toLowerCase();
    const label = String(metadata?.name ?? '').replace(/\s+/g, ' ').trim();
    return role === 'textbox' && label === '__avery_dynamic_search__'
      ? [{ ref: `@${rawRef.replace(/^@/, '')}` }]
      : [];
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export function DynamicConfirmationMatch(data: Record<string, any>): { ref: string; label: string } | undefined {
  const refs = data?.refs && typeof data.refs === 'object' ? data.refs as Record<string, Record<string, unknown>> : {};
  const clickable = new Set<string>();
  const snapshot = String(data?.snapshot ?? '');
  for (const match of snapshot.matchAll(/\[[^\]\r\n]*\bref=(e\d+)\b[^\]\r\n]*\][^\r\n]*\bclickable\b/g)) clickable.add(match[1]);
  const matches = Object.entries(refs).flatMap(([rawRef, metadata]) => {
    const label = String(metadata?.name ?? '').replace(/\s+/g, ' ').trim();
    const role = String(metadata?.role ?? '').toLowerCase();
    if (label !== '__avery_dynamic_confirmation__' && !/^(确定|确认|完成)$/.test(label)) return [];
    if (!clickable.has(rawRef.replace(/^@/, '')) && !['button', 'option', 'listitem', 'menuitem'].includes(role)) return [];
    return [{ ref: `@${rawRef.replace(/^@/, '')}`, label }];
  });
  return matches.length === 1 ? matches[0] : undefined;
}
