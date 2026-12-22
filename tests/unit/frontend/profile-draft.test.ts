import { describe, expect, it } from 'vitest';
import {
  ChangeProfileDraftCategory,
  CreateProfileDraft,
  GetProfileDraftErrors,
  GetProfileField,
  GetProfileFieldId,
  IsProfileDateValue,
  ProfileTemplateForCategory,
  ProfileTemplateSections,
  PrepareProfileEdit,
  UpdateProfileField,
} from '../../../src/features/profile/profileDraft';

describe('档案草稿模板', () => {
  it('未分区的 Agent 档案回填字段别名，修改一个字段后保留其他资料', () => {
    const original = { id: 'personal', category: 'application' as const, title: '基本信息', content: '姓名：用户\n性别：男\n出生年月：2005.01\n电话：13800000000\n现居城市：广州\nGitHub：https://github.com/example\n备注：保留完整说明' };
    const { draft, mode } = PrepareProfileEdit(original);
    expect(mode).toBe('fields');
    expect(GetProfileField(draft.content, '个人信息', '姓名')).toBe('用户');
    expect(GetProfileField(draft.content, '个人信息', '出生日期')).toBe('2005.01');
    expect(GetProfileField(draft.content, '个人信息', '手机号码')).toBe('13800000000');
    expect(GetProfileField(draft.content, '个人信息', '现居住地')).toBe('广州');
    expect(GetProfileField(draft.content, '补充内容', '原有内容')).toBe('GitHub：https://github.com/example\n备注：保留完整说明');
    const content = UpdateProfileField(draft.content, '个人信息', '现居住地', '南昌');
    expect(GetProfileField(content, '个人信息', '现居住地')).toBe('南昌');
    expect(GetProfileField(content, '个人信息', '姓名')).toBe('用户');
    expect(content).toContain('GitHub：https://github.com/example');
    expect(PrepareProfileEdit({ ...draft, content }).draft.content).toBe(content);
    expect(original.content).not.toContain('[个人信息]');
  });

  it('教育和求职意向兼容旧字段名，未定义的原文与自定义选项仍完整保留', () => {
    const education = PrepareProfileEdit({ id: 'education', category: 'education', title: '教育经历', content: '学校：示例大学\n专业：工商管理\n入学时间：2023.09\n毕业时间：2027.06\nGPA：3.5/4' }).draft;
    expect(GetProfileField(education.content, '教育经历', '学校名称')).toBe('示例大学');
    expect(GetProfileField(education.content, '教育经历', '专业名称')).toBe('工商管理');
    expect(GetProfileField(education.content, '教育经历', '结束时间')).toBe('2027.06');
    expect(GetProfileField(education.content, '补充内容', '原有内容')).toBe('GPA：3.5/4');
    const preference = PrepareProfileEdit({ id: 'preference', category: 'job_intention', title: '求职意向', content: '目标岗位：产品经理\n求职城市：广州\n到岗时间：两周内\n求职类型：实习' }).draft;
    expect(GetProfileField(preference.content, '求职意向', '期望职能')).toBe('产品经理');
    expect(GetProfileField(preference.content, '求职意向', '期望工作城市')).toBe('广州');
    expect(GetProfileField(preference.content, '求职意向', '到岗时间')).toBe('两周内');
    expect(preference.content).toContain('求职类型：实习');
  });

  it('其他资料与技能段落作为多行正文回填，不丢弃列表、网址和空行', () => {
    const content = '- 沟通：负责跨组协作\n\n- 作品集：https://example.com/work';
    const other = PrepareProfileEdit({ id: 'other', category: 'other', title: '个人素养', content });
    expect(other.mode).toBe('fields');
    expect(GetProfileField(other.draft.content, '其他资料', '资料说明')).toBe(content);
    const skills = PrepareProfileEdit({ id: 'skill', category: 'skill_certificate', title: '专业技能', content });
    expect(GetProfileField(skills.draft.content, '技能/证书', '说明')).toBe(content);
    expect(PrepareProfileEdit(skills.draft).draft.content).toBe(skills.draft.content);
  });

  it('有重复经历字段、未知小节或自由正文时保留完整文本供编辑', () => {
    for (const content of ['项目一：招聘助手\n角色：产品设计\n项目二：知识库\n角色：开发', '[项目详情]\n说明：第一段\n第二段', '独立设计并开发招聘助手。']) {
      const original = { id: 'project', category: 'project' as const, title: '项目经历', content };
      expect(PrepareProfileEdit(original)).toEqual({ draft: original, mode: 'text' });
      expect(GetProfileDraftErrors(original, original, 'text')).toEqual({});
    }
    expect(GetProfileDraftErrors({ title: '项目经历', content: '' }, undefined, 'text')).toEqual({ 'profile-content': '请填写档案内容' });
  });

  it('已有不完整档案可局部修改，清空已有必填值或新增错误日期时仍校验', () => {
    const { draft } = PrepareProfileEdit({ id: 'personal', category: 'application', title: '个人信息', content: '[基本信息]\n姓名：用户\n电话：13800000000' });
    const modified = { ...draft, content: UpdateProfileField(draft.content, '个人信息', '手机号码', '13900000000') };
    expect(GetProfileDraftErrors(modified, draft)).toEqual({});
    const cleared = { ...modified, content: UpdateProfileField(modified.content, '个人信息', '姓名', '') };
    expect(GetProfileDraftErrors(cleared, draft)[GetProfileFieldId('application', 0, 0)]).toBe('请填写姓名');
    const invalidDate = { ...modified, content: UpdateProfileField(modified.content, '个人信息', '出生日期', '200501') };
    expect(GetProfileDraftErrors(invalidDate, draft)[GetProfileFieldId('application', 0, 2)]).toContain('格式');
  });

  it('七类标准模板及多行字段再次编辑时保持内容，切换分类也保留原文', () => {
    for (const category of Object.keys(ProfileTemplateSections) as Array<keyof typeof ProfileTemplateSections>) {
      let content = ProfileTemplateForCategory(category);
      for (const section of ProfileTemplateSections[category]) {
        for (const field of section.fields) {
          const value = field.multiline ? '第一段\n技术方案：https://example.com\n\n第二段' : field.date ? '2026-10' : field.options?.[0] ?? '已填写';
          content = UpdateProfileField(content, section.title, field.label, value);
        }
      }
      const item = { id: category, category, title: '资料', content };
      expect(PrepareProfileEdit(item)).toEqual({ draft: item, mode: 'fields' });
    }
    const original = CreateProfileDraft('application');
    const changed = ChangeProfileDraftCategory({ ...original, content: UpdateProfileField(original.content!, '个人信息', '姓名', '用户') }, 'other');
    const prepared = PrepareProfileEdit({ ...changed, category: 'other', content: changed.content! });
    expect(prepared.mode).toBe('text');
    expect(prepared.draft.content).toBe(changed.content);
  });

  it('每种档案分类创建时均使用本类型模板', () => {
    const expectedSections = {
      application: '个人信息', education: '教育经历', work: '工作经历', job_intention: '求职意向', project: '项目经历', skill_certificate: '技能/证书', other: '其他资料',
    } as const;

    for (const [category, section] of Object.entries(expectedSections)) {
      const draft = CreateProfileDraft(category as keyof typeof expectedSections);
      expect(draft.content).toContain(`[${section}]`);
      expect(draft.content).toBe(ProfileTemplateForCategory(category as keyof typeof expectedSections));
    }
  });

  it('附件要求的各类字段均写入对应模板', () => {
    expect(ProfileTemplateSections.application[0].fields.map((field) => field.label)).toEqual([
      '姓名', '性别', '出生日期', '邮箱', '手机号码', '证件号码', '毕业时间', '工作年限', '国籍/地区', '籍贯', '民族', '政治面貌', '现居住地', '户口所在地',
    ]);
    expect(ProfileTemplateSections.education[0].fields.map((field) => field.label)).toEqual(['学校名称', '开始时间', '结束时间', '学历类型', '专业名称', '学历', '学位']);
    expect(ProfileTemplateSections.work[0].fields.map((field) => field.label)).toContain('工作职责/内容');
    expect(ProfileTemplateSections.job_intention[0].fields.map((field) => field.label)).toEqual(['期望工作城市', '期望职能', '期望薪资', '到岗时间']);
    expect(ProfileTemplateSections.education[0].fields.find((field) => field.label === '学历类型')?.options).toEqual(['统招全日制', '统招非全日制', '海外及港澳台', '其他']);
    expect(ProfileTemplateSections.job_intention[0].fields.find((field) => field.label === '到岗时间')?.options).toEqual(['1周内', '1月内', '三月内']);
    expect(ProfileTemplateSections.project[0].fields.map((field) => field.label)).toContain('项目职责/内容');
  });

  it('附件标注为必填的字段保留 required 标记', () => {
    expect(ProfileTemplateSections.work[0].fields.find((field) => field.label === '部门')?.required).toBeUndefined();
    expect(ProfileTemplateSections.work[0].fields.find((field) => field.label === '公司名称')?.required).toBe(true);
    expect(ProfileTemplateSections.project[0].fields.find((field) => field.label === '项目描述')?.required).toBe(true);
  });

  it('从未修改模板切换分类时替换为目标分类模板', () => {
    const personal = CreateProfileDraft('application');
    const changed = ChangeProfileDraftCategory(personal, 'work');

    expect(changed).toEqual(CreateProfileDraft('work'));
  });

  it('切换分类时保留已经编辑的内容', () => {
    const personal = CreateProfileDraft('application');
    const edited = { ...personal, content: UpdateProfileField(personal.content ?? '', '个人信息', '姓名', '范炜乾') };

    expect(ChangeProfileDraftCategory(edited, 'other')).toEqual({ ...edited, category: 'other' });
  });

  it('更新一个字段不会覆盖相邻字段', () => {
    const template = ProfileTemplateForCategory('education');
    const updated = UpdateProfileField(template, '教育经历', '学校名称', '测试大学');

    expect(GetProfileField(updated, '教育经历', '学校名称')).toBe('测试大学');
    expect(GetProfileField(updated, '教育经历', '开始时间')).toBe('');
    expect(GetProfileField(updated, '教育经历', '学位')).toBe('');
  });

  it('不读取未分区旧档案中的同名字段', () => {
    expect(GetProfileField('姓名：旧版用户', '个人信息', '姓名')).toBe('');
  });

  it('多行粘贴完整回显，正文中的冒号和空行不截断，后续字段保持不变', () => {
    const template = ProfileTemplateForCategory('project');
    const value = '第一段项目介绍\n技术方案：React + TypeScript\n\n- 负责产品设计\n- 完成交付';
    const updated = UpdateProfileField(template, '项目经历', '项目描述', value);
    expect(GetProfileField(updated, '项目经历', '项目描述')).toBe(value);
    expect(GetProfileField(updated, '项目经历', '项目角色')).toBe('');
    expect(GetProfileField(updated, '项目经历', '项目职责/内容')).toBe('');
  });

  it('反复粘贴、替换和清空多行字段，不残留旧段落或重复内容', () => {
    const template = ProfileTemplateForCategory('project');
    const first = UpdateProfileField(template, '项目经历', '项目描述', '旧内容\n旧段落\n旧说明：不能残留');
    const second = UpdateProfileField(first, '项目经历', '项目描述', '新内容\n新段落');
    expect(second).not.toContain('旧');
    expect(GetProfileField(second, '项目经历', '项目描述')).toBe('新内容\n新段落');
    const cleared = UpdateProfileField(second, '项目经历', '项目描述', '');
    expect(cleared).toBe(template);
  });

  it('多行编辑保留 Enter 和末尾空行，校验仍拒绝纯空白内容', () => {
    const draft = CreateProfileDraft('other');
    const content = UpdateProfileField(draft.content!, '其他资料', '资料说明', '第一行\n\n');
    expect(GetProfileField(content, '其他资料', '资料说明')).toBe('第一行\n\n');
    const blank = UpdateProfileField(content, '其他资料', '资料说明', '\n\n');
    expect(GetProfileDraftErrors({ ...draft, content: blank })[GetProfileFieldId('other', 0, 0)]).toBeTruthy();
  });

  it('兼容 CRLF 和后续小节，粘贴的替换符号按原文保存', () => {
    const content = '[项目经历]\r\n项目描述：旧第一行\r\n旧第二行\r\n项目角色：负责人\r\n\r\n[其他资料]\r\n资料说明：保留';
    const value = '预算 $1 与 $&\n交付说明：原样保存';
    const updated = UpdateProfileField(content, '项目经历', '项目描述', value);
    expect(GetProfileField(updated, '项目经历', '项目描述')).toBe(value);
    expect(GetProfileField(updated, '项目经历', '项目角色')).toBe('负责人');
    expect(updated).toContain('[其他资料]\r\n资料说明：保留');
    expect(updated).not.toContain('旧第二行');
  });

  it('日期字段只接受横线或点号分隔的年月或年月日', () => {
    expect(IsProfileDateValue('2026-09')).toBe(true);
    expect(IsProfileDateValue('2026.09.08')).toBe(true);
    expect(IsProfileDateValue('2026/09')).toBe(false);
    expect(IsProfileDateValue('202609')).toBe(false);
  });

  it('所有分类的空模板均报告每个缺失必填项，空白输入不能通过校验', () => {
    for (const category of Object.keys(ProfileTemplateSections) as Array<keyof typeof ProfileTemplateSections>) {
      const draft = CreateProfileDraft(category);
      const errors = GetProfileDraftErrors(draft);
      const required = ProfileTemplateSections[category].flatMap((section, sectionIndex) => section.fields
        .flatMap((field, fieldIndex) => field.required ? [GetProfileFieldId(category, sectionIndex, fieldIndex)] : []));
      expect(Object.keys(errors)).toEqual(required);
      expect(GetProfileDraftErrors({ ...draft, title: ' \t ' })['profile-title']).toBe('请填写标题');
      const firstSection = ProfileTemplateSections[category][0];
      const firstRequired = firstSection.fields.findIndex((field) => field.required);
      const content = UpdateProfileField(draft.content!, firstSection.title, firstSection.fields[firstRequired].label, ' \t ');
      expect(GetProfileDraftErrors({ ...draft, content })[GetProfileFieldId(category, 0, firstRequired)]).toBeTruthy();
    }
  });

  it('只填写必填项即可保存，各分类空选填项不阻拦，包含下拉和多行字段', () => {
    for (const category of Object.keys(ProfileTemplateSections) as Array<keyof typeof ProfileTemplateSections>) {
      const draft = CreateProfileDraft(category);
      let content = draft.content!;
      for (const section of ProfileTemplateSections[category]) {
        for (const field of section.fields.filter((field) => field.required)) {
          content = UpdateProfileField(content, section.title, field.label, field.date ? '2026-10' : field.options?.[0] ?? '已填写');
        }
      }
      expect(GetProfileDraftErrors({ ...draft, content })).toEqual({});
    }
  });

  it('日期格式错误关联到具体控件，修正后仅移除该字段的错误', () => {
    const draft = CreateProfileDraft('work');
    const content = UpdateProfileField(draft.content!, '工作经历', '开始时间', '2026/10');
    const errors = GetProfileDraftErrors({ ...draft, content });
    expect(errors[GetProfileFieldId('work', 0, 1)]).toContain('格式');
    const corrected = GetProfileDraftErrors({ ...draft, content: UpdateProfileField(content, '工作经历', '开始时间', '2026.10') });
    const { [GetProfileFieldId('work', 0, 1)]: _dateError, ...remaining } = errors;
    expect(corrected).toEqual(remaining);
  });

  it('选填日期留空允许，但已填的错误日期仍需修正', () => {
    const draft = CreateProfileDraft('skill_certificate');
    const content = UpdateProfileField(draft.content!, '技能/证书', '技能/证书名称', '测试证书');
    expect(GetProfileDraftErrors({ ...draft, content })).toEqual({});
    const invalid = UpdateProfileField(content, '技能/证书', '获得时间', '202610');
    expect(Object.keys(GetProfileDraftErrors({ ...draft, content: invalid }))).toEqual([GetProfileFieldId('skill_certificate', 0, 2)]);
  });
});
