import { useId, type ReactNode } from 'react';
import { Icon, type IconName } from './Icon';
import './overviewCards.css';

interface DayCount { date: string; label: string; count: number }
interface Segment { label: string; count: number }

function CardHeading({ icon, title, children }: { icon: IconName; title: string; children?: ReactNode }) {
  return <header className="overview-heading">
    <h2><span><Icon name={icon} size={17} /></span>{title}</h2>
    {children}
  </header>;
}

/** 以自然日为单位。相邻数据点的控制柄保持水平，曲线不会超过真实峰谷。 */
export function WeekTrend({ days, metric, icon, unit }: {
  days: DayCount[]; metric: string; icon: IconName; unit: string;
}) {
  const fillId = useId();
  const total = days.reduce((sum, day) => sum + day.count, 0);
  const today = days[days.length - 1];
  const max = Math.max(1, ...days.map((day) => day.count));
  const step = 100 / (days.length - 1);
  const points = days.map(({ count }, index) => ({ x: index * step, y: 100 - count * 100 / max }));
  const path = points.map(({ x, y }, i) => i === 0 ? `M0,${y}`
    : `C${x - step * .57},${points[i - 1].y} ${x - step * .43},${y} ${x},${y}`).join(' ');

  return <section className="overview-card overview-trend">
    <CardHeading icon={icon} title={`近七日${metric}`}>
      <span className="overview-range">{days[0].label} – {today.label}</span>
    </CardHeading>
    <div className="trend-body">
      <div className="trend-total">
        <div className="overview-number" data-digits={Math.min(5, String(total).length)}><strong>{total}</strong>{unit}</div>
        <div className="trend-today">今日{metric} <b>{today.count}</b></div>
      </div>
      <div className="trend-plot" role="group" aria-label={`近七日${metric}趋势`}>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <defs><linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
            <stop stopColor="currentColor" stopOpacity=".24" /><stop offset="1" stopColor="currentColor" stopOpacity="0" />
          </linearGradient></defs>
          <path d={`${path} L100,100 H0 Z`} fill={`url(#${fillId})`} />
          <path d={path} fill="none" stroke="currentColor" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
        </svg>
        {days.map(({ date, label, count }, index) => <div key={date} className="trend-day" style={{ left: `${points[index].x}%` }}
          tabIndex={0} role="img" aria-label={`${label}，${count} ${unit}`}>
          <span className="trend-point" style={{ top: `${points[index].y}%` }}>
            <span className="trend-tip" aria-hidden="true">{label} · {count} {unit}</span>
          </span>
          <time dateTime={date}>{Number(date.slice(-2))}日</time>
        </div>)}
      </div>
    </div>
  </section>;
}

/** 图例、环形图和中心总数只取自同一组数据。只有一个非零分类时绘制完整圆环。 */
export function Breakdown({ title, icon, segments, caption }: {
  title: string; icon: IconName; segments: Segment[]; caption: string;
}) {
  const total = segments.reduce((sum, item) => sum + item.count, 0);
  let offset = 0;
  return <section className="overview-card overview-breakdown">
    <CardHeading icon={icon} title={title} />
    <div className="breakdown-body">
      <div className="breakdown-ring">
        <svg viewBox="0 0 120 120" aria-hidden="true">
          {!total && <circle className="ring-empty" cx="60" cy="60" r="51" />}
          {segments.map(({ count, label }, index) => {
            if (!count) return null;
            const start = offset;
            const length = count * 100 / total;
            const gap = count === total ? 0 : Math.min(1, length / 4);
            offset += length;
            return <circle key={label} data-segment={index} cx="60" cy="60" r="51" pathLength="100"
              strokeDasharray={`${length - gap} ${100 - length + gap}`} strokeDashoffset={-start - gap / 2} />;
          })}
        </svg>
        <div><strong data-digits={Math.min(5, String(total).length)}>{total}</strong><span>{caption}</span></div>
      </div>
      <ul className="breakdown-legend">
        {segments.map(({ label, count }, index) => {
          const percent = total ? Math.round(count * 100 / total) : 0;
          return <li key={label} data-segment={index} title={`${label} · ${count}（${percent}%）`}>
            <span>{label}</span><b>{count}</b><small>{percent}%</small>
          </li>;
        })}
      </ul>
    </div>
  </section>;
}

export function ActionCard({ title, kind, count, unit, detail, action, onClick }: {
  title: string; kind: 'calendar' | 'bookmarks'; count?: number; unit: string; detail?: string;
  action: string; onClick: () => void;
}) {
  return <section className="overview-card overview-action" data-detailed={detail && detail.length > 13}>
    <CardHeading icon={kind === 'calendar' ? 'calendar-check' : 'bookmark'} title={title} />
    <div className="action-value">
      <div className="overview-number" data-digits={Math.min(5, String(count ?? 0).length)}><strong>{count ?? '—'}</strong>{unit}</div>
      {detail && <span title={detail}>{detail}</span>}
    </div>
    <button className="overview-link" type="button" onClick={onClick}>{action}<Icon name="arrow-right" size={16} /></button>
    <CardArtwork kind={kind} />
  </section>;
}

function CardArtwork({ kind }: { kind: 'calendar' | 'bookmarks' }) {
  return <svg className="action-art" viewBox="0 0 144 130" aria-hidden="true" fill="none">
    <path fill="#DBEFBD" d="M26 5q1 10 10 11-9 1-10 11-1-10-10-11 9-1 10-11ZM124 77q1 7 7 8-6 1-7 8-1-7-7-8 6-1 7-8Z"/>
    <circle cx="13" cy="91" r="3" fill="#B9D4F8"/>
    {kind === 'calendar' ? <g transform="rotate(12 76 64)">
      <rect x="31" y="30" width="88" height="79" rx="16" fill="#6194E7" stroke="#17171C" strokeWidth="2" />
      <rect x="27" y="24" width="88" height="79" rx="16" fill="#F8FBFF" stroke="#17171C" strokeWidth="2" />
      <path d="M27 48v-8a16 16 0 0 1 16-16h56a16 16 0 0 1 16 16v8Z" fill="#B9D4F8" stroke="#17171C" strokeWidth="2" />
      {[48,94].map(x => <rect key={x} x={x - 4} y="16" width="8" height="19" rx="4" fill="#fff" stroke="#17171C" strokeWidth="2" />)}
      <path d="M44 63h54M44 76h36M44 89h18" stroke="#718AAE" strokeWidth="6" strokeLinecap="round" strokeDasharray="1 14" />
      <circle cx="99" cy="91" r="21" fill="#DBEFBD" stroke="#17171C" strokeWidth="2.5" />
      <path d="m89 91 7 6 12-14" stroke="#17171c" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
    </g> : <g stroke="#17171C" strokeWidth="2" strokeLinejoin="round">
      <rect x="30" y="26" width="70" height="84" rx="13" fill="#91BAF3" transform="rotate(-15 65 68)" />
      <g transform="rotate(11 79 64)">
        <rect x="47" y="20" width="69" height="90" rx="13" fill="#679AEC" />
        <rect x="43" y="16" width="69" height="90" rx="13" fill="#F8FBFF" />
        <path d="M81 16h19v31l-9.5-6L81 47Z" fill="#DBEFBD" />
        <path d="M55 60h43M55 71h33M55 82h21" stroke="#8DA6C9" strokeWidth="4" strokeLinecap="round" />
      </g>
      <path d="m105 75 8 14 16 3-11 12 1 16-15-7-15 6 3-16-11-12 16-2Z" fill="#DBEFBD" />
    </g>}
  </svg>;
}
