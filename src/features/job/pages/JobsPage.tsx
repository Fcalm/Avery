import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { ActionCard, Breakdown, WeekTrend } from '../../../shared/components/OverviewCards';
import { useUiStore } from '../../../app/UiStore';
import { DialogButton, FormField, Modal, Select } from '../../../shared/components/UI';
import { Icon } from '../../../shared/components/Icon';
import { SearchInput } from '../../../shared/components/SearchInput';
import { platformClient, Unwrap } from '../../../shared/platform/platformClient';
import { ChannelLabel, FormatDateTime, FormatRelativeTime, FromDateTimeLocalValue, JobSeekingTypeLabel, ToDateTimeLocalValue } from '../../../shared/utils/format';
import { CreateEntityId } from '../../workspace/api/workspaceData';
import { useDeleteJobs, useJobLibraryQuery, useJobLibraryViewCounts, useJobs, useSetJobFavorite, useUpsertJob } from '../api/jobQueries';
import { BuildJobLibraryQuery, DefaultJobConditions, GetJobConditionValues, JobCityMaxLength, JobCityOptions, JobConditionGroups, JobScoreThresholds, LoadJobConditions, SaveJobConditions, ToggleJobCondition, type JobConditionKey, type JobConditions } from '../api/jobConditions';
import { JobCollectionPanel } from '../components/JobCollectionPanel';
import { useJobCollection } from '../api/jobCollection';
import { GetJobFormErrors } from '../jobForm';
import { GetJobAdditionStats } from '../jobStats';
import { useInvalidFormFeedback } from '../../../shared/forms/useInvalidFormFeedback';
import type { Channel, Job, JobSeekingType } from '../../../types/domain';
import type { JobLibraryView, JobQuery } from '@avery/contracts';

const ChannelOptions: Channel[] = ['boss_zhipin', 'company_website', 'other'];
const JobSeekingTypeOptions: JobSeekingType[] = ['intern', 'campus_recruitment', 'social_recruitment'];

/** 表单只承载用户可编辑字段；createdAt 由后端 created_at 投影，不参与写回。 */
type JobForm = Pick<Job, 'company' | 'title' | 'city' | 'salary' | 'experience' | 'education' | 'companySize' | 'jobSeekingType' | 'channel' | 'url' | 'jd' | 'deadline'>;

const BlankJob: JobForm = {
  company: '', title: '', city: '', salary: '', experience: '',
  education: '', companySize: '',
  jobSeekingType: 'social_recruitment', channel: 'boss_zhipin', url: '', jd: '', deadline: undefined,
};

/** 排序只作用于已入库岗位；目前没有可靠的源站发布时间，明确显示入库时间。 */
const SortOptions = [
  { value: 'created-desc', label: '入库时间 · 新到旧', sort: 'created', direction: 'desc' },
  { value: 'created-asc', label: '入库时间 · 旧到新', sort: 'created', direction: 'asc' },
  { value: 'score-desc', label: '匹配分 · 高到低', sort: 'matchScore', direction: 'desc' },
  { value: 'score-asc', label: '匹配分 · 低到高', sort: 'matchScore', direction: 'asc' },
  { value: 'salary-desc', label: '月薪下限 · 高到低', sort: 'salary', direction: 'desc' },
  { value: 'salary-asc', label: '月薪下限 · 低到高', sort: 'salary', direction: 'asc' },
] satisfies Array<{ value: string; label: string; sort: JobQuery['sort']; direction: JobQuery['sortDirection'] }>;
const JobViews: Array<{ value: JobLibraryView; label: string }> = [
  { value: 'all', label: '全部' }, { value: 'favorites', label: '收藏' },
  { value: 'pending', label: '未投递' }, { value: 'applied', label: '已投递' },
];
const EmptyJobs: Job[] = [];

function JobRowScore({ score }: { score?: number }) {
  if (score == null) return <span className="jr-unscored">未评分</span>;
  const band = JobScoreThresholds.filter(min => score >= min).length;
  const [yellowThreshold, , greenThreshold] = JobScoreThresholds;
  return <span className="jr-score" data-band={band}>
    <span className="visually-hidden">匹配分</span>{score}
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
      <rect x="0" y="11" width="4.5" height="7" rx="2" fill="#f17065" />
      <rect x="6.75" y="6" width="4.5" height="12" rx="2" fill={score >= yellowThreshold ? '#f4bd3d' : undefined} />
      <rect x="13.5" y="0" width="4.5" height="18" rx="2" fill={score >= greenThreshold ? '#36b782' : undefined} />
    </svg>
  </span>;
}

