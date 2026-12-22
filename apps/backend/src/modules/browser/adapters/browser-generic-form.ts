/** 无站点配置时按实际控件关联取业务标题，避免从整个区块借用相邻字段的文字。 */
export const FormLabelScript = `
  const fieldControlSelector = 'input:not([type="hidden"]),textarea,select,[contenteditable="true"],[role="combobox"],[aria-haspopup="listbox"]';
  const fieldTitleSelector = 'label,[class*="label" i],[class*="title" i],dt,th';
  const formSelectTrigger = '[role="combobox"],[aria-haspopup="listbox"],[aria-haspopup="true"][class*="select" i]';
  const fieldItemSelector = '[class*="form-item" i],[class*="formitem" i],[class*="field" i],tr,dd';
  const formNavigationSelector = 'nav,header,footer,[role="navigation"],[role="search"],[role="listbox"],[role="menu"]';
  const fieldText = (element) => String(element?.innerText ?? element?.textContent ?? '').replace(/\\s+/g, ' ').trim();
  const visibleFormControl = (element) => {
    if (!(element instanceof HTMLElement) || element.closest('[hidden],[inert],[aria-hidden="true"]')) return false;
    const style = getComputedStyle(element);
    return style.visibility === 'visible' && Number(style.opacity || 1) > 0 && element.getClientRects().length > 0;
  };
  const fieldTitle = (candidate, control) => {
    if (!(candidate instanceof HTMLElement) || candidate === control || candidate.matches(fieldControlSelector)) return false;
    if (candidate instanceof HTMLLabelElement && candidate.control && candidate.control !== control && !control.contains(candidate.control)) return false;
    if ([...candidate.querySelectorAll(fieldControlSelector)].some(other => other !== control && !other.contains(control) && !control.contains(other))) return false;
    const value = fieldText(candidate);
    return value.length > 0 && value.length <= 180 && !/^[*＊:：\\s]+$/.test(value);
  };
  const formLabelNodes = (control) => {
    const referenced = (control.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean)
      .map(id => document.getElementById(id)).filter(candidate => fieldTitle(candidate, control));
    if (referenced.length) return referenced;
    // ATSX 的复合日期共享同一业务标题；内部占位符和意向城市提示不是未填写标签。
    const atsxTitle=control.closest('.atsx-form-item')?.querySelector(':scope > .atsx-form-item-label > label');
    if(atsxTitle instanceof HTMLElement && !atsxTitle.querySelector(fieldControlSelector))return [atsxTitle];
    // Phoenix 复合输入中的国家区号和证件类型各有 label，字段标题必须优先取本行标题。
    const row = control.closest('.form-item');
    const rowTitle = row?.querySelector(':scope > .form-item__title > .form-item__text');
    if (rowTitle && fieldTitle(rowTitle, control)) return [rowTitle];
    const input = control.matches(formSelectTrigger) && !control.matches('input,select') ? control.querySelector('input') : null;
    const associated = Array.from(control.labels || input?.labels || []).filter(candidate => fieldTitle(candidate, control));
    if (associated.length) return associated.slice(0, 1);
    let branch = control;
    for (let depth = 0; branch.parentElement && depth < 5; depth += 1, branch = branch.parentElement) {
      const parent = branch.parentElement;
      if (parent.matches('body,html') || parent.closest(formNavigationSelector)) break;
      const sibling = branch.previousElementSibling;
      if (sibling?.matches(fieldTitleSelector) && fieldTitle(sibling, control)) return [sibling];
      // 无语义的相邻 span/div 仅在独立字段行内使用，禁止越过同级控件或标题区块。
      if ([...parent.querySelectorAll(fieldControlSelector)].some(other => other !== control && !other.contains(control) && !control.contains(other))) break;
      if (sibling?.matches('span,div,p') && fieldTitle(sibling, control)) return [sibling];
      if (parent.matches(fieldItemSelector)) {
        const titles = [...parent.querySelectorAll(':scope > :is(' + fieldTitleSelector + ')')]
          .filter(candidate => fieldTitle(candidate, control));
        if (titles.length === 1) return titles;
      }
    }
    return [];
  };
  const formLabelText = (element) => formLabelNodes(element).map(label => {
    // 栏目标题与帮助链接位于同一 label 时，帮助文案不参与字段匹配。
    const help = 'a,[role="tooltip"],[class*="hint" i],[class*="tips" i],[class*="help-text" i]';
    const omitted=help+','+fieldControlSelector;
    if (!label.querySelector(omitted)) return fieldText(label);
    const title = label.cloneNode(true);
    title.querySelectorAll(omitted).forEach(element => element.remove());
    return fieldText(title) || fieldText(label);
  }).join(' ').slice(0, 180);
  const formPrompt = value => /^(?:\\s*[-–—]*\\s*)(?:请(?:输入|选择|填写|上传).*|(?:please\\s+)?(?:select|choose|enter)(?:\\s+(?:an?|one|your|the|\\.{1,3})\\b.*)?(?:\\.{1,3})?)[\\s.。…-]*$/i.test(value);
  const fieldPlaceholder = (element) => String(element.getAttribute('placeholder') || element.getAttribute('aria-placeholder') || '').trim();
  const selectValue = (element) => [...element.selectedOptions]
    .filter(option => option.value.trim() && !formPrompt(option.text.trim())).map(option => option.value).join(' ');
  const excludedFormInput = element => element.matches('input:is([type="hidden"],[type="password"],[type="submit"],[type="reset"],[type="button"],[type="image"],[type="search"]:not([role="combobox"]))')
    || Boolean(element.closest(formNavigationSelector));
`;

