import { z } from 'zod';
import {
  ApplicationStatusValues,
  ChannelValues,
  JobSeekingTypeValues,
  JobQuerySchema,
  CandidateQuerySchema, EvaluateJobsSchema, JobCollectionInputSchema,
} from '@avery/contracts';
import { ProfileContent, ProfilePatch } from '../profiles/application/profile-change';
import { ProgressPatch } from '../applications/application/application-change';

const id = z.string().trim().min(1).max(200);
const requestId = z.string().regex(/^[a-zA-Z0-9_-]{8,80}$/);
const web = z
  .url({ protocol: /^https?$/ })
  .max(2000)
  .refine((value) => {
    if (!URL.canParse(value)) return false;
    const u = new URL(value);
    return !u.username && !u.password;
  });
const sessionId = z.uuid();
const continuationId = z.string().regex(/^form-[a-f0-9-]{36}$/);
const page = z.int().min(1).max(1000000).default(1);
const pageSize = z.int().min(1).max(100).default(30);
const status = z.enum(ApplicationStatusValues);
const taskId = z.string().regex(/^collection-[a-f0-9-]{36}$/);

/** 服务端和 stdio 客户端共享白名单。禁止向外透传任意内部命令、脚本和本地文件路径。 */
export const AgentTools = {
  workspace: {
    description: '读取岗位和投递总数、可选简历及档案索引，不返回正文。',
    readOnly: true,
    schema: z.strictObject({}),
  },
  profiles: {
    description:
      '分页列出档案索引。指定 category 同时获取该类正文模板 template。按 id 读取单条正文和更新需要的 version。',
    readOnly: true,
    schema: z.strictObject({
      id: id.optional(),
      category: ProfileContent.category.optional(),
      keyword: z.string().trim().max(200).optional(),
      page,
      pageSize,
    }),
  },
  create_profile: {
    description:
      '新建一条档案。先用 profiles 按 category 获取模板。content 保留分区标题，如 [个人信息] 换行后写 姓名：张三。每段经历单独建档。仅录入已确认的事实。',
    readOnly: false,
    schema: z.strictObject({ requestId, ...ProfileContent }),
  },
  update_profile: {
    description:
      '用 profiles 返回的 id、version 修改一条档案。省略的属性保留，content 会替换该条完整正文，冲突后重读。',
    readOnly: false,
    schema: ProfilePatch.extend({ requestId }),
  },
  job_sources: {
    description: '列出企业官网来源和 sourceId，可按公司、平台和启用状态筛选。BOSS 和校招汇总不需要 sourceIds。',
    readOnly: true,
    schema: z.strictObject({
      company: id.optional(),
      platform: z.enum(['feishu', 'moka', 'beisen', 'hotjob']).optional(),
      enabled: z.boolean().optional(),
      page,
      pageSize,
    }),
  },
  collect_jobs: {
    description:
      '纯脚本采集去重后仅进入候选池，使用 job_candidates 读取，尚未正式入库，返回 taskId。company_website 可选 sourceIds；boss_zhipin 需 keyword 和 city；campus_aggregator 可传 company、graduationYear、batch。浏览器采集可指定 engine="ego"。用 collection_status 查结果。完整采集流程接着调用 job_candidates、evaluate_jobs 分批入库。',
    readOnly: false,
    schema: z.strictObject({ requestId, ...JobCollectionInputSchema.in.shape }),
  },
  job_candidates: {
    description: '按 taskId 分页读取候选池及官网 JD，可按 jobId 或 validity 筛选。uncertain 表示缺少确定的有效期信息，默认有效。每批提交后从第一页继续读取。省略 taskId 查看全部去重候选。',
    readOnly: true,
    schema: CandidateQuerySchema,
  },
  evaluate_jobs: {
    description: '结合 profiles 和求职意向分析 job_candidates 的 JD，按 taskId 每批最多15个。jobId 取 job.id。默认有效，专业、学历、届别不符只降低分数。有效项填 valid=true、整数 matchScore 0-100、具体投递建议 recommendation 80-150字，只有明确关停或过期才填 valid=false、reason 和 evidence 原文。后端校验后直接入库并移出候选，saved/excluded 为该任务累计值。重试沿用 requestId。',
    readOnly: false,
    schema: EvaluateJobsSchema.extend({ requestId }),
  },
  collection_status: {
    description: '查询采集进度、实际新增数和错误。省略 taskId 查询最近任务，waitMs 最多等待 20 秒。',
    readOnly: true,
    schema: z.strictObject({ taskId: taskId.optional(), waitMs: z.int().min(0).max(20000).default(0) }),
  },
  cancel_collection: {
    description: '停止指定采集任务，保留已入池的岗位。仅在用户要求停止时调用。',
    readOnly: false,
    schema: z.strictObject({ requestId, taskId }),
  },
  jobs: {
    description: '按岗位 ID、关键词、城市、薪资、学历、经验、渠道等查询已入库岗位。按 jobId 返回完整 JD。',
    readOnly: true,
    schema: JobQuerySchema,
  },
  add_job: {
    description: '新增本地岗位。每个新操作使用唯一 requestId，重试沿用原值。',
    readOnly: false,
    schema: z.strictObject({
      requestId,
      company: id,
      title: id,
      city: z.string().max(100).default(''),
      channel: z.enum(ChannelValues).default('other'),
      url: web.optional(),
      jd: z.string().max(100000).default(''),
      experience: z.string().max(100).default(''),
      salary: z.string().max(100).optional(),
      education: z.string().max(100).optional(),
      jobSeekingType: z.enum(JobSeekingTypeValues).optional(),
    }),
  },
  applications: {
    description: '按记录 id、岗位 jobId、公司或岗位关键词、状态筛选本地投递。按 id 读取备注。',
    readOnly: true,
    schema: z.strictObject({
      jobId: id.optional(),
      id: id.optional(),
      keyword: id.optional(),
      status: status.optional(),
      page,
      pageSize,
    }),
  },
  track: {
    description: '为岗位创建本地投递记录，默认 saved。可指定已确认阶段及日期。无需简历，不向企业发送申请。',
    readOnly: false,
    schema: z.strictObject({
      requestId,
      jobId: id,
      resumeId: id.optional(),
      status: status.default('saved'),
      appliedAt: z.iso.date().optional(),
      nextStepAt: z.iso.date().optional(),
      note: z.string().max(20000).default(''),
    }),
  },
  update_application: {
    description:
      '按 id、最新 revision 局部修改投递的状态、备注、投递日期或下一步日期。日期为 YYYY-MM-DD，null 清空日期。仅更新本地记录。',
    readOnly: false,
    schema: z.strictObject({ requestId, id, revision: z.int().positive(), ...ProgressPatch.shape }),
  },
  move: {
    description: '按当前 revision 更新本地记录阶段。仅根据已确认事实修改，不执行真实投递。',
    readOnly: false,
    schema: z.strictObject({ requestId, id, revision: z.int().positive(), status: z.enum(ApplicationStatusValues) }),
  },
  form_open: {
    description: '用 Avery 打开用户授权的网申地址并规划，指定已授权的 resumeId 或 profileIds。不会填写。',
    readOnly: false,
    schema: z.strictObject({
      url: web.refine((value) => value.startsWith('https://')),
      engine: z.enum(['ego', 'edge', 'chrome']).optional(),
      keepPage: z
        .boolean()
        .default(true)
        .describe('默认保留页面交给用户复核。仅在独立测试中设为 false，释放时关闭本轮页面。'),
      resumeId: id.optional(),
      profileIds: z.array(id).max(40).default([]),
    }),
  },
  form_plan: {
    description: '页面变化、结构准备或执行后重新规划。返回字段、候选来源和新 continuationId。',
    readOnly: true,
    schema: z.strictObject({ sessionId }),
  },
  form_execute: {
    description: '按最新计划中审核过的字段 ID 填写对应建议值。歧义留空，不勾声明、不提交。结构准备后重新规划。',
    readOnly: false,
    schema: z.strictObject({ sessionId, continuationId, fieldIds: z.array(z.string().regex(/^f[1-9]\d*$/)).max(100) }),
  },
  form_validate: {
    description: '在同一会话回读并核对表单，标出未填项。',
    readOnly: true,
    schema: z.strictObject({ sessionId }),
  },
  form_release: {
    description: '释放控制权，默认保留页面供用户复核；仅在打开时设置 keepPage=false 才关闭本轮页面。',
    readOnly: false,
    schema: z.strictObject({ sessionId }),
  },
};
export type ToolName = keyof typeof AgentTools;
export type ToolArgs<K extends ToolName> = z.output<(typeof AgentTools)[K]['schema']>;
