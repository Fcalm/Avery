import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { connectAvery } from '../client.mjs';
import { resolve, relative, isAbsolute } from 'node:path';
import { writeFile } from 'node:fs/promises';

// 此回归会写入合成档案和投递记录。只允许连接项目 output 下单独启动的测试实例。
const dataRoot = process.env.AVERY_USER_DATA;
const dir = dataRoot && relative(resolve('output'), resolve(dataRoot));
if (!dir || dir.startsWith('..') || isAbsolute(dir) || !dir.endsWith('test-data'))
  throw Error('需要隔离的 test-data 目录');
const client = await connectAvery();
const trace = [];
async function call(name, args = {}, error) {
  const reply = await client.callTool({ name, arguments: args }, undefined, { timeout: 155000 });
  const text = reply.content[0].text;
  if (error) {
    assert.equal(reply.isError, true);
    assert.match(text, error);
    trace.push({ name, expectedFailure: text.slice(0, 120) });
    return;
  }
  assert.ok(!reply.isError, name + ' ' + text.slice(0, 240));
  const data = JSON.parse(text);
  trace.push({ name, result: data });
  return data;
}
async function finish(task) {
  for (let i = 0; i < 5 && task.status === 'running'; i++)
    task = await call('collection_status', { taskId: task.taskId, waitMs: 15000 });
  assert.equal(task.status, 'completed', JSON.stringify(task));
  return task;
}
try {
  const tools = (await client.listTools()).tools.map((t) => t.name);
  assert.equal(tools.length, 21);
  const category = 'education';
  const template = (await call('profiles', { category })).template;
  assert.match(template, /\[教育经历\]/);
  const draft = { category, title: '联调教育档案', content: '[教育经历]\n学校名称：测试大学', requestId: randomUUID() };
  const profile = await call('create_profile', draft);
  assert.deepEqual(await call('create_profile', draft), profile);
  const read = await call('profiles', { id: profile.id });
  assert.equal(read.content, draft.content);
  const change = { id: read.id, version: read.version, requestId: randomUUID(), title: '联调教育记录' };
  const updated = await call('update_profile', change);
  assert.deepEqual(await call('update_profile', change), updated);
  await call('update_profile', { ...change, requestId: randomUUID() }, /REVISION_CONFLICT/);
  const current = await call('profiles', { id: read.id });
  assert.equal(current.title, change.title);
  assert.equal(current.content, draft.content);
  const { items } = await call('job_sources', { company: '得力', enabled: true });
  assert.ok(items.length);
  const input = {
    channel: 'company_website',
    sourceIds: [items[0].sourceId],
    targetCount: 2,
    requestId: randomUUID(),
    refresh: true,
  };
  const run = await finish(await call('collect_jobs', input));
  assert.equal(run.inserted + run.existing, 2);
  assert.equal((await call('collect_jobs', input)).taskId, run.taskId);
  const dedup = await finish(await call('collect_jobs', { ...input, requestId: randomUUID(), refresh: false }));
  assert.equal(dedup.inserted, 0);
  assert.equal(dedup.existing, 2);
  const candidates = await call('job_candidates', { taskId: run.taskId });
  assert.equal(candidates.total, 2);
  assert.ok(candidates.items[0].job.jd);
  assert.equal((await call('jobs', { jobId: candidates.items[0].job.id })).total, 0);
  // 投递记录测试使用独立合成岗位，不将未审核候选直接写入正式库。
  const { id: jobId } = await call('add_job', { requestId: randomUUID(), title: '联调测试', company: '得力测试', jd: '测试岗位' });
  const detail = (await call('jobs', { jobId })).items[0];
  assert.ok(detail.jd);
  const track = {
    jobId,
    requestId: randomUUID(),
    status: 'applied',
    appliedAt: '2026-12-17',
    note: '本地测试，未对外投递',
  };
  const app = await call('track', track);
  assert.deepEqual(await call('track', track), app);
  const patch = { ...app, requestId: randomUUID(), nextStepAt: '2026-12-21', note: '更新备注' };
  const edit = await call('update_application', patch);
  await call('update_application', { ...patch, requestId: randomUUID() }, /REVISION_CONFLICT/);
  const moved = await call('move', {
    id: app.id,
    revision: edit.revision,
    requestId: randomUUID(),
    status: 'written_test',
  });
  assert.deepEqual(await call('update_application', patch), edit);
  const query = { id: app.id, jobId, keyword: '得力', status: 'written_test' };
  const row = (await call('applications', query)).items[0];
  assert.equal(row.note, patch.note);
  assert.equal(row.appliedAt, track.appliedAt);
  assert.equal(row.nextStepAt, patch.nextStepAt);
  assert.equal(row.revision, moved.revision);
  await call('update_application', { id: app.id, revision: row.revision, requestId: randomUUID(), nextStepAt: null });
  assert.equal((await call('applications', query)).items[0].nextStepAt, undefined);
  // 仅取消本轮刚创建的任务。使用不存在的岗位关键词，避免产生多余业务数据。
  const stop = await call('collect_jobs', {
    channel: 'company_website',
    requestId: randomUUID(),
    keyword: 'avery-' + randomUUID(),
    targetCount: 1,
  });
  const cancellation = await call('cancel_collection', { taskId: stop.taskId, requestId: randomUUID() });
  assert.equal(cancellation.status, 'cancelled');
  assert.equal((await call('collection_status', { taskId: stop.taskId })).status, 'cancelled');
  assert.equal((await call('collection_status')).taskId, stop.taskId);
  console.log(
    JSON.stringify({
      tools: tools.length,
      calls: trace.length,
      collection: run.status,
      existing: dedup.existing,
      attempt: row.status,
      cancel: cancellation.status,
      profile: current.title,
    }),
  );
} finally {
  await client.close();
  await writeFile(resolve(dataRoot, '../career-results.json'), JSON.stringify(trace, null, 2), 'utf8');
}
