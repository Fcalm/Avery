import { useEffect, useMemo, useRef, useState } from 'react';
import { type ResumeRevisionDocumentDto } from '@avery/contracts';
import { useUiStore } from '../../../app/UiStore';
import { useDeleteResume, useResumes, useRestoreResumeRevision, useUpsertResume, LoadResumeRevisions, LoadResumeRevision, ExportResumeFile } from '../../../features/resume/api/resumeQueries';
import { AcquireResumeEditLock, ReleaseResumeEditLock } from '../../assistant/api/agentQueries';
import { DialogButton, Modal, Select } from '../../../shared/components/UI';
import { Icon } from '../../../shared/components/Icon';
import { FormatDateTime } from '../../../shared/utils/format';
import type { Resume } from '../../../types/domain';
import { ResumeEditor } from '../components/ResumeEditor';
import { ResumeExportDirectoryButton } from '../components/ResumeExportDirectoryButton';
import { ResumePdfPreview } from '../components/ResumePdfPreview';
import { ApplyResumeDraft, useResumeDraft } from '../resumeDraft';

interface ResumeRevisionRow {
  id: string;
  revision: number;
  source: string;
  createdAt: number;
  isCurrent: boolean;
}

/** 列表条目展示完整目标岗位，窄栏中截断时仍可通过悬停读取。 */
function ResumeTargetText(resume: Resume): string {
  return resume.targetRoles.length ? `针对 ${resume.targetRoles.join('、')} 定制` : '通用版本，没有指定职位';
}

