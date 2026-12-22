import { NormalizeFormLabel } from './form-values';
import type { FormSection, FormValueType } from './form-model';
import type { BrowserFormSourceField } from '@avery/agent-sdk';

export const FormFieldAliases: Array<[BrowserFormSourceField, string[]]> = [
  ['emergencyContactName', ['紧急联系人', '紧急联系人姓名', 'emergencycontactname']],
  ['emergencyContactPhone', ['紧急联系电话', '紧急联系人电话', '紧急联系人手机', 'emergencycontactphone']],
  ['idNumber', ['证件号码', '证件号', '身份证号', '身份证号码', 'idnumber', 'identitynumber', 'identity card no.', 'identity card number']],
  ['idType', ['证件类型', '证件种类', 'idtype']],
  ['phone', ['手机号', '手机号码', '联系电话', '电话', 'phone', 'phone number', 'mobile', 'mobile number', 'tel']],
  ['email', ['邮箱', '电子邮箱', '电子邮件', 'email', 'email address']],
  ['github', ['GitHub', 'GitHub URL', 'GitHub profile']],
  ['supplementalInfo', ['自我评价或其他补充信息', '自我评价和补充信息', '补充信息', '其他补充信息', '自我评价', 'additional information', 'other information', 'self evaluation', 'others']],
  ['name', ['姓名', '真实姓名', 'name', 'fullname']],
  ['gender', ['性别', 'gender', 'sex']],
  ['birthDate', ['出生日期', '出生日期 (年龄)', '出生年月', '生日', 'birthdate', 'birthday']],
  ['nationality', ['国籍', '国籍/地区', '国家/地区', 'nationality']],
  ['nativePlace', ['籍贯', '祖籍', 'nativeplace']],
  ['ethnicity', ['民族', 'ethnicity']],
  ['residence', ['现居地', '居住地', '现居住地', '所在地', 'residence', 'currentlocation']],
  ['hukou', ['户籍所在地', '户口所在地', '户籍', 'hukou']],
  ['workYears', ['工作年限', '工作经验', '从业年限', 'workyears', 'workexperience']],
  ['politicalStatus', ['政治面貌', 'politicalstatus']],
  ['maritalStatus', ['婚姻状况', '婚姻状态', 'maritalstatus']],
  ['height', ['身高', '身高(厘米)', '身高（cm）', 'height']],
  ['weight', ['体重', '体重(公斤)', '体重（kg）', 'weight']],
  ['englishLevel', ['英语等级', '英语能力', '英语水平', 'english level']],
  ['englishScore', ['英语等级成绩', '英语成绩', '英语考试成绩', 'english score']],
  ['school', ['学校', '学校名称', '毕业院校', '院校', 'school', 'university']],
  ['major', ['专业', '专业名称', '最近毕业专业', 'major']],
  ['educationType', ['学历类型', '学历性质', '学习形式', '教育类型', 'educationtype', 'studytype']],
  ['educationDepartment', ['学院（院系）', '学院', '院系', '所在院系全称', 'faculty', 'school department']],
  ['educationRole', ['在校职务', '在校任职', '校内职务']],
  ['degreeLevel', ['学历', '最高学历', 'educationlevel', 'degreelevel', 'degree']],
  ['degree', ['学位', '最高学位', 'academic degree', 'degree awarded']],
  ['gpa', ['GPA', 'GPA成绩', '成绩（GPA）', '个人成绩', '个人成绩/GPA', '平均绩点', '绩点', 'grade point average']],
  ['maxGrade', ['满分成绩', '成绩满分制', '满分绩点', 'GPA满分', 'maximum gpa']],
  ['ranking', ['成绩排名', '专业排名', '年级排名', 'class rank']],
  ['lab', ['实验室', 'laboratory', 'research lab']],
  ['advisor', ['导师', '导师姓名', 'advisor', 'supervisor', 'academic advisor', 'research supervisor']],
  ['nationalScholarship', ['是否获得国家奖学金', '国家奖学金', 'national scholarship']],
  ['company', ['公司', '公司名称', '单位名称', '工作单位', 'company', 'employer']],
  ['position', ['职位', '职位名称', '岗位名称', '职务', 'position', 'jobtitle']],
  ['department', ['部门', '所在部门', '部门名称', 'department']],
  ['companyNature', ['企业性质', '公司性质', 'companynature']],
  ['companySize', ['企业规模', '公司规模', 'companysize']],
  ['annualSalary', ['职位年薪', '年薪', 'annualsalary']],
  ['workDescription', ['工作内容', '工作描述', '工作职责', '工作职责与成果', '职责描述', 'workdescription', 'job description']],
  ['projectName', ['项目名称', '项目名', 'projectname', 'project title']],
  ['projectRole', ['项目角色', '担任角色', '承担角色', 'projectrole']],
  ['projectDescription', ['项目描述', '项目背景、个人贡献与成果', '项目内容', 'projectdescription']],
  ['projectUrl', ['项目链接', '项目/作品链接', '项目网址', '项目URL', 'project url', 'project link']],
  ['languageName', ['外语语种', '语言名称', '语种', '语言', 'language name']],
  ['languageProficiency', ['掌握程度', '熟练程度', '精通程度', '语言熟练度', 'language proficiency']],
  ['campusName', ['实践名称', '校园实践名称', '活动名称']],
  ['campusDescription', ['实践描述', '校园实践描述']],
  ['projectResponsibility', ['项目职责', '项目中职责', '项目负责内容', '项目责任', 'projectresponsibility', 'projectresponsibilities']],
  ['startDate', ['开始时间', '起始时间', '入学时间', '入职时间', 'startdate', 'enrollment date']],
  ['endDate', ['结束时间', '毕业时间', '预计毕业时间', '毕业/预计毕业时间', '毕业日期', '离职时间', 'enddate', 'graduation date']],
  ['targetRole', ['目标岗位', '期望职位', '期望岗位', '求职岗位', '第一意向岗位', '第二意向岗位', 'targetrole']],
  ['targetProvince', ['期望省份', '工作省份', 'targetprovince']],
  ['targetCity', ['期望城市', '工作城市', '意向城市', '意向工作城市', 'targetcity']],
  ['targetCategory', ['期望职类', '职位类别', '目标职类', 'targetcategory']],
  ['targetFunction', ['期望职能', '职位职能', '目标职能', 'targetfunction']],
  ['salary', ['期望薪资', '薪资要求', '期望月薪', 'expectedsalary', 'salary']],
  ['expectedAnnualSalary', ['期望年薪', '期望年度薪资', 'expected annual salary']],
  ['availability', ['到岗时间', '可到岗时间', '预计入职时间', 'availability']],
  ['informationSource', ['信息来源', '获知渠道', '招聘渠道', 'informationsource', 'recruitment information source']],
  ['workMode', ['工作方式', '办公方式', 'workmode']],
  ['jobSeekingType', ['工作类型', '求职类型', '用工类型', 'jobseekingtype', 'employmenttype']],
  ['acceptTransfer', ['是否服从调配', '服从调配', '接受调配', 'accepttransfer', 'acceptrelocation']],
  ['acceptGlobalAssignment', ['是否接受全球派遣', '全球派遣', '海外派遣', 'acceptglobalassignment', 'globalmobility']],
];

