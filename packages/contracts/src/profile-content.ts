import type { ProfileCategory } from './enums';

export type ProfileTemplateField = {
  label: string;
  required?: boolean;
  date?: boolean;
  multiline?: boolean;
  options?: readonly string[];
};

export type ProfileTemplateSection = {
  title: string;
  fields: readonly ProfileTemplateField[];
};

/** 未纳入固定字段的资料仍需可见、可编辑，不能在格式转换中丢弃。 */
export const ProfileSupplementSection: ProfileTemplateSection = {
  title: '补充内容', fields: [{ label: '原有内容', multiline: true }],
};

/** 档案按分类独立创建，避免再以一张聚合投递资料承载所有经历。 */
export const ProfileTemplateSections: Record<ProfileCategory, readonly ProfileTemplateSection[]> = {
  application: [{
    title: '个人信息',
    fields: [
      { label: '姓名', required: true }, { label: '性别', required: true }, { label: '出生日期', required: true, date: true },
      { label: '邮箱', required: true }, { label: '手机号码', required: true }, { label: '证件号码', required: true },
      { label: '毕业时间', required: true, date: true }, { label: '工作年限', required: true }, { label: '国籍/地区', required: true },
      { label: '籍贯', required: true }, { label: '民族', required: true }, { label: '政治面貌', required: true },
      { label: '现居住地', required: true }, { label: '户口所在地', required: true },
    ],
  }],
  education: [{
    title: '教育经历',
    fields: [
      { label: '学校名称', required: true }, { label: '开始时间', required: true, date: true }, { label: '结束时间', required: true, date: true },
      { label: '学历类型', required: true, options: ['统招全日制', '统招非全日制', '海外及港澳台', '其他'] }, { label: '专业名称', required: true }, { label: '学历', required: true }, { label: '学位', required: true },
    ],
  }],
  work: [{
    title: '工作经历',
    fields: [
      { label: '公司名称', required: true }, { label: '开始时间', required: true, date: true }, { label: '结束时间', required: true, date: true },
      { label: '职位名称', required: true }, { label: '部门' }, { label: '企业性质' }, { label: '企业规模' }, { label: '职位年薪' },
      { label: '工作职责/内容', required: true, multiline: true },
    ],
  }],
  job_intention: [{
    title: '求职意向',
    fields: [
      { label: '期望工作城市', required: true }, { label: '期望职能', required: true }, { label: '期望薪资', required: true }, { label: '到岗时间', required: true, options: ['1周内', '1月内', '三月内'] },
    ],
  }],
  project: [{
    title: '项目经历',
    fields: [
      { label: '项目名称', required: true }, { label: '开始时间', required: true, date: true }, { label: '结束时间', required: true, date: true },
      { label: '项目描述', required: true, multiline: true }, { label: '项目角色', required: true }, { label: '项目职责/内容', required: true, multiline: true },
    ],
  }],
  skill_certificate: [{
    title: '技能/证书',
    fields: [
      { label: '技能/证书名称', required: true }, { label: '等级' }, { label: '获得时间', date: true }, { label: '发证机构' }, { label: '说明', multiline: true },
    ],
  }],
  other: [{
    title: '其他资料',
    fields: [{ label: '资料说明', required: true, multiline: true }],
  }],
};

export function ProfileTemplateForCategory(category: ProfileCategory): string {
  return ProfileTemplateSections[category]
    .map((section) => `[${section.title}]\n${section.fields.map((field) => `${field.label}：`).join('\n')}`)
    .join('\n\n');
}

/** 工具与编辑器共用正文模板，字段格式说明随界面模板一起更新。 */
export function CreateProfileContentJsonSchema(): Record<string, unknown> {
  const templates = Object.entries(ProfileTemplateSections).map(([category, sections]) => {
    const options = sections.flatMap((section) => section.fields.flatMap((field) => field.options
      ? [`For ${field.label} use ${field.options.join(', ')}.`] : []));
    return [category, ProfileTemplateForCategory(category as ProfileCategory), ...options].join('\n');
  });
  return {
    type: 'string',
    maxLength: 50000,
    description: [
      'Full content of one profile record. For new or edited content use the template for its category with the exact section header and field labels shown below. Keep multiline text under its field. Dates use YYYY-MM, YYYY.MM or the corresponding full date. Leave unknown facts empty and preserve unrelated facts. Keep unchanged records verbatim. Additional facts go under [补充内容] in the multiline field 原有内容. Use separate records for separate education, work or project experiences.',
      ...templates,
    ].join('\n\n'),
  };
}
