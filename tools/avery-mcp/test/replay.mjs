import { spawnSync } from 'node:child_process';
import { writeFileSync, appendFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const output = process.argv[2] ?? 'output/avery-rerun';
const pipe = process.argv[3] ?? 'output/avery-bench.pipe';
function batch(requests) {
  const result = spawnSync(
    process.execPath,
    ['tools/avery-mcp/test/drive.mjs', 'call', pipe, JSON.stringify(requests)],
    { windowsHide: true, encoding: 'utf-8', timeout: 180000 },
  );
  assert.equal(result.status, 0, result.stderr);
  const rows = result.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  rows.forEach((row, i) =>
    appendFileSync(output + '.jsonl', JSON.stringify({ request: requests[i], response: row }) + '\n'),
  );
  return rows;
}
function call(name, args = {}) {
  const { data, error } = batch([[name, args]])[0];
  if (error) throw Error(error);
  return data;
}
const start = call('demo_start');
const { sessionId, input } = start;
console.log('开始', sessionId, start.extraction);
const fields = {};
let section = '';
for (const line of input.split('\n')) {
  if (line.startsWith('## ')) {
    section = line.slice(3);
    continue;
  }
  const m = line.match(/^- (?:第 (\d+) 段 · )?(.+?)：(.+)$/);
  if (m) fields[section + (m[1] ?? '') + '/' + m[2]] = m[3];
}
const from = (heading, label) => {
  const value = fields[heading + '/' + label];
  assert.ok(value, '无授权来源 ' + heading + label);
  return value;
};
const snap = () => call('demo_snapshot').controls;
const action = (args) => call('demo_action', args);
const click = (name, occurrence) => action({ action: 'click', name, occurrence });
const clickId = (id) => action({ action: 'click', id });
const fill = (id, value) => action({ action: 'fill', id, value });
const control = (id) => snap().find((c) => c.id === id);
function observed(args, predicate) {
  try {
    action(args);
  } catch (e) {
    if (!predicate(snap())) throw e;
    console.log('回读确认', args.id ?? args.name);
  }
}
const select = (id, value) =>
  observed({ action: 'select', id, value }, (all) => all.some((f) => f.id === id && f.value === value));
const session = { sessionId };
const plan = () => call('form_plan', session);
const validate = () => call('form_validate', session);
const intent = '投递意向',
  personal = '个人信息',
  edu = '教育经历',
  work = '工作 / 实习经历',
  project = '项目经历',
  extra = '补充信息';
action({ action: 'upload', id: 'resume-file' });
const first = snap();
assert.equal(first.find((c) => c.id === 'f-intention-kind').value, from(intent, '申请类型'));
clickId('f-intention-kind');
for (const title of [edu, work, project]) {
  assert.ok(Object.keys(fields).some((k) => k.startsWith(title + '2/')));
  click('＋ 添加' + title);
}
const entries = {
  'intention-city': [intent, '意向工作城市'],
  'intention-arrival': [intent, '到岗时间'],
  'intention-source': [intent, '获知渠道'],
  'intention-days': [intent, '每周可实习天数'],
  'intention-duration': [intent, '可连续实习时长'],
  'personal-name': [personal, '姓名'],
  'personal-phone': [personal, '手机号码'],
  'personal-email': [personal, '电子邮箱'],
  'personal-birthday': [personal, '出生日期'],
  'personal-nationality': [personal, '国籍 / 地区'],
  'personal-province': [personal, '现居省份'],
  'personal-city': [personal, '现居城市'],
  'education-0-gpa': [edu + '1', '个人成绩 / GPA'],
  'education-0-gpaScale': [edu + '1', '成绩满分制'],
  'education-0-ranking': [edu + '1', '成绩排名'],
  'education-0-courses': [edu + '1', '主修课程 / 在校荣誉'],
  'work-0-department': [work + '1', '所在部门'],
  'projects-0-url': [project + '1', '项目 / 作品链接'],
  'additional-english': [extra, '英语能力'],
  'additional-englishScore': [extra, '英语成绩'],
  'additional-portfolio': [extra, '作品集 / 个人主页'],
  'additional-intro': [extra, '自我评价'],
};
for (const [group, title, labels] of [
  [
    'education',
    edu,
    {
      school: '学校名称',
      degree: '学历',
      major: '专业名称',
      mode: '学习形式',
      start: '入学时间',
      end: '毕业 / 预计毕业时间',
    },
  ],
  [
    'work',
    work,
    {
      company: '公司名称',
      position: '职位名称',
      type: '经历类型',
      start: '开始时间',
      end: '结束时间',
      description: '工作职责与成果',
    },
  ],
  [
    'projects',
    project,
    { name: '项目名称', role: '担任角色', start: '开始时间', end: '结束时间', description: '项目背景、个人贡献与成果' },
  ],
])
  for (let i = 0; i < 2; i++)
    for (const [key, label] of Object.entries(labels)) entries[group + '-' + i + '-' + key] = [title + (i + 1), label];
const values = Object.entries(entries).map(([k, [section, label]]) => ({
  id: 'f-' + k,
  section,
  label,
  value: from(section, label),
}));
const before = snap();
const assigned = new Set();
const p = plan();
const reviewed = [];
for (const f of p.fields) {
  if (!f.suggestion) continue;
  const label = f.label.replace(/\s*(?:\*|选填)$/, '');
  const choices = values.filter((v) => v.label === label && v.value === f.suggestion.value);
  const target = choices.find((v) => v.section === f.suggestion.source);
  if (!target || assigned.has(target.id) || !input.includes(target.value)) continue;
  const control = before.find((c) => c.id === target.id);
  if (
    !control ||
    !(control.role === 'textbox' || control.type === 'text' || target.id === 'f-intention-city') ||
    control.value
  )
    continue;
  assigned.add(target.id);
  reviewed.push(f.fieldId);
}
assert.ok(reviewed.length > 0);
const execution = call('form_execute', { ...session, continuationId: p.continuationId, fieldIds: reviewed });
console.log('核实写入', execution.filledCount, '跳过', execution.skipped?.length);
assert.ok(execution.filledCount > 0);
const next = plan();
assert.ok(!next.fields.some((f) => /GPA|所在部门|作品链接/.test(f.label) && f.suggestion), '跨记录推荐');
assert.ok(!snap().some((c) => c.name?.startsWith('__avery_field__')), '语义标记未清理');
console.log('页面重新识别', next.extraction);
function group(actions) {
  const rows = batch(actions.map((a) => ['demo_action', a]));
  const err = rows.find((r) => r.error);
  if (err) throw Error('批次第 ' + rows.length + ' 项 ' + JSON.stringify(actions[rows.length - 1]) + ' ' + err.error);
}
function obtain(id) {
  let c = control(id);
  if (!c) {
    clickId('save-draft');
    c = control(id);
  }
  assert.ok(c, '未定位 ' + id);
  return c;
}
const after = snap();
const pending = [];
for (const { id, value } of values) {
  const c = after.find((f) => f.id === id) ?? obtain(id);
  if (c.value === value || value === '至今' || /-(start|end)$/.test(id)) continue;
  assert.ok(!c.value, '原有值与资料冲突 ' + id);
  if (c.role === 'combobox' && c.type === 'text') continue;
  if (c.role === 'combobox') {
    const current = c.options?.includes(value) ? c : obtain(id);
    assert.ok(current.options?.includes(value), '候选缺失 ' + id + ' ' + value);
    select(id, value);
  } else pending.push({ action: 'fill', id, value });
}
for (const args of pending) action(args);
click(from(personal, '性别'));
assert.equal(obtain('f-additional-adjustment').value, from(extra, '是否接受工作地点调剂'));
clickId('f-additional-adjustment');
group(
  from(extra, '专业技能')
    .split('、')
    .map((name) => ({ action: 'click', name })),
);
for (const { id, value } of values.filter((v) => /-(school|major|company)$/.test(v.id))) {
  const current = obtain(id);
  if (current.value === value) continue;
  assert.equal(current.value, '');
  fill(id, value);
  let matches = [];
  for (let n = 0; n < 4 && !matches.length; n++)
    matches = snap().filter((c) => c.role === 'option' && c.name === value);
  assert.equal(matches.length, 1, '候选不唯一 ' + id);
  clickId(matches[0].id);
  console.log('候选已选', id);
}
for (const { id, value } of values.filter((v) => /-(start|end)$/.test(v.id) && v.value !== '至今')) {
  let c = control(id);
  if (!c) {
    clickId(id.replace(/-(start|end)$/, id.includes('education') ? '-courses' : '-description'));
    c = obtain(id);
  }
  if (c.name.includes(value)) continue;
  const [year, month] = value.split('-');
  clickId(id);
  const yearPicker = snap().find((f) => f.name === '年份');
  if (yearPicker.value !== year) {
    observed({ action: 'select', name: '年份', value: year }, (all) =>
      all.some((f) => f.name === '年份' && f.value === year),
    );
  }
  click(Number(month) + ' 月');
  assert.ok(obtain(id).name.includes(value), '月份未提交 ' + id);
  console.log('年月', id, value);
}
for (const { id } of values.filter((v) => v.value === '至今')) {
  const list = snap();
  const idx = list.findIndex((c) => c.id === id);
  assert.ok(idx >= 0 && list[idx + 1]?.name === '至今');
  const occurrence = list.slice(0, idx + 1).filter((c) => c.name === '至今').length;
  if (!list[idx + 1].checked) click('至今', occurrence);
}
clickId('save-draft');
const checks = validate();
console.log('Avery 回读', checks.valid, checks.businessValid, checks.issues);
assert.equal(checks.valid, true);
assert.equal(checks.businessValid, true);
assert.equal(checks.fieldChecks.length, reviewed.length);
assert.deepEqual(checks.issues, []);
const final = snap();
for (const { id, value } of values) {
  const c = final.find((f) => f.id === id) ?? obtain(id);
  if (value === '至今') assert.ok(c.disabled, id);
  else if (/-(start|end)$/.test(id)) assert.ok(c.name.includes(value), id);
  else assert.equal(c.value, value, id);
}
assert.ok(final.filter((c) => c.role === 'link' && c.name.endsWith('✓')).length >= 7, '有区段未完成');
assert.deepEqual(
  final.filter((c) => c.role === 'radio' && c.checked).map((c) => c.value),
  [from(intent, '申请类型'), from(personal, '性别'), from(extra, '是否接受工作地点调剂')],
);
for (const id of ['truth', 'privacy']) assert.equal(final.find((c) => c.id === id).checked, false);
assert.ok(final.find((c) => c.id === 'save-state').name.includes('已保存'));
const result = call('demo_end');
writeFileSync(output + '-result.json', JSON.stringify(result, null, 2));
console.log(
  result.runId,
  result.report.score,
  result.report.correct,
  result.report.total,
  result.report.issues,
  result.status,
  result.calls,
);
assert.ok(
  result.report.verified && result.report.passed && result.status === 'draft' && !result.receipt && result.resume,
);