export type FormFieldDefinition = {
  concept: string;
  section: FormSection;
  valueType: FormValueType;
  reusable?: boolean;
};

export const FormFieldDefinitions: Record<string, FormFieldDefinition> = {
  emergencyContactName: { concept: 'personal.emergencyContactName', section: 'personal', valueType: 'text' },
  emergencyContactPhone: { concept: 'personal.emergencyContactPhone', section: 'personal', valueType: 'phone' },
  idNumber: { concept: 'personal.idNumber', section: 'personal', valueType: 'text' },
  idType: { concept: 'personal.idType', section: 'personal', valueType: 'enum' },
  phone: { concept: 'personal.phone', section: 'personal', valueType: 'phone', reusable: true },
  email: { concept: 'personal.email', section: 'personal', valueType: 'email', reusable: true },
  github: { concept: 'personal.github', section: 'personal', valueType: 'text', reusable: true },
  supplementalInfo: { concept: 'personal.supplementalInfo', section: 'personal', valueType: 'text' },
  name: { concept: 'personal.name', section: 'personal', valueType: 'text', reusable: true },
  gender: { concept: 'personal.gender', section: 'personal', valueType: 'enum' },
  birthDate: { concept: 'personal.birthDate', section: 'personal', valueType: 'date' },
  nationality: { concept: 'personal.nationality', section: 'personal', valueType: 'enum' },
  nativePlace: { concept: 'personal.nativePlace', section: 'personal', valueType: 'region' },
  ethnicity: { concept: 'personal.ethnicity', section: 'personal', valueType: 'enum' },
  residence: { concept: 'personal.currentRegion', section: 'personal', valueType: 'region' },
  hukou: { concept: 'personal.hukouRegion', section: 'personal', valueType: 'region' },
  workYears: { concept: 'personal.workYears', section: 'personal', valueType: 'enum' },
  politicalStatus: { concept: 'personal.politicalStatus', section: 'personal', valueType: 'enum' },
  maritalStatus: { concept: 'personal.maritalStatus', section: 'personal', valueType: 'enum' },
  height: { concept: 'personal.height', section: 'personal', valueType: 'text' },
  weight: { concept: 'personal.weight', section: 'personal', valueType: 'text' },
  englishLevel: { concept: 'personal.englishLevel', section: 'personal', valueType: 'enum' },
  englishScore: { concept: 'personal.englishScore', section: 'personal', valueType: 'text' },
  school: { concept: 'education.school', section: 'education', valueType: 'text' },
  major: { concept: 'education.major', section: 'education', valueType: 'text' },
  educationType: { concept: 'education.educationMode', section: 'education', valueType: 'enum' },
  educationDepartment: { concept: 'education.department', section: 'education', valueType: 'text' },
  educationRole: { concept: 'education.role', section: 'education', valueType: 'text' },
  degreeLevel: { concept: 'education.degreeLevel', section: 'education', valueType: 'enum' },
  degree: { concept: 'education.degree', section: 'education', valueType: 'enum' },
  gpa: { concept: 'education.gpa', section: 'education', valueType: 'text' },
  maxGrade: { concept: 'education.maxGrade', section: 'education', valueType: 'text' },
  ranking: { concept: 'education.ranking', section: 'education', valueType: 'enum' },
  lab: { concept: 'education.lab', section: 'education', valueType: 'text' },
  advisor: { concept: 'education.advisor', section: 'education', valueType: 'text' },
  nationalScholarship: { concept: 'education.nationalScholarship', section: 'education', valueType: 'enum' },
  company: { concept: 'work.company', section: 'work', valueType: 'text' },
  position: { concept: 'work.title', section: 'work', valueType: 'text' },
  department: { concept: 'work.department', section: 'work', valueType: 'text' },
  companyNature: { concept: 'work.companyNature', section: 'work', valueType: 'enum' },
  companySize: { concept: 'work.companySize', section: 'work', valueType: 'enum' },
  annualSalary: { concept: 'work.annualSalary', section: 'work', valueType: 'text' },
  workDescription: { concept: 'work.description', section: 'work', valueType: 'text' },
  projectName: { concept: 'project.name', section: 'project', valueType: 'text' },
  campusName: { concept: 'campus.name', section: 'campus', valueType: 'text' },
  campusDescription: { concept: 'campus.description', section: 'campus', valueType: 'text' },
  projectRole: { concept: 'project.role', section: 'project', valueType: 'text' },
  projectDescription: { concept: 'project.description', section: 'project', valueType: 'text' },
  projectUrl: { concept: 'project.url', section: 'project', valueType: 'text' },
  languageName: { concept: 'language.name', section: 'language', valueType: 'enum' },
  languageProficiency: { concept: 'language.proficiency', section: 'language', valueType: 'enum' },
  projectResponsibility: { concept: 'project.responsibility', section: 'project', valueType: 'text' },
  targetRole: { concept: 'preference.targetRole', section: 'preference', valueType: 'text' },
  targetProvince: { concept: 'preference.targetRegion', section: 'preference', valueType: 'region' },
  targetCity: { concept: 'preference.targetRegion', section: 'preference', valueType: 'region' },
  targetCategory: { concept: 'preference.targetCategory', section: 'preference', valueType: 'enum' },
  targetFunction: { concept: 'preference.targetFunction', section: 'preference', valueType: 'enum' },
  salary: { concept: 'preference.expectedSalary', section: 'preference', valueType: 'text' },
  expectedAnnualSalary: { concept: 'preference.expectedAnnualSalary', section: 'preference', valueType: 'text' },
  availability: { concept: 'preference.availableDate', section: 'preference', valueType: 'date' },
  informationSource: { concept: 'preference.informationSource', section: 'preference', valueType: 'enum' },
  workMode: { concept: 'preference.workMode', section: 'preference', valueType: 'enum' },
  jobSeekingType: { concept: 'preference.jobType', section: 'preference', valueType: 'enum' },
  acceptTransfer: { concept: 'preference.acceptTransfer', section: 'preference', valueType: 'enum' },
  acceptGlobalAssignment: { concept: 'preference.acceptGlobalAssignment', section: 'preference', valueType: 'enum' },
};

