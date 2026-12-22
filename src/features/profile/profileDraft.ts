import { ProfileSupplementSection, ProfileTemplateForCategory, ProfileTemplateSections, type ProfileTemplateField } from '@avery/contracts';
import type { ProfileCategory, ProfileItem } from '../../types/domain';

const DatePlaceholder = 'YYYY-MM 或 YYYY.MM';
const AllProfileSections = [...Object.values(ProfileTemplateSections).flat(), ProfileSupplementSection];

const ProfileFieldAliases: Partial<Record<ProfileCategory, Record<string, string>>> = {
  application: {
    出生年月: '出生日期', 生日: '出生日期', 电子邮箱: '邮箱', 电子邮件: '邮箱',
    电话: '手机号码', 手机: '手机号码', 手机号: '手机号码', 联系电话: '手机号码',
    身份证号: '证件号码', 身份证号码: '证件号码', 国籍: '国籍/地区',
    毕业日期: '毕业时间', 预计毕业时间: '毕业时间',
    现居城市: '现居住地', 现居地: '现居住地', 当前城市: '现居住地',
  },
  education: {
    学校: '学校名称', 院校: '学校名称', 毕业院校: '学校名称', 专业: '专业名称',
    入学时间: '开始时间', 入学日期: '开始时间', 开始日期: '开始时间',
    毕业时间: '结束时间', 毕业日期: '结束时间', 结束日期: '结束时间', 学习形式: '学历类型',
  },
  work: {
    公司: '公司名称', 任职公司: '公司名称', 实习公司: '公司名称',
    入职时间: '开始时间', 开始日期: '开始时间', 离职时间: '结束时间', 结束日期: '结束时间',
    职位: '职位名称', 岗位: '职位名称', 职务: '职位名称',
    工作内容: '工作职责/内容', 工作职责: '工作职责/内容', 实习内容: '工作职责/内容',
  },
  project: {
    项目: '项目名称', 项目名: '项目名称', 开始日期: '开始时间', 结束日期: '结束时间',
    角色: '项目角色', 担任角色: '项目角色', 项目介绍: '项目描述',
    项目职责: '项目职责/内容', 负责内容: '项目职责/内容', 主要职责: '项目职责/内容',
  },
  job_intention: {
    求职城市: '期望工作城市', 期望城市: '期望工作城市',
    目标岗位: '期望职能', 期望岗位: '期望职能', 目标职能: '期望职能',
    薪资期望: '期望薪资', 可到岗时间: '到岗时间',
  },
  skill_certificate: { 技能名称: '技能/证书名称', 证书名称: '技能/证书名称', 取得时间: '获得时间', 技能说明: '说明', 证书说明: '说明' },
  other: { 说明: '资料说明', 自我评价: '资料说明', 个人优势: '资料说明', 个人素养: '资料说明' },
};
const ProfileSectionAliases: Partial<Record<ProfileCategory, readonly string[]>> = {
  application: ['基本信息', '个人资料'], skill_certificate: ['专业技能', '技能', '证书'], other: ['个人素养', '个人优势', '自我评价'],
};

export type ProfileEditMode = 'fields' | 'text';

