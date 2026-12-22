import { FormFieldAliases } from '../domain/form-catalog';
import { EncodedFormFieldPrefix } from '../domain/form-markers';
import { NormalizeFormLabel } from '../domain/form-values';
import { BrowserDateAdapterSelectionScript } from './browser-date-adapters';
import { FeishuSelectEnrichmentScript, FeishuSelectValueScript } from './browser-feishu-form';
import { FormLabelScript, FormMissingMarkerScript, GenericFormValueScript } from './browser-generic-form';
import { MokaFormEnrichmentScript, MokaFormValueScript } from './browser-moka-form';
import { RegionSelectionProofScript } from './browser-region-proof';
import type { FormHighlightReview, FormFillOperation } from '../domain/form-model';

export const FormSemanticEnrichmentExpression = (() => {
  const aliases = [...new Set(FormFieldAliases.flatMap(([, values]) => values))]
    .sort((left, right) => NormalizeFormLabel(right).length - NormalizeFormLabel(left).length);
  const fieldAliases = Object.fromEntries(FormFieldAliases);
  const sectionAnchors = {
    personal: ['name', 'phone', 'email', 'idNumber', 'gender', 'birthDate'],
    education: ['school', 'major', 'educationType', 'degreeLevel', 'degree'],
    work: ['company', 'position', 'department', 'companyNature', 'workDescription'],
    project: ['projectName', 'projectRole', 'projectDescription', 'projectResponsibility'],
    campus: ['campusName','campusDescription'],
    language: ['languageName','languageProficiency'],
    preference: ['targetRole', 'targetProvince', 'targetCity', 'salary', 'availability', 'workMode'],
  };
  return `(() => {
    ${BrowserDateAdapterSelectionScript}
    ${FeishuSelectValueScript}
    ${FormLabelScript}
    ${GenericFormValueScript}
    const aliases = ${JSON.stringify(aliases)};
    const fieldAliases = ${JSON.stringify(fieldAliases)};
    const sectionAnchors = ${JSON.stringify(sectionAnchors)};
    const sectionNames = { personal: '个人信息', education: '教育经历', work: '工作经历', project: '项目经历', campus:'校园实践', language:'语言能力', preference: '求职意向', reference: '资料证明人' };
    const controlSelector = 'input,textarea,select,[contenteditable="true"],[role="combobox"],[aria-haspopup="listbox"]';
    const normalize = (value) => String(value || '').toLowerCase()
      .replace(/[\\s_\\-—–·:：()（）[\\]【】*＊✱]/g, '')
      .replace(/必填/g, '');
    const genericNames = new Set(['', '请输入', '请选择', '请填写', 'pleaseenter', 'pleaseselect']);
    const canonicalLabel = (value) => {
      const normalized = normalize(value);
      if (!normalized || normalized.length > 80) return '';
      for (const alias of aliases) {
        const normalizedAlias = normalize(alias);
        if (normalized === normalizedAlias
          || normalized === normalizedAlias + '请输入'
          || normalized === normalizedAlias + '请选择'
          || (normalizedAlias.length >= 2 && normalized.includes(normalizedAlias))) return alias;
      }
      return '';
    };
    const text = (element) => String(element?.innerText || element?.textContent || '').replace(/\\s+/g, ' ').trim();
    const sectionLabel = (value) => {
      const normalized = normalize(value);
      if (!normalized || normalized.length > 40) return '';
      if (/^(?:资料证明人|证明人|推荐人|references?|referees?)$/.test(normalized)) return 'reference';
      const sections = [
        ['个人信息', ['个人信息', '基本信息', 'personalinformation', 'basicinformation']],
        ['教育经历', ['教育经历', '教育背景', 'educationexperience', 'educationbackground']],
        ['工作经历', ['工作经历', '任职经历', '工作经验', 'workexperience', 'employmentexperience']],
        ['项目经历', ['项目经历', '项目经验', 'projectexperience']],
        ['语言能力', ['语言能力', '语言技能', 'languageskills', 'languageability']],
        ['校园实践', ['在校实践', '校园实践', '校园经历', 'campusexperience']],
        ['求职意向', ['求职意向', '职业意向', '求职偏好', 'jobintention', 'jobpreference']],
      ];
      const matches = sections.filter(([, values]) => values.some((candidate) => normalized.includes(normalize(candidate))));
      const codes = { '个人信息': 'personal', '教育经历': 'education', '工作经历': 'work', '项目经历': 'project', '校园实践':'campus', '语言能力':'language', '求职意向': 'preference' };
      return matches.length === 1 ? codes[matches[0][0]] || '' : '';
    };
    const explicitLabel = (element) => {
      const labelledBy = element.getAttribute('aria-labelledby');
      if (labelledBy) {
        const value = labelledBy.split(/\\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ');
        const matched = canonicalLabel(value);
        if (matched) return matched;
      }
      if (element.id) {
        const label = document.querySelector('label[for="' + CSS.escape(element.id) + '"]');
        const matched = canonicalLabel(text(label));
        if (matched) return matched;
      }
      return canonicalLabel(text(element.closest('label')));
    };
    const nearbyLabel = (element) => {
      let branch = element;
      for (let depth = 0; branch?.parentElement && depth < 10; depth += 1) {
        let sibling = branch.previousElementSibling;
        for (let distance = 0; sibling && distance < 3; distance += 1, sibling = sibling.previousElementSibling) {
          if (!sibling.querySelector('input,textarea,select,[contenteditable="true"]')) {
            const matched = canonicalLabel(text(sibling));
            if (matched) return matched;
          }
        }
        const parent = branch.parentElement;
        const labelledChildren = parent.querySelectorAll(':scope > label, :scope > [class*="label" i]');
        for (const candidate of labelledChildren) {
          if (candidate !== branch && !candidate.contains(element)) {
            const matched = canonicalLabel(text(candidate));
            if (matched) return matched;
          }
        }
        branch = parent;
      }
      return '';
    };
    const rawExplicitLabel = (element) => {
      const labelledBy = element.getAttribute('aria-labelledby');
      if (labelledBy) {
        const value = labelledBy.split(/\\s+/).map((id) => document.getElementById(id)?.textContent || '').join(' ');
        if (text({ textContent: value })) return text({ textContent: value }).slice(0, 180);
      }
      if (element.id) {
        const value = text(document.querySelector('label[for="' + CSS.escape(element.id) + '"]'));
        if (value) return value.slice(0, 180);
      }
      // 北森的手机区号、证件类型位于内部 label 中，业务标题在外层独立行；不能取辅助选项作字段名。
      if (dateAdapterFor(element) === 'beisen') {
        for (let row = element.parentElement, depth = 0; row && depth < 7; row = row.parentElement, depth += 1) {
          const title = row.querySelector(':scope > .form-item__title > .form-item__text');
          if (title) return text(title).slice(0, 180);
        }
      }
      const wrapped = text(element.closest('label'));
      if (wrapped) return wrapped.slice(0, 180);
      // ATS 常用相邻标题而非 label[for]；保留原始业务标题，即使尚无规范字段别名。
      const item = element.closest('.form-item') || element.closest('[class*="formItem"],[class*="form-item"]');
      return text(item?.querySelector(':scope > [class*="title" i],:scope > label,:scope > [class*="label" i]')).slice(0, 180);
    };
    const canonicalKey = (value) => {
      const matched = canonicalLabel(value);
      const normalized = normalize(matched);
      if (!normalized) return '';
      for (const [key, values] of Object.entries(fieldAliases)) {
        if (values.some((candidate) => normalize(candidate) === normalized)) return key;
      }
      return '';
    };
    const genericLabel = (element) => {
      const placeholder = fieldPlaceholder(element).replace(/^(?:请(?:输入|选择|填写|上传)|(?:please\\s+)?(?:enter|select|choose)\\s+(?:your\\s+|the\\s+)?)/i, '').trim();
      const metadataLabel = [element.getAttribute('autocomplete')?.trim().split(/\\s+/).at(-1), element.getAttribute('name'), element.id]
        .find(value => value && aliases.some(alias => normalize(alias) === normalize(value)));
      const ariaLabel = element.getAttribute('aria-label')?.trim();
      const group = element.matches('input:not([readonly])') && !element.closest(formSelectTrigger)
        ? element.closest('[class*="form-item" i],[class*="formitem" i],fieldset,tr,dd') : null;
      const phoneGroup = group && [...group.querySelectorAll(formSelectTrigger)].some(trigger => /^\\+\\d{1,4}$/.test(fieldText(trigger)));
      const phoneLabel = phoneGroup && [...group.querySelectorAll('label')].map(fieldText).find(title => canonicalKey(title) === 'phone');
      return formLabelText(element) || phoneLabel || (ariaLabel && !formPrompt(ariaLabel) ? ariaLabel : '')
        || (placeholder && !/^(?:an? option|one|[.。…-]+)$/i.test(placeholder) && !formPrompt(placeholder) ? placeholder : '') || metadataLabel || '';
    };
    const anchorSection = (key) => {
      for (const [section, keys] of Object.entries(sectionAnchors)) {
        if (keys.includes(key)) return section;
      }
      return '';
    };
    const visibleForContext = (element) => {
      if (!(element instanceof HTMLElement)) return false;
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0
        && rect.width > 0 && rect.height > 0;
    };
    const excludedContextRoot = (element) => !element
      || ['HTML', 'BODY'].includes(element.tagName)
      || Boolean(element.closest('nav,header,footer,[role="navigation"]'))
      || ['dialog', 'alertdialog'].includes(String(element.getAttribute('role') || '').toLowerCase())
      || /(^|[-_\\s])(modal|popup|popover|tooltip|overlay)([-_\\s]|$)/i.test(String(element.className || ''));
    const contextLabel = (element) => [
      rawExplicitLabel(element),
      element.getAttribute('aria-label'),
      element.getAttribute('placeholder'),
      element.getAttribute('name'),
      element.id,
      nearbyLabel(element),
    ].map(canonicalLabel).find(Boolean) || '';
    const structuralEntries = [...document.querySelectorAll(controlSelector)]
      .filter((element) => !element.closest('nav,header,footer,[role="navigation"]'))
      .filter((element) => !element.closest(dateAdapters.feishu.popup))
      .map((element) => {
        const label = contextLabel(element);
        const key = canonicalKey(label);
        return { element, label, key, anchor: anchorSection(key) };
      })
      .filter((entry) => entry.label);
    const contextEntries = structuralEntries.filter((entry) => visibleForContext(entry.element));
    const controlCounts = new WeakMap();
    const visibleControlCount = (root) => {
      if (!controlCounts.has(root)) controlCounts.set(root, [...root.querySelectorAll(controlSelector)].filter(visibleForContext).length);
      return controlCounts.get(root);
    };
    // 缓存只活在本次同步扫描内；不跨事件循环复用，异步加载或经历重排仍会完整重算。
    const contextEntriesCache = new WeakMap(), structuralEntriesCache = new WeakMap();
    const entriesWithin = (root) => {
      if (!contextEntriesCache.has(root)) contextEntriesCache.set(root, contextEntries.filter((entry) => root === entry.element || root.contains(entry.element)));
      return contextEntriesCache.get(root);
    };
    const structuralEntriesWithin = (root) => {
      if (!structuralEntriesCache.has(root)) structuralEntriesCache.set(root, structuralEntries.filter((entry) => root === entry.element || root.contains(entry.element)));
      return structuralEntriesCache.get(root);
    };
    const unique = (values, limit) => [...new Set(values.map((value) => String(value || '').replace(/\\s+/g, ' ').trim()).filter(Boolean))].slice(0, limit);
    const explicitSectionsWithin = (root) => unique([
      ...(root.getAttribute('aria-labelledby') || '').split(/\\s+/).map((id) => sectionLabel(text(document.getElementById(id)))),
      ...[...root.querySelectorAll(':scope > legend,:scope > h1,:scope > h2,:scope > h3,:scope > h4,:scope > h5,:scope > h6,:scope > [class*="title" i],:scope > [class*="header" i]')]
        .map((heading) => sectionLabel(text(heading))),
      ...[...root.querySelectorAll(':scope > :is(header,div) > :is(h1,h2,h3,h4,h5,h6,[role="heading"])')]
        .map((heading) => sectionLabel(text(heading))),
    ], 5);
    const precedingSection = (root) => {
      let sibling = root.previousElementSibling;
      for (let distance = 0; sibling && distance < 8; distance += 1, sibling = sibling.previousElementSibling) {
        if (visibleControlCount(sibling) > 0) break;
        const section = sectionLabel(text(sibling)) || sectionLabel(text(sibling.querySelector('legend,h1,h2,h3,h4,h5,h6,[class*="title" i],[class*="header" i]')));
        if (section) return section;
      }
      return '';
    };
    const inferredSection = (entries) => {
      const keysBySection = new Map();
      for (const entry of entries) {
        if (!entry.anchor) continue;
        const keys = keysBySection.get(entry.anchor) || new Set();
        keys.add(entry.key);
        keysBySection.set(entry.anchor, keys);
      }
      const ranked = [...keysBySection.entries()].sort((left, right) => right[1].size - left[1].size);
      if ((ranked[0]?.[1].size || 0) < 2 || ranked[0]?.[1].size === ranked[1]?.[1].size) return '';
      return ranked[0][0];
    };
    const formItemOf = (element) => {
      const explicit = element.closest('label,fieldset,[class*="form-item" i],[class*="formitem" i],[class*="field" i],[class*="row" i]');
      if (explicit && !excludedContextRoot(explicit) && visibleControlCount(explicit) <= 20) return explicit;
      let current = element.parentElement;
      let fallback = current;
      for (let depth = 0; current && depth < 8 && !excludedContextRoot(current); depth += 1, current = current.parentElement) {
        const count = visibleControlCount(current);
        if (count > 20) break;
        if (count <= 3) fallback = current;
        if (count <= 3 && canonicalLabel(text(current))) return current;
      }
      return fallback || element;
    };
    const blockOf = (item) => {
      let current = item;
      let inferred;
      const semanticContainer = item.closest('section,fieldset,[role="group"]');
      for (let depth = 0; current && depth < 18 && !excludedContextRoot(current); depth += 1, current = current.parentElement) {
        const controlCount = visibleControlCount(current);
        if (controlCount > 60) break;
        const explicitSections = explicitSectionsWithin(current);
        if (explicitSections.length === 1) return { root: current, section: explicitSections[0], heading: sectionNames[explicitSections[0]] || '' };
        if (explicitSections.length > 1) continue;
        const preceding = precedingSection(current);
        if (preceding) return { root: current, section: preceding, heading: sectionNames[preceding] || '' };
        const section = inferredSection(entriesWithin(current));
        if (section && !inferred) inferred = { root: current, section, heading: sectionNames[section] || '' };
      }
      return inferred && semanticContainer?.contains(inferred.root) && visibleControlCount(semanticContainer) <= 60
        ? { ...inferred, root: semanticContainer } : inferred;
    };
    const orderedIndex = (element, entries) => {
      const direct = entries.findIndex((entry) => entry.element === element || entry.element.contains(element) || element.contains(entry.element));
      if (direct >= 0) return direct;
      return entries.findIndex((entry) => Boolean(element.compareDocumentPosition(entry.element) & Node.DOCUMENT_POSITION_FOLLOWING));
    };
    const fallbackContext = (element) => {
      const index = orderedIndex(element, contextEntries);
      if (index < 0) return undefined;
      const collectDirection = (step) => {
        const entries = [];
        let firstAnchor = '';
        for (let offset = 1; offset <= 6; offset += 1) {
          const entry = contextEntries[index + step * offset];
          if (!entry) break;
          if (entry.anchor && firstAnchor && entry.anchor !== firstAnchor) break;
          if (entry.anchor && !firstAnchor) firstAnchor = entry.anchor;
          entries.push(entry);
        }
        return step < 0 ? entries.reverse() : entries;
      };
      const before = collectDirection(-1);
      const after = collectDirection(1);
      const beforeSection = [...before].reverse().find((entry) => entry.anchor)?.anchor || '';
      const afterSection = after.find((entry) => entry.anchor)?.anchor || '';
      if (beforeSection && afterSection && beforeSection !== afterSection) return undefined;
      const entries = [...before, ...contextEntries.slice(index, index + 1), ...after];
      const section = inferredSection(entries);
      return section ? { root: undefined, section, heading: sectionNames[section] || '', entries } : undefined;
    };
    const blockSignature = (root, section) => [...new Set(structuralEntriesWithin(root)
      .filter((entry) => !entry.anchor || entry.anchor === section)
      .map((entry) => entry.key).filter(Boolean))].sort().join('|');
    const repeatedRecord = (block, item) => {
      let root = item;
      for (let depth = 0; root?.parentElement && root !== block.root && block.root.contains(root) && depth < 14; depth += 1, root = root.parentElement) {
        const signature = blockSignature(root, block.section);
        if (signature.split('|').length < 2) continue;
        const peers = [...root.parentElement.children].filter((candidate) => !excludedContextRoot(candidate)
          && blockSignature(candidate, block.section) === signature);
        if (peers.length > 1) return { root, index: peers.indexOf(root) };
      }
      return undefined;
    };
    const elementContextCache = new WeakMap();
    const contextOf = (element) => {
      if (elementContextCache.has(element)) return elementContextCache.get(element);
      const item = formItemOf(element);
      const resolved = blockOf(item) || fallbackContext(element);
      const blockEntries = resolved?.root ? entriesWithin(resolved.root) : resolved?.entries || [];
      const index = orderedIndex(element, blockEntries);
      const itemLabels = entriesWithin(item).map((entry) => entry.label);
      const surroundingLabels = blockEntries.map((entry) => entry.label);
      const record = resolved?.root ? repeatedRecord(resolved, item) : undefined;
      // 北森把一条经历拆成多个 form-part；ux-standard-form 才是名称、日期和描述的共同记录边界。
      const beisenRecord = matchedAdapters.includes('beisen') ? element.closest('.ux-standard-form') : null;
      const beisenSection = beisenRecord ? inferredSection(structuralEntriesWithin(beisenRecord)) : '';
      const beisenPeers = beisenSection ? [...document.querySelectorAll('.ux-standard-form')].filter(root => inferredSection(structuralEntriesWithin(root)) === beisenSection) : [];
      const context = {
        x: unique([...itemLabels, ...surroundingLabels], 8),
        r: index > 0 ? unique(blockEntries.slice(Math.max(0, index - 4), index).map((entry) => entry.label), 4) : [],
        f: index >= 0 ? unique(blockEntries.slice(index + 1, index + 5).map((entry) => entry.label), 4) : [],
        s: String(resolved?.section || '').replace(/\\s+/g, ' ').trim().slice(0, 180),
        g: String(resolved?.heading || '').replace(/\\s+/g, ' ').trim().slice(0, 180),
        o: beisenSection ? beisenPeers.indexOf(beisenRecord) : record && record.index >= 0 ? record.index : undefined,
        recordRoot: record?.root,
      };
      elementContextCache.set(element, context);
      return context;
    };
    const identityOf = (element) => {
      // WeakMap 随文档销毁；同 URL 重载或重复经历重排不能沿用旧的目标身份。
      const identities = window.__averyFormIdentities ||= {
        prefix: crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4)), word => word.toString(16).padStart(8, '0')).join(''),
        next: 0, nodes: new WeakMap(),
      };
      if (!identities.nodes.has(element)) identities.nodes.set(element, identities.prefix + ':' + (++identities.next));
      return identities.nodes.get(element);
    };
    const encodedName = (element, fallbackLabel, forceLabel = false, overrides = {}) => {
      const identity = identityOf(element);
      const { recordRoot: structuralRecord, ...context } = contextOf(element);
      const recordRoot = matchedAdapters.includes('beisen') ? element.closest('.ux-standard-form')
        : matchedAdapters.includes('moka') ? element.closest(moka.record) : structuralRecord;
      const rawLabel = forceLabel ? fallbackLabel : rawExplicitLabel(element) || fallbackLabel;
      const rangeEdge = dateAdapterFor(element) === 'feishu' && element.matches(dateAdapters.feishu.rangeEdge);
      const dateValue = rangeEdge
        ? text(element).replace(/\\s+/g, '')
        : dateAdapterFor(element) === 'beisen' && element.matches(dateAdapters.beisen.field) && ['birthDate', 'startDate', 'endDate', 'availability'].includes(canonicalKey(fallbackLabel))
          ? String(element.querySelector('input')?.value || '') : undefined;
      const value = String(dateValue ?? feishuSelectedValue(element) ?? (element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type)
        ? String(element.checked) : element instanceof HTMLSelectElement ? selectValue(element)
          : dateAdapterFor(element) === 'generic' && (element.getAttribute('role') === 'combobox' || element.getAttribute('aria-haspopup') === 'listbox') ? genericCustomValue(element)
          : 'value' in element ? element.value
          : element.querySelector('.phoenix-select__content')?.innerText ?? element.getAttribute('title') ?? text(element)));
      const currentValue = /^(?:请选择|请输入|请填写)$/.test(value.trim()) ? '' : value;
      const filled = element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type)
        ? element.checked
        : rangeEdge ? /^\\d{4}-\\d{1,2}$/.test(currentValue) : currentValue.trim().length > 0;
      const payload = {
        l: String(rawLabel || fallbackLabel || '').replace(/\\s+/g, ' ').trim().slice(0, 180),
        n: String(element.getAttribute('name') || '').slice(0, 120),
        i: String(element.id || '').slice(0, 120),
        p: String(element.getAttribute('placeholder') || '').slice(0, 180),
        a: String(element.getAttribute('aria-label') || '').slice(0, 180),
        b: String(element.getAttribute('aria-labelledby') || '').slice(0, 120),
        v: filled,
        j: identity,
        rg: element instanceof HTMLInputElement && element.type === 'radio' && element.name
          ? identityOf(element.form || element.getRootNode()) + ':' + element.name : undefined,
        k: recordRoot ? identityOf(recordRoot) : undefined,
        t: dateAdapterFor(element) === 'beisen' || element.matches('input.phoenix-input__input,textarea.phoenix-textarea__realTextarea') ? 'beisen' : undefined,
        // 同名到岗字段可能是日历或周期枚举；Phoenix 普通箭头与日历自定义图标的结构不同。
        ik: canonicalKey(fallbackLabel)==='availability' && element.matches('.phoenix-select')
          && element.querySelector('.phoenix-select__switchArrow:not(.phoenix-select__switchArrow--hide)')
          && !element.querySelector('.phoenix-select__tipWrapper') ? 'select' : undefined,
        u: element.required === true || element.getAttribute('aria-required') === 'true' || /✱/.test(rawLabel)
          || Boolean(element.closest('.form-item')?.querySelector('.form-item__required')) ? true : undefined,
        d: element.getAttribute('aria-disabled') === 'true' ? true : undefined,
        ...context,
        ...overrides,
      };
      const bytes = new TextEncoder().encode(JSON.stringify(payload));
      let binary = '';
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return '${EncodedFormFieldPrefix}' + btoa(binary).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/g, '');
    };
    const preserve = (element, attribute) => {
      const suffix = attribute === 'aria-label' ? 'aria-label' : 'role';
      element.setAttribute('data-avery-had-' + suffix, element.hasAttribute(attribute) ? '1' : '0');
      if (element.hasAttribute(attribute)) element.setAttribute('data-avery-original-' + suffix, element.getAttribute(attribute) || '');
    };
    ${MokaFormEnrichmentScript}
    ${FeishuSelectEnrichmentScript}
    const mokaFormOnly = matchedAdapters.length === 1 && matchedAdapters[0] === 'moka';
    let annotated = 0;
    let auxiliary = 0;
    const rangeRoots = new Set();
    for (const range of document.querySelectorAll('[aria-haspopup][class*="range-picker" i],[aria-haspopup][class*="date-range" i],[aria-haspopup][class*="month-range" i]')) {
      if (dateAdapterFor(range) !== 'generic' || !visibleForContext(range)) continue;
      const [start, end] = range.querySelectorAll('input[readonly]');
      if (!start || !end || range.querySelectorAll('input[readonly]').length !== 2 || start.parentElement === end.parentElement) continue;
      if (!/^(?:start(?: date| month)?|开始(?:时间|日期)?|起始(?:时间|日期)?)$/i.test(fieldPlaceholder(start))
        || !/^(?:end(?: date| month)?|结束(?:时间|日期)?|截止(?:时间|日期)?)$/i.test(fieldPlaceholder(end))) continue;
      rangeRoots.add(range);
      for (const [input, edge, key] of [[start, 'start', 'startDate'], [end, 'end', 'endDate']]) {
        const trigger = input.parentElement;
        const label = fieldPlaceholder(input);
        preserve(trigger, 'role');
        preserve(trigger, 'aria-label');
        trigger.setAttribute('role', 'combobox');
        trigger.setAttribute('aria-label', encodedName(trigger, label, true, { dr: identityOf(range), de: edge, v: Boolean(input.value.trim()) }));
        trigger.setAttribute('data-avery-form-semantic', 'custom-select');
        trigger.setAttribute('data-avery-form-label', label);
        trigger.setAttribute('data-avery-form-key', key);
        mokaAuxiliary(input);
      }
    }
    const singleDateRoots = new Set();
    for (const input of document.querySelectorAll('input[readonly][placeholder]')) {
      if (input.hasAttribute('data-avery-form-semantic') || !visibleForContext(input) || dateAdapterFor(input) !== 'generic') continue;
      const trigger = input.closest('[class*="date-picker" i],[class*="datepicker" i],[class*="month-picker" i]');
      if (!trigger || trigger.querySelectorAll('input').length !== 1 || trigger.closest('[role="dialog"],[class*="panel" i],[class*="calendar" i]')) continue;
      const placeholder = fieldPlaceholder(input).replace(/^请(?:选择|输入|填写)/, '').trim();
      const label = canonicalKey(placeholder) ? placeholder : formLabelText(trigger) || genericLabel(input);
      if (!label) continue;
      singleDateRoots.add(trigger);
      preserve(trigger, 'role');
      preserve(trigger, 'aria-label');
      trigger.setAttribute('role', 'combobox');
      trigger.setAttribute('aria-label', encodedName(trigger, label, true, { v: Boolean(input.value.trim()) }));
      trigger.setAttribute('data-avery-form-semantic', 'custom-select');
      trigger.setAttribute('data-avery-form-label', label);
      trigger.setAttribute('data-avery-form-key', canonicalKey(label));
      trigger.setAttribute('data-avery-form-section', contextOf(trigger).s);
      mokaAuxiliary(input);
    }
    for (const element of document.querySelectorAll('input,textarea,select,[contenteditable="true"]')) {
      if (!(element instanceof HTMLElement)) continue;
      if (mokaFormOnly && !element.closest(dateAdapters.moka.field)) { mokaAuxiliary(element); continue; }
      if (element.hasAttribute('data-avery-form-semantic') || (dateAdapterFor(element) === 'moka' && element.closest(dateAdapters.moka.field))) continue;
      if (element.closest(dateAdapters.feishu.popup)) continue;
      const type = String(element.getAttribute('type') || '').toLowerCase();
      if (excludedFormInput(element)) {
        preserve(element, 'aria-label');
        element.setAttribute('aria-label', '__avery_internal_form_control__');
        element.setAttribute('data-avery-form-semantic', 'auxiliary');
        auxiliary += 1;
        continue;
      }
      const generic = dateAdapterFor(element) === 'generic';
      const currentName = element.getAttribute('aria-label') || element.getAttribute('placeholder') || '';
      const genericName = genericNames.has(normalize(currentName));
      const interactiveAncestor = element.parentElement?.closest('[role="combobox"],[aria-haspopup="listbox"],[class*="select" i],[class*="cascader" i],[class*="picker" i],[class*="dropdown" i],[onclick]');
      const ancestorMarker = String(interactiveAncestor?.className || '').toLowerCase();
      const pickerAncestor = interactiveAncestor && (interactiveAncestor.getAttribute('role') === 'combobox'
        || interactiveAncestor.getAttribute('aria-haspopup') === 'listbox'
        || /(^|[-_\\s])(select|selector|cascader|picker|dropdown)([-_\\s]|$)/.test(ancestorMarker)
        || normalize(text(interactiveAncestor)) === '请选择');
      const nativeIdentity = canonicalLabel([
        element.getAttribute('name'), element.id, element.getAttribute('autocomplete'),
      ].filter(Boolean).join(' '));
      const popupInput = type === 'search' || element.getAttribute('role') === 'searchbox'
        || element.hasAttribute('aria-autocomplete') || element.hasAttribute('aria-controls');
      const nativeInputType = ['tel', 'email', 'number', 'date', 'month'].includes(type);
      // 自定义组件内部的可见搜索框也可能可编辑，不能仅凭尺寸将其当作普通字段。
      // 手机号等真实输入框通过原生类型或稳定 name/id/autocomplete 保留。
      const businessKey = canonicalKey(formLabelText(element)) || canonicalKey(rawExplicitLabel(element));
      const editableBusinessInput = ['phone', 'email', 'idNumber', 'school', 'major'].includes(businessKey);
      const strongNativeField = !popupInput && (nativeInputType || Boolean(nativeIdentity) || editableBusinessInput);
      // 有明确触发器的复合控件只保留一个业务字段，内部文本框用于展示、聚焦或搜索。
      const ownedPopupInput = generic && element instanceof HTMLInputElement && !nativeInputType && !['radio', 'checkbox', 'file'].includes(type)
        && Boolean(element.parentElement?.closest(formSelectTrigger));
      if (ownedPopupInput || (genericName && pickerAncestor && interactiveAncestor !== element && !strongNativeField)) {
        preserve(element, 'aria-label');
        element.setAttribute('aria-label', '__avery_internal_form_control__');
        element.setAttribute('data-avery-form-semantic', 'auxiliary');
        auxiliary += 1;
        continue;
      }
      const directLabel = generic ? '' : rawExplicitLabel(element);
      const label = generic
        ? genericLabel(element)
        : directLabel ? canonicalLabel(directLabel) || directLabel : canonicalLabel(currentName) || explicitLabel(element) || nearbyLabel(element);
      if (!label) continue;
      preserve(element, 'aria-label');
      // 站点原生组合框也会被标记为 custom-select，清理时必须恢复其原有角色。
      if (generic && element instanceof HTMLInputElement && element.getAttribute('role') === 'combobox') preserve(element, 'role');
      element.setAttribute('aria-label', encodedName(element, label, generic));
      element.setAttribute('data-avery-form-semantic', generic && element.getAttribute('role') === 'combobox' && element instanceof HTMLInputElement ? 'custom-select' : 'label');
      element.setAttribute('data-avery-form-key', canonicalKey(label));
      if (generic) element.setAttribute('data-avery-form-label', label);
      if (generic && element.getAttribute('role') === 'combobox') element.setAttribute('data-avery-form-section', contextOf(element).s);
      annotated += 1;
    }
    const visible = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== 'none' && style.visibility !== 'hidden' && Number(style.opacity || 1) > 0
        && rect.width > 0 && rect.height > 0;
    };
    const decoratedTriggers = new WeakSet();
    const decoratedContainers = new WeakMap();
    let customSelects = 0;
    // 飞书 ATS 的年月范围由两个 div 承载，隐藏 input 仅用于焦点；分别暴露两端，禁止把整段范围当作文本框。
    for (const range of document.querySelectorAll(dateAdapters.feishu.range)) {
      if (!(range instanceof HTMLElement) || !visible(range)) continue;
      if (dateAdapterFor(range) !== 'feishu') continue;
      const edges = [...range.children].filter((element) => element.matches(dateAdapters.feishu.rangeEdge));
      if (edges.length !== 2) continue;
      for (const [index, trigger] of edges.entries()) {
        if (dateAdapterFor(trigger) !== 'feishu') continue;
        const label = index === 0 ? '开始时间' : '结束时间';
        preserve(trigger, 'aria-label');
        preserve(trigger, 'role');
        trigger.setAttribute('role', 'combobox');
        trigger.setAttribute('aria-label', encodedName(trigger, label, true));
        trigger.setAttribute('data-avery-form-semantic', 'custom-select');
        trigger.setAttribute('data-avery-form-key', index === 0 ? 'startDate' : 'endDate');
        trigger.setAttribute('data-avery-form-section', contextOf(trigger).s);
        trigger.setAttribute('data-avery-form-label', label);
        decoratedTriggers.add(trigger);
        customSelects += 1;
      }
    }
    const seeds = document.querySelectorAll('[role="combobox"],[aria-haspopup="listbox"],[class*="select" i],[class*="cascader" i],[class*="picker" i],[class*="dropdown" i]');
    for (const seed of seeds) {
      if (!(seed instanceof HTMLElement) || !visible(seed)) continue;
      // 已观察到 ATSX 申请表时，仅其内部的选择器属于填写目标；页头账号菜单独立于表单。
      if (document.querySelector('form.atsx-form') && !seed.closest('form.atsx-form')) continue;
      if ([...rangeRoots, ...singleDateRoots].some(root => root.contains(seed) || seed.contains(root))) continue;
      if (seed.closest('[class*="date-picker" i][class*="panel" i],[class*="calendar-panel" i]')) continue;
      // Moka 的账号菜单与招聘导航位于申请区块外，不能按附近文字推断成“职位”等待填字段。
      if (mokaFormOnly && !seed.closest(dateAdapters.moka.block)) { mokaAuxiliary(seed); continue; }
      if (dateAdapterFor(seed) === 'moka' && seed.closest(dateAdapters.moka.field)) continue;
      // 日期弹层中的年月选项不是申请表字段；否则每个年份都会触发整张表单的语义推断。
      if (seed.closest(dateAdapters.feishu.popup)) continue;
      // 两端已分别标记；范围容器及内部年月文字不能再按附近标题推断成“学校名称”。
      if (seed.closest(dateAdapters.feishu.range) && dateAdapterFor(seed) === 'feishu') continue;
      if (seed.hasAttribute('data-avery-form-semantic')) continue;
      if (seed.closest('.atsx-select,.atsx-select-dropdown') || seed.querySelector('.atsx-select')) continue;
      // ATSX 同一字段已有实际 Select 时，相邻 select-des 帮助文字不构成第二个控件。
      if(seed.closest('.atsx-form-item')?.querySelector('.atsx-select'))continue;
      if (seed.closest(formNavigationSelector)) {
        preserve(seed, 'aria-label');
        seed.setAttribute('aria-label', '__avery_internal_form_control__');
        seed.setAttribute('data-avery-form-semantic', 'auxiliary');
        auxiliary += 1;
        continue;
      }
      const seedText = normalize(text(seed));
      const seedMarker = String(seed.className || '').toLowerCase();
      const hasCustomSemantics = seed.matches(formSelectTrigger)
        || /(^|[-_\\s])(select|selector|cascader|picker|dropdown)([-_\\s]|$)/.test(seedMarker);
      if (seedText.length > 80 || (seedText !== '请选择' && !hasCustomSemantics)) continue;
      let trigger = seed;
      for (let depth = 0; trigger.parentElement && depth < 4; depth += 1) {
        const parent = trigger.parentElement;
        const marker = String(parent.className || '').toLowerCase();
        if (normalize(text(parent)) !== seedText) break;
        if (parent.matches(formSelectTrigger)
          || /(^|[-_\\s])(select|selector|cascader|picker|dropdown)([-_\\s]|$)/.test(marker)) trigger = parent;
        else break;
      }
      if (['input', 'textarea', 'select'].includes(trigger.tagName.toLowerCase())) continue;
      const owningTrigger = trigger.parentElement?.closest(formSelectTrigger);
      if (owningTrigger && dateAdapterFor(trigger) === 'generic') continue;
      // 多个嵌套 seed 可指向同一触发器；不能覆盖第一次备份，否则清理会恢复成编码标签。
      if (trigger.hasAttribute('data-avery-form-semantic')) continue;
      if (decoratedTriggers.has(trigger)) continue;
      const generic = dateAdapterFor(trigger) === 'generic';
      const directLabel = generic ? '' : rawExplicitLabel(trigger);
      const label = generic ? genericLabel(trigger)
        : directLabel ? canonicalLabel(directLabel) || directLabel : explicitLabel(trigger) || nearbyLabel(trigger);
      if (!label) continue;
      const container = trigger.closest('label,[class*="form-item" i],[class*="formitem" i],[class*="field" i]') || trigger;
      const containerLabels = decoratedContainers.get(container) || new Set();
      const normalizedLabel = normalize(label);
      if (containerLabels.has(normalizedLabel)) continue;
      containerLabels.add(normalizedLabel);
      decoratedContainers.set(container, containerLabels);
      preserve(trigger, 'aria-label');
      preserve(trigger, 'role');
      trigger.setAttribute('role', 'combobox');
      trigger.setAttribute('aria-label', encodedName(trigger, label, generic));
      trigger.setAttribute('data-avery-form-semantic', 'custom-select');
      trigger.setAttribute('data-avery-form-key', canonicalKey(label));
      trigger.setAttribute('data-avery-form-section', /毕业时间/.test(label) ? 'education' : contextOf(trigger).s);
      trigger.setAttribute('data-avery-form-label', label);
      decoratedTriggers.add(trigger);
      customSelects += 1;
    }
    return { annotated, auxiliary, customSelects, ats, dateAdapters: matchedAdapters };
  })()`;
})();

