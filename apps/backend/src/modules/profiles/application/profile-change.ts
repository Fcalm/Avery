import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ProfileCategoryValues, type ProfileItemDto } from '@avery/contracts';

export const ProfileContent = {
  category: z.enum(ProfileCategoryValues),
  title: z.string().trim().min(1).max(500),
  content: z.string().max(50000),
};
export const ProfilePatch = z.strictObject({
  id: z.string().min(1).max(200),
  version: z.string().regex(/^[a-f0-9]{64}$/),
  category: ProfileContent.category.optional(),
  title: ProfileContent.title.optional(),
  content: ProfileContent.content.optional(),
});
export const ProfileChange = z.union([
  z.strictObject({ id: z.string().min(1).max(200), ...ProfileContent }),
  ProfilePatch,
]);

/** 只比较本条档案的内容，其他档案的修改不应阻塞当前操作。 */
export function ProfileVersion(item: ProfileItemDto): string {
  return createHash('sha256')
    .update(JSON.stringify([item.id, item.category, item.title, item.content, item.updatedAt]))
    .digest('hex');
}

/** 由同一业务 Worker 在一次同步调用内完成读取、合并和保存。拒绝过期写入和同 ID 重建。 */
export function MergeProfile(items: ProfileItemDto[], input: unknown) {
  const change = ProfileChange.parse(input);
  const previous = items.find((item) => item.id === change.id);
  if ('version' in change ? !previous || ProfileVersion(previous) !== change.version : Boolean(previous)) {
    throw Object.assign(new Error('档案已变更或不存在，请重新读取后再编辑。'), { code: 'REVISION_CONFLICT' });
  }
  if (change.title === undefined && change.content === undefined && change.category === undefined) {
    throw Object.assign(new Error('未提供档案变更。'), { code: 'VALIDATION_ERROR' });
  }
  const item: ProfileItemDto = {
    ...previous,
    id: change.id,
    title: change.title ?? previous!.title,
    content: change.content ?? previous!.content,
    category: change.category ?? previous!.category,
    updatedAt: Math.max(Date.now(), (previous?.updatedAt ?? 0) + 1),
  };
  return { item, items: previous ? items.map((old) => (old.id === item.id ? item : old)) : [...items, item] };
}
