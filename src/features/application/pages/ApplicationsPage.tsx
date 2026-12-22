import { useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { ActionCard, Breakdown, WeekTrend } from '../../../shared/components/OverviewCards';
import { LocalDateKey, RecentWeek } from '../../../shared/utils/week';
import { useUiStore } from '../../../app/UiStore';
import { useApplications, useDeleteApplication, useMoveApplicationStatus, useUpsertApplication } from '../../../features/application/api/applicationQueries';
import { AppendApplicationTimeline, GetApplicationTimeline, type ApplicationTimelineEntry } from '../applicationTimeline';
import { useJobs } from '../../../features/job/api/jobQueries';
import { useResumes } from '../../../features/resume/api/resumeQueries';
import { CreateEntityId } from '../../workspace/api/workspaceData';
import { DialogButton, FormField, Modal, Select } from '../../../shared/components/UI';
import { SearchInput } from '../../../shared/components/SearchInput';
import { Icon } from '../../../shared/components/Icon';
import { ApplicationStatusLabel, ChannelLabel } from '../../../shared/utils/format';
import type { Application, ApplicationStatus, Job, PageId } from '../../../types/domain';
import { GetApplicationFormErrors } from '../applicationForm';
import { useInvalidFormFeedback } from '../../../shared/forms/useInvalidFormFeedback';

/** 三阶段模型：只保留已投递/笔试/面试（不做旧版本兼容，已收藏/已结束记录不再展示）。 */
const Statuses: ApplicationStatus[] = ['applied', 'written_test', 'interviewing'];
const BoardColumns: Array<{ id: string; status: ApplicationStatus; label: string; empty: string }> = [
  { id: 'applied', status: 'applied', label: '已投递', empty: '暂无投递记录' },
  { id: 'written_test', status: 'written_test', label: '笔试', empty: '暂无笔试记录' },
  { id: 'interviewing', status: 'interviewing', label: '面试', empty: '暂无面试记录' },
];

/** 详情与跟进列表在尚未安排下一步日期时使用的阶段文案。 */
const NextByStatus: Record<ApplicationStatus, string> = {
  saved: '待投递',
  applied: '已投递，暂无回音',
  written_test: '等待笔试安排',
  interviewing: '等待安排面试',
  ended: '流程已结束',
};

function FormatDay(value?: string): string {
  if (!value) return '';
  const [, month, day] = value.split('-');
  return month && day ? `${Number(month)}/${Number(day)}` : value;
}

/** 状态 → 看板阶段文案；三阶段之外的状态按共享映射兜底显示。 */
function StageLabel(status: ApplicationStatus): string {
  return BoardColumns.find((column) => column.status === status)?.label ?? ApplicationStatusLabel[status];
}

/** 投递日使用本地日历，不把 UTC 午夜当作新的一天。 */
function WeekCounts(applications: Application[], today: string) {
  const days = RecentWeek(new Date(`${today}T00:00:00`));
  const byDate = new Map(days.map((day) => [day.date, day]));
  for (const { appliedAt } of applications) {
    const day = appliedAt && byDate.get(appliedAt);
    if (day) day.count++;
  }
  return days;
}

/** 原型用数据里的 urgent 标记临近节点；投递没有该字段，按“下一步日期距今 2 天内（含逾期）且流程未结束”推导。 */
function IsUrgent(application: Application): boolean {
  if (!application.nextStepAt || application.status === 'ended' || application.status === 'saved') return false;
  const target = new Date(`${application.nextStepAt}T00:00:00`);
  if (Number.isNaN(target.getTime())) return false;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return target.getTime() - today.getTime() <= 2 * 24 * 60 * 60 * 1000;
}

/** 投递弹窗共用阅读与编辑状态，进程可在详情的信息行直接切换。 */
type ApplicationDialog = { mode: 'view'; application: Application } | { mode: 'edit'; application: Application | null };

/** 时间线首条记录由投递数据推导：通过某渠道提交申请。 */
function TimelineSeed(application: Application, job?: Job): ApplicationTimelineEntry[] {
  if (!application.appliedAt) return [];
  return [{ d: FormatDay(application.appliedAt), t: `通过 ${job ? ChannelLabel[job.channel] : '未知渠道'} 提交申请` }];
}

/** 详情只展示已保存的日期和进展，最新记录在前；不从日期补造具体时刻。 */
function ApplicationDetailView({ application, job, resumeName, busy, onChangeStatus }: {
  application: Application; job?: Job; resumeName: string; busy: boolean; onChangeStatus: (status: ApplicationStatus) => void;
}) {
  const timeline = [...GetApplicationTimeline(application.id, TimelineSeed(application, job))].reverse();
  return <>
    <section className="application-detail-summary">
      <p className="application-detail-company">{job?.company ?? '公司信息不可用'}</p>
      <h2>{job?.title ?? '岗位已删除'}</h2>
      <p className="application-detail-next"><Icon name="clock" size={15} />{application.nextStepAt ? `下一步 ${application.nextStepAt}` : NextByStatus[application.status]}</p>
    </section>
    <dl className="application-detail-facts">
      <div><dt><Icon name="calendar-check" size={16} />投递时间</dt><dd>{application.appliedAt || '未设置'}</dd></div>
      <div><dt><Icon name="applications" size={16} />投递渠道</dt><dd>{job ? ChannelLabel[job.channel] : '未知渠道'}</dd></div>
      <div><dt><Icon name="resumes" size={16} />使用简历</dt><dd>{resumeName}</dd></div>
      <div><dt><Icon name="trace" size={16} />进程</dt><dd><Select className="application-detail-stage" ariaLabel="投递进程" disabled={busy} value={application.status} options={BoardColumns.map((column) => ({ value: column.status, label: column.label }))} onChange={(status) => onChangeStatus(status as ApplicationStatus)} /></dd></div>
    </dl>
    <section className="application-detail-section"><h3>备注</h3><p className={application.note?.trim() ? 'application-detail-note' : 'detail-empty'}>{application.note?.trim() || '暂无备注'}</p></section>
    <section className="application-detail-section"><h3>进展记录</h3>
      {timeline.length ? <ol className="application-detail-timeline">
        {timeline.map((entry, index) => <li key={`${entry.d}-${index}`}><span className="timeline-date">{entry.d}</span><p>{entry.t}</p></li>)}
      </ol> : <p className="detail-empty">暂无进展记录</p>}
    </section>
  </>;
}

function ApplicationsPage({ onNavigate }: { onNavigate: (page: PageId) => void }) {
  const { ShowNotice } = useUiStore();
  const applications = useApplications();
  const jobs = useJobs();
  const resumes = useResumes();
  const upsertApplication = useUpsertApplication({ onConflict: () => ShowNotice('投递已在其他窗口被修改，已刷新为最新版本', "error"), onFailure: () => ShowNotice('投递保存失败，请稍后重试。', "error") });
  const moveApplicationStatus = useMoveApplicationStatus({ onConflict: () => ShowNotice('投递已在其他窗口被修改，已刷新为最新版本', "error"), onFailure: () => ShowNotice('投递状态更新失败，请稍后重试。', "error") });
  const deleteApplication = useDeleteApplication({ onFailure: () => ShowNotice('投递删除失败，请稍后重试。', "error") });
  const [keyword, SetKeyword] = useState('');
  const [followOnlyToday, SetFollowOnlyToday] = useState(false);
  const [selectedApplicationId, SetSelectedApplicationId] = useState<string | null>(null);
  const [today, SetToday] = useState(() => LocalDateKey(new Date()));
  const followPanelRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const timer = window.setInterval(() => SetToday(LocalDateKey(new Date())), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const [dialog, SetDialog] = useState<ApplicationDialog | null>(null);
  const [form, setForm] = useState<Partial<Application>>({ status: 'applied', note: '' });
  const [deleteTarget, setDeleteTarget] = useState<Application | null>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const editingApplication = dialog?.mode === 'edit' ? dialog.application : null;
  const dialogBusy = upsertApplication.isPending || moveApplicationStatus.isPending || deleteApplication.isPending;
  const [validationAttempt, setValidationAttempt] = useState(0);
  const formErrors = GetApplicationFormErrors(form, jobs, resumes);
  const visibleErrors = validationAttempt ? formErrors : {};
  const missingPrerequisites = !jobs.length || !resumes.length;
  useInvalidFormFeedback(validationAttempt, dialogRef);

  const jobsById = useMemo(() => Object.fromEntries(jobs.map((job) => [job.id, job])), [jobs]);
  const week = useMemo(() => WeekCounts(applications, today), [applications, today]);
  // 搜索只筛选看板，不改变上方统计及右侧跟进列表的范围。
  const boardApplications = useMemo(() => applications.filter((application) => Statuses.includes(application.status)), [applications]);
  const stages = BoardColumns.map((column) => ({
    ...column,
    count: boardApplications.filter((application) => application.status === column.status).length,
  }));
  const filteredApplications = boardApplications.filter((application) => {
    const job = jobsById[application.jobId];
    const text = [job?.company, job?.title, application.note].filter(Boolean).join(' ').toLocaleLowerCase();
    return text.includes(keyword.trim().toLocaleLowerCase());
  });
  const todayApplications = boardApplications.filter((application) => application.nextStepAt === today);
  const todayInterviewCount = todayApplications.filter((application) => application.status === 'interviewing').length;
  const todayWrittenCount = todayApplications.filter((application) => application.status === 'written_test').length;
  const followApplications = boardApplications.filter((application) => followOnlyToday ? application.nextStepAt === today : IsUrgent(application))
    .sort((left, right) => (left.nextStepAt ?? '').localeCompare(right.nextStepAt ?? ''));
  const todayOtherCount = todayApplications.length - todayInterviewCount - todayWrittenCount;
  function ShowToday() {
    SetFollowOnlyToday(true);
    requestAnimationFrame(() => {
      followPanelRef.current?.scrollIntoView({ block: 'nearest', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
      followPanelRef.current?.focus({ preventScroll: true });
    });
  }
  function FollowDateLabel(date?: string) {
    if (!date) return '日期未设置';
    if (date === today) return '今天';
    return date < today ? `${FormatDay(date)} 逾期` : FormatDay(date);
  }

  function OpenNew() { setValidationAttempt(0); setForm({ jobId: jobs[0]?.id, resumeId: resumes[0]?.id, status: 'applied', note: '' }); SetDialog({ mode: 'edit', application: null }); }
  function OpenDetail(application: Application) { SetSelectedApplicationId(application.id); SetDialog({ mode: 'view', application }); }
  function StartEditing() {
    if (dialog?.mode !== 'view') return;
    setValidationAttempt(0);
    setForm(dialog.application);
    SetDialog({ mode: 'edit', application: dialog.application });
  }
  /** 取消编辑：从详情进入的回到阅读态（丢弃草稿），新建的直接关闭抽屉。 */
  function CancelEditing() {
    if (dialog?.mode !== 'edit') return;
    if (dialog.application) SetDialog({ mode: 'view', application: dialog.application });
    else SetDialog(null);
  }
  async function SaveApplication() {
    if (upsertApplication.isPending) return;
    if (Object.keys(formErrors).length) {
      setValidationAttempt((current) => current + 1);
      ShowNotice(Object.values(formErrors)[0]!, 'error');
      return;
    }
    if (!form.jobId || !form.resumeId || !form.status) return;
    const jobId = form.jobId; const resumeId = form.resumeId; const status = form.status;
    try {
      if (editingApplication) {
        await upsertApplication.mutateAsync({ application: { ...editingApplication, ...form } as Application, expectedRevision: editingApplication.revision });
        if (status !== editingApplication.status) {
          AppendApplicationTimeline(editingApplication.id, TimelineSeed(editingApplication, jobsById[editingApplication.jobId]), `移到「${StageLabel(status)}」`);
        }
      } else {
        await upsertApplication.mutateAsync({ application: { id: CreateEntityId('application'), jobId, resumeId, status, note: form.note ?? '', appliedAt: form.appliedAt, nextStepAt: form.nextStepAt } as Application });
      }
      SetDialog(null); ShowNotice(editingApplication ? '投递记录已更新' : '已新增投递记录', 'success');
    } catch { /* mutation 已提示失败或冲突，保留当前表单与未提交的时间线。 */ }
  }
  async function ConfirmDeleteApplication() {
    if (!deleteTarget || deleteApplication.isPending) return;
    try {
      await deleteApplication.mutateAsync({ id: deleteTarget.id });
      setDeleteTarget(null); SetDialog(null); ShowNotice('投递记录已删除', 'success');
    } catch { /* 删除失败保留确认窗口，提示由 mutation 统一处理。 */ }
  }

  function HandleCardDragStart(event: ReactDragEvent<HTMLElement>, application: Application) {
    event.dataTransfer.setData('text/plain', application.id);
    event.dataTransfer.effectAllowed = 'move';
    event.currentTarget.classList.add('dragging');
  }
  function HandleCardDragEnd(event: ReactDragEvent<HTMLElement>) {
    event.currentTarget.classList.remove('dragging');
    document.querySelectorAll('.col-body.over').forEach((zone) => zone.classList.remove('over'));
  }
  function HandleZoneDragOver(event: ReactDragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    event.currentTarget.classList.add('over');
  }
  function HandleZoneDragLeave(event: ReactDragEvent<HTMLDivElement>) {
    const related = event.relatedTarget as Node | null;
    if (related && event.currentTarget.contains(related)) return;
    event.currentTarget.classList.remove('over');
  }
  function HandleZoneDrop(event: ReactDragEvent<HTMLDivElement>, column: (typeof BoardColumns)[number]) {
    event.preventDefault();
    event.currentTarget.classList.remove('over');
    MoveApplication(event.dataTransfer.getData('text/plain'), column);
  }
  /** 看板和弹窗的进程选择共用写入；成功后同步详情快照，让时间线原位更新。 */
  async function MoveApplication(id: string, column: (typeof BoardColumns)[number]) {
    const application = applications.find((item) => item.id === id);
    if (!application || application.status === column.status || moveApplicationStatus.isPending) return;
    try {
      const result = await moveApplicationStatus.mutateAsync({ id: application.id, status: column.status, expectedRevision: application.revision });
      AppendApplicationTimeline(application.id, TimelineSeed(application, jobsById[application.jobId]), `移到「${column.label}」`);
      SetDialog((current) => current?.mode === 'view' && current.application.id === application.id ? { ...current, application: { ...current.application, status: column.status, revision: result.revision } } : current);
      ShowNotice(`${jobsById[application.jobId]?.company ?? '投递'} 已移到「${column.label}」`, 'success');
    } catch { /* 阶段变更失败不记录成功时间线，保留原阶段。 */ }
  }
  function HandleCardKeyDown(event: ReactKeyboardEvent<HTMLElement>, application: Application) {
    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); OpenDetail(application); }
  }

  const detailApplication = dialog?.application ?? null;
  const dialogJob = detailApplication ? jobsById[detailApplication.jobId] : dialog?.mode === 'edit' && form.jobId ? jobsById[form.jobId] : undefined;

  return <div className="standard-page applications-page">
    <div className="app-view">
      <div className="view-h">
        <h1>投递记录</h1>
        <div className="vh-act">
          <div className="app-search"><SearchInput leadingIconSize={18} value={keyword} onValueChange={SetKeyword} placeholder="搜索企业、岗位或备注" aria-label="搜索投递记录" /></div>
          <button className="btn-accent" type="button" onClick={OpenNew}><Icon name="plus" size={18} />添加投递</button>
        </div>
      </div>
      <section className="overview" aria-label="投递统计">
        <WeekTrend days={week} metric="投递" icon="send" unit="份" />
        <Breakdown title="当前进展" icon="applications" segments={stages} caption="进行中" />
        <ActionCard title="今日待跟进" kind="calendar" count={todayApplications.length} unit="项"
          detail={todayApplications.length ? [
            todayInterviewCount && `面试 ${todayInterviewCount}`,
            todayWrittenCount && `笔试 ${todayWrittenCount}`,
            todayOtherCount && `其他 ${todayOtherCount}`,
          ].filter(Boolean).join(' · ') : '今天暂无安排'}
          action="查看安排" onClick={ShowToday} />
      </section>

      <div className="app-workspace" tabIndex={0} role="region" aria-label="投递看板与待跟进事项">
        <div className="pipe" role="group" aria-label="投递阶段看板">
          {BoardColumns.map((column) => {
            const items = filteredApplications.filter((application) => application.status === column.status)
              .sort((left, right) => (right.appliedAt ?? '').localeCompare(left.appliedAt ?? ''));
            return <section className={`col is-${column.status}`} key={column.id} aria-label={column.label}>
              <header className="col-h"><span className="app-stage-dot" aria-hidden="true" /><h2 className="col-t">{column.label}</h2><span className="col-n">{items.length}</span></header>
              <div className="col-body" tabIndex={0} role="region" aria-label={`${column.label}投递记录`} data-drop={column.id} onDragOver={HandleZoneDragOver} onDragLeave={HandleZoneDragLeave} onDrop={(event) => HandleZoneDrop(event, column)}>
                {items.length ? items.map((application) => {
                  const job = jobsById[application.jobId];
                  const isToday = application.nextStepAt === today;
                  return <article className={`acard${isToday ? ' is-today' : ''}${selectedApplicationId === application.id ? ' is-selected' : ''}`} key={application.id} draggable data-application={application.id} tabIndex={0} role="button"
                    aria-label={`${job?.company ?? '未知企业'}，${job?.title ?? '已删除岗位'}，点击查看详情`}
                    onDragStart={(event) => HandleCardDragStart(event, application)} onDragEnd={HandleCardDragEnd}
                    onClick={() => OpenDetail(application)} onKeyDown={(event) => HandleCardKeyDown(event, application)}>
                    <div className="ac-top">
                      <span className="ac-co" title={job?.company ?? '未知企业'}>{job?.company ?? '未知企业'}</span>
                      {application.nextStepAt && <time className="ac-next" dateTime={application.nextStepAt} title={`下一步 ${application.nextStepAt}`}>
                        <Icon name="calendar-check" size={14} />{FollowDateLabel(application.nextStepAt)}
                      </time>}
                    </div>
                    <h3 className="ac-role" title={job?.title ?? '已删除岗位'}>{job?.title ?? '已删除岗位'}</h3>
                    <p className="ac-meta">{application.appliedAt ? <>{FormatDay(application.appliedAt)}<span> 投递</span></> : '日期未记录'} · {job ? ChannelLabel[job.channel] : '渠道未知'}</p>
                  </article>;
                }) : <p className="col-empty">{keyword.trim() ? '没有匹配的投递' : boardApplications.length ? '可将投递卡片拖到这里' : column.empty}</p>}
              </div>
            </section>;
          })}
        </div>

        <aside className="app-follow-panel" aria-label="需要你跟进" tabIndex={-1} ref={followPanelRef}>
          <header className="app-follow-head">
            <h2>{followOnlyToday ? '今日安排' : '近期跟进'}</h2>
            <button className="app-follow-toggle" type="button" aria-pressed={followOnlyToday} onClick={() => SetFollowOnlyToday((current) => !current)}>
              <Icon name="calendar-check" size={16} />只看今天
            </button>
          </header>
          <div className="app-follow-items" key={followOnlyToday ? 'today' : 'upcoming'}>
            {followApplications.length ? followApplications.map((application) => {
              const job = jobsById[application.jobId];
              const title = `${job?.company ?? '未知企业'} · ${job?.title ?? '已删除岗位'}`;
              return <button className={`app-follow-item is-${application.status}`} type="button" key={application.id} onClick={() => OpenDetail(application)}>
                <span className="follow-icon"><Icon name={application.status === 'interviewing' ? 'user' : application.status === 'written_test' ? 'clipboard-text' : 'send'} size={17} /></span>
                <span className="app-follow-text" title={title}>
                  <small>{FollowDateLabel(application.nextStepAt)} · {StageLabel(application.status)}</small>
                  <strong>{title}</strong>
                </span>
                <Icon name="chevron-right" size={16} />
              </button>;
            }) : <p className="app-follow-empty">{followOnlyToday ? '今天暂无待跟进事项' : '暂无临近跟进事项'}<span>在投递详情中设置下一步日期后，会显示在这里。</span></p>}
          </div>
          <section className="app-preparation"><h3><Icon name="clipboard-text" size={18} />面试前检查</h3><p>核对简历、面试链接和时间<br />回顾项目经历与关键结论</p></section>
        </aside>
      </div>
    </div>
    {dialog && <Modal open variant="dialog" className="details-dialog application-details-dialog" dialogRef={dialogRef} closeDisabled={dialogBusy}
      title={dialog.mode === 'view' ? '投递详情' : dialog.application ? '编辑投递记录' : '添加投递记录'} onClose={() => SetDialog(null)}
      footer={dialog.mode === 'view' ? <>
        <DialogButton className="detail-close" disabled={dialogBusy} onClick={() => SetDialog(null)}>关闭详情</DialogButton>
        <DialogButton className="is-danger" disabled={dialogBusy} onClick={() => setDeleteTarget(dialog.application)}><Icon name="delete" size={14} />删除</DialogButton>
        <DialogButton tone="accent" disabled={dialogBusy} onClick={StartEditing}><Icon name="pencil-simple" size={14} />编辑记录</DialogButton>
      </> : <>
        {dialog.application && <DialogButton className="is-danger detail-delete" disabled={dialogBusy} onClick={() => setDeleteTarget(dialog.application)}><Icon name="delete" size={14} />删除</DialogButton>}
        <DialogButton disabled={dialogBusy} onClick={CancelEditing}>取消</DialogButton>
        <DialogButton tone="accent" disabled={dialogBusy || missingPrerequisites} onClick={() => void SaveApplication()}><Icon name="check-circle" size={14} />{upsertApplication.isPending ? '保存中…' : '保存记录'}</DialogButton>
      </>}>
          {dialog.mode === 'view'
            ? <ApplicationDetailView application={dialog.application} job={dialogJob} resumeName={dialog.application.resumeId ? resumes.find((resume) => resume.id === dialog.application.resumeId)?.name ?? '简历不可用' : '未关联'} busy={dialogBusy} onChangeStatus={(status) => { const column = BoardColumns.find((item) => item.status === status); if (column) void MoveApplication(dialog.application.id, column); }} />
            : <div className="drawer-form detail-form" inert={dialogBusy}>
              {missingPrerequisites && <div className="form-prerequisites" role="status">
                <p>保存投递记录前，需要先准备岗位和简历。</p>
                <div>{!jobs.length && <button className="ghost-btn" type="button" onClick={() => onNavigate('jobs')}>去岗位库添加</button>}{!resumes.length && <button className="ghost-btn" type="button" onClick={() => onNavigate('resumes')}>去创建简历</button>}</div>
              </div>}
              <FormField label="岗位" required error={visibleErrors.jobId}><Select searchable searchPlaceholder="搜索公司或岗位" value={form.jobId ?? ''} disabled={!jobs.length} ariaLabel="选择岗位" onChange={(jobId) => setForm({ ...form, jobId })} options={[{ value: '', label: '请选择岗位' }, ...jobs.map((job) => ({ value: job.id, label: `${job.company} · ${job.title}` }))]} /></FormField>
              <FormField label="使用简历" required error={visibleErrors.resumeId}><Select value={form.resumeId ?? ''} disabled={!resumes.length} ariaLabel="使用简历" onChange={(resumeId) => setForm({ ...form, resumeId })} options={[{ value: '', label: '请选择简历' }, ...resumes.map((resume) => ({ value: resume.id, label: resume.name }))]} /></FormField>
              <FormField label="当前阶段" required error={visibleErrors.status}><Select value={form.status ?? ''} ariaLabel="当前阶段" onChange={(status) => setForm({ ...form, status: status as ApplicationStatus })} options={[{ value: '', label: '请选择阶段' }, ...Statuses.map((status) => ({ value: status, label: ApplicationStatusLabel[status] }))]} /></FormField>
              <FormField label="投递日期"><input type="date" value={form.appliedAt ?? ''} onChange={(event) => setForm({ ...form, appliedAt: event.target.value })} /></FormField>
              <FormField label="下一步日期"><input type="date" value={form.nextStepAt ?? ''} onChange={(event) => setForm({ ...form, nextStepAt: event.target.value })} /></FormField>
              <FormField label="备注"><textarea rows={4} value={form.note ?? ''} onChange={(event) => setForm({ ...form, note: event.target.value })} /></FormField>
            </div>}
    </Modal>}
    <Modal
      open={Boolean(deleteTarget)}
      title="删除这条投递记录？"
      onClose={() => { if (!deleteApplication.isPending) setDeleteTarget(null); }}
      footer={<>
        <DialogButton disabled={deleteApplication.isPending} onClick={() => setDeleteTarget(null)}>取消</DialogButton>
        <DialogButton disabled={deleteApplication.isPending} tone="danger" onClick={() => void ConfirmDeleteApplication()}>{deleteApplication.isPending ? '删除中…' : '确认删除'}</DialogButton>
      </>}
    >
      删除后投递记录及其进度事件将被移除，此操作不可撤销。
    </Modal>
  </div>;
}

export { ApplicationsPage };
