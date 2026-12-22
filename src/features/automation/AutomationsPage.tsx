import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CronTaskListItem } from '@avery/contracts';
import { useUiStore } from '../../app/UiStore';
import { DialogButton, Modal } from '../../shared/components/UI';
import { Icon, type IconName } from '../../shared/components/Icon';
import { SearchInput } from '../../shared/components/SearchInput';
import { platformClient, Unwrap } from '../../shared/platform/platformClient';
import { SubscribeAgentStream } from '../assistant/api/agentQueries';
import { AutomationEditor, type AutomationSave } from './AutomationEditor';
import { AutomationPresets, FormatAutomationSchedule, type AutomationPreset } from './automationSchedule';
import './automations.css';

function TaskStatus(task: CronTaskListItem): { label: string; icon: IconName; tone?: 'success' | 'warning' | 'danger' } {
  const recurring = task.schedule.type !== 'once';
  switch (task.latestRun?.state) {
    case 'running': return { label: '执行中', icon: 'clock' };
    case 'completed': return { label: recurring ? '上一次已完成' : '已完成', icon: 'check-circle', tone: 'success' };
    case 'failed': return { label: recurring ? '上一次执行失败' : '执行失败', icon: 'warning-circle', tone: 'danger' };
    case 'missed': return { label: recurring ? '上一次已错过' : '已错过', icon: 'warning-circle', tone: 'warning' };
    case 'needsAttention': return { label: '待处理', icon: 'warning-circle', tone: 'warning' };
    default: return { label: '待执行', icon: 'clock' };
  }
}

function TaskCard({ task, onEdit, onDelete, onOpenConversation }: {
  task: CronTaskListItem;
  onEdit: () => void;
  onDelete: () => void;
  onOpenConversation: (id: string) => void;
}) {
  const status = TaskStatus(task);
  const conversationId = task.conversationId;
  const planEnded = task.state === 'completed' && status.label !== '已完成' && task.latestRun?.state !== 'running';
  return <article className="automation-card">
    <header className="automation-card-head">
      <span className="automation-mark"><Icon name="clock" size={19} /></span>
      <h2 title={task.title}>{task.title}</h2>
    </header>
    <p className="automation-card-schedule"><Icon name="calendar-check" size={15} />{FormatAutomationSchedule(task.schedule)}</p>
    <p className="automation-card-description" title={task.message}>{task.message}</p>
    <footer className="automation-card-foot">
    <div className="automation-card-status">
      <span className="automation-status" data-tone={status.tone}><Icon name={status.icon} size={14} />{status.label}</span>
      {task.state === 'paused' && <span>计划已暂停</span>}
      {planEnded && <span>计划结束</span>}
    </div>
    <div className="automation-card-actions">
      {conversationId && <button type="button" className="icon-btn sm" title="查看会话" aria-label={`查看会话：${task.title}`} onClick={() => onOpenConversation(conversationId)}><Icon name="assistant" size={16} /></button>}
      <button type="button" className="icon-btn sm" title="编辑" aria-label={`编辑：${task.title}`} onClick={onEdit}><Icon name="pencil-simple" size={15} /></button>
      <button type="button" className="icon-btn sm automation-delete" title="删除" aria-label={`删除：${task.title}`} onClick={onDelete}><Icon name="trash-simple" size={15} /></button>
    </div>
    </footer>
  </article>;
}

