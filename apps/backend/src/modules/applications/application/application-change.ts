import { ApplicationStatusValues } from '@avery/contracts';
import { z } from 'zod';

/** 只允许补记本地进度。岗位、关联关系和既有凭证不能随局部更新一起改变。 */
export const ProgressPatch = z.strictObject({
  status: z.enum(ApplicationStatusValues).optional(),
  note: z.string().max(20000).optional(),
  appliedAt: z.iso.date().nullable().optional(),
  nextStepAt: z.iso.date().nullable().optional(),
});
export const ApplicationChange = z.strictObject({
  id: z.string().min(1).max(200),
  patch: ProgressPatch.refine((patch) => Object.keys(patch).length > 0),
});