function JobRowSalary({ salary }: Pick<Job, 'salary'>) {
  const text = salary?.trim() || '薪资面议';
  const detail = text.match(/(?:·.+|(?:万元?|元)\s*[/／]\s*[年月天日时])$/)?.[0];
  return <span className="jr-cell jr-salary" title={text}>
    <span>{detail ? text.slice(0, -detail.length) : text}</span>
    {detail && <small>{detail.replace(/^·/, '')}</small>}
  </span>;
}

/** 原生复选框保留键盘操作，视觉使用空心/实心圆；半选状态单独提示。 */
function JobSelection({ checked, mixed = false, disabled, label, showLabel = false, onChange }: {
  checked: boolean; mixed?: boolean; disabled?: boolean; label: string; showLabel?: boolean; onChange: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = mixed; }, [mixed]);
  return <label className="job-selection" data-native-title="true" title={label}>
    <input ref={ref} className="job-selection-circle" type="checkbox" checked={checked} disabled={disabled} aria-label={label} onChange={onChange} />
    {showLabel && <span>{label}</span>}
  </label>;
}

/** 岗位详情分为基础信息和 JD，分别约束尺寸，长正文不再撑高页面。 */
function JobReadView({ job }: { job: Job }) {
  const createdAt = FormatDateTime(job.createdAt);
  const deadline = FormatDateTime(job.deadline);
  const primaryFacts = [
    { label: '学历要求', value: job.education || '学历未记录', icon: 'graduation-cap' },
    { label: '平台', value: ChannelLabel[job.channel], icon: 'browser' },
  ] as const;
  const facts = [
    { label: '工作经验', value: job.experience || '经验不限' },
    { label: '求职类型', value: job.jobSeekingType ? JobSeekingTypeLabel[job.jobSeekingType] : '类型未记录' },
    { label: '公司规模', value: job.companySize || '规模未记录' },
    { label: '入库时间', value: createdAt ? `${FormatRelativeTime(job.createdAt)}入库` : '入库时间未记录', detail: createdAt },
    { label: '截止时间', value: deadline ? `${deadline.slice(0, 10)}截止` : '未注明截止日期', detail: deadline },
  ];
  return <>
    <section className="sec job-facts">
      <ul className="job-primary-facts" aria-label="岗位关键信息">
        {primaryFacts.map(({ label, value, icon }) => <li key={label} title={`${label}：${value}`}><Icon name={icon} size={16} /><span>{value}</span></li>)}
      </ul>
      <ul className="job-fact-tags" aria-label="其他岗位信息">{facts.map((fact) => <li className="job-fact-tag" key={fact.label} data-native-title="true" title={`${fact.label}：${fact.detail || fact.value}`}>{fact.value}</li>)}</ul>
    </section>
    <section className="sec job-description">
      <div className="jd-body" role="region" aria-label="职位 JD 内容" tabIndex={0}>
        {job.assessment && <section className="job-recommendation">
          <h3>投递建议 · 匹配 {job.assessment.matchScore} 分</h3>
          <p>{job.assessment.recommendation}</p>
        </section>}
        <h3>岗位描述</h3>
        {job.jd ? <div className="jd-text">{job.jd}</div> : <div className="jd-none">暂未保存岗位描述。</div>}</div>
    </section>
  </>;
}