function ResumesPage({ onGoAssistant }: { onGoAssistant: () => void }) {
  const { ShowNotice, setActiveConversationId, setAssistantView, currentResumeId, setCurrentResumeId, setComposerSeed } = useUiStore();
  const resumes = useResumes();
  const restoreResumeRevision = useRestoreResumeRevision({ onConflict: () => ShowNotice('简历已被其他操作修改，已刷新为最新版本', "error"), onFailure: () => ShowNotice('还原简历版本失败，请稍后重试。', "error") });
  const deleteResume = useDeleteResume({ onFailure: () => ShowNotice('简历删除失败，请稍后重试。', "error") });
  const upsertResume = useUpsertResume({ onConflict: () => ShowNotice('简历已在其他窗口被修改，已刷新为最新版本', "error"), onFailure: () => ShowNotice('简历保存失败，请稍后重试。', "error") });
  const [selectedResume, SetSelectedResume] = useState<Resume | null>(null);
  const [revisions, SetRevisions] = useState<ResumeRevisionRow[]>([]);
  const [viewingRevision, SetViewingRevision] = useState<ResumeRevisionDocumentDto | null>(null);
  const [restoreTarget, SetRestoreTarget] = useState<ResumeRevisionRow | null>(null);
  const [deleteTarget, SetDeleteTarget] = useState<Resume | null>(null);
  const [editing, SetEditing] = useState(false);
  const editor = useResumeDraft();
  const [creating, SetCreating] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const selectedIdRef = useRef<string | null>(null);
  const revisionRequestRef = useRef(0);
  const previewRequestRef = useRef(0);
  const [acquiringLock, SetAcquiringLock] = useState(false);
  // 用户编辑锁：记录持有锁的简历，保存/取消/卸载时释放（与侧边栏 editLockRef 是同一把后端锁）。
  const editLockRef = useRef<string | null>(null);

  // 编辑期间保留列表选择，Escape 只取消当前草稿，不清空右侧预览。
  useEffect(() => {
    if (!editing) return undefined;
    const CloseOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || upsertResume.isPending || event.defaultPrevented || event.target instanceof Element && event.target.closest('[role="dialog"],[role="listbox"],[aria-expanded="true"]')) return;
      event.preventDefault();
      CancelEdit();
    };
    document.addEventListener('keydown', CloseOnEscape);
    return () => document.removeEventListener('keydown', CloseOnEscape);
  }, [editing, creating, upsertResume.isPending]);

  // 卸载兜底释放编辑锁：离开页面时不把用户锁留在后端。
  useEffect(() => () => {
    selectedIdRef.current = null;
    revisionRequestRef.current += 1;
    previewRequestRef.current += 1;
    if (editLockRef.current) void ReleaseResumeEditLock(editLockRef.current);
  }, []);

  // 原型简历视图：最近修改的版本排最前（v8 → v6）。
  const sortedResumes = useMemo(() => [...resumes].sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0)), [resumes]);
  const selectionLocked = editing || acquiringLock || deleteResume.isPending || restoreResumeRevision.isPending;

  // 首次进入优先预览当前简历；删除或外部更新后沿用仍有效的选择，编辑中不覆盖草稿。
  useEffect(() => {
    if (selectionLocked || creating) return;
    const fresh = sortedResumes.find((item) => item.id === selectedResume?.id);
    if (fresh) {
      selectedIdRef.current = fresh.id;
      if (fresh !== selectedResume) SetSelectedResume(fresh);
      return;
    }
    const fallback = sortedResumes.find((item) => item.id === currentResumeId) ?? sortedResumes[0] ?? null;
    if (fallback || selectedResume) SelectResume(fallback);
  }, [sortedResumes, selectedResume, currentResumeId, selectionLocked, creating]);

  useEffect(() => {
    if (selectedResume && !creating) void RefreshRevisions(selectedResume.id);
  }, [selectedResume?.id, selectedResume?.revision, creating]);

  /** 「让Avery保存简历」：切到新建会话草稿态并预填输入框；首次发送时才由助手页创建实际会话，与侧栏「新建对话」一致。 */
  function SaveViaAvery() {
    setComposerSeed('帮我把这份简历保存到简历库');
    setActiveConversationId(null);
    setAssistantView('chat');
    onGoAssistant();
  }
  function SelectResume(resume: Resume | null) {
    if (resume && selectedIdRef.current === resume.id) return;
    selectedIdRef.current = resume?.id ?? null;
    revisionRequestRef.current += 1;
    previewRequestRef.current += 1;
    SetCreating(false);
    SetSelectedResume(resume); SetViewingRevision(null); SetRevisions([]);
    SetRestoreTarget(null); SetDeleteTarget(null);
  }
  function ClearSelection() { SelectResume(null); }
  function CreateResume() {
    if (selectionLocked) return;
    const draft: Resume = { id: crypto.randomUUID(), name: '未命名简历', targetRoles: [], summary: '', content: '' };
    SelectResume(draft);
    SetCreating(true); editor.Begin(draft); SetEditing(true);
  }
  async function RefreshRevisions(resumeId: string) {
    const request = ++revisionRequestRef.current;
    try {
      const rows = await LoadResumeRevisions(resumeId);
      if (request === revisionRequestRef.current && selectedIdRef.current === resumeId) SetRevisions(rows as ResumeRevisionRow[]);
    } catch {
      if (request === revisionRequestRef.current && selectedIdRef.current === resumeId) SetRevisions([]);
    }
  }
  async function PreviewRevision(revision: ResumeRevisionRow) {
    if (!selectedResume) return;
    const resumeId = selectedResume.id;
    const request = ++previewRequestRef.current;
    try {
      const document = await LoadResumeRevision(resumeId, revision.id);
      if (request !== previewRequestRef.current || selectedIdRef.current !== resumeId) return;
      SetViewingRevision(document);
      bodyRef.current?.scrollTo({ top: 0 });
    } catch (error) { if (request === previewRequestRef.current && selectedIdRef.current === resumeId) ShowNotice(error instanceof Error ? error.message : '读取历史版本失败', "error"); }
  }
  function ReturnToCurrent() { previewRequestRef.current += 1; SetViewingRevision(null); bodyRef.current?.scrollTo({ top: 0 }); }
  async function ConfirmRestoreRevision() {
    if (!selectedResume || !restoreTarget || restoreResumeRevision.isPending || acquiringLock) return;
    const resume = selectedResume;
    const target = restoreTarget;
    SetAcquiringLock(true);
    // 还原会覆盖当前正文，先取得编辑锁避免与 Avery 的进行中编辑互相踩踏。
    let acquired = false;
    try {
      const lock = await AcquireResumeEditLock(resume.id);
      if (!lock.acquired) { ShowNotice(lock.reason ?? '简历正被占用，暂时无法还原', "info"); return; }
      acquired = true;
      if (selectedIdRef.current !== resume.id) return;
      const result = await restoreResumeRevision.mutateAsync({ resumeId: resume.id, revisionId: target.id, expectedRevision: resume.revision });
      if (selectedIdRef.current !== resume.id) return;
      previewRequestRef.current += 1;
      SetSelectedResume(result.resume); SetViewingRevision(null); SetRestoreTarget(null);
      await RefreshRevisions(result.id);
      ShowNotice(`已从 v${result.restoredFromRevision} 创建当前 v${result.revision}`, "success");
    } catch (error) {
      if (!acquired) ShowNotice(error instanceof Error ? error.message : '暂时无法还原简历', 'error');
    } finally {
      try {
        if (acquired) await ReleaseResumeEditLock(resume.id);
      } catch (error) { ShowNotice(error instanceof Error ? error.message : '释放简历编辑锁失败', 'error'); }
      finally { SetAcquiringLock(false); }
    }
  }
  /** 进入编辑前取得后端互斥锁：Avery 占用时拒绝进入；只允许编辑当前版本，历史快照入口已禁用。 */
  async function StartEdit() {
    if (!selectedResume || viewingRevision || acquiringLock) return;
    const resume = selectedResume;
    SetAcquiringLock(true);
    try {
      const lock = await AcquireResumeEditLock(resume.id);
      if (!lock.acquired) { ShowNotice(lock.reason ?? '简历正被占用，暂时无法编辑', "info"); return; }
      if (selectedIdRef.current !== resume.id) { await ReleaseResumeEditLock(resume.id); return; }
      previewRequestRef.current += 1;
      editLockRef.current = resume.id;
      editor.Begin(resume);
      SetEditing(true);
    } catch (error) { ShowNotice(error instanceof Error ? error.message : '暂时无法编辑简历', 'error'); }
    finally { SetAcquiringLock(false); }
  }
  async function SaveEdit() {
    if (!selectedResume || upsertResume.isPending || !editor.Validate()) return;
    try {
      const next = ApplyResumeDraft(editor.baseResume ?? selectedResume, editor.draft);
      const result = await upsertResume.mutateAsync({ resume: next, expectedRevision: editor.baseResume?.revision });
      // 保存成功才释放锁并退出编辑态；失败时保留编辑态与锁供重试（提示由 mutation 统一给出）。
      if (editLockRef.current) { void ReleaseResumeEditLock(editLockRef.current); editLockRef.current = null; }
      SetEditing(false); SetCreating(false);
      SetSelectedResume({ ...next, revision: result.revision });
      void RefreshRevisions(selectedResume.id);
      ShowNotice('简历已保存', "success");
    } catch { /* 冲突与普通失败已由 mutation 统一提示 */ }
  }
  /** 取消编辑恢复最后一次已保存内容，并立即释放锁供 Avery 继续更新（与侧边栏一致）。 */
  function CancelEdit() {
    if (upsertResume.isPending) return;
    SetEditing(false);
    if (creating) ClearSelection();
    if (editLockRef.current) { void ReleaseResumeEditLock(editLockRef.current); editLockRef.current = null; }
    ShowNotice('已取消编辑，未保存修改已放弃', "info");
  }
  async function ConfirmDeleteResume() {
    if (!deleteTarget || deleteResume.isPending) return;
    try {
      await deleteResume.mutateAsync({ id: deleteTarget.id });
      // 后端确认删除后才清空当前指针，失败时继续保留原有简历及选择。
      if (currentResumeId === deleteTarget.id) setCurrentResumeId(null);
      ClearSelection(); ShowNotice('简历已删除', 'success');
    } catch { /* mutation 已提示删除失败，保留确认窗口。 */ }
  }
  function SetCurrentResume(resume: Resume) {
    setCurrentResumeId(resume.id);
    ShowNotice('已设为当前版本', "success");
  }
  async function DownloadPdf() {
    if (!selectedResume) return;
    try {
      const result = await ExportResumeFile(viewingRevision?.document ?? selectedResume, 'pdf');
      ShowNotice(`已导出 ${result.fileName} 到工作空间 exports 文件夹`, "success");
    } catch (error) { ShowNotice(error instanceof Error ? error.message : '简历导出失败', "error"); }
  }

  return <div className="resumes-view catalog-page">
    <header className="view-h">
      <h1>简历</h1>
      <div className="vh-act"><button className="ghost-btn" type="button" disabled={selectionLocked} onClick={SaveViaAvery}><Icon name="assistant" size={17} />让 Avery 保存简历</button><button className="btn-accent" type="button" disabled={selectionLocked} onClick={CreateResume}><Icon name="plus" size={17} />新建简历</button></div>
    </header>
    <div className="resume-workspace">
    <section className="catalog-card resume-list-panel" aria-labelledby="resume-list-title">
      <header className="workspace-panel-head"><h2 id="resume-list-title">简历库</h2><span className="workspace-panel-count">{sortedResumes.length} 份</span></header>
      <div className="catalog-rows resume-list-rows">
        {sortedResumes.map((resume) => {
          const isCurrent = resume.id === currentResumeId;
          const edited = FormatDateTime(resume.updatedAt).slice(0, 10);
          return <button className={`resume-list-item${selectedResume?.id === resume.id ? ' is-selected' : ''}`} type="button" key={resume.id} aria-pressed={selectedResume?.id === resume.id} aria-controls="resume-preview-panel" disabled={selectionLocked} title={ResumeTargetText(resume)} onClick={() => SelectResume(resume)}>
            <span className="resume-list-name">
              <span>{resume.name}</span>
              {isCurrent && <span className="tag accent">当前</span>}
            </span>
            <span className="resume-list-meta">
              <span className="resume-list-target">{resume.targetRoles.join('、') || '通用简历'}</span>
              <time className="catalog-date" dateTime={edited || undefined}>{edited || '未更新'}</time>
            </span>
          </button>;
        })}
        {!sortedResumes.length && <div className="catalog-empty">
          <span className="catalog-empty-icon"><Icon name="resumes" size={24} /></span>
          <p>还没有简历</p>
        </div>}
      </div>
    </section>
    <section className={`resume-preview-panel${editing ? ' is-editing' : ''}`} id="resume-preview-panel" aria-labelledby="resume-preview-title">
      <header className="resume-preview-head"><h2 id="resume-preview-title">{editing ? creating ? '新建简历' : '编辑简历' : '简历预览'}</h2>{viewingRevision && <span className="workspace-panel-count">历史版本 v{viewingRevision.revision}</span>}</header>
      {selectedResume ? <>
        <div className={`resume-preview-body${!editing ? ' is-resume-preview' : ''}`} ref={bodyRef}>
          {editing ? <ResumeEditor value={editor.draft} onChange={editor.Change} validationAttempt={editor.validationAttempt} disabled={upsertResume.isPending} />
            : <ResumePdfPreview key={`${selectedResume.id}:${viewingRevision?.id ?? 'current'}`} resume={viewingRevision?.document ?? selectedResume} fill />}
        </div>
        <footer className="resume-preview-foot resume-preview-actions">
          {editing ? <>
            <button className="ghost-btn" type="button" aria-label="取消编辑" title="取消编辑" disabled={upsertResume.isPending} onClick={CancelEdit}><Icon name="close" size={14} /></button>
            <button className="ghost-btn" type="button" aria-label="撤销修改" title="撤销修改" disabled={!editor.canUndo || upsertResume.isPending} onClick={editor.Undo}><Icon name="arrow-counter-clockwise" size={14} /></button>
            <button className="btn-accent" type="button" aria-label={upsertResume.isPending ? '保存中…' : '保存简历'} title={upsertResume.isPending ? '保存中…' : '保存简历'} aria-busy={upsertResume.isPending} disabled={upsertResume.isPending} onClick={() => void SaveEdit()}><Icon name="floppy-disk" size={14} /></button>
          </> : <>
            <button className="ghost-btn is-danger" type="button" aria-label="删除简历" title="删除简历" disabled={selectionLocked} onClick={() => SetDeleteTarget(selectedResume)}><Icon name="delete" size={14} /></button>
            <button className="ghost-btn" type="button" aria-label="编辑简历" disabled={Boolean(viewingRevision) || selectionLocked} title={viewingRevision ? '历史版本只读' : '编辑简历'} onClick={() => void StartEdit()}>
              <Icon name="pencil-simple" size={14} />
            </button>
            <button className="ghost-btn" type="button" aria-label="下载 PDF" title="下载 PDF" onClick={() => void DownloadPdf()}><Icon name="download-simple" size={14} /></button>
            <ResumeExportDirectoryButton />
            <button className="btn-accent resume-set-current" type="button" aria-label={selectedResume.id === currentResumeId ? '已是当前简历' : '设为当前简历'} title={selectedResume.id === currentResumeId ? '已是当前简历' : '设为当前简历'} disabled={selectedResume.id === currentResumeId || selectionLocked} onClick={() => SetCurrentResume(selectedResume)}>
              <Icon name="check-circle" size={14} />
            </button>
          </>}
          {viewingRevision && <button className="ghost-btn" type="button" aria-label={`还原 v${viewingRevision.revision}`} title={`还原 v${viewingRevision.revision}`} disabled={selectionLocked} onClick={() => SetRestoreTarget(revisions.find((revision) => revision.id === viewingRevision.id) ?? null)}><Icon name="recovery" size={14} /></button>}
          <Select className="resume-version-select" ariaLabel="选择简历版本" disabled={selectionLocked} dropUp value={viewingRevision?.id ?? 'current'} options={[
            { value: 'current', label: `v${selectedResume.revision ?? revisions.find((revision) => revision.isCurrent)?.revision ?? 1}` },
            ...revisions.filter((revision) => !revision.isCurrent).map((revision) => ({ value: revision.id, label: `v${revision.revision}` })),
          ]} onChange={(id) => {
            if (id === 'current') { ReturnToCurrent(); return; }
            const revision = revisions.find((item) => item.id === id);
            if (revision) void PreviewRevision(revision);
          }} />
        </footer>
      </> : <div className="resume-preview-empty"><Icon name="resumes" size={36} /><p>还没有可预览的简历</p><button className="ghost-btn" type="button" onClick={CreateResume}><Icon name="plus" size={16} />新建简历</button></div>}
    </section>
    </div>
    <Modal
      open={Boolean(deleteTarget)}
      title="删除这份简历？"
      onClose={() => { if (!deleteResume.isPending) SetDeleteTarget(null); }}
      footer={<>
        <DialogButton disabled={deleteResume.isPending} onClick={() => SetDeleteTarget(null)}>取消</DialogButton>
        <DialogButton disabled={deleteResume.isPending} tone="danger" onClick={() => void ConfirmDeleteResume()}>{deleteResume.isPending ? '删除中…' : '确认删除'}</DialogButton>
      </>}
    >
      删除后这份简历及其全部历史版本将从数据库中移除，无法恢复。
    </Modal>
    <Modal
      open={Boolean(restoreTarget)}
      title="还原历史版本？"
      onClose={() => { if (!restoreResumeRevision.isPending && !acquiringLock) SetRestoreTarget(null); }}
      footer={<>
        <DialogButton disabled={restoreResumeRevision.isPending || acquiringLock} onClick={() => SetRestoreTarget(null)}>取消</DialogButton>
        <DialogButton disabled={restoreResumeRevision.isPending || acquiringLock} tone="accent" onClick={() => void ConfirmRestoreRevision()}>{restoreResumeRevision.isPending || acquiringLock ? '还原中…' : '确认还原'}</DialogButton>
      </>}
    >
      将从 v{restoreTarget?.revision} 创建新的当前版本；不会降低版本号。
    </Modal>
  </div>;
}

export { ResumesPage };