/** 恢复 Inspect 临时写入的可访问性属性；旧版本遗留标记也在下次 Inspect 时一并清理。 */
export const FormSemanticCleanupExpression = `(() => {
  let cleaned = 0;
  for (const element of document.querySelectorAll('[data-avery-form-semantic]')) {
    if (!(element instanceof HTMLElement)) continue;
    for (const attribute of ['aria-label', 'role']) {
      const suffix = attribute === 'aria-label' ? 'aria-label' : 'role';
      const had = element.getAttribute('data-avery-had-' + suffix);
      const original = element.getAttribute('data-avery-original-' + suffix);
      if (had === '1') element.setAttribute(attribute, original || '');
      else if (had === '0'
        || (had === null && attribute === 'aria-label')
        || (had === null && attribute === 'role' && element.getAttribute('data-avery-form-semantic') === 'custom-select')) element.removeAttribute(attribute);
      element.removeAttribute('data-avery-had-' + suffix);
      element.removeAttribute('data-avery-original-' + suffix);
    }
    element.removeAttribute('data-avery-form-semantic');
    element.removeAttribute('data-avery-form-key');
    element.removeAttribute('data-avery-form-section');
    element.removeAttribute('data-avery-form-label');
    element.removeAttribute('data-avery-form-record');
    cleaned += 1;
  }
  return { cleaned };
})()`;

