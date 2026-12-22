import type { CronSchedule, CronTaskState } from '@avery/contracts';

const Weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;

interface LocalParts { year: number; month: number; day: number; hour: number; minute: number; second: number }

function PartsAt(epochMs: number, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(epochMs));
  const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value);
  return { year: value('year'), month: value('month'), day: value('day'), hour: value('hour'), minute: value('minute'), second: value('second') };
}

/** 将 IANA 时区的墙上时间转换为 UTC；DST 跳时落入不存在时刻时选择转换器给出的首个有效时刻。 */
function ZonedEpoch(parts: LocalParts, timeZone: string): number {
  const target = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  let guess = target;
  for (let index = 0; index < 4; index += 1) {
    const actual = PartsAt(guess, timeZone);
    const actualAsUtc = Date.UTC(actual.year, actual.month - 1, actual.day, actual.hour, actual.minute, actual.second);
    const adjustment = target - actualAsUtc;
    if (adjustment === 0) return guess;
    guess += adjustment;
  }
  return guess;
}

function AddCalendarDays(parts: LocalParts, days: number): LocalParts {
  const date = new Date(Date.UTC(parts.year, parts.month - 1, parts.day + days, parts.hour, parts.minute, parts.second));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour: parts.hour, minute: parts.minute, second: parts.second };
}

export function CronTotalOccurrences(schedule: CronSchedule): number {
  return schedule.type === 'once' ? 1 : schedule.occurrences;
}

/** 返回一基 occurrence 的触发时间；超出总次数返回 null。重复任务始终按 IANA 本地日历推进，不做 `+24h`。 */
export function CronOccurrenceAt(schedule: CronSchedule, occurrence: number): number | null {
  if (!Number.isSafeInteger(occurrence) || occurrence < 1 || occurrence > CronTotalOccurrences(schedule)) return null;
  const startEpoch = Date.parse(schedule.type === 'once' ? schedule.executeAt : schedule.startAt);
  if (!Number.isFinite(startEpoch)) throw new Error('Cron schedule start time is invalid.');
  if (schedule.type === 'once') return startEpoch;
  const start = PartsAt(startEpoch, schedule.timeZone);
  if (schedule.type === 'daily') return ZonedEpoch(AddCalendarDays(start, (occurrence - 1) * schedule.intervalDays), schedule.timeZone);

  const startDate = new Date(Date.UTC(start.year, start.month - 1, start.day));
  const mondayOffset = (startDate.getUTCDay() + 6) % 7;
  const selectedOffsets = schedule.daysOfWeek.map((day) => (Weekdays.indexOf(day) + 6) % 7).sort((left, right) => left - right);
  const firstWeek = selectedOffsets.filter((offset) => offset >= mondayOffset);
  // 首周可能只剩部分选中日，后续完整周期可直接计算，避免长周期逐日回扫。
  if (occurrence <= firstWeek.length) return ZonedEpoch(AddCalendarDays(start, firstWeek[occurrence - 1] - mondayOffset), schedule.timeZone);
  const index = occurrence - firstWeek.length - 1;
  const period = Math.floor(index / selectedOffsets.length) + 1;
  const dayOffset = period * schedule.intervalWeeks * 7 + selectedOffsets[index % selectedOffsets.length] - mondayOffset;
  return ZonedEpoch(AddCalendarDays(start, dayOffset), schedule.timeZone);
}

/** 调整频率或状态时，以已经消费的次数为下限重新计算下一次运行。 */
export function PlanCronScheduleChange(schedule: CronSchedule, consumed: number, requestedState: CronTaskState) {
  const total = CronTotalOccurrences(schedule);
  if (total < consumed) throw Object.assign(new Error('CronTask occurrences cannot be lower than the already consumed count.'), { code: 'VALIDATION_ERROR' });
  const state = consumed >= total ? 'completed' : requestedState;
  return { total, state, nextRunAt: state === 'active' ? CronOccurrenceAt(schedule, consumed + 1) : null };
}

/** 同一任务只领取最新到期轮次，同批的其他轮次通过持久化端口记为错过。 */
export function PlanDueCronRuns(schedule: CronSchedule, consumed: number, now: number, previousRunning: boolean) {
  const due: Array<{ occurrence: number; scheduledAt: number }> = [];
  let occurrence = consumed + 1;
  let scheduledAt = CronOccurrenceAt(schedule, occurrence);
  while (scheduledAt !== null && scheduledAt <= now) {
    due.push({ occurrence, scheduledAt });
    occurrence += 1;
    scheduledAt = CronOccurrenceAt(schedule, occurrence);
  }
  return { due, runnable: previousRunning ? null : due.at(-1), consumed: consumed + due.length, next: scheduledAt };
}

export function ValidateCronScheduleTiming(schedule: CronSchedule, now = Date.now()): void {
  const first = CronOccurrenceAt(schedule, 1);
  if (first === null) throw new Error('Cron schedule has no occurrence.');
  if (schedule.type === 'once' && first <= now) throw Object.assign(new Error('A one-time CronTask must be scheduled in the future.'), { code: 'VALIDATION_ERROR' });
}
