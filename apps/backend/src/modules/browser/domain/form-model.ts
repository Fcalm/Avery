import type { BrowserDateAdapterId, BrowserWriteFailureEvidence } from './browser-model';

export type FormValueType = 'text' | 'phone' | 'email' | 'date' | 'yearMonth' | 'region' | 'enum' | 'file' | 'unknown';
export type MatchStrategy = 'exact' | 'semantic' | 'agent';
export type FormSection = 'personal' | 'education' | 'work' | 'project' | 'campus' | 'language' | 'preference' | 'reference';

/** 完整地区路径已经逐层核验，但站点只展示叶子时的同节点、未改动凭据。 */
export type FormSelectionProof = { kind: 'region_path'; token: string; path: string[]; retainedValue: string };
export type FormVerifiedValue = {nodeIdentity:string;value:string;selectionToken?:string};
export type FormHighlightReview = {verified:FormVerifiedValue[];pending:FormVerifiedValue[];referenceSkipped:FormVerifiedValue[]};
export type FormHighlightResult = {unfilledFieldCount:number;pendingConfirmationCount:number;referenceSkippedFieldCount:number;unresolvedFieldCount:number};
/** 仅表示授权来源中存在的记录数；适配器必须再次观察目标区块及实际增行结果。 */
export type FormStructureRequest = {section:'education'|'work'|'project'|'language';targetRecordCount:number;documentIdentity:string};

export type FormField = {
  fieldId: string;
  ref: string;
  pageRevision: number;
  label: string;
  section?: string;
  fieldName?: string;
  control: 'text' | 'select' | 'checkbox' | 'radio' | 'file';
  inputType?: string;
  required?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
  autocomplete?: string;
  filled?: boolean;
  /** Inspect 的真实保留值；缺失时不能用“非空”代替值核验。 */
  currentValue?: string;
  selectionProof?: FormSelectionProof;
  nodeIdentity?: string;
  radioGroup?: string;
  /** 实际观察到的组成控件；复合年月仍按一个逻辑目标执行，提取统计保留真实单元。 */
  componentNodeIdentities?:string[];
  valid?: boolean;
  validationMessage?: string;
  options?: Array<{ label: string; value: string; selected?: boolean }>;
  raw: {
    label?: string;
    name?: string;
    id?: string;
    placeholder?: string;
    ariaLabel?: string;
    ariaLabelledBy?: string;
    autocomplete?: string;
    nearbyTexts: string[];
    optionTexts?: string[];
  };
  context: {
    section?: FormSection;
    recordIndex?: number;
    recordIdentity?: string;
    groupHeading?: string;
    precedingLabels: string[];
    followingLabels: string[];
  };
  semantic: {
    concept: string | 'unknown';
    aliases: string[];
    valueType: FormValueType;
    confidence: number;
  };
  interaction: {
    /** 由实际控件能力声明；不能从当前值缺少日期推断精度。 */
    valuePrecision?: 'yearMonth';
    adapter?: BrowserDateAdapterId;
    kind: 'input' | 'textarea' | 'select' | 'radio' | 'checkbox' | 'cascader' | 'datePicker' | 'upload' | 'unknown';
    editable: boolean;
    levels?: number;
    requiresCommit?: boolean;
    dateRange?: { id: string; edge: 'start' | 'end' };
  };
};

export type FormFillOperation = {
  targetValuePrecision?: 'yearMonth';
  selectionProof?: FormSelectionProof;
  /** 已观察到选项但来源无法唯一映射；保留空值并交由用户确认。 */
  confirmationRequired?: boolean;
  dateRange?: { id: string; start: string; end: string };
  targetSection?: string;
  targetLabel?: string;
  /** 仅供原生联动下拉重绘后的只读回验，禁止用来定位写入。 */
  targetSelectId?: string;
  /** 复核时区分整行重绘与真实的跨行替换，不用于写入。 */
  reviewControlId?: string;
  targetNodeIdentity?: string;
  targetConcept?: string;
  targetRecordIdentity?: string;
  /** 来源绑定可使用章节序号；它不能冒充真实 DOM 记录身份。 */
  targetRecordKey?: string;
  sourceRecordKey?: string;
  expectedValue?: string;
  adapter?: BrowserDateAdapterId;
  kind: 'fill' | 'select' | 'check' | 'custom_select' | 'custom_date';
  ref: string;
  key: string;
  occurrence: number;
  /** 日期定位使用完整表单中同语义、同标签的序号，不能随已填字段过滤而变化。 */
  targetOccurrence?: number;
  /** ATS 重复经历的页面记录序号，与来源记录匹配序号分开保存。 */
  targetRecordIndex?: number;
  value: string;
  label: string;
  sourceTitle: string;
  sourcePath: string;
  sourcePaths: string[];
  concept: string;
  strategy: MatchStrategy;
};
export type MissingFormField = { key: string; concept: string; fieldId: string; label: string; control: FormField['control']; required: boolean };
export type FormMatchCandidate = { sourcePath: string; concept: string; score: number; evidence: string[]; label?: string; equivalentSourcePaths?: string[] };
export type FormFillPlan = {
  structurePreparation?: FormStructureRequest[];
  review?: Record<string, unknown>;
  pageRevision: number;
  createdAt: number;
  continuationId?: string;
  publicAmbiguous?: Array<Record<string, unknown>>;
  operations: FormFillOperation[];
  /** 已经与来源一致的审阅项只核验，不重复写入。 */
  verifiedOperations?: FormFillOperation[];
  skipped: Array<{ fieldId?: string; label: string; reason: string } & Partial<FormOptionObservation>>;
  missingFields: MissingFormField[];
  ambiguous: Array<{ fieldId: string; label: string; candidates: FormMatchCandidate[] }>;
  unmatched: Array<{ fieldId: string; label: string; required: boolean; context: string[] }>;
  sourceTitles: string[];
};

/** 只包含本次弹层实际观察到的候选，不代表完整目录，也不授权生成新的用户事实。 */
export type FormOptionObservation = {
  requestedValue: string;
  observedOptions: string[];
  optionsTruncated: boolean;
  observationScope: 'visible_options';
  selectedPath: string[];
  searchAttempted: boolean;
  optionsBeforeSearch?: string[];
};
export type FormFact = {
  inferredFromTitle?:boolean;
  key: string;
  concept: string;
  section?: string;
  recordIndex?: number;
  value: string;
  valueType: FormValueType;
  sourceTitle: string;
  sourcePath: string;
  /** 衍生事实保留原始资料路径，不能只引用换算生成的虚拟事实路径。 */
  sourcePaths?: string[];
  reusable: boolean;
};

export class AgentBrowserError extends Error {
  constructor(public readonly code: string, message: string, public readonly statusUnknown = false, public readonly writeEvidence?: BrowserWriteFailureEvidence) {
    super(message);
    this.name = 'AgentBrowserError';
  }
}