/** Host 固定事务在一次页面调用内补语义、执行读取或弹层收尾并恢复属性，减少往返且确保异常路径清理。 */
export function FormSemanticTransactionExpression(readExpression: string): string {
  return `(() => { ${FormSemanticCleanupExpression}; try { ${FormSemanticEnrichmentExpression};
    return ${readExpression}; } finally { ${FormSemanticCleanupExpression}; } })()`;
}

/** 已绑定的 Phoenix 字段只重读本节点；省去每次核验都重算整页记录上下文，身份或记录变化直接失败。 */
export function FormOperationTransactionExpression(operation: FormFillOperation, readExpression: string): string {
  if (operation.adapter !== 'beisen' || !operation.targetNodeIdentity) return FormSemanticTransactionExpression(readExpression);
  return `(() => {
    const request=${JSON.stringify({identity:operation.targetNodeIdentity,recordIdentity:operation.targetRecordIdentity,label:operation.targetLabel??operation.label,key:operation.key,section:operation.targetSection??operation.concept.split('.')[0],record:operation.targetRecordIndex})};
    const identities=window.__averyFormIdentities;
    const targets=[...document.querySelectorAll('.phoenix-select')].filter(element=>identities?.nodes.get(element)===request.identity);
    if(targets.length!==1)return {filled:false,toggled:false};
    const target=targets[0], title=target.closest('.form-item')?.querySelector(':scope > .form-item__title > .form-item__text');
    const normalize=value=>String(value||'').toLowerCase().replace(/[\\s_\\-—–·:：()（）[\\]【】*＊]/g,'');
    if(!target.isConnected || normalize(title?.textContent)!==normalize(request.label))return {filled:false,toggled:false};
    if(request.recordIdentity){let found=false;for(let parent=target;parent;parent=parent.parentElement)if(identities.nodes.get(parent)===request.recordIdentity){found=true;break;}if(!found)return {filled:false,toggled:false};}
    const attributes={'data-avery-form-semantic':'custom-select','data-avery-form-key':request.key,'data-avery-form-label':request.label,
      'data-avery-form-section':request.section,...(request.record===undefined?{}:{'data-avery-form-record':String(request.record)})};
    const previous=Object.keys(attributes).map(name=>[name,target.getAttribute(name)]);
    try {for(const [name,value] of Object.entries(attributes))target.setAttribute(name,value);return ${readExpression};}
    finally {for(const [name,value] of previous)if(value===null)target.removeAttribute(name);else target.setAttribute(name,value);}
  })()`;
}

