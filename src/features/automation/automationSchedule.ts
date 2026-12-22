import type { CronSchedule, CronTaskDto, CronTaskExecution } from '@avery/contracts';

export const AutomationWeekdays = [
  { value: 'monday', label: '一' }, { value: 'tuesday', label: '二' }, { value: 'wednesday', label: '三' },
  { value: 'thursday', label: '四' }, { value: 'friday', label: '五' }, { value: 'saturday', label: '六' }, { value: 'sunday', label: '日' },
] as const;

export const AutomationTimeZones = [
  { value: 'Asia/Shanghai', label: '中国标准时间（UTC+08:00）' },
  { value: 'Asia/Tokyo', label: '日本标准时间（UTC+09:00）' },
  { value: 'UTC', label: '协调世界时（UTC+00:00）' },
];

export const AutomationPresets = {
  jobs: { title: '每天采集岗位', message: '按筛选条件采集岗位。去重后汇总岗位名称、公司、发布时间和来源链接。', frequency: 'daily', time: '09:00' },
  interview: { title: '明天准备面试', message: '根据所选岗位和简历，整理面试重点、常见问题和回答思路。', frequency: 'once', time: '19:30' },
  weekly: { title: '每周整理投递进展', message: '汇总本周投递进展，列出需要跟进的岗位和下周的面试安排。', frequency: 'weekly', time: '18:00' },
} as const;

export type AutomationPreset = keyof typeof AutomationPresets;
type Weekday = (typeof AutomationWeekdays)[number]['value'];

export interface AutomationDraft {
  title: string;
  message: string;
  date: string;
  time: string;
  timeZone: string;
  frequency: CronSchedule['type'];
  days: Weekday[];
  interval: string;
  count: string;
  execution: CronTaskExecution;
}

function LocalDateTime(epoch: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(epoch);
  const value = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value;
  return { date: `${value('year')}-${value('month')}-${value('day')}`, time: `${value('hour')}:${value('minute')}` };
}

function StartOf(schedule: CronSchedule) {
  return schedule.type === 'once' ? schedule.executeAt : schedule.startAt;
}

export function CreateAutomationDraft(task?: CronTaskDto, preset?: AutomationPreset, now = Date.now()): AutomationDraft {
  const schedule = task?.schedule;
  const template = preset ? AutomationPresets[preset] : undefined;
  const timeZone = schedule?.timeZone ?? AutomationTimeZones[0].value;
  const { date, time } = LocalDateTime(schedule ? Date.parse(StartOf(schedule)) : now, timeZone);
  const tomorrow = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  return {
    title: task?.title ?? template?.title ?? '',
    message: task?.message ?? template?.message ?? '',
    date: schedule ? date : tomorrow,
    time: schedule ? time : template?.time ?? '09:00',
    timeZone,
    frequency: schedule?.type ?? template?.frequency ?? 'once',
    days: schedule?.type === 'weekly' ? schedule.daysOfWeek : preset === 'weekly' ? ['friday'] : [],
    interval: String(schedule?.type === 'daily' ? schedule.intervalDays : schedule?.type === 'weekly' ? schedule.intervalWeeks : 1),
    count: String(schedule && schedule.type !== 'once' ? schedule.occurrences : preset === 'weekly' ? 8 : 10),
    execution: task?.execution ?? { resultMode: preset === 'weekly' ? 'same' : 'new', ...(task ? {} : { reasoningEffort: 'medium' }) },
  };
}

export function BuildAutomationSchedule(draft: AutomationDraft, task?: CronTaskDto, now = Date.now()): CronSchedule {
  const { frequency, date, time, timeZone, days } = draft;
  if (!date || !time) throw new Error('请填写执行日期与时间。');
  const previous = task?.schedule;
  const local = previous && LocalDateTime(Date.parse(StartOf(previous)), previous.timeZone);
  let startAt: string;
  if (previous && previous.timeZone === timeZone && local?.date === date && local.time === time && previous.type === frequency) {
    startAt = StartOf(previous);
  } else {
    const wallTime = Date.parse(`${date}T${time}:00Z`);
    if (!Number.isFinite(wallTime)) throw new Error('执行日期或时间无效。');
    let instant = wallTime;
    // 用时区的实际偏移求墙上时间，拒绝夏令时跳过的时间点。
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const current = LocalDateTime(instant, timeZone);
      const delta = wallTime - Date.parse(`${current.date}T${current.time}:00Z`);
      if (delta === 0) break;
      instant += delta;
    }
    const current = LocalDateTime(instant, timeZone);
    if (current.date !== date || current.time !== time) throw new Error('所用时区没有这个时间，请重新选择。');
    if (instant <= now) throw new Error('请选择未来的执行时间。');
    startAt = new Date(instant).toISOString();
  }

  const occurrences = frequency === 'once' ? 1 : Number(draft.count);
  if (!Number.isInteger(occurrences) || occurrences < Math.max(1, task?.consumedOccurrences ?? 0) || occurrences > 3650) {
    throw new Error('总执行次数须在 1–3650 次内，且不能少于已触发次数。');
  }
  if (frequency === 'once') return { type: frequency, executeAt: startAt, timeZone };
  const interval = Number(draft.interval);
  const maxInterval = frequency === 'daily' ? 365 : 52;
  if (!Number.isInteger(interval) || interval < 1 || interval > maxInterval) throw new Error(`执行间隔须在 1–${maxInterval} 之间。`);
  if (frequency === 'daily') return { type: frequency, startAt, timeZone, intervalDays: interval, occurrences };
  if (!days.length) throw new Error('请至少选择一个执行星期。');
  return { type: frequency, startAt, timeZone, daysOfWeek: days, intervalWeeks: interval, occurrences };
}

export function FormatAutomationSchedule(schedule: CronSchedule) {
  const { date, time } = LocalDateTime(Date.parse(StartOf(schedule)), schedule.timeZone);
  const zoneLabel = schedule.timeZone === 'Asia/Shanghai' ? '' : ` · ${schedule.timeZone === 'Asia/Tokyo' ? '日本时间' : schedule.timeZone}`;
  if (schedule.type === 'once') return `${date.replaceAll('-', '/')} ${time}${zoneLabel}`;
  if (schedule.type === 'daily') return `${schedule.intervalDays === 1 ? '每天' : `每 ${schedule.intervalDays} 天`} ${time}${zoneLabel}`;
  const days = AutomationWeekdays.filter(({ value }) => schedule.daysOfWeek.includes(value)).map(({ label }) => `周${label}`).join('、');
  return `${schedule.intervalWeeks === 1 ? `每${days}` : `每 ${schedule.intervalWeeks} 周 · ${days}`} ${time}${zoneLabel}`;
}
