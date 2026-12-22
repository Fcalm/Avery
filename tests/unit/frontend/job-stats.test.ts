import { describe, expect, it } from 'vitest';
import { GetJobAdditionStats } from '../../../src/features/job/jobStats';

describe('岗位新增统计', () => {
  it('今日从本地零点开始，昨日最后一毫秒只计入近七日', () => {
    const todayStart = new Date(2026, 11, 7).getTime();
    const now = new Date(2026, 11, 7, 14, 30).getTime();
    expect(GetJobAdditionStats([
      { createdAt: todayStart - 1 }, { createdAt: todayStart }, { createdAt: now },
    ], now)).toMatchObject({ todayCount: 2, weekCount: 3, todayStart });
  });

  it('跨年时近七日仍包含今天和前六个自然日', () => {
    const now = new Date(2027, 0, 3, 12).getTime();
    const weekStart = new Date(2026, 11, 28).getTime();
    expect(GetJobAdditionStats([
      { createdAt: weekStart - 1 }, { createdAt: weekStart }, { createdAt: new Date(2027, 0, 2, 23, 59).getTime() },
    ], now)).toMatchObject({ todayCount: 0, weekCount: 2, weekStart });
  });

  it('趋势按本地自然日从旧到新排列，空日期补零且总数与卡片一致', () => {
    const now = new Date(2027, 0, 3, 12).getTime();
    const stats = GetJobAdditionStats([
      { createdAt: new Date(2026, 11, 28).getTime() },
      { createdAt: new Date(2026, 11, 31, 23, 59).getTime() },
      { createdAt: new Date(2027, 0, 1).getTime() },
      { createdAt: now }, { createdAt: now }, { createdAt: now + 1 },
    ], now);
    expect(stats.days.map(day => day.label)).toEqual(['12/28', '12/29', '12/30', '12/31', '1/1', '1/2', '1/3']);
    expect(stats.days.map(day => day.count)).toEqual([1, 0, 0, 1, 1, 0, 2]);
    expect(stats.weekCount).toBe(5);
    expect(stats.todayCount).toBe(2);
  });

  it('不将未知时间、非法时间和未来岗位作为新增，空库显示零', () => {
    const now = new Date(2026, 11, 7, 12).getTime();
    const invalid = [{}, { createdAt: NaN }, { createdAt: Infinity }, { createdAt: now + 1 }];
    expect(GetJobAdditionStats(invalid, now)).toMatchObject({ todayCount: 0, weekCount: 0 });
    expect(GetJobAdditionStats([], now)).toMatchObject({ todayCount: 0, weekCount: 0 });
  });
});