/** 值独立回读，避免长项目描述把 aria-label 特征包截断；只读本次已标记的表单控件。 */
export const FormRetainedValuesExpression = `(() => {
  ${RegionSelectionProofScript}
  ${MokaFormValueScript}
  ${FeishuSelectValueScript}
  ${FormLabelScript}
  ${GenericFormValueScript}
  const result = [];
  const identities = window.__averyFormIdentities;
  if (!identities) return result;
  for (const element of document.querySelectorAll('[data-avery-form-semantic]')) {
    const name = element.getAttribute('aria-label') || '';
    if (!name.startsWith('${EncodedFormFieldPrefix}')) continue;
    const nodeIdentity = identities.nodes.get(element);
    if (!nodeIdentity) continue;
    let value;
    if (feishuSelectRoot(element)) value = feishuSelectedValue(element);
    else if (element instanceof HTMLInputElement && ['radio','checkbox'].includes(element.type)) value = String(element.checked);
    else if (element instanceof HTMLSelectElement) value = selectValue(element);
    else if (element.matches(moka.select + ',' + moka.dayField) || element.parentElement?.matches(moka.range)) value = mokaSelectedValue(element);
    else if (element.matches('.phoenix-select')) value = fieldText(element.querySelector('.phoenix-select__content'));
    else if (element.getAttribute('data-avery-form-semantic') === 'custom-select') value = genericCustomValue(element);
    else value = 'value' in element ? String(element.value || '') : fieldText(element);
    if (/^(?:请选择|请输入|请填写)$/.test(value.trim())) value = '';
    const selectionProof = regionSelectionProofOf(element,value);
    result.push({ nodeIdentity, value: value.slice(0, 20000), truncated: value.length > 20000,
      ...(selectionProof ? {selectionProof} : {}) });
  }
  return result;
})()`;

export function FormMissingFieldsExpression(expectedUrl: string, review?: FormHighlightReview): string {
  return `(() => {
    if (location.href !== ${JSON.stringify(expectedUrl)}) return null;
    ${FormLabelScript}
    ${FormMissingMarkerScript}
    try {
      ${FormSemanticCleanupExpression};
      ${FormSemanticEnrichmentExpression};
      return markEmptyFormFields(${FormRetainedValuesExpression},${JSON.stringify(review)});
    } finally { ${FormSemanticCleanupExpression}; }
  })()`;
}
