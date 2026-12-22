import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ProfileCategoryValues } from '../../../packages/contracts/src/enums';
import { ProfileRepository } from '../../../apps/backend/src/modules/profiles/adapters/profile-repository';

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('ProfileRepository', () => {
  it('单条合并前遇到损坏或未识别的磁盘记录必须停止，不覆盖原文',async()=>{
    const root=await mkdtemp(join(tmpdir(),'avery-profile-change-'));
    temporaryRoots.push(root);
    const profilePath=join(root,'profile.json');
    const repository=new ProfileRepository({profilePath});
    expect(repository.ReadForChange()).toEqual([]);
    for (const raw of ['{','{}','{"items":[{"category":"unknown"}]}']) {
      await writeFile(profilePath,raw);
      expect(()=>repository.ReadForChange()).toThrow();
      expect(await readFile(profilePath,'utf8')).toBe(raw);
    }
  });
  it('所有当前分类保存后均可读取，兼容历史中文分类', async () => {
    const root = await mkdtemp(join(tmpdir(), 'avery-profile-roundtrip-'));
    temporaryRoots.push(root);
    const repository = new ProfileRepository({ profilePath: join(root, 'profile.json') });
    const items = ProfileCategoryValues.map((category) => ({ id: `p-${category}`, category, title: category, content: '完整正文\n第二行' }));
    expect(repository.Save(items).count).toBe(items.length);
    expect(await repository.ReadSnapshot()).toEqual(items);
    const reloaded = new ProfileRepository({ profilePath: join(root, 'profile.json') });
    expect(reloaded.Load([]).items).toEqual(items);
    expect(reloaded.Save([{ id: 'p-legacy', category: '个人信息', title: '信息', content: '已有中文分类' }]).count).toBe(1);
    expect(await reloaded.ReadSnapshot()).toEqual([{ id: 'p-legacy', category: 'application', title: '信息', content: '已有中文分类' }]);
    expect(reloaded.Save([]).count).toBe(0);
    expect(await reloaded.ReadSnapshot()).toEqual([]);
  });

  it.each(['basic', 'skill', 'quality', 'personal_info', 'projects', undefined])('分类 %s 在写入前拒绝，原档案和哈希保持完整', async (category) => {
    const root = await mkdtemp(join(tmpdir(), 'avery-profile-invalid-'));
    temporaryRoots.push(root);
    const profilePath = join(root, 'profile.json');
    const repository = new ProfileRepository({ profilePath });
    const original = { id: 'p1', category: 'work', title: '工作经历', content: '原正文' };
    repository.Save([original]);
    const before = await readFile(profilePath, 'utf8');
    const hash = repository.GetHash();
    expect(() => repository.Save([original, { id: 'p2', category, title: '新增内容', content: '新正文' }], true)).toThrow();
    expect(await readFile(profilePath, 'utf8')).toBe(before);
    expect(repository.GetHash()).toBe(hash);
    expect(await repository.ReadSnapshot()).toEqual([original]);
  });

  it('拒绝重复 ID 与不完整项，避免写入成功后无法逐项读取', async () => {
    const root = await mkdtemp(join(tmpdir(), 'avery-profile-identity-'));
    temporaryRoots.push(root);
    const repository = new ProfileRepository({ profilePath: join(root, 'profile.json') });
    const item = { id: 'p1', category: 'other', title: '其他资料', content: '正文' };
    expect(() => repository.Save([item, item])).toThrow('Profile ids must be unique');
    expect(() => repository.Save([{ id: 'p1' }])).toThrow();
    expect(await repository.ReadSnapshot()).toEqual([]);
  });

  it('统计快照读取实际原文，但不刷新外部改动检测的哈希基线', async () => {
    const root = await mkdtemp(join(tmpdir(), 'avery-profile-changes-'));
    temporaryRoots.push(root);
    const profilePath = join(root, 'profile.json');
    const original = { id: 'p1', category: '个人信息', title: '信息', content: '旧正文' };
    await writeFile(profilePath, JSON.stringify({ items: [original] }), 'utf8');
    const repository = new ProfileRepository({ profilePath });
    repository.Load([]);
    const beforeHash = repository.GetHash();
    await writeFile(profilePath, JSON.stringify({ items: [{ ...original, content: '外部修改' }] }), 'utf8');
    expect(await repository.ReadSnapshot()).toEqual([expect.objectContaining({ content: '外部修改' })]);
    expect(repository.GetHash()).toBe(beforeHash);
    expect(repository.IsModified()).toBe(true);
    expect(() => repository.Save([original])).toThrow('modified outside');
  });

  it('读取时忽略已删除分类的旧档案', async () => {
    const root = await mkdtemp(join(tmpdir(), 'avery-profile-repository-'));
    temporaryRoots.push(root);
    const profilePath = join(root, 'profile.json');
    await writeFile(profilePath, JSON.stringify({ items: [
      { id: 'legacy', category: '投递档案', title: '旧聚合档案', content: '[个人信息]\n姓名：旧用户' },
      { id: 'current', category: '个人信息', title: '个人信息', content: '[个人信息]\n姓名：新用户' },
    ] }), 'utf8');

    const result = new ProfileRepository({ profilePath }).Load([]);

    expect(result.items).toEqual([expect.objectContaining({ id: 'current', category: 'application' })]);
  });
});
