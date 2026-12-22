import type { CollectedJob, JobCandidate } from '@avery/contracts';
import { IsExpiredCampusRecruitment } from './campus-recruitment';

const Day = 86_400_000;

/** 中国招聘站无时区按北京时间解释。纯日期到次日零点失效，精确时刻不向后延长。 */
export function RecruitmentDeadline(value: unknown): number | undefined {
  const text = String(value ?? '').trim();
  if (/^[1-9]\d{9}(?:\d{3})?$/.test(text)) return Number(text) * (text.length === 10 ? 1000 : 1);
  const match = /^(20\d\d)[年./-](\d{1,2})[月./-](\d{1,2})日?(?:[T\s]+(\d{1,2}):(\d\d)(?::(\d\d)(?:\.(\d+))?)?(Z|[+-]\d\d:?\d\d)?)?$/i.exec(text);
  if (!match) return;
  const [, year, month, date, hour, minute, second, fraction, zone] = match;
  const day = Date.UTC(+year, +month - 1, +date);
  if (new Date(day).getUTCMonth() !== +month - 1 || +date < 1) return;
  if (!hour) return day + Day - 8 * 3600_000;
  const iso = new Date(day).toISOString().slice(0, 10) + 'T' + hour.padStart(2, '0') + ':' + minute + ':' + (second ?? '00')
    + '.' + (fraction ?? '').slice(0, 3).padEnd(3, '0') + (zone ?? '+08:00');
  const time = Date.parse(iso);
  return +hour <= 23 && Number.isFinite(time) ? time : undefined;
}

/** 只读取明确的报名/投递截止语句，避免把毕业时间、到岗日期当成截止时间。 */
function TextDeadline(text: string) {
  const dates = new Set<number>();
  let ambiguous = false;
  const normalized = text.normalize('NFKC');
  const labels = /(?:网申|申请|报名|投递|招聘|简历接收)(?:时间)?(?:截止|截至)(?:时间|日期)?|(?:网申|申请|报名|投递|招聘)(?:时间|日期|期限)|(?:^|\n)\s*截止(?:时间|日期)/g;
  for (const label of normalized.matchAll(labels)) {
    const start = label.index + label[0].length;
    const value = normalized.slice(start, start + 80).replace(/^\s*[:为至于]?\s*/, '').split(/[\n,;。]/, 1)[0];
    // 时间区间取结束端，单独的“报名时间”可能只是开始日期。
    const range = value.match(/(?:至|到|~|—|日\s*-|\d\s+-\s+|-(?=20\d\d[年./-]))\s*(20\d\d[年./-].*)$/);
    if (!range && !/截[止至]/.test(label[0])) continue;
    const date = (range?.[1] ?? value).match(/^20\d\d[年./-]\d{1,2}[月./-]\d{1,2}日?(?!\d)(?:\s*\d{1,2}:\d\d(?::\d\d)?)?/);
    const time = RecruitmentDeadline(date?.[0]);
    if (time) dates.add(time);
    else ambiguous = true;
  }
  return { dates: [...dates], ambiguous };
}

/** 入池前只做可复核的规则判断。未知状态必须有真实岗位记录，不用公告拼凑岗位。 */
export function ClassifyCandidate(entry: CollectedJob, now: number): JobCandidate | 'expired' | 'closed' {
  const { job, sourceStatus } = entry;
  const text = job.title + '\n' + job.jd;
  if (sourceStatus === 'closed' || sourceStatus === 'stale' || /已(?:经)?(?:停止|结束|关闭)(?:招聘|报名|投递|网申)/.test(text)
    || /(?:岗位|职位|招聘|投递|报名|网申|【|\(|（|\[)已(?:经)?(?:下线|关闭|结束|过期|截止|停止|招满)/.test(text)) return 'closed';
  if (IsExpiredCampusRecruitment(job.title)) return 'expired';
  const { dates, ambiguous } = TextDeadline(text);
  const deadline = job.deadline ?? (dates.length === 1 ? dates[0] : undefined);
  if ((deadline !== undefined && deadline <= now) || (dates.length > 0 && dates.every(time => time <= now))) return 'expired';
  const uncertain = sourceStatus !== 'open' ? 'unknown_status'
    : ambiguous || dates.length > 1 || (dates.length && dates[0] !== deadline) ? 'ambiguous_date'
    : !deadline && !entry.longTerm ? 'missing_deadline' : undefined;
  return { ...entry, job: { ...job, deadline }, validity: uncertain ? 'uncertain' : 'verified_open',
    reason: uncertain ?? (deadline ? 'official_deadline' : 'official_long_term') };
}
