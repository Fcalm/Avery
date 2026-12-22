import { z } from 'zod';
import { ResumeDataSchema } from './resume-data';
import { JobSeekingTypeValues, ProfileCategoryValues } from './enums';

const GoalIdentitySchema = z.object({ sessionId: z.string().trim().min(1).max(200), requestId: z.string().trim().min(1).max(200) });
export const AgentGoalChangeSchema = z.discriminatedUnion('action', [
  GoalIdentitySchema.extend({ action: z.literal('edit'), objective: z.string().trim().min(1).max(4000) }).strict(),
  GoalIdentitySchema.extend({ action: z.literal('pause') }).strict(),
  GoalIdentitySchema.extend({ action: z.literal('delete') }).strict(),
]);
export type AgentGoalChange = z.infer<typeof AgentGoalChangeSchema>;

/**
 * 写通道负载的形状校验 Schema（阶段 6 A2 收口）：
 * 校验对象结构、必填的结构字段与字符串长度上限；未知字段放行，枚举与业务规则仍由领域层负责。
 * 目的：在进入业务服务前拦截明显畸形的负载，而非替代领域校验。
 */

/** 技能展示快照仅包含标识与名称，不能携带执行权限或工具配置。 */
export const ChatMessageSkillSchema = z.object({
  id: z.string().min(1).max(200).regex(/^[a-zA-Z0-9_-]+$/),
  label: z.string().trim().min(1).max(200),
}).strict();

/** 追加会话消息的输入形状；时间由后端落库统一填写。 */
export const ChatMessageInputSchema = z.object({
  id: z.string().min(1).max(200),
  role: z.enum(['user', 'assistant', 'system']),
  content: z.string().max(200000),
  thinkingContent: z.string().max(200000).optional(),
  skill: ChatMessageSkillSchema.optional(),
  attachments: z.array(z.object({
    name: z.string().min(1).max(500),
    path: z.string().regex(/^attachment:\/\/[^/\s]+\//).max(2000),
  }).strict()).max(10).optional(),
}).passthrough().refine((message) => message.skill === undefined || message.role === 'user', { message: 'Only user messages may include a skill label.', path: ['skill'] });

/** 会话追加消息数组：单次追加规模有上限，防止超大批写入。 */
export const ChatMessagesSchema = z.array(ChatMessageInputSchema).max(500);

/** 新建会话：id 与 title 为结构必需。 */
export const ConversationCreateSchema = z.object({
  id: z.string().min(1).max(200),
  title: z.string().min(1).max(200),
}).passthrough();

/** 简历 upsert：id 必需，正文等长文本字段做长度上限。 */
export const ResumeUpsertSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().max(200).optional(),
  targetRoles: z.array(z.string().max(100)).max(50).optional(),
  summary: z.string().max(20000).optional(),
  content: z.string().max(200000).optional(),
  data: ResumeDataSchema.optional(),
  templateId: z.enum(['classic', 'compact']).optional(),
}).passthrough();

/** 岗位 upsert：id 必需；兼容旧客户端与备份输入时剔除退役分数字段，其余字段由领域层校验。 */
export const JobUpsertSchema = z.object({
  id: z.string().min(1).max(200),
  company: z.string().max(200).optional(),
  title: z.string().max(200).optional(),
  city: z.string().max(100).optional(),
  salary: z.string().max(100).optional(),
  experience: z.string().max(100).optional(),
  education: z.string().max(100).optional(),
  companySize: z.string().max(100).optional(),
  jobSeekingType: z.enum(JobSeekingTypeValues).optional(),
  channel: z.string().max(100).optional(),
  favorite: z.boolean().optional(),
  url: z.string().max(2000).optional(),
  jd: z.string().max(200000).optional(),
  deadline: z.number().int().positive().optional(),
}).passthrough().transform(({ assessment: _assessment, matchScore: _legacyMatchScore, match_score: _legacyMatchScoreColumn, ...job }) => job);

/** 投递 upsert：id/jobId/resumeId 为结构必需；日期字段为 YYYY-MM-DD。 */
export const ApplicationUpsertSchema = z.object({
  id: z.string().min(1).max(200),
  jobId: z.string().min(1).max(200),
  resumeId: z.string().min(1).max(200),
  status: z.string().min(1).max(50),
  appliedAt: z.string().max(10).optional(),
  nextStepAt: z.string().max(10).optional(),
  note: z.string().max(20000).optional(),
}).passthrough();

/** 设置提交：全部字段可选但类型/长度受校验（前端可能分步持久化）；API Key 不进入此对象。 */
export const SettingsSubmitSchema = z.object({
  nickname: z.string().max(200).optional(),
  provider: z.string().max(50).optional(),
  baseUrl: z.string().max(2000).optional(),
  model: z.string().max(200).optional(),
  contextLength: z.string().max(50).optional(),
  contextLimitMode: z.enum(['default', 'custom']).optional(),
  thinkingEnabled: z.boolean().optional(),
  developerMode: z.boolean().optional(),
  traceRetention: z.number().int().min(1).max(100).optional(),
  compressionThreshold: z.number().int().min(1).max(100).optional(),
  onboardingCompleted: z.boolean().optional(),
  customContext: z.string().max(50000).optional(),
  browserEngine: z.enum(['chrome', 'edge', 'ego']).optional(),
  closeTaskTabs: z.boolean().optional(),
}).passthrough();

/** 档案单项必须与读取契约一致，防止成功写入后因分类非法而被读取端隐藏。 */
export const ProfileItemSchema = z.object({
  id: z.string().min(1).max(200),
  category: z.enum(ProfileCategoryValues),
  title: z.string().min(1).max(500),
  content: z.string().max(50000),
  updatedAt: z.number().optional(),
}).passthrough();

/** 档案保存输入：单项数组，整体规模有上限。 */
export const ProfileItemsSchema = z.array(ProfileItemSchema).max(500)
  .refine((items) => new Set(items.map((item) => item.id)).size === items.length, 'Profile ids must be unique.');
