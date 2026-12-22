import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CreateManualCronTaskInput, CronTaskDto, CronTaskExecution, ReasoningEffort, UpdateCronTaskInput } from '@avery/contracts';
import { GetProviderCatalog } from '../assistant/api/agentQueries';
import { useUiStore } from '../../app/UiStore';
import { ScenarioOfMode } from '../conversation/workspaceMode';
import { useJobs } from '../job/api/jobQueries';
import { useResumes } from '../resume/api/resumeQueries';
import { ApplyModelCatalogToProviders, LoadModelCatalog } from '../settings/api/modelCatalog';
import { DialogButton, Modal, Select } from '../../shared/components/UI';
import { Icon } from '../../shared/components/Icon';
import { AutomationTimeZones, AutomationWeekdays, BuildAutomationSchedule, CreateAutomationDraft, type AutomationDraft, type AutomationPreset } from './automationSchedule';

const Frequencies = [{ value: 'once', label: '单次' }, { value: 'daily', label: '按天' }, { value: 'weekly', label: '按周' }];
const Efforts = [{ value: '', label: '跟随默认设置' }, { value: 'low', label: '低' }, { value: 'medium', label: '中' }, { value: 'high', label: '高' }, { value: 'xhigh', label: '超高' }, { value: 'max', label: '最高' }];
const ResultModes = [{ value: 'new', label: '每次新建会话' }, { value: 'same', label: '始终使用同一会话' }];
const ModelKey = (model: NonNullable<CronTaskExecution['model']>) => JSON.stringify([model.provider, model.name]);

export type AutomationSave = { kind: 'create'; input: CreateManualCronTaskInput } | { kind: 'update'; input: UpdateCronTaskInput; revision: number };

function EditorField({ label, children }: { label: string; children: ReactNode }) {
  return <div className="automation-field"><span>{label}</span>{children}</div>;
}