/** 用控件的实际展示值区分已提交选项与临时搜索词。 */
export const GenericFormValueScript = `
  const genericCustomValue = (element) => {
    const placeholder = fieldPlaceholder(element);
    const selectionSelector = '[class*="selected-value" i],[class*="selection-item" i],[class*="select-value" i]';
    const selected = element.querySelector(selectionSelector);
    const display = selected ? fieldText(selected)
      : element.getAttribute('aria-expanded') === 'true' ? ''
      : element.matches('input') ? element.value
      : fieldText(element) || element.querySelector('input[readonly]')?.value || '';
    return display.trim() === placeholder || formPrompt(display) ? '' : display.trim();
  };
`;

/** 双输入日期浮层必须提供两个兼容格式的编辑器及独立的确认按钮。 */
export const GenericDateRangeEditorExpression = `(() => {
  ${FormLabelScript}
  const inputSelector = 'input[placeholder]:not([readonly]):not([disabled])';
  const formatOf = input => fieldPlaceholder(input).toUpperCase().replace(/\\s/g, '').match(/^YYYY([-/])MM(?:\\1DD)?$/)?.[0];
  const isEditor = input => visibleFormControl(input) && formatOf(input);
  const confirmationSelector = 'button,[role="button"]';
  const isConfirm = element => visibleFormControl(element) && /^(?:OK|Confirm|确定|确认)$/i.test(fieldText(element))
    && !(element instanceof HTMLButtonElement && element.type === 'submit' && element.form);
  const pairs = new Map();
  for (const input of document.querySelectorAll(inputSelector)) {
    if (!isEditor(input)) continue;
    let container = input.parentElement;
    for (let depth = 0; container && depth < 8 && !container.matches('body,html,form'); depth += 1, container = container.parentElement) {
      const editors = [...container.querySelectorAll(inputSelector)].filter(isEditor);
      if (editors.length > 2) break;
      if (editors.length !== 2 || formatOf(editors[0]) !== formatOf(editors[1])) continue;
      const confirms = [...container.querySelectorAll(confirmationSelector)].filter(isConfirm);
      if (confirms.length === 1) {
        pairs.set(container, { editors, confirm: confirms[0], format: formatOf(editors[0]) });
        break;
      }
    }
  }
  if (pairs.size !== 1) return null;
  const { editors, confirm, format } = pairs.values().next().value;
  for (const [element, label] of [[editors[0], '__avery_range_start__'], [editors[1], '__avery_range_end__'], [confirm, '__avery_range_confirm__']]) {
    element.setAttribute('data-avery-date-editor', '1');
    for (const attribute of ['aria-label', 'role']) {
      const suffix = attribute === 'aria-label' ? 'label' : 'role';
      element.setAttribute('data-avery-date-had-' + suffix, element.hasAttribute(attribute) ? '1' : '0');
      element.setAttribute('data-avery-date-original-' + suffix, element.getAttribute(attribute) || '');
    }
    element.setAttribute('aria-label', label);
  }
  return format;
})()`;

