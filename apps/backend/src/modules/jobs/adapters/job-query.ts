import type { JobQuery } from '@avery/contracts';
import { ApplicationStatusStorage, ChannelStorage, JobSeekingTypeStorage } from '../../../infra/sqlite/enum-map';

/** 动态值全部参数绑定；动态 SQL 仅由固定字段、排序和条件枚举生成。 */
export function BuildJobQueryWhere(query: JobQuery): { sql: string; values: Array<string | number> } {
  const clauses = ['j.deleted_at IS NULL'];
  const values: Array<string | number> = [];
  if (query.jobId) { clauses.push('j.id = ?'); values.push(query.jobId); }
  function OneOf(expression: string, options: string[]) {
    if (!options.length) return;
    clauses.push(`${expression} IN (${options.map(() => '?').join(', ')})`);
    values.push(...options);
  }
  if (query.keyword) {
    clauses.push("instr(avery_job_lower(COALESCE(json_extract(j.payload_json, '$.company'), '') || ' ' || COALESCE(json_extract(j.payload_json, '$.title'), '') || ' ' || COALESCE(json_extract(j.payload_json, '$.jd'), '')), ?) > 0");
    values.push(query.keyword.toLowerCase());
  }
  OneOf('j.channel', query.channels.flatMap((channel) => [channel, ChannelStorage[channel]]));
  const seekingTypes = query.jobSeekingTypes.flatMap((type) => [type, JobSeekingTypeStorage[type], ...(type === 'social_recruitment' ? ['full_time', '正式工'] : [])]);
  OneOf("COALESCE(json_extract(j.payload_json, '$.jobSeekingType'), json_extract(j.payload_json, '$.employmentType'))", seekingTypes);
  if (query.cities.length) {
    clauses.push(`(${query.cities.map(() => "avery_job_city(json_extract(j.payload_json, '$.city'), ?) = 1").join(' OR ')})`);
    values.push(...query.cities);
  }
  if (query.minMatchScore !== undefined) {
    clauses.push("json_extract(j.payload_json, '$.assessment.matchScore') >= ?");
    values.push(query.minMatchScore);
  }
  if (query.minMonthlySalary !== undefined) {
    clauses.push("avery_job_monthly_salary(json_extract(j.payload_json, '$.salary')) >= ?");
    values.push(query.minMonthlySalary);
  }
  OneOf("avery_job_filter_value('experience', json_extract(j.payload_json, '$.experience'))", query.experiences);
  OneOf("avery_job_filter_value('education', json_extract(j.payload_json, '$.education'))", query.educations);
  OneOf("avery_job_filter_value('companySize', json_extract(j.payload_json, '$.companySize'))", query.companySizes);
  if (query.view === 'favorites') clauses.push('j.is_favorite = 1');
  if (query.view === 'pending' || query.view === 'applied') {
    const statuses = ['applied', 'written_test', 'interviewing', 'ended'];
    const applied = `(COALESCE(json_extract(j.payload_json, '$.contactStatus'), '') = 'contacted' OR EXISTS (SELECT 1 FROM applications a WHERE a.job_id = j.id AND a.status IN (${statuses.flatMap((status) => [status, ApplicationStatusStorage[status]]).map(() => '?').join(', ')})))`;
    clauses.push(query.view === 'pending' ? `NOT ${applied}` : applied);
    values.push(...statuses.flatMap((status) => [status, ApplicationStatusStorage[status]]));
  }
  return { sql: clauses.join(' AND '), values };
}
