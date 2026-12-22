import { describe, expect, it } from 'vitest';
import type { CollectedJob } from '@avery/contracts';
import { CanExclude } from '../../../apps/backend/src/modules/jobs/domain/job-decision';
import { ClassifyCandidate, RecruitmentDeadline } from '../../../apps/backend/src/modules/jobs/domain/job-validity';

const now = Date.parse('2026-12-21T15:30:00+08:00');
function classify(jd: string, deadline?: number) {
  const entry: CollectedJob = { identity: 'test:one', platform: 'beisen', sourceStatus: 'open',
    originalJobId: 'one', sourceId: 'test', sourceUrl: 'https://test.zhiye.com/', collectedAt: new Date(now).toISOString(),
    job: { id: 'one', company: '甲', city: '北京', title: '研发', channel: 'company_website', experience: '', favorite: false, jd, deadline } };
  return ClassifyCandidate(entry, now);
}

describe('岗位有效期', () => {
  it('模型只能引用明确结束的实习期，不能据专业、毕业年份或开放范围拒绝', () => {
    for (const [text, excluded] of [
      ['实习时间为2026年6月至8月', true], ['实习时间为2026年6月至12月', false],
      ['实习时间为2026年12月至2月', false], ['实习期2026年9月1日至2027年3月', false],
      ['招聘对象为会计专业，毕业时间截至2026年3月1日', false],
    ] as const) {
      const entry = classify(text);
      if (typeof entry === 'string') throw Error('误删候选');
      expect(CanExclude(entry, 'expired', text, now)).toBe(excluded);
    }
  });
  it.each(['2026年12月21日', '2026.12.21', '2026-12-21', '2026/12/21'])('北京时间整日有效 %s', date => {
    expect(RecruitmentDeadline(date)).toBe(Date.parse('2026-12-21T16:00:00Z'));
  });
  it.each(['2026-02-29', '0001-01-01T00:00:00', '招满为止', '2026/12/32', '8月1日', '0'])('不猜测 %s 的年份或截止时间', date => {
    expect(RecruitmentDeadline(date)).toBeUndefined();
  });
  it.each(['2026-12-21T15:30:00', '2026-12-21T15:30:00+08:00', '2026-12-21T07:30:00Z', now, now / 1000])('精确时间不延长 %s', date => {
    expect(RecruitmentDeadline(date)).toBe(now);
    expect(classify('', RecruitmentDeadline(date))).toBe('expired');
  });
  it.each(['投递截止时间：2026-12-21 14:00', '网申时间：2026/1/1至2026/2/1', '报名时间：即日起至2026年9月20日', '截止日期：2026.12.20'])('正文已截止 %s', jd => {
    expect(classify(jd)).toBe('expired');
  });
  it('不推测毕业时间、报名起始、招满和缺年份日期，不把未知算成开放', () => {
    expect(classify('要求2026年6月30日取得学位证，报名时间：2026-05-07')).toMatchObject({ validity: 'uncertain', reason: 'missing_deadline' });
    expect(classify('投递截止：12月1日')).toMatchObject({ validity: 'uncertain' });
    expect(classify('报名截止：招满为止')).toMatchObject({ validity: 'uncertain' });
    expect(classify('投递截止：2026年12月21日')).toMatchObject({ validity: 'verified_open' });
    expect(classify('职位已停止招聘')).toBe('closed');
  });
});
