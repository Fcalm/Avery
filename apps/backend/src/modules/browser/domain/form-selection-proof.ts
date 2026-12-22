import type { FormSelectionProof } from './form-model';

/** 只接受 Host 生成的有限结构；凭据不能由来源引用或模型选择直接构造。 */
export function ParseFormSelectionProof(value: unknown): FormSelectionProof | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const proof = value as Record<string, unknown>;
  if (proof.kind !== 'region_path' || typeof proof.token !== 'string' || !/^[a-f0-9-]{36}$/.test(proof.token)
    || !Array.isArray(proof.path) || proof.path.length < 1 || proof.path.length > 5
    || proof.path.some(part => typeof part !== 'string' || !part.trim() || part.length > 100)
    || typeof proof.retainedValue !== 'string' || !proof.retainedValue.trim() || proof.retainedValue.length > 500) return undefined;
  return {kind:'region_path',token:proof.token,path:[...proof.path] as string[],retainedValue:proof.retainedValue};
}

export function NormalizeFormRegion(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/特别行政区|自治区|省|市|区|县|[\s/><>,，]/g, '');
}