export function AutomationsPage({ onOpenConversation }: { onOpenConversation: (id: string) => void }) {
  const { ShowNotice } = useUiStore();
  const [editor, setEditor] = useState<{ task?: CronTaskListItem; preset?: AutomationPreset } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CronTaskListItem | null>(null);
  const [busy, setBusy] = useState(false);
  const [keyword, SetKeyword] = useState('');
  const newTaskRef = useRef<HTMLButtonElement>(null);
  const inFlight = useRef(false);
  const intent = useRef<{ payload: string; key: string } | null>(null);
  const { data: tasks, isPending, isError, refetch } = useQuery({
    queryKey: ['automation-tasks'], queryFn: () => Unwrap(platformClient.agent.ListCronTasks()),
    refetchInterval: (query) => query.state.data?.some((task) => task.state === 'active') ? 10_000 : false,
  });
  const visibleTasks = useMemo(() => {
    const words = keyword.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return (tasks ?? []).filter((task) => {
      const text = [task.title, task.message, FormatAutomationSchedule(task.schedule), TaskStatus(task).label, task.state === 'paused' ? '计划已暂停' : ''].join(' ').toLocaleLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [tasks, keyword]);

  useEffect(() => SubscribeAgentStream((event) => {
    if (event.type === 'cron_task_changed' || event.type === 'cron_run_completed') void refetch();
  }), [refetch]);

  function OpenEditor(next: NonNullable<typeof editor>) { intent.current = null; setEditor(next); }
  function CloseEditor() { if (!inFlight.current) setEditor(null); }
  function CloseDelete() { if (!inFlight.current) setDeleteTarget(null); }

  async function Save(save: AutomationSave) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    const payload = JSON.stringify(save);
    if (intent.current?.payload !== payload) intent.current = { payload, key: crypto.randomUUID() };
    const options = { idempotencyKey: intent.current.key };
    try {
      if (save.kind === 'create') await Unwrap(platformClient.agent.CreateManualCronTask(save.input, options));
      else await Unwrap(platformClient.agent.UpdateManagedCronTask(save.input, save.revision, options));
      setEditor(null);
      ShowNotice(save.kind === 'create' ? '已创建定时任务' : '已保存修改', 'success');
    } finally { inFlight.current = false; setBusy(false); void refetch(); }
  }

  async function Delete() {
    if (!deleteTarget || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      await Unwrap(platformClient.agent.DeleteManagedCronTask(deleteTarget.id, deleteTarget.revision, { idempotencyKey: crypto.randomUUID() }));
      setDeleteTarget(null);
      requestAnimationFrame(() => newTaskRef.current?.focus());
      ShowNotice('已删除定时任务', 'success');
    } catch (failure) { ShowNotice(failure instanceof Error ? failure.message : '删除失败', 'error'); }
    finally { inFlight.current = false; setBusy(false); void refetch(); }
  }

  return <div className="catalog-page automation-page">
    <header className="view-h"><h1>自动化</h1><div className="vh-act"><div className="automation-search"><SearchInput leadingIconSize={17} value={keyword} maxLength={500} placeholder="搜索任务名称或内容" aria-label="搜索定时任务" onValueChange={SetKeyword} /></div><button ref={newTaskRef} type="button" className="btn-accent" onClick={() => OpenEditor({})}><Icon name="plus" size={17} />新建任务</button></div></header>
    <section className="automation-task-list" aria-label="定时任务列表">
        {isPending ? <div className="catalog-empty automation-empty" role="status"><p>正在读取定时任务…</p></div> : isError && !tasks ? <div className="catalog-empty automation-empty" role="alert"><p>无法读取定时任务</p><button type="button" className="ghost-btn" onClick={() => void refetch()}>重试</button></div> : tasks?.length ?
          visibleTasks.length ? <div className="automation-card-grid">{visibleTasks.map((task) => <TaskCard key={task.id} task={task} onEdit={() => OpenEditor({ task })} onDelete={() => setDeleteTarget(task)} onOpenConversation={onOpenConversation} />)}</div>
          : <div className="catalog-empty automation-empty"><span className="catalog-empty-icon"><Icon name="search" size={24} /></span><p>没有匹配的定时任务</p><button type="button" className="ghost-btn" onClick={() => SetKeyword('')}>清空搜索</button></div>
          : <div className="catalog-empty automation-empty">
            <span className="catalog-empty-icon"><Icon name="clock" size={24} /></span>
            <p>还没有定时任务</p>
            <div className="automation-presets">{(Object.keys(AutomationPresets) as AutomationPreset[]).map((preset) => <button key={preset} type="button" className="ghost-btn" onClick={() => OpenEditor({ preset })}>{AutomationPresets[preset].title}</button>)}</div>
          </div>}
    </section>
    {tasks && tasks.length > 0 && <footer className="automation-list-foot">显示 {visibleTasks.length} 项，共 {tasks.length} 项任务</footer>}
    {editor && <AutomationEditor {...editor} busy={busy} onClose={CloseEditor} onSave={Save} />}
    <Modal open={deleteTarget !== null} title="删除定时任务？" onClose={CloseDelete} footer={<>
      <DialogButton onClick={CloseDelete} disabled={busy}>取消</DialogButton>
      <DialogButton tone="danger" onClick={() => void Delete()} disabled={busy}>{busy ? '删除中…' : '删除任务'}</DialogButton>
    </>}>删除「{deleteTarget?.title}」后将停止后续执行，已经产生的会话会保留。</Modal>
  </div>;
}