/** 仅在打开编辑器时整理旧正文；不推断事实，重复字段保留为整段原文供编辑。 */
export function PrepareProfileEdit<TProfile extends Pick<ProfileItem, 'category' | 'content'>>(item: TProfile): { draft: TProfile; mode: ProfileEditMode } {
  const section = ProfileTemplateSections[item.category][0];
  const values = new Map<string, string[]>();
  const extraLines: string[] = [];
  const aliases = ProfileFieldAliases[item.category] ?? {};
  let currentSection: 'profile' | 'supplement' = 'profile';
  let currentField: ProfileTemplateField | undefined;
  let currentValue: string[] | undefined;
  for (const rawLine of item.content.split(/\r?\n/)) {
    const header = rawLine.trim().match(/^(?:\[([^\[\]]+)\]|#{1,6}\s+(.+))$/);
    if (header) {
      const title = (header[1] ?? header[2]).trim();
      currentField = undefined;
      currentValue = undefined;
      if (title === section.title || ProfileSectionAliases[item.category]?.includes(title)) currentSection = 'profile';
      else if (title === ProfileSupplementSection.title) currentSection = 'supplement';
      else return { draft: { ...item }, mode: 'text' };
      continue;
    }
    const match = rawLine.match(/^[\t ]*(?:[-*]\s+)?([^：:]{1,40})[：:][\t ]*(.*)$/);
    const label = match?.[1].trim().replace(/^\*\*(.+)\*\*$/, '$1') ?? '';
    const fieldLabel = aliases[label] ?? label;
    const fields = currentSection === 'supplement' ? ProfileSupplementSection.fields : section.fields;
    const field = fields.find((candidate) => candidate.label === fieldLabel);
    if (match && field) {
      if (values.has(field.label)) return { draft: { ...item }, mode: 'text' };
      currentField = field;
      currentValue = [match[2]];
      values.set(field.label, currentValue);
      continue;
    }
    if (currentField?.multiline && currentValue) currentValue.push(rawLine);
    else { extraLines.push(rawLine); currentField = undefined; currentValue = undefined; }
  }
  if (!section.fields.some((field) => values.has(field.label))) {
    const bodyField = item.category === 'other' ? '资料说明' : item.category === 'skill_certificate' ? '说明' : undefined;
    if (!bodyField) return { draft: { ...item }, mode: 'text' };
    values.set(bodyField, [item.content]);
    extraLines.length = 0;
    values.delete('原有内容');
  }
  const fields = section.fields.map((field) => `${field.label}：${(values.get(field.label) ?? []).join('\n').trimEnd()}`);
  const extra = [(values.get('原有内容') ?? []).join('\n'), extraLines.join('\n')].filter((value) => value.trim()).join('\n\n').trim();
  const content = [`[${section.title}]\n${fields.join('\n')}`, extra ? `[${ProfileSupplementSection.title}]\n原有内容：${extra}` : ''].filter(Boolean).join('\n\n');
  return { draft: { ...item, content }, mode: 'fields' };
}

const DefaultProfileTitles: Record<ProfileCategory, string> = {
  application: '个人信息', education: '教育经历', work: '工作经历', job_intention: '求职意向', project: '项目经历', skill_certificate: '技能/证书', other: '其他资料',
};

function EscapeRegularExpression(value: string) { return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function CreateProfileDraft(category: ProfileCategory): Partial<ProfileItem> {
  return { category, title: DefaultProfileTitles[category], content: ProfileTemplateForCategory(category) };
}

/** 多行字段延续到模板中的下一字段；正文里的冒号、列表和空行不再被截成隐藏内容。 */
function ProfileFieldPattern(sectionTitle: string, fieldLabel: string): RegExp {
  const section = AllProfileSections.find((item) => item.title === sectionTitle);
  const prefix = `(^[\\t ]*${EscapeRegularExpression(fieldLabel)}[：:][\\t ]*)`;
  if (!section?.fields.find((field) => field.label === fieldLabel)?.multiline) return new RegExp(`${prefix}([^\\r\\n]*)`, 'm');
  const labels = section.fields.map((field) => EscapeRegularExpression(field.label)).join('|');
  return new RegExp(`${prefix}([^\\r\\n]*(?:\\r?\\n(?![\\t ]*(?:${labels})[：:])[^\\r\\n]*)*)`, 'm');
}

function GetProfileField(content: string, sectionTitle: string, fieldLabel: string) {
  const sectionPattern = new RegExp(`\\[${EscapeRegularExpression(sectionTitle)}\\]\\s*([\\s\\S]*?)(?=\\r?\\n\\s*\\[[^\\]\\r\\n]+\\]|$)`);
  const sectionMatch = content.match(sectionPattern);
  const section = sectionMatch?.[1] ?? '';
  // 冒号后的空白只能匹配行内空格；\\s 会吞掉换行并把下一字段标签当作当前字段值。
  const value = section.match(ProfileFieldPattern(sectionTitle, fieldLabel))?.[2] ?? '';
  const multiline = AllProfileSections.find((item) => item.title === sectionTitle)?.fields.find((field) => field.label === fieldLabel)?.multiline;
  // 多行输入保留末尾换行，否则输入 Enter 后受控文本框会立即把换行删掉。
  return multiline ? value : value.trim();
}

function UpdateProfileField(content: string, sectionTitle: string, fieldLabel: string, value: string) {
  const sectionPattern = new RegExp(`(\\[${EscapeRegularExpression(sectionTitle)}\\]\\s*[\\s\\S]*?)(?=\\r?\\n\\s*\\[[^\\]\\r\\n]+\\]|$)`);
  const fieldPattern = ProfileFieldPattern(sectionTitle, fieldLabel);
  if (!sectionPattern.test(content)) return `${content.trimEnd()}\n\n[${sectionTitle}]\n${fieldLabel}：${value}`;
  return content.replace(sectionPattern, (section) => {
    // 回调替换避免粘贴文本中的 $&、$1 被解释成正则替换指令。
    if (fieldPattern.test(section)) return section.replace(fieldPattern, (_match, prefix: string) => `${prefix}${value}`);
    return `${section}${section.endsWith('\n') ? '' : '\n'}${fieldLabel}：${value}`;
  });
}

/** 保留已编辑内容；只有空草稿或未修改模板切换分类时才替换为目标分类模板。 */
function ChangeProfileDraftCategory(draft: Partial<ProfileItem>, nextCategory: ProfileCategory): Partial<ProfileItem> {
  const currentTemplate = draft.category ? ProfileTemplateForCategory(draft.category) : '';
  const canReplace = !draft.content?.trim() || draft.content === currentTemplate;
  return canReplace ? CreateProfileDraft(nextCategory) : { ...draft, category: nextCategory };
}

function IsProfileDateValue(value: string): boolean {
  return /^\d{4}[-.]\d{1,2}(?:[-.]\d{1,2})?$/.test(value.trim());
}

/** 校验与表单共用字段定位，必填缺失和日期格式错误都返回到对应控件。 */
function GetProfileFieldId(category: ProfileCategory, sectionIndex: number, fieldIndex: number): string {
  return `profile-${category}-${sectionIndex}-${fieldIndex}`;
}

function GetProfileDraftErrors(draft: Partial<ProfileItem>, original?: Partial<ProfileItem>, mode: ProfileEditMode = 'fields'): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!draft.title?.trim()) errors['profile-title'] = '请填写标题';
  if (mode === 'text') {
    if (!draft.content?.trim()) errors['profile-content'] = '请填写档案内容';
    return errors;
  }
  const category = draft.category;
  if (!category) return errors;
  ProfileTemplateSections[category].forEach((section, sectionIndex) => {
    section.fields.forEach((field, fieldIndex) => {
      const value = GetProfileField(draft.content ?? '', section.title, field.label);
      const fieldId = GetProfileFieldId(category, sectionIndex, fieldIndex);
      // 已有不完整档案允许局部补充；新增或主动清空的必填字段仍沿用校验。
      if (original?.category === category && value === GetProfileField(original.content ?? '', section.title, field.label)) return;
      if (field.required && !value.trim()) errors[fieldId] = `请填写${field.label}`;
      else if (field.date && value && !IsProfileDateValue(value)) errors[fieldId] = `请使用 ${DatePlaceholder} 格式`;
    });
  });
  return errors;
}

export {
  ChangeProfileDraftCategory,
  CreateProfileDraft,
  DatePlaceholder,
  DefaultProfileTitles,
  GetProfileField,
  GetProfileFieldId,
  GetProfileDraftErrors,
  IsProfileDateValue,
  ProfileTemplateForCategory,
  ProfileTemplateSections,
  UpdateProfileField,
};
