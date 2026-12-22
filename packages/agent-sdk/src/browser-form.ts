/** 来源提取字段的公共协议；工具 Schema 与后端字段目录必须使用同一组规范标识。 */
export const BrowserFormSourceFieldValues = [
  'emergencyContactName', 'emergencyContactPhone', 'idNumber', 'idType', 'phone', 'email',
  'github', 'supplementalInfo', 'name', 'gender', 'birthDate', 'nationality', 'nativePlace',
  'ethnicity', 'residence', 'hukou', 'workYears', 'politicalStatus', 'maritalStatus',
  'height', 'weight', 'englishLevel', 'englishScore', 'school', 'major', 'educationType',
  'educationDepartment', 'educationRole', 'degreeLevel', 'degree', 'gpa', 'maxGrade', 'ranking',
  'lab', 'advisor', 'nationalScholarship', 'company', 'position', 'department', 'companyNature',
  'companySize', 'annualSalary', 'workDescription', 'projectName', 'projectRole', 'projectDescription',
  'projectUrl', 'languageName', 'languageProficiency', 'campusName', 'campusDescription',
  'projectResponsibility', 'startDate', 'endDate', 'targetRole', 'targetProvince', 'targetCity',
  'targetCategory', 'targetFunction', 'salary', 'expectedAnnualSalary', 'availability',
  'informationSource', 'workMode', 'jobSeekingType', 'acceptTransfer', 'acceptGlobalAssignment',
] as const;

export type BrowserFormSourceField = typeof BrowserFormSourceFieldValues[number];
