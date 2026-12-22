import type { JobCandidate } from '@avery/contracts';
import { RecruitmentDeadline } from './job-validity';

/** 无效必须引用原文中的关停或已结束时段，毕业、专业、技能、到岗时间不构成截止证据。 */
export function CanExclude(candidate: JobCandidate, reason: 'closed' | 'expired', evidence: string, now: number): boolean {
  if (![candidate.job.title, candidate.job.jd].some(text => text?.includes(evidence))) return false;
  const text = evidence.normalize('NFKC');
  if (/尚未|并未|没有|未曾|未停止|仍在招|重新开放|已延期|尚可投递/.test(text)) return false;
  if (reason === 'closed') return /(?:停止|暂停|不再|关闭|结束)(?:接受|接收)?(?:招聘|报名|投递|网申|申请|简历)|(?:岗位|职位|招聘|报名|申请|投递|网申|名额).{0,6}(?:招满|已满|已关闭|已下线|已结束|已截止|已停止)/.test(text);
  if (!/(?:申请|实习期|实习时间|招聘|投递|网申|报名|简历接收)/.test(text) || /毕业|取得学位|到岗|入职/.test(text)) return false;
  if (!/截止|截至|结束|止|至|到|—|~/.test(text)) return false;
  // 仅精确到月份时，以结束月的下月一日零点为界，避免月初误删整个实习批次。
  const period = text.match(/(20\d\d)年(\d{1,2})月\s*(?:至|到|—|~)\s*(?:(20\d\d)年)?(\d{1,2})月(?!\d)/);
  if (period) {
    const [, y, m, endY, endM] = period;
    const year = Number(endY ?? y);
    if (+m < 1 || +m > 12 || +endM < 1 || +endM > 12 || year * 12 + +endM < +y * 12 + +m) return false;
    return Date.UTC(year, +endM, 1) - 8 * 3600_000 <= now && (!candidate.job.deadline || candidate.job.deadline <= now);
  }
  const dates = [...text.matchAll(/(20\d\d)[年./-](\d{1,2})[月./-](\d{1,2})日?(?:\s+\d{1,2}:\d\d)?/g)];
  if (!dates.length || /(?:至|到|—|~)\s*\d{1,2}月/.test(text)) return false;
  if (dates.length === 1 && !/截止|截至|结束|止/.test(text)) return false;
  const end = RecruitmentDeadline(dates[dates.length - 1][0]);
  return end !== undefined && end <= now && (!candidate.job.deadline || candidate.job.deadline <= now);
}