export function DefinitionForKey(key: string, section?: string): FormFieldDefinition | undefined {
  if ((key === 'startDate' || key === 'endDate') && section) {
    const normalizedSection = CanonicalFormSection(section);
    // 个人信息中的“毕业时间”属于教育事实，可为教育字段复用，不能误归入工作结束时间。
    if (key === 'endDate' && normalizedSection === 'personal') {
      return { concept: 'education.endDate', section: 'education', valueType: 'yearMonth' };
    }
    if (normalizedSection && normalizedSection !== 'personal' && normalizedSection !== 'preference') {
      return { concept: `${normalizedSection}.${key}`, section: normalizedSection, valueType: 'yearMonth' };
    }
  }
  if (key === 'startDate') return { concept: 'work.startDate', section: 'work', valueType: 'yearMonth' };
  if (key === 'endDate') return { concept: 'work.endDate', section: 'work', valueType: 'yearMonth' };
  return FormFieldDefinitions[key];
}

export function AliasesForKey(key: string): string[] {
  return FormFieldAliases.find(([candidate]) => candidate === key)?.[1] ?? [];
}

/**
 * 隔离浏览器的可访问性快照只返回控件自身名称。部分 ATS 将标签渲染为相邻 div，
 * 因而这里用固定、不可由模型修改的页面脚本补齐 aria-label，再由任务页快照生成原生 ref。
 * 语义标记不改变业务值；当前值通过独立只读回读供计划审阅和来源核验，不触发输入、点击或提交。
 */