export function AutomationEditor({ task, preset, busy, onClose, onSave }: {
  task?: CronTaskDto;
  preset?: AutomationPreset;
  busy: boolean;
  onClose: () => void;
  onSave: (save: AutomationSave) => Promise<void>;
}) {
  const [draft, setDraft] = useState(() => CreateAutomationDraft(task, preset));
  const [criteria, setCriteria] = useState('');
  const [jobId, setJobId] = useState('');
  const [resumeId, setResumeId] = useState('');
  const [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState('');
  const { workspaceMode } = useUiStore();
  const formId = useId();
  const jobs = useJobs();
  const resumes = useResumes();
  const providers = useQuery({ queryKey: ['automation-provider-catalog'], queryFn: GetProviderCatalog, staleTime: 30_000 });
  const configuredModels = ApplyModelCatalogToProviders(LoadModelCatalog(), providers.data?.providers ?? [])
    .filter((provider) => provider.configured)
    .flatMap((provider) => provider.models.map((model) => ({ provider: provider.provider, name: model })));
  const selectedModel = draft.execution.model;
  const modelValue = selectedModel ? ModelKey(selectedModel) : '';
  const modelOptions = [{ value: '', label: '使用默认模型' }, ...configuredModels.map((model) => ({ value: ModelKey(model), label: `${model.provider} · ${model.name}` }))];
  if (selectedModel && !modelOptions.some((option) => option.value === modelValue)) {
    modelOptions.push({ value: modelValue, label: `${selectedModel.provider} · ${selectedModel.name}` });
  }
  const timeZones = AutomationTimeZones.some((zone) => zone.value === draft.timeZone)
    ? AutomationTimeZones : [...AutomationTimeZones, { value: draft.timeZone, label: draft.timeZone }];

  function Change(patch: Partial<AutomationDraft>) { setDraft((current) => ({ ...current, ...patch })); }
  function ChangeExecution(patch: Partial<CronTaskExecution>) {
    setDraft((current) => ({ ...current, execution: { ...current.execution, ...patch } }));
  }

  async function Submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setError('');
    try {
      const title = draft.title.trim();
      let message = draft.message.trim();
      if (!title) throw new Error('请输入任务名称。');
      if (!message) throw new Error('请输入任务指令。');
      if (preset === 'jobs') {
        if (!criteria.trim()) throw new Error('请填写岗位筛选条件。');
        message += `\n筛选条件：${criteria.trim()}`;
      }
      if (preset === 'interview') {
        const job = jobs.find((item) => item.id === jobId);
        const resume = resumes.find((item) => item.id === resumeId);
        if (!job || !resume) throw new Error('请选择目标岗位与使用的简历。');
        message += `\n目标岗位：${job.title} · ${job.company}（岗位 ID：${job.id}）\n使用简历：${resume.name}`;
      }
      if (message.length > 20_000) throw new Error('任务指令不能超过 20000 字符。');
      const schedule = BuildAutomationSchedule(draft, task);
      if (task) {
        const scheduleChanged = JSON.stringify(schedule) !== JSON.stringify(task.schedule);
        await onSave({ kind: 'update', revision: task.revision, input: { cronTaskId: task.id, title, message, execution: draft.execution, ...(scheduleChanged ? { schedule } : {}) } });
      } else {
        const scenarioId = preset ? (preset === 'interview' ? 'default' : 'application') : ScenarioOfMode(workspaceMode);
        await onSave({ kind: 'create', input: {
          task: { title, message, schedule, execution: draft.execution, scenarioId },
          ...(preset === 'interview' ? { resumeId } : {}),
        } });
      }
    } catch (failure) { setError(failure instanceof Error ? failure.message : '无法保存任务。'); }
  }

  return <Modal open title={task ? '编辑任务' : '新建任务'} variant="dialog" onClose={onClose} footer={<>
    <DialogButton disabled={busy} onClick={onClose}>取消</DialogButton>
    <DialogButton tone="accent" type="submit" form={formId} disabled={busy}>{busy ? '保存中…' : task ? '保存修改' : '创建任务'}</DialogButton>
  </>}>
    <form id={formId} className="automation-task-form" noValidate onSubmit={(event) => void Submit(event)}>
      <label className="automation-field">任务名称<input value={draft.title} maxLength={200} placeholder="给任务起个名字" required onChange={(event) => Change({ title: event.target.value })} /></label>
      {preset === 'jobs' && <label className="automation-field">岗位筛选条件<input value={criteria} maxLength={500} placeholder="例如：上海，产品经理，3 年以内" required onChange={(event) => setCriteria(event.target.value)} /></label>}
      {preset === 'interview' && <div className="automation-form-grid">
        <EditorField label="目标岗位"><Select searchable value={jobId} onChange={setJobId} ariaLabel="目标岗位" ariaRequired options={[{ value: '', label: '选择岗位' }, ...jobs.map((job) => ({ value: job.id, label: `${job.title} · ${job.company}` }))]} /></EditorField>
        <EditorField label="使用简历"><Select value={resumeId} onChange={setResumeId} ariaLabel="使用简历" ariaRequired options={[{ value: '', label: '选择简历' }, ...resumes.map((resume) => ({ value: resume.id, label: resume.name }))]} /></EditorField>
      </div>}
      <label className="automation-field">任务指令<textarea value={draft.message} maxLength={20_000} rows={3} required placeholder="告诉 Avery 要做什么，以及希望得到什么结果" onChange={(event) => Change({ message: event.target.value })} /></label>
      <div className="automation-form-grid is-schedule">
        <EditorField label="执行频率"><Select value={draft.frequency} ariaLabel="执行频率" options={Frequencies} onChange={(value) => Change({ frequency: value as AutomationDraft['frequency'] })} /></EditorField>
        <label className="automation-field">{draft.frequency === 'once' ? '执行日期' : '开始日期'}<input type="date" value={draft.date} required onChange={(event) => Change({ date: event.target.value })} /></label>
        <label className="automation-field">执行时间<input type="time" value={draft.time} required onChange={(event) => Change({ time: event.target.value })} /></label>
      </div>
      {draft.frequency === 'weekly' && <EditorField label="执行星期">
        <div className="automation-weekdays" role="group" aria-label="执行星期">
          {AutomationWeekdays.map(({ value, label }) => <button type="button" key={value} aria-label={`周${label}`} aria-pressed={draft.days.includes(value)} onClick={() => Change({ days: draft.days.includes(value) ? draft.days.filter((day) => day !== value) : [...draft.days, value] })}>{label}</button>)}
        </div>
      </EditorField>}
      <div className="automation-form-grid">
        <EditorField label="模型"><Select value={modelValue} onChange={(value) => ChangeExecution({ model: value === modelValue ? selectedModel : configuredModels.find((model) => ModelKey(model) === value) })} ariaLabel="模型" options={modelOptions} /></EditorField>
        <EditorField label="思考强度"><Select value={draft.execution.reasoningEffort ?? ''} onChange={(value) => ChangeExecution({ reasoningEffort: value ? value as ReasoningEffort : undefined })} ariaLabel="思考强度" options={Efforts} /></EditorField>
      </div>
      <EditorField label="结果会话"><Select value={draft.execution.resultMode} onChange={(value) => ChangeExecution({ resultMode: value === 'same' ? 'same' : 'new' })} ariaLabel="结果会话" options={ResultModes} /></EditorField>
      <button className="automation-more" type="button" aria-expanded={advanced} aria-controls={`${formId}-advanced`} onClick={() => setAdvanced((current) => !current)}>更多设置<Icon name="chevron-down" size={12} /></button>
      <div className="automation-advanced" id={`${formId}-advanced`} hidden={!advanced}>
        {draft.frequency !== 'once' && <div className="automation-form-grid">
          <label className="automation-field">{draft.frequency === 'daily' ? '间隔（天）' : '间隔（周）'}<input type="number" value={draft.interval} min={1} max={draft.frequency === 'daily' ? 365 : 52} onChange={(event) => Change({ interval: event.target.value })} /></label>
          <label className="automation-field">总执行次数<input type="number" value={draft.count} min={Math.max(1, task?.consumedOccurrences ?? 0)} max={3650} onChange={(event) => Change({ count: event.target.value })} /></label>
        </div>}
        <EditorField label="时区"><Select value={draft.timeZone} onChange={(value) => Change({ timeZone: value })} ariaLabel="时区" options={timeZones} /></EditorField>
      </div>
      {!task && <small className="automation-form-note">任务将在后台按计划自动执行。</small>}
      {error && <p className="automation-form-error" role="alert">{error}</p>}
    </form>
  </Modal>;
}
