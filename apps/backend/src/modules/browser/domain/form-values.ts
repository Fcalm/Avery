export function NormalizeFormLabel(value: unknown): string {
  return String(value ?? '').toLowerCase().replace(/[\s_\-—–·:：()（）[\]【】]/g, '');
}

/** 来源引文与业务回读共用正文归一化，保留数字、单位和内容本身。 */
export function NormalizeFormValueText(value: string): string {
  return value.normalize('NFKC').replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim();
}

/** 仅归并字段内含义明确的枚举别名；非全日制、不同到岗周期不会因子串相似而合并。 */
export const FormOptionAliases: Record<string, string[][]> = {
  educationType: [['统招全日制', '全日制', '全国普通高等院校全日制']],
  englishLevel: [['四级', '大学英语四级', 'cet4', 'cet4四级'], ['六级', '大学英语六级', 'cet6', 'cet6六级']],
  degreeLevel: [
    ['本科', '大学本科', '学士本科', 'bachelor', 'undergraduate', "bachelor's degree"],
    ['硕士', '硕士研究生', 'master', "master's degree"],
    ['博士', '博士研究生', 'phd', 'doctorate', 'doctoral degree'],
    ['大专', '专科', 'junior college'],
    ['高中', 'high school'],
  ],
  degree: [['学士', 'bachelor', "bachelor's degree"], ['硕士', 'master', "master's degree"], ['博士', 'phd', 'doctorate']],
  availability: [['1周内', '一周内', '一星期内'], ['1个月内', '一个月内'], ['3个月内', '三个月内'], ['3个月以上', '三个月以上']],
  workYears: [['在校学生', '在读学生', '学生'], ['刚毕业', '应届毕业生', '应届生']],
};

export function NormalizeFormOption(key: string, value: unknown): string {
  const normalized = NormalizeFormLabel(value);
  if (key === 'ethnicity') return normalized.replace(/族$/, '');
  const groups = FormOptionAliases[key] ?? [];
  return groups.find(group => group.includes(normalized))?.[0] ?? normalized;
}

/** 解析完整的日期值而非任意文本前缀；来源没有日精度时，由调用方按年月比较。 */
export function ParseFormDateValue(value: string): { year: number; month: number; day?: number } | undefined {
  const match = value.trim().match(/^(\d{4})[-/.年](\d{1,2})(?:[-/.月](\d{1,2})日?|月)?$/);
  if (!match) return undefined;
  const year = Number(match[1]), month = Number(match[2]), day = match[3] ? Number(match[3]) : undefined;
  if (year < 1900 || year > 2200 || month < 1 || month > 12
    || (day !== undefined && (day < 1 || day > new Date(Date.UTC(year, month, 0)).getUTCDate()))) return undefined;
  return { year, month, ...(day === undefined ? {} : { day }) };
}

/** 只解析明确单位和周期的薪资，无单位的数字不能推断为元、千元或年薪。 */
export function ParseFormSalary(value: string): { amounts: number[]; period: 'month' | 'year' } | undefined {
  const match = value.trim().match(/^(\d+(?:\.\d+)?)(?:\s*[-~～至]\s*(\d+(?:\.\d+)?))?\s*(元|千元?|[kK]|万元?|[wW])\s*(?:\/|每)?\s*(月|年)$/);
  if (!match) return undefined;
  const multiplier = /万|w/i.test(match[3]) ? 10_000 : /千|k/i.test(match[3]) ? 1_000 : 1;
  const amounts = [match[1], ...(match[2] ? [match[2]] : [])].map(amount => Number(amount) * multiplier);
  if (amounts.some(amount => !Number.isFinite(amount) || amount < 0) || (amounts.length === 2 && amounts[0] > amounts[1])) return undefined;
  return { amounts, period: match[4] === '月' ? 'month' : 'year' };
}

/** 表单声明单位时做确定换算，来源缺少单位或周期则交由审阅，不猜测倍率。 */
export function SalaryValueForForm(value: string, label: string): string | undefined {
  const targetUnit = label.match(/单位\s*[:：]\s*(千元?|万元?|元|[kKwW])/i)?.[1];
  if (!targetUnit) return value;
  const source = ParseFormSalary(value);
  const period = /月薪/.test(label) ? 'month' : /年薪/.test(label) ? 'year' : undefined;
  if (!source || !period) return undefined;
  const divisor = /万|w/i.test(targetUnit) ? 10_000 : /千|k/i.test(targetUnit) ? 1_000 : 1;
  const factor = source.period === period ? 1 : source.period === 'month' ? 12 : 1 / 12;
  return source.amounts.map(amount => String(Number((amount * factor / divisor).toFixed(8)))).join('-');
}

/** 填写、选项匹配和业务回读共用规则：普通正文等值，年月来源按年月，枚举仅接受有限同义值。 */
export function FormValuesMatch(key: string, expected: string, actual: string, precision?: 'yearMonth'): boolean {
  const plain = NormalizeFormValueText;
  if (plain(expected) === plain(actual)) return true;
  // 招聘站会把数值格式化为固定小数位；只接受完整数字，不能忽略单位或范围。
  if (['gpa', 'maxGrade', 'height', 'weight', 'salary', 'expectedAnnualSalary'].includes(key)
    && /^\d+(?:\.\d+)?$/.test(plain(expected)) && /^\d+(?:\.\d+)?$/.test(plain(actual))) {
    return Number(expected) === Number(actual);
  }
  if (['birthDate', 'startDate', 'endDate', 'availability'].includes(key)) {
    const source = ParseFormDateValue(expected), retained = ParseFormDateValue(actual);
    if (source && retained) return source.year === retained.year && source.month === retained.month
      && (source.day === undefined || (precision === 'yearMonth' && retained.day === undefined) || source.day === retained.day);
  }
  return (key === 'ethnicity' || Object.hasOwn(FormOptionAliases, key))
    && NormalizeFormOption(key, expected) === NormalizeFormOption(key, actual);
}
