// 首批清理范围由业务明确指定；不随公历换年自动扩大，后续再补充已确认失效的规则。
export const CampusExpiredThroughYear = 2026;

/** 单一届别、跨届范围与开放范围分开处理，未知不冒充明确冲突。 */
export function ConflictsWithCohort(value: string, year: number): boolean {
  const text = value.normalize('NFKC');
  if (/不限届别|不限毕业年份|届\s*(?:及|或)?\s*(?:以后|之后|以上)|届\s*起/.test(text)) return false;
  const matches = [...text.matchAll(/(?<!\d)((?:20)?\d{2}(?:\s*[/、,，&及和—–~～至到-]\s*(?:20)?\d{2})*)\s*届/g)];
  return matches.length > 0 && matches.every(match => {
    const years = (match[1].match(/(?:20)?\d{2}/g) ?? []).map(y => y.length === 2 ? 2000 + Number(y) : Number(y));
    return /[—–~～至到-]/.test(match[1]) ? year < Math.min(...years) || year > Math.max(...years) : !years.includes(year);
  });
}

/** 只根据明确届别或春招/补招批次清理；发布日期、未标届别、跨新旧届及开放范围均不能据此判旧。 */
export function IsExpiredCampusRecruitment(value: string): boolean {
  const text = value.normalize('NFKC');
  if (/不限届别|不限毕业年份|届\s*(?:及|或)?\s*(?:以后|之后|以上)|届\s*起/.test(text)) return false;
  const years: number[] = [];
  for (const match of text.matchAll(/(?<!\d)((?:20)?\d{2}(?:\s*[/、,，&及和—–~～至到-]\s*(?:20)?\d{2})*)\s*(?:届|年?\s*(?:春招|提前批|补招|补录))/g)) {
    for (const year of match[1].match(/(?:20)?\d{2}/g) ?? []) years.push(year.length === 2 ? 2000 + Number(year) : Number(year));
  }
  return years.length > 0 && years.every((year) => year <= CampusExpiredThroughYear);
}
