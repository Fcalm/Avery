import { LocalDateKey, RecentWeek } from '../../shared/utils/week';
import type { Job } from '../../types/domain';

/** 新增数量按本地自然日和入库时间统计，近七日含今日；缺失、非法及未来时间不计入。 */
export function GetJobAdditionStats(jobs: readonly Pick<Job, 'createdAt'>[], now: number = Date.now()) {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const week = new Date(today);
  week.setDate(week.getDate() - 6);
  const todayStart = today.getTime();
  const weekStart = week.getTime();
  const days = RecentWeek(today);
  const byDate = new Map(days.map((day) => [day.date, day]));
  for (const { createdAt } of jobs) {
    if (createdAt == null || !Number.isFinite(createdAt) || createdAt > now) continue;
    if (createdAt < weekStart) continue;
    const day = byDate.get(LocalDateKey(new Date(createdAt)));
    if (day) day.count++;
  }
  return { days, todayCount: days[6].count, weekCount: days.reduce((sum, day) => sum + day.count, 0), todayStart, weekStart };
}
