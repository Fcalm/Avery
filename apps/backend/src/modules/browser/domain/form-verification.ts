import type { FormField, FormFillOperation } from './form-model';
import { FormValuesMatch, NormalizeFormLabel, NormalizeFormValueText as Plain } from './form-values';
import { NormalizeFormRegion, ParseFormSelectionProof } from './form-selection-proof';

/** 原生下拉已获成功回执时，允许同文档的唯一同名同值控件证明重绘结果。不得用于动作重试。 */
export function VerifyRedrawnSelect(fields:FormField[], operation:FormFillOperation):FormField | undefined {
  if (operation.kind !== 'select' || !operation.targetNodeIdentity || !operation.targetSelectId) return;
  const document = operation.targetNodeIdentity.split(':')[0];
  if (!document || !operation.targetNodeIdentity.includes(':')) return;
  const candidates = fields.filter(f=>f.raw.id===operation.targetSelectId);
  const target = candidates[0];
  if (candidates.length!==1 || !target.nodeIdentity?.startsWith(document+':') || target.control!=='select'
    || target.context.recordIdentity!==operation.targetRecordIdentity || target.context.recordIndex!==operation.targetRecordIndex
    || target.context.section!==operation.targetSection || target.semantic.concept!==operation.targetConcept
    || target.label!==operation.targetLabel || !target.options?.some(o=>o.value===operation.value && o.label===operation.expectedValue && o.selected)
    || !OperationValueMatches(target,operation)) return;
  return target;
}

/** 优先绑定同一文档内的真实节点；无身份元数据时只接受区块、记录、标题和语义唯一的字段。 */
export function FindOperationField(fields: FormField[], operation: FormFillOperation): FormField | undefined {
  if (operation.targetNodeIdentity) return fields.find(f => f.nodeIdentity === operation.targetNodeIdentity
    && (operation.targetRecordIdentity === undefined || f.context.recordIdentity === operation.targetRecordIdentity)
    && (operation.targetRecordIndex === undefined || f.context.recordIndex === operation.targetRecordIndex)
    && (operation.targetSection === undefined || f.context.section === operation.targetSection)
    && (operation.targetConcept === undefined || f.semantic.concept === operation.targetConcept)
    && NormalizeFormLabel(f.label) === NormalizeFormLabel(operation.targetLabel ?? operation.label));
  const peers = fields.filter(f => f.semantic.concept === (operation.targetConcept ?? operation.concept) && (operation.targetSection === undefined || f.context.section === operation.targetSection)
    && (operation.targetRecordIndex === undefined || f.context.recordIndex === operation.targetRecordIndex) && NormalizeFormLabel(f.label) === NormalizeFormLabel(operation.targetLabel ?? operation.label));
  return peers.length === 1 ? peers[0] : undefined;
}

/** 仅在完整回读可用时按来源精度、有限枚举同义值核验；非空或截断快照不能替代核验。 */
export function OperationValueMatches(field: FormField, operation: FormFillOperation): boolean {
  if (field.currentValue === undefined) return false;
  const expected = operation.kind === 'check' ? 'true' : operation.expectedValue ?? operation.value;
  const issued = ParseFormSelectionProof(operation.selectionProof), current = ParseFormSelectionProof(field.selectionProof);
  if (issued && current && operation.targetNodeIdentity === field.nodeIdentity
    && ['nativePlace','residence','hukou','targetProvince','targetCity'].includes(operation.key)
    && issued.token === current.token && JSON.stringify(issued.path) === JSON.stringify(current.path)
    && issued.retainedValue === current.retainedValue && current.retainedValue === field.currentValue
    && NormalizeFormRegion(issued.path.join('')) === NormalizeFormRegion(expected)) return true;
  return FormValuesMatch(operation.key, expected, field.currentValue, field.interaction.valuePrecision ?? (field.semantic.valueType === 'yearMonth' ? 'yearMonth' : undefined))
    || (operation.kind === 'select' && Plain(field.currentValue) === Plain(operation.value));
}