/** 仅改变当前页的显示。每次根据实际回读重算，标记属性与快照语义的生命周期分开。 */
export const FormMissingMarkerScript = `
  const markEmptyFormFields = (values, review) => {
    const marker = 'data-avery-unfilled-field';
    const pendingMarker = 'data-avery-confirmation-field';
    const controls = new Set(document.querySelectorAll('[data-avery-form-semantic]:not([data-avery-form-semantic="auxiliary"])'));
    const identities = window.__averyFormIdentities;
    const byIdentity = new Map(values.map(entry => [entry.nodeIdentity, entry]));
    const verifiedByIdentity = review === undefined ? undefined : new Map(review.verified.map(entry=>[entry.nodeIdentity,entry]));
    const pendingByIdentity = new Map((review?.pending||[]).map(entry=>[entry.nodeIdentity,entry]));
    const skippedByIdentity = new Map((review?.referenceSkipped||[]).map(entry=>[entry.nodeIdentity,entry]));
    const verified = control => {
      if (!verifiedByIdentity) return true;
      const identity=identities?.nodes.get(control), current=byIdentity.get(identity), expected=verifiedByIdentity.get(identity);
      return expected && current && expected.value===current.value
        && (!expected.selectionToken || expected.selectionToken===current.selectionProof?.token);
    };
    const unfilled = new Set();
    const pending = new Set();
    let unfilledFieldCount = 0;
    let pendingConfirmationCount=0, referenceSkippedFieldCount=0;
    const reviewedRadios = new Set();
    const highlightTitle=control=>{
      const atsx=control.closest('.atsx-form-item')?.querySelector(':scope > .atsx-form-item-label');
      return visibleFormControl(atsx)?atsx:formLabelNodes(control).find(visibleFormControl)||control;
    };
    for (const control of controls) {
      if (excludedFormInput(control) || control.matches('input[type="file"]') || !visibleFormControl(control)
        || control.matches(':disabled,[readonly],[aria-disabled="true"],[aria-readonly="true"]')) continue;
      const value = byIdentity.get(identities?.nodes.get(control))?.value;
      if (value === undefined) continue;
      const identity=identities?.nodes.get(control);
      const pendingValue=pendingByIdentity.get(identity), skippedValue=skippedByIdentity.get(identity);
      if(pendingValue && pendingValue.value===value){
        pending.add(highlightTitle(control));pendingConfirmationCount++;continue;
      }
      if(skippedValue && skippedValue.value===value){referenceSkippedFieldCount++;continue;}
      if (control.matches('input[type="radio"]') && control.name) {
        if (reviewedRadios.has(control)) continue;
        const root = control.form || document;
        const peers = [...root.querySelectorAll('input[type="radio"]')]
          .filter(peer => peer.name === control.name && peer.form === control.form);
        for (const peer of peers) reviewedRadios.add(peer);
        if (peers.some(peer => peer.checked && verified(peer))) continue;
        const legend = control.closest('fieldset')?.querySelector(':scope > legend');
        unfilled.add(visibleFormControl(legend) ? legend : highlightTitle(control));
      } else {
        const choice = control.matches('input[type="checkbox"],input[type="radio"]');
        if ((choice ? value === 'true' : value.trim()) && verified(control)) continue;
        unfilled.add(highlightTitle(control));
      }
      unfilledFieldCount += 1;
    }
    for (const element of document.querySelectorAll('[' + marker + ']')) {
      if (!unfilled.has(element)) element.removeAttribute(marker);
    }
    for (const element of document.querySelectorAll('[' + pendingMarker + ']')) {
      if (!pending.has(element)) element.removeAttribute(pendingMarker);
    }
    if (unfilled.size || pending.size) {
      // 构造样式表避免覆盖招聘站的行内样式，也支持禁止内联样式的 CSP。
      const sheet = window.__averyUnfilledFieldSheet || new CSSStyleSheet();
      sheet.replaceSync('[' + marker + '="label"] { background-color: rgba(255, 0, 0, 0.30) !important; }'
        + '[' + marker + '="control"] { outline: 2px solid #dc2626 !important; outline-offset: 1px; }'
        + '[' + pendingMarker + '] { background-color: rgba(255, 193, 7, 0.22) !important; }'
        + '[' + pendingMarker + ']::after { content: "待确认"; color: #946200; font-size: 12px; margin-left: 6px; }');
      if(!window.__averyUnfilledFieldSheet)document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      window.__averyUnfilledFieldSheet = sheet;
    }
    for (const element of unfilled) {
      element.setAttribute(marker, controls.has(element) ? 'control' : 'label');
    }
    for (const element of pending)element.setAttribute(pendingMarker,controls.has(element)?'control':'label');
    return { unfilledFieldCount,pendingConfirmationCount,referenceSkippedFieldCount,
      unresolvedFieldCount:unfilledFieldCount+pendingConfirmationCount+referenceSkippedFieldCount };
  };
`;