function JobsPage({ onGoAssistant }: { onGoAssistant: () => void }) {
  const [collectionOpen, setCollectionOpen] = useState(false);
  const collection = useJobCollection(collectionOpen);
  const { ShowNotice, setComposerSeed, setActiveConversationId, setAssistantView, setWorkspaceMode } = useUiStore();
  function AnalyzeCandidates(taskId: string) {
    setActiveConversationId(null);
    setWorkspaceMode('work');
    setAssistantView('chat');
    setComposerSeed(`请读取我的档案和求职意向，继续分析采集任务 ${taskId} 的全部剩余候选。逐岗评分并给出投递建议，用 EvaluateJobs 将有效岗位入库。不要重复采集或投递。`);
    setCollectionOpen(false);
    onGoAssistant();
  }
  const upsertJob = useUpsertJob({ onConflict: () => ShowNotice('岗位已在其他窗口被修改，已刷新为最新版本', "error"), onFailure: () => ShowNotice('岗位保存失败，请稍后重试。', "error") });
  const setJobFavorite = useSetJobFavorite({ onConflict: () => ShowNotice('岗位收藏更新失败，请稍后重试。', "error"), onFailure: () => ShowNotice('岗位收藏更新失败，请稍后重试。', "error") });
  const deleteJobs = useDeleteJobs({ onFailure: (message) => ShowNotice(`批量删除失败：${message}`, "error") });

  const [conditions, setConditions] = useState<JobConditions>(() => LoadJobConditions());
  const [sortOption, setSortOption] = useState(SortOptions[0]);
  const [view, setView] = useState<JobLibraryView>('all');
  const [draftConditions, setDraftConditions] = useState<JobConditions>(conditions);
  const [customCityOpen, setCustomCityOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [filterOpen, setFilterOpen] = useState(false);
  const [selectedJobId, setSelectedJobId] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [form, setForm] = useState<JobForm>(BlankJob);
  const [selecting, setSelecting] = useState(false);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(() => new Set());
  const [bulkDeleteTarget, setBulkDeleteTarget] = useState<string[] | null>(null);
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const filtersRef = useRef<HTMLElement>(null);
  const filterPanelRef = useRef<HTMLDivElement>(null);
  const filterPanelId = useId();
  const drawerRef = useRef<HTMLElement>(null);
  const [validationAttempt, setValidationAttempt] = useState(0);
  const formErrors = GetJobFormErrors(form, false);
  const visibleErrors = validationAttempt ? formErrors : {};
  useInvalidFormFeedback(validationAttempt, drawerRef);

  /** 筛选偏好只写入应用内缓存，不修改岗位事实。 */
  useEffect(() => { SaveJobConditions(conditions); }, [conditions]);

  // 抽屉打开期间 Escape 关闭；初始焦点落在关闭按钮，与简历/档案抽屉一致。
  useEffect(() => {
    if (!drawerOpen) return undefined;
    function OnKeyDown(event: KeyboardEvent) { if (event.key === 'Escape' && !upsertJob.isPending) setDrawerOpen(false); }
    document.addEventListener('keydown', OnKeyDown);
    return () => document.removeEventListener('keydown', OnKeyDown);
  }, [drawerOpen, upsertJob.isPending]);

  useEffect(() => {
    if (!filterOpen) return;
    const CloseOutside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !filtersRef.current?.contains(target) && !filterPanelRef.current?.contains(target)) setFilterOpen(false);
    };
    document.addEventListener('pointerdown', CloseOutside);
    return () => document.removeEventListener('pointerdown', CloseOutside);
  }, [filterOpen]);

  const jobs = useJobs();
  const [today, setToday] = useState(() => new Date().toDateString());
  useEffect(() => {
    const timer = window.setInterval(() => setToday(new Date().toDateString()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const additions = useMemo(() => GetJobAdditionStats(jobs), [jobs, today]);
  const sources = useMemo(() => ChannelOptions.map((channel) => ({
    label: ChannelLabel[channel],
    count: jobs.filter((job) => job.channel === channel).length,
  })), [jobs]);
  const input = useMemo(() => BuildJobLibraryQuery(conditions, view, sortOption.sort, page, sortOption.direction), [conditions, view, sortOption, page]);
  const jobQuery = useJobLibraryQuery(input);
  const viewCounts = useJobLibraryViewCounts(input);
  const filtered = jobQuery.data?.items ?? EmptyJobs;
  const total = jobQuery.data?.total ?? 0;
  const pageCount = jobQuery.data?.pageCount ?? 0;
  const checkedOnPage = filtered.filter((job) => checkedIds.has(job.id)).length;
  const allPageChecked = filtered.length > 0 && checkedOnPage === filtered.length;
  // 删除末页最后一项后使用服务器实际页码，不让页面停留在失效页。
  useEffect(() => { if (jobQuery.data && jobQuery.data.page !== page) setPage(jobQuery.data.page); }, [jobQuery.data, page]);

  const selectedJob = filtered.find((job) => job.id === selectedJobId) ?? filtered[0] ?? null;
  const selectedJobUrl = selectedJob?.url?.trim();

  useEffect(() => { if (!selectedJobId || !filtered.some((job) => job.id === selectedJobId)) setSelectedJobId(filtered[0]?.id ?? null); }, [filtered, selectedJobId]);

  // 翻页、排序保留选择；筛选范围变化后清空，避免误删隐藏在旧条件下的岗位。
  function UpdateConditions(next: JobConditions) { setConditions(next); setPage(1); setCheckedIds(new Set()); }
  const activeFilterCount = JobConditionGroups.filter((group) => GetJobConditionValues(conditions[group.key]).length > 0).length;
  const draftCity = draftConditions.city.trim() || DefaultJobConditions.city;
  const draftFilterCount = JobConditionGroups.filter((group) => GetJobConditionValues(group.key === 'city' ? draftCity : draftConditions[group.key]).length > 0).length;
  function CloseFilters() { setFilterOpen(false); filterButtonRef.current?.focus({ preventScroll: true }); }
  function CloseFiltersOnEscape(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.key !== 'Escape' || !filterOpen) return;
    event.preventDefault(); event.stopPropagation(); CloseFilters();
  }
  function ToggleFilters() {
    if (filterOpen) { CloseFilters(); return; }
    setDraftConditions({ ...conditions, companySize: [...conditions.companySize] });
    setCustomCityOpen(!JobCityOptions.some((option) => option.value === conditions.city));
    setFilterOpen(true);
  }
  function SelectFilterOption(key: JobConditionKey, value: string) {
    if (key === 'city') setCustomCityOpen(false);
    setDraftConditions((current) => key === 'city' && customCityOpen
      ? { ...current, city: value }
      : ToggleJobCondition(current, key, value));
  }
  function ToggleCustomCity() {
    setCustomCityOpen(!customCityOpen);
    setDraftConditions((current) => ({ ...current, city: customCityOpen ? DefaultJobConditions.city : '' }));
  }
  function ClearFilters() {
    setDraftConditions({ ...DefaultJobConditions, keyword: conditions.keyword });
    setCustomCityOpen(false);
  }
  function ConfirmFilters() {
    // 标签选择与缓存、查询分离；确认时使用当前搜索词，避免面板打开期间的搜索被旧草稿覆盖。
    UpdateConditions({ ...draftConditions, city: draftCity, keyword: conditions.keyword });
    CloseFilters();
  }
  function ChangeView(next: JobLibraryView) {
    if (next === view) return;
    setView(next);
    setPage(1);
    setCheckedIds(new Set());
  }
  function ChangeSort(value: string) {
    const next = SortOptions.find((option) => option.value === value);
    if (!next || next === sortOption) return;
    setSortOption(next);
    setPage(1);
  }
  function ToggleJob(id: string) {
    setCheckedIds((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  function TogglePage() {
    setCheckedIds((current) => {
      const next = new Set(current);
      for (const job of filtered) { if (allPageChecked) next.delete(job.id); else next.add(job.id); }
      return next;
    });
  }

  function OpenNew() { setValidationAttempt(0); setForm(BlankJob); setDrawerOpen(true); }
  async function SaveJob() {
    if (upsertJob.isPending) return;
    if (Object.keys(formErrors).length) {
      setValidationAttempt((current) => current + 1);
      ShowNotice(Object.values(formErrors)[0]!, 'error');
      return;
    }
    try {
      await upsertJob.mutateAsync({ job: { ...form, id: CreateEntityId('job'), favorite: false } });
      setDrawerOpen(false); ShowNotice('已新增岗位', 'success');
    } catch { /* mutation 已提示失败或冲突，保留当前表单供修正、重试。 */ }
  }
  async function ConfirmRemoveJobs() {
    if (!bulkDeleteTarget || deleteJobs.isPending) return;
    const ids = bulkDeleteTarget;
    try {
      const result = await deleteJobs.mutateAsync({ ids });
      const removed = new Set(ids);
      setCheckedIds((current) => new Set([...current].filter((id) => !removed.has(id))));
      setBulkDeleteTarget(null);
      ShowNotice(result.ids.length ? `已删除 ${result.ids.length} 个岗位` : '所选岗位已不在岗位库中', result.ids.length ? 'success' : 'info');
    } catch { /* 删除失败不清除选择，也不显示成功提示。 */ }
  }
  function ToggleFavorite(job: Job) { setJobFavorite.mutate({ id: job.id, favorite: !job.favorite, expectedRevision: job.revision }); }
  async function OpenJobLink(url: string) {
    try { await Unwrap(platformClient.desktop.OpenJobLink(url)); }
    catch (error) { ShowNotice(error instanceof Error ? error.message : '无法打开岗位链接，请稍后重试。', 'error'); }
  }

  return <div className="standard-page job-view">
    <header className="view-h">
      <h1>岗位</h1>
      <div className="vh-act">
        <div className="job-keyword">
          <SearchInput leadingIconSize={18} value={conditions.keyword} maxLength={500} placeholder="搜索岗位、企业或 JD" aria-label="岗位关键词" onValueChange={(keyword) => UpdateConditions({ ...conditions, keyword })} />
        </div>
        <button className="ghost-btn" type="button" onClick={OpenNew}><Icon name="plus" size={17} />手动添加</button>
        <button className="btn-accent" type="button" onClick={() => setCollectionOpen(true)}><Icon name="download-simple" size={17} />{collection.task.data?.status === 'running' ? '查看采集进度' : '采集岗位'}</button>
      </div>
    </header>

    <section className="overview" aria-label="岗位概览">
      <WeekTrend days={additions.days} metric="新增" icon="briefcase" unit="个" />
      <Breakdown title="岗位来源" icon="browser" segments={sources} caption="全部岗位" />
      <ActionCard title="我的收藏" kind="bookmarks" count={viewCounts.favorites} unit="个"
        detail={activeFilterCount || conditions.keyword.trim() ? '符合当前筛选' : undefined}
        action={view === 'favorites' ? '查看全部' : '查看收藏'}
        onClick={() => ChangeView(view === 'favorites' ? 'all' : 'favorites')} />
    </section>

    <div className="jlib">
      <section className={`job-list${selecting ? ' is-selecting' : ''}`} aria-label="岗位列表" onKeyDown={CloseFiltersOnEscape}>
        <header className="job-list-head">
          <h2>岗位库</h2>
          <div className="job-views" role="group" aria-label="岗位视图">
            <div className="job-view-track" style={{ '--count': JobViews.length, '--index': JobViews.findIndex(option => option.value === view) } as CSSProperties}>
              {JobViews.map((option) => <button key={option.value} type="button" aria-pressed={view === option.value} onClick={() => ChangeView(option.value)}>
                <span>{option.label}<span className={`job-view-count${option.value === 'favorites' ? ' is-favorite' : option.value === 'applied' ? ' is-applied' : ''}`}>{(view === option.value ? jobQuery.data?.total : undefined) ?? viewCounts[option.value] ?? '—'}</span></span>
              </button>)}
            </div>
          </div>
          <section className="job-filters" ref={filtersRef} aria-label="岗位筛选与排序">
            <button ref={filterButtonRef} className="icon-btn job-toolbar-button" type="button" title="筛选岗位" aria-label={activeFilterCount ? `筛选岗位，已启用 ${activeFilterCount} 项` : '筛选岗位'} aria-expanded={filterOpen} aria-controls={filterPanelId} onClick={ToggleFilters}>
              <Icon name="sliders" size={19} />
              {activeFilterCount > 0 && <span className="job-filter-count" aria-hidden="true">{activeFilterCount}</span>}
            </button>
            <button className="icon-btn job-toolbar-button" type="button" aria-pressed={selecting} aria-label={selecting ? '取消批量删除' : '批量删除'} title={selecting ? '取消批量删除' : '批量删除'} disabled={deleteJobs.isPending} onClick={() => { setSelecting(!selecting); setCheckedIds(new Set()); }}>
              <Icon name={selecting ? 'close' : 'delete'} size={18} />
            </button>
            <Select className="job-sort" compactIcon="arrow-down-up" ariaLabel={`岗位排序：${sortOption.label}`} options={SortOptions} value={sortOption.value} onChange={ChangeSort} />
          </section>
        </header>

        <div className="job-results">
          {filterOpen && <div className="job-filter-panel" ref={filterPanelRef} id={filterPanelId} role="region" aria-label="更多岗位筛选">
            <div className="job-filter-panel-head"><span>筛选条件</span><button type="button" className="job-filter-reset" disabled={!draftFilterCount && !customCityOpen} onClick={ClearFilters}>清空筛选</button></div>
            <div className="job-filter-groups">
              {JobConditionGroups.map((group) => {
                const selected = GetJobConditionValues(draftConditions[group.key]);
                const isCity = group.key === 'city';
                return <div className="job-filter-row" key={group.key} role="group" aria-label={`${group.label}${group.multiple ? '（可多选）' : ''}`}>
                  <span className="job-filter-label">{group.label}{group.multiple && <small>可多选</small>}</span>
                  <div className="job-filter-tags">
                    {group.options.map((option) => {
                      const active = !(isCity && customCityOpen) && (option.value === 'any' ? !selected.length : selected.includes(option.value));
                      return <button key={option.value} type="button" className={`job-filter-tag${active ? ' is-active' : ''}`} aria-pressed={active} onClick={() => SelectFilterOption(group.key, option.value)}>{option.label}</button>;
                    })}
                    {isCity && <>
                      <button type="button" className={`job-filter-tag${customCityOpen ? ' is-active' : ''}`} aria-expanded={customCityOpen} onClick={ToggleCustomCity}>其他</button>
                      {customCityOpen && <input className="job-filter-city-input" type="text" aria-label="自定义城市" placeholder="输入城市" value={draftConditions.city} maxLength={JobCityMaxLength} autoFocus onChange={(event) => setDraftConditions((current) => ({ ...current, city: event.target.value }))} />}
                    </>}
                  </div>
                </div>;
              })}
            </div>
            <div className="job-filter-panel-foot"><button className="ghost-btn" type="button" onClick={CloseFilters}>取消</button><button className="btn-accent" type="button" onClick={ConfirmFilters}>确认筛选</button></div>
          </div>}
          {selecting && <div className="job-bulk-actions">
            <JobSelection checked={allPageChecked} mixed={checkedOnPage > 0 && !allPageChecked} disabled={!filtered.length || jobQuery.isFetching || deleteJobs.isPending} label={allPageChecked ? '取消全选' : '全选本页'} showLabel onChange={TogglePage} />
            <button className="filter-btn is-danger" type="button" disabled={!checkedIds.size || deleteJobs.isPending} onClick={() => setBulkDeleteTarget([...checkedIds])}><Icon name="delete" size={14} />删除已选（{checkedIds.size}）</button>
          </div>}

          <div className="job-table-head" aria-hidden="true">
            <span /><span>岗位 / 企业</span><span>薪资</span><span>学历 / 经验</span><span>来源 / 入库</span><span>匹配分</span>
          </div>
          <div className="jrows" inert={filterOpen}>
            {jobQuery.isError ? <div className="jrow-empty" role="alert">岗位查询失败：{jobQuery.error.message}<button className="ghost-btn" type="button" onClick={() => void jobQuery.refetch()}>重试</button></div> : filtered.length
              ? filtered.map((job) => <div key={job.id} className={`jrow${selectedJob?.id === job.id ? ' active' : ''}`}>
                {selecting && <JobSelection checked={checkedIds.has(job.id)} disabled={deleteJobs.isPending} label={`选择岗位：${job.company} · ${job.title}`} onChange={() => ToggleJob(job.id)} />}
                <button className="jrow-open" type="button" aria-pressed={selectedJob?.id === job.id} onClick={() => setSelectedJobId(job.id)}>
                  <span className="jr-logo" data-channel={job.channel} aria-hidden="true">
                    {job.channel === 'boss_zhipin'
                      ? <img src="./assets/boss-zhipin.jpg" alt="" />
                      : <Icon name={job.channel === 'company_website' ? 'building-office' : 'browser'} size={21} />}
                  </span>
                  <span className="jr-cell jr-position">
                    <strong title={job.title}>{job.title}</strong>
                    <small title={job.company}>{job.company}</small>
                  </span>
                  <JobRowSalary salary={job.salary} />
                  <span className="jr-meta">
                    <span className="jr-cell">
                      <span title={job.education}>{job.education || '学历未记录'}</span>
                      <small title={job.experience}>{job.experience || '经验不限'}</small>
                    </span>
                    <span className="jr-cell">
                      <span>{ChannelLabel[job.channel]}</span>
                      <small title={FormatDateTime(job.createdAt)}>{job.createdAt ? FormatRelativeTime(job.createdAt) : '时间未记录'}</small>
                    </span>
                  </span>
                  <JobRowScore score={job.assessment?.matchScore} />
                  {job.favorite && <span className="jr-favorite"><span className="visually-hidden">已收藏</span></span>}
                </button>
              </div>)
              : <div className="jrow-empty">{jobQuery.isPending ? '正在加载岗位…' : '没有匹配的岗位。可清空筛选，或手动添加、采集岗位。'}</div>}
          </div>
        </div>
        <footer className="job-list-foot">
          <span className="job-result-count" aria-live="polite">{jobQuery.isPending ? '正在查询…' : `共 ${total} 个岗位`}{jobQuery.isFetching && !jobQuery.isPending ? ' · 更新中' : ''}</span>
          <div className="job-pagination" aria-label="岗位分页">
            <button className="icon-btn" type="button" aria-label="上一页" title="上一页" disabled={page <= 1 || jobQuery.isFetching} onClick={() => setPage((current) => current - 1)}><Icon name="arrow-left" size={15} /></button>
            <span>{jobQuery.data?.page ?? page} / {Math.max(1, pageCount)}</span>
            <button className="icon-btn" type="button" aria-label="下一页" title="下一页" disabled={page >= pageCount || jobQuery.isFetching} onClick={() => setPage((current) => current + 1)}><Icon name="arrow-right" size={15} /></button>
          </div>
        </footer>
      </section>

      <section className="job-detail" aria-label="岗位详情" inert={filterOpen}>
        {selectedJob ? <>
          <header className="jd-head">
            <h2>岗位详情</h2>
            <div className="jd-actions">
              <button className="icon-btn jd-favorite" type="button" aria-pressed={selectedJob.favorite} aria-label="收藏岗位" title={selectedJob.favorite ? '取消收藏' : '收藏岗位'} onClick={() => ToggleFavorite(selectedJob)}>
                <Icon name="bookmark" size={18} weight={selectedJob.favorite ? 'fill' : 'regular'} />
              </button>
              {selectedJobUrl && <button className="btn-accent" type="button" title="在系统默认浏览器打开" aria-label="打开岗位链接" onClick={() => void OpenJobLink(selectedJobUrl)}><Icon name="arrow-square-out" size={17} /><span>打开岗位链接</span></button>}
            </div>
          </header>
          <div className="jd-summary flat-accent" data-accent="blue">
            <h3>{selectedJob.title}</h3>
            <div className="jd-salary">{selectedJob.salary || '薪资面议'}</div>
            <p><span>{selectedJob.company || '企业未记录'}</span>
              {selectedJob.city && <span><Icon name="map-pin" size={14} />{selectedJob.city}</span>}
            </p>
          </div>
          <JobReadView key={selectedJob.id} job={selectedJob} />
        </> : <div className="jd-empty">请选择岗位查看详情</div>}
      </section>
    </div>

    {/* 抽屉经 portal 挂到 body：玻璃背景等祖先带动画/滤镜时 fixed 会退化为相对祖先定位，
        脱离该子树后，由共用容器将抽屉及外部点击关闭区域限制在顶部栏下方。 */}
    {drawerOpen && createPortal(<div className="dw-layer" role="presentation">
      <div className="dw-scrim" onClick={() => { if (!upsertJob.isPending) setDrawerOpen(false); }} />
      <aside className="dw-drawer is-job" role="dialog" aria-modal="true" aria-labelledby="job-drawer-title" tabIndex={-1} ref={drawerRef}>
        <div className="dw-head">
          <div className="dw-head-main">
            <div className="dw-title" id="job-drawer-title">手动添加岗位</div>
            <div className="dw-meta">
              <span>尚未保存</span>
            </div>
          </div>
          <button className="icon-btn" type="button" disabled={upsertJob.isPending} aria-label="关闭添加岗位" title="关闭添加岗位" autoFocus onClick={() => setDrawerOpen(false)}><Icon name="close" size={16} /></button>
        </div>
        <div className="dw-body">
          <div className="drawer-form" inert={upsertJob.isPending}>
            <div className="form-two-col">
              <FormField label="公司" required error={visibleErrors.company}><input value={form.company} onChange={(event) => setForm({ ...form, company: event.target.value })} /></FormField>
              <FormField label="岗位名称" required error={visibleErrors.title}><input value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} /></FormField>
              <FormField label="城市" required error={visibleErrors.city}><input value={form.city} onChange={(event) => setForm({ ...form, city: event.target.value })} /></FormField>
              <FormField label="薪资"><input value={form.salary ?? ''} onChange={(event) => setForm({ ...form, salary: event.target.value })} /></FormField>
              <FormField label="经验要求" required error={visibleErrors.experience}><input value={form.experience} onChange={(event) => setForm({ ...form, experience: event.target.value })} /></FormField>
              <FormField label="学历要求"><input value={form.education ?? ''} maxLength={100} placeholder="例如：本科及以上" onChange={(event) => setForm({ ...form, education: event.target.value })} /></FormField>
              <FormField label="公司规模"><input value={form.companySize ?? ''} maxLength={100} placeholder="例如：100-499人" onChange={(event) => setForm({ ...form, companySize: event.target.value })} /></FormField>
              <FormField label="渠道"><Select value={form.channel} ariaLabel="渠道" onChange={(channel) => setForm({ ...form, channel: channel as Channel })} options={ChannelOptions.map((item) => ({ value: item, label: ChannelLabel[item] }))} /></FormField>
            </div>
            <FormField label="求职类型">
              <div className="segmented">{JobSeekingTypeOptions.map((item) => <button key={item} type="button" className={form.jobSeekingType === item ? 'selected' : ''} onClick={() => setForm({ ...form, jobSeekingType: item })}>{JobSeekingTypeLabel[item]}</button>)}</div>
            </FormField>
            <FormField label="岗位链接"><input value={form.url ?? ''} onChange={(event) => setForm({ ...form, url: event.target.value })} placeholder="https://" /></FormField>
            <FormField label="截止时间" hint="到期后岗位会自动从岗位库删除；留空表示长期有效。">
              <input type="datetime-local" value={ToDateTimeLocalValue(form.deadline)} onChange={(event) => setForm({ ...form, deadline: FromDateTimeLocalValue(event.target.value) })} />
            </FormField>
            <FormField label="完整 JD" required error={visibleErrors.jd}><textarea value={form.jd} onChange={(event) => setForm({ ...form, jd: event.target.value })} rows={8} /></FormField>
          </div>
        </div>
        <div className="dw-foot">
          <button className="ghost-btn" type="button" disabled={upsertJob.isPending} onClick={() => setDrawerOpen(false)}>取消</button>
          <button className="btn-accent" type="button" disabled={upsertJob.isPending} onClick={() => void SaveJob()}><Icon name="check-circle" size={14} />{upsertJob.isPending ? '保存中…' : '保存岗位'}</button>
        </div>
      </aside>
    </div>, document.body)}

    <JobCollectionPanel onAnalyze={AnalyzeCandidates} open={collectionOpen} onClose={() => setCollectionOpen(false)} conditions={conditions} collection={collection} />
    <Modal
      open={bulkDeleteTarget !== null}
      title={`删除选中的 ${bulkDeleteTarget?.length ?? 0} 个岗位？`}
      onClose={() => { if (!deleteJobs.isPending) setBulkDeleteTarget(null); }}
      footer={<>
        <DialogButton disabled={deleteJobs.isPending} onClick={() => setBulkDeleteTarget(null)}>取消</DialogButton>
        <DialogButton disabled={deleteJobs.isPending} tone="danger" onClick={() => void ConfirmRemoveJobs()}>{deleteJobs.isPending ? '删除中…' : '确认删除'}</DialogButton>
      </>}
    >
      所选岗位将从岗位库移除，已有投递记录会保留。此操作不可撤销。
    </Modal>
  </div>;
}

export { JobsPage };
