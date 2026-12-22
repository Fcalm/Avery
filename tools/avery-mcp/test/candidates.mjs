import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import { connectAvery } from '../client.mjs';

const root = process.env.AVERY_USER_DATA;
const dir = root && relative(resolve('output'), resolve(root));
if (!dir || dir.startsWith('..') || isAbsolute(dir) || !dir.endsWith('test-data')) throw Error('仅允许隔离工作区');
const client = await connectAvery();
async function call(name, args = {}) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 60000 });
  const text = result.content[0].text;
  assert.ok(!result.isError, name + ' ' + text.slice(0, 500));
  return JSON.parse(text);
}

// 独立读取官网公开岗位列表。按企业、ID 和实际地点比对，不复用生产适配器或筛选函数。
async function verify(input, items, domain) {
  const base = 'https://' + domain + '.zhiye.com';
  const portal = await (await fetch(base + '/portal/registerSystemInfo', { signal: AbortSignal.timeout(15000) })).text();
  const PortalId = portal.match(/"PortalId"\s*:\s*"([^"]+)"/i)?.[1];
  assert.ok(PortalId);
  const pending = new Set(items.map(item => item.originalJobId));
  const checks = [];
  for (let page = 0; pending.size && page < 20; page++) {
    const response = await fetch(base + '/api/Jobad/GetJobAdPageList', {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15000),
      body: JSON.stringify({ PortalId, PageIndex: page, PageSize: 50, DisplayFields: ['Category', 'Kind', 'LocId', 'Degree', 'PostDate'] }),
    });
    const data = await response.json();
    for (const row of data.Data) {
      const id = String(row.JobAdId);
      if (!pending.delete(id)) continue;
      const candidate = items.find(item => item.originalJobId === id);
      const { job } = candidate;
      assert.equal(new URL(job.url).origin, base);
      assert.equal(new URL(job.url).searchParams.get('jobAdId'), row.Id);
      assert.equal(job.title, row.JobAdName);
      assert.ok(job.company.includes(input.company));
      assert.ok(row.LocNames.some(loc => loc.split('·').includes(input.city + '市')));
      assert.equal(job.jobSeekingType, input.jobSeekingTypes[0]);
      const intern = job.jobSeekingType === 'intern';
      assert.equal(row.Category, intern ? '实习生招聘' : '校园招聘');
      // 企业可以招全职实习生。招聘类别必须精确匹配，另用岗位名称和用工性质交叉验证。
      if (intern) assert.ok(row.Kind === '实习' || (row.Kind === '全职' && row.JobAdName.includes('实习生')));
      else { assert.equal(row.Kind, '全职'); assert.doesNotMatch(row.JobAdName, /实习/); }
      assert.equal(new URL(job.url).pathname, intern ? '/intern/detail' : '/campus/detail');
      if (input.educations) assert.equal(row.Degree, '本科');
      if (input.keyword) assert.ok(row.JobAdName.includes(input.keyword));
      assert.equal(row.Status, 1);
      if (row.EndTimeInt) assert.ok(row.EndTimeInt > Date.now());
      if (row.EndTime && !row.EndTime.startsWith('0001')) assert.ok(Date.parse(row.EndTime) > Date.now());
      assert.doesNotMatch([row.JobAdName, row.Require, row.Duty].join('\n'), /已过期|已截止|已关闭|已下线|已招满|招聘已结束/);
      checks.push({ id, title: row.JobAdName, url: job.url, locations: row.LocNames, category: row.Category,
        kind: row.Kind, degree: row.Degree, status: row.Status, end: row.EndTime, longTerm: row.Channel4IsLong,
        validity: candidate.validity, reason: candidate.reason, jd: job.jd });
    }
    if (data.Data.length < 50) break;
  }
  assert.equal(pending.size, 0);
  return checks;
}

const report = [];
try {
  const before = await call('workspace');
  const cases = [
    ['aqara', { company: '绿米', city: '深圳', jobSeekingTypes: ['intern'], educations: ['bachelor'], targetCount: 6 }],
    ['wondersharecampus', { company: '万兴', city: '长沙', jobSeekingTypes: ['campus_recruitment'], targetCount: 8 }],
    ['leapmotor1', { company: '零跑汽车', city: '杭州', jobSeekingTypes: ['campus_recruitment'], keyword: '工程师', keywordScope: 'title', targetCount: 10 }],
  ];
  for (const [domain, input] of cases) {
    const start = Date.now();
    let task = await call('collect_jobs', { requestId: randomUUID(), channel: 'campus_aggregator', ...input });
    while (task.status === 'running') task = await call('collection_status', { taskId: task.taskId, waitMs: 15000 });
    console.log(JSON.stringify({ ...task, ms: Date.now() - start }));
    const entry = { input, task, checkedAt: new Date().toISOString() };
    report.push(entry);
    assert.equal(task.status, 'completed');
    assert.equal(task.destination, 'candidate_pool');
    assert.equal(task.failedWrites, 0);
    assert.equal(task.collected, input.targetCount);
    const items = [];
    for (let page = 1; items.length < input.targetCount; page++) {
      const batch = await call('job_candidates', { taskId: task.taskId, page, pageSize: 4 });
      assert.equal(batch.total, input.targetCount);
      assert.equal(batch.uncertain, task.uncertain);
      assert.ok(batch.items.length);
      items.push(...batch.items);
    }
    assert.equal(new Set(items.map(item => item.identity)).size, input.targetCount);
    entry.checks = await verify(input, items, domain);
    assert.equal(entry.checks.length, input.targetCount);
  }
  const after = await call('workspace');
  assert.deepEqual(after, before);
  console.log(JSON.stringify({ passed: report.length, libraryJobs: after.jobs, poolTotal: (await call('job_candidates')).total }));
} finally {
  await client.close();
  await writeFile(resolve(root, '../candidate-results.json'), JSON.stringify(report, null, 2));
}