export function CanonicalFormField(value: unknown): string | undefined {
  if (FormFieldAliases.some(([key]) => key === value)) return value as string;
  // Lever 使用独立的重星号作为必填标记，仍然要求剩余标题完整匹配。
  const label = NormalizeFormLabel(String(value ?? '').replace(/【单位[^】]*】|[（(]单位[^）)]*[）)]/g, '')).replace(/^[*＊✱]+|[*＊✱]+$/g, '');
  if (!label) return undefined;
  for (const [key, aliases] of FormFieldAliases) {
    if (aliases.some((alias) => {
      const normalizedAlias = NormalizeFormLabel(alias);
      return label === normalizedAlias || label === `请输入${normalizedAlias}` || label === `请选择${normalizedAlias}` || label === `请填写${normalizedAlias}`;
    })) return key;
  }
  return undefined;
}

/** 复合经历表中的通用标题由所属区块消歧，机构名称不会变成申请人姓名。 */
export function ScopedFormField(value: unknown, section?: string): string | undefined {
  const text = NormalizeFormLabel(value);
  if (section === 'project') {
    if (/^(?:职位|职位名称|职务|角色)$/.test(text)) return 'projectRole';
    if (/^描述$/.test(text)) return 'projectDescription';
    if (/^实践名称$/.test(text)) return 'projectName';
    if (/^实践描述$/.test(text)) return 'projectDescription';
    if (/^(?:role(?:&|and)responsibilit(?:y|ies)|项目角色与职责)$/.test(text)) return 'projectRole';
    if (/^(?:jobdescription|experiencedescription|职责描述)$/.test(text)) return 'projectDescription';
  }
  if (section === 'language' && /^语言$/.test(text)) return 'languageName';
  if (section === 'work' && /^(?:描述|职务描述|职位描述)$/.test(text)) return 'workDescription';
  if (section === 'work' && /^(?:organizationname|organisationname|employername)$/.test(text)) return 'company';
  const key = CanonicalFormField(value);
  if (section && section !== 'language' && (key === 'languageName' || key === 'languageProficiency')) return undefined;
  return key;
}

export function CanonicalFormSection(value: unknown): FormSection | undefined {
  const section = NormalizeFormLabel(value);
  if (/^(?:资料证明人|证明人|推荐人|references?|referees?)$/.test(section)) return 'reference';
  if (/个人|基本信息|personal|basicinfo/.test(section)) return 'personal';
  if (/在校实践|校园实践|校园经历|campus/.test(section)) return 'campus';
  if (/语言能力|语言技能|language/.test(section)) return 'language';
  if (/教育|education|school/.test(section)) return 'education';
  if (/工作|任职|work|employment/.test(section)) return 'work';
  if (/项目|project/.test(section)) return 'project';
  if (/求职|意向|jobintention|preference/.test(section)) return 'preference';
  return undefined;
}
