import { type ChangeEvent, type TextareaHTMLAttributes, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ProfileSupplementSection } from '@avery/contracts';
import { useUiStore } from '../../../app/UiStore';
import { useProfiles, useSaveProfiles } from '../../../features/profile/api/profileQueries';
import { ProfileEntryView, GetProfileCopyText } from '../components/ProfileEntryView';
import { CompareProfileCategory, GetProfileSummary } from '../profileView';
import { CreateEntityId } from '../../workspace/api/workspaceData';
import { DialogButton, FormField, Modal, Select } from '../../../shared/components/UI';
import { Icon } from '../../../shared/components/Icon';
import { SearchInput } from '../../../shared/components/SearchInput';
import { FormatTime, ProfileCategoryLabel } from '../../../shared/utils/format';
import type { ProfileCategory, ProfileItem } from '../../../types/domain';
import {
  ChangeProfileDraftCategory,
  CreateProfileDraft,
  DatePlaceholder,
  GetProfileDraftErrors,
  GetProfileField,
  GetProfileFieldId,
  PrepareProfileEdit,
  ProfileTemplateForCategory,
  ProfileTemplateSections,
  UpdateProfileField,
  type ProfileEditMode,
} from '../profileDraft';

const Categories: ProfileCategory[] = ['application', 'education', 'work', 'job_intention', 'project', 'skill_certificate', 'other'];

/** 档案弹窗共用阅读与编辑状态，保存和删除仍使用原有资料写入流程。 */
type ProfileDialog = { mode: 'view'; item: ProfileItem } | { mode: 'edit'; item: ProfileItem | null };

/** 内容变化时按实际高度展开；CSS 限制最大高度后由输入框自身滚动。 */
function ResizeProfileTextarea(element: HTMLTextAreaElement) {
  const scrollTop = element.scrollTop;
  element.style.height = 'auto';
  const style = getComputedStyle(element);
  const borders = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
  element.style.height = `${element.scrollHeight + borders}px`;
  element.scrollTop = scrollTop;
}

function ProfileTextarea(props: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { if (ref.current) ResizeProfileTextarea(ref.current); }, [props.value]);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    let width = element.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const nextWidth = element.getBoundingClientRect().width;
      if (nextWidth === width) return;
      width = nextWidth;
      ResizeProfileTextarea(element);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return <textarea ref={ref} rows={3} {...props} />;
}

function ProfileTemplateForm({
  category,
  content,
  errors,
  onFieldChange,
}: {
  category: ProfileCategory;
  content: string;
  errors: Readonly<Record<string, string>>;
  onFieldChange: (sectionTitle: string, field: string, value: string) => void;
}) {
  const sections = [...ProfileTemplateSections[category], ...(content.includes(`[${ProfileSupplementSection.title}]`) ? [ProfileSupplementSection] : [])];
  return <section className="application-profile-form" aria-label={`${ProfileCategoryLabel[category]}字段`}>
    <p className="profile-template-tip"><i className="profile-field-required" aria-hidden="true">*</i> 为必填项。日期请使用 {DatePlaceholder} 格式。</p>
    {sections.map((section, sectionIndex) => <section className="application-profile-section" key={section.title} aria-labelledby={`profile-section-${sectionIndex}`}>
      <h3 id={`profile-section-${sectionIndex}`}>{section.title}</h3>
      <div className="application-profile-fields">
        {section.fields.map((field, fieldIndex) => {
          const fieldId = GetProfileFieldId(category, sectionIndex, fieldIndex);
          const fieldValue = GetProfileField(content, section.title, field.label);
          const options = field.options ? Array.from(new Set([...field.options, ...(fieldValue ? [fieldValue] : [])])) : undefined;
          const error = errors[fieldId];
          const common = {
            id: fieldId,
            name: fieldId,
            'data-profile-field': field.label,
            placeholder: field.date ? DatePlaceholder : '请输入',
            value: fieldValue,
            'aria-required': Boolean(field.required),
            'aria-invalid': Boolean(error),
            'aria-describedby': error ? `${fieldId}-error` : undefined,
            onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => onFieldChange(section.title, field.label, event.target.value),
          };
          return <label className={`application-profile-field ${field.multiline ? 'is-multiline' : ''}`} htmlFor={fieldId} key={fieldId}>
            <span>{field.required && <i className="profile-field-required" aria-hidden="true">*</i>}{field.label}：</span>
            {/* 下拉选项统一走共享 Select 的自定义浮层，避免原生 select 的系统菜单破坏视觉一致性。 */}
            {options ? <Select id={fieldId} value={fieldValue} ariaLabel={field.label} ariaRequired={Boolean(field.required)} ariaInvalid={Boolean(error)} ariaDescribedBy={error ? `${fieldId}-error` : undefined} options={[{ value: '', label: '请选择' }, ...options.map((option) => ({ value: option, label: option }))]} onChange={(value) => onFieldChange(section.title, field.label, value)} /> : field.multiline ? <ProfileTextarea {...common} /> : <input {...common} />}
            {error && <small className="profile-field-error" id={`${fieldId}-error`}>{error}</small>}
          </label>;
        })}
      </div>
    </section>)}
  </section>;
}

function FormatDay(value?: number): string {
  return typeof value === 'number' ? new Date(value).toLocaleDateString('zh-CN') : '未更新';
}

function ProfilesPage() {
  const { ShowNotice, setProfileConflict } = useUiStore();
  const profiles = useProfiles();
  const saveProfiles = useSaveProfiles({ onConflict: () => setProfileConflict(true), onFailure: () => ShowNotice('档案保存失败，请稍后重试。', "error") });
  const [dialog, SetDialog] = useState<ProfileDialog | null>(null);
  const [draft, SetDraft] = useState<Partial<ProfileItem>>({ category: 'project', title: '', content: '' });
  const [editMode, SetEditMode] = useState<ProfileEditMode>('fields');
  const [deleteTarget, SetDeleteTarget] = useState<ProfileItem | null>(null);
  const [validationAttempt, SetValidationAttempt] = useState(0);
  const dialogRef = useRef<HTMLElement>(null);
  const editingItem = dialog?.mode === 'edit' ? dialog.item : null;
  const originalDraft = useMemo(() => editingItem ? PrepareProfileEdit(editingItem).draft : undefined, [editingItem]);
  const fieldErrors = useMemo(() => GetProfileDraftErrors(draft, originalDraft, editMode), [draft, originalDraft, editMode]);
  const [keyword, SetKeyword] = useState('');
  const [categories, SetCategories] = useState<ProfileCategory[]>([]);
  const [draftCategories, SetDraftCategories] = useState<ProfileCategory[]>([]);
  const [filterOpen, SetFilterOpen] = useState(false);
  const filtersRef = useRef<HTMLDivElement>(null);
  const filterPanelRef = useRef<HTMLDivElement>(null);
  const filterButtonRef = useRef<HTMLButtonElement>(null);
  const filterPanelId = useId();

  // 每次无效保存都重新提示；编辑字段只更新红框，不反复晃动或抢走焦点。
  useEffect(() => {
    if (!validationAttempt) return;
    const controls = Array.from(dialogRef.current?.querySelectorAll<HTMLElement>('[aria-invalid="true"]') ?? []);
    controls[0]?.scrollIntoView({ block: 'nearest' });
    controls[0]?.focus({ preventScroll: true });
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const animations = controls.map((control) => control.animate(
      [{ transform: 'translateX(0)' }, { transform: 'translateX(-4px)' }, { transform: 'translateX(4px)' }, { transform: 'translateX(-3px)' }, { transform: 'translateX(3px)' }, { transform: 'translateX(0)' }],
      { duration: 320, easing: 'ease-in-out' },
    ));
    return () => animations.forEach((animation) => animation.cancel());
  }, [validationAttempt]);

  const visibleProfiles = useMemo(() => {
    const words = keyword.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return profiles.filter((item) => {
      const text = `${item.title} ${item.content} ${ProfileCategoryLabel[item.category]}`.toLocaleLowerCase();
      return (!categories.length || categories.includes(item.category)) && words.every((word) => text.includes(word));
    }).sort((left, right) => CompareProfileCategory(left.category, right.category) || left.title.localeCompare(right.title, 'zh-Hans-CN'));
  }, [profiles, keyword, categories]);

  useEffect(() => {
    if (!filterOpen) return;
    const CloseOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !filtersRef.current?.contains(event.target) && !filterPanelRef.current?.contains(event.target)) SetFilterOpen(false);
    };
    document.addEventListener('pointerdown', CloseOutside);
    return () => document.removeEventListener('pointerdown', CloseOutside);
  }, [filterOpen]);

  function CloseFilters() { SetFilterOpen(false); filterButtonRef.current?.focus({ preventScroll: true }); }
  function ToggleFilters() {
    if (filterOpen) { CloseFilters(); return; }
    SetDraftCategories([...categories]); SetFilterOpen(true);
  }
  function ClearSearchAndFilters() { SetKeyword(''); SetCategories([]); SetDraftCategories([]); SetFilterOpen(false); }

  function OpenNew() {
    SetFilterOpen(false);
    SetValidationAttempt(0);
    SetEditMode('fields');
    SetDraft(CreateProfileDraft('project'));
    SetDialog({ mode: 'edit', item: null });
  }
  function OpenDetail(item: ProfileItem) { SetFilterOpen(false); SetDialog({ mode: 'view', item }); }
  function StartEditing() {
    if (dialog?.mode !== 'view') return;
    SetValidationAttempt(0);
    const prepared = PrepareProfileEdit(dialog.item);
    SetDraft(prepared.draft);
    SetEditMode(prepared.mode);
    SetDialog({ mode: 'edit', item: dialog.item });
  }
  function SaveProfile() {
    if (saveProfiles.isPending) return;
    const errors = Object.values(fieldErrors);
    if (errors.length) {
      SetValidationAttempt((current) => current + 1);
      ShowNotice(errors[0], 'error');
      return;
    }
    if (!draft.title?.trim() || !draft.content?.trim() || !draft.category) return;
    const title = draft.title; const content = draft.content; const profileCategory = draft.category;
    const next = editingItem ? profiles.map((item) => (item.id === editingItem.id ? { ...editingItem, ...draft, updatedAt: Date.now() } : item)) : [{ id: CreateEntityId('profile'), category: profileCategory, title, content, updatedAt: Date.now() }, ...profiles];
    // 只有磁盘写入成功才关闭；错误与冲突由 mutation 处理，草稿保留供继续编辑。
    saveProfiles.mutate({ items: next }, { onSuccess: () => {
      SetDialog((current) => current === dialog ? null : current);
      ShowNotice(editingItem ? '资料已保存' : '已新增资料', "success");
    } });
  }
  async function ConfirmDeleteProfile() {
    if (!deleteTarget || saveProfiles.isPending) return;
    const next = profiles.filter((item) => item.id !== deleteTarget.id);
    try {
      await saveProfiles.mutateAsync({ items: next });
      SetDeleteTarget(null); SetDialog(null); ShowNotice('资料已删除', 'success');
    } catch { /* mutation 已提示失败或冲突，保留确认窗口。 */ }
  }
  function CopyEntry() {
    if (dialog?.mode !== 'view') return;
    // 剪贴板可能被系统策略拒绝；复制失败不打断阅读，只跳过确认提示。
    void navigator.clipboard?.writeText(GetProfileCopyText(dialog.item)).then(() => ShowNotice(`已复制「${dialog.item.title}」的内容`, "success")).catch(() => undefined);
  }

  const detailTitle = dialog
    ? dialog.mode === 'view'
      ? dialog.item.title
      : draft.title?.trim() || (dialog.item ? dialog.item.title : '新建条目')
    : '';
  return <div className="profile-view catalog-page">
    <header className="view-h">
      <h1>档案</h1>
      <div className="vh-act"><button className="btn-accent" type="button" onClick={OpenNew}><Icon name="plus" size={17} />添加条目</button></div>
    </header>
    <section className="catalog-card profile-list" aria-label="档案列表" onKeyDown={(event) => { if (event.key === 'Escape' && filterOpen) { event.preventDefault(); event.stopPropagation(); CloseFilters(); } }}>
      <header className="job-list-head"><h2>档案库</h2><span className="workspace-panel-count">{profiles.length} 条</span></header>
      <div className="job-filters" ref={filtersRef}>
        <div className="job-filter-toolbar">
          <div className="job-keyword"><SearchInput leadingIconSize={17} value={keyword} maxLength={500} placeholder="搜索档案名称或内容" aria-label="搜索档案" onValueChange={SetKeyword} /></div>
          <button ref={filterButtonRef} className="icon-btn job-toolbar-button profile-filter-button" type="button" title="筛选档案" aria-label={categories.length ? `筛选档案，已选择 ${categories.length} 个分类` : '筛选档案'} aria-expanded={filterOpen} aria-controls={filterPanelId} onClick={ToggleFilters}>
            <Icon name="sliders" size={19} />{categories.length > 0 && <span className="job-filter-count" aria-hidden="true">{categories.length}</span>}
          </button>
        </div>
      </div>
      <div className="job-results profile-results">
        {filterOpen && <div className="job-filter-panel profile-filter-panel" ref={filterPanelRef} id={filterPanelId} role="region" aria-label="档案分类筛选">
          <div className="job-filter-panel-head"><span>筛选条件</span><button type="button" className="job-filter-reset" disabled={!draftCategories.length} onClick={() => SetDraftCategories([])}>清空筛选</button></div>
          <div className="job-filter-groups"><fieldset className="profile-filter-checklist">
            <legend>分类（可多选）</legend>
            {Categories.map((category) => <label className="profile-filter-choice" key={category}>
              <input type="checkbox" checked={draftCategories.includes(category)} onChange={(event) => { const checked = event.currentTarget.checked; SetDraftCategories((current) => checked ? [...current.filter((value) => value !== category), category] : current.filter((value) => value !== category)); }} />
              <span className="profile-filter-box" aria-hidden="true"><Icon name="check" size={14} /></span>
              <span>{ProfileCategoryLabel[category]}</span>
            </label>)}
          </fieldset></div>
          <div className="job-filter-panel-foot"><button type="button" className="ghost-btn" onClick={CloseFilters}>取消</button><button type="button" className="btn-accent" onClick={() => { SetCategories([...draftCategories]); CloseFilters(); }}>确认筛选</button></div>
        </div>}
        <div className="catalog-rows">
          {visibleProfiles.map((item) => <button className="catalog-item vrow profile-list-row" type="button" key={item.id} onClick={() => OpenDetail(item)}>
            <span className="vrow-main"><span className="vrow-t">{item.title}</span><span className="vrow-d">{GetProfileSummary(item.content)}</span></span>
            <span className="profile-category-cell">{ProfileCategoryLabel[item.category]}</span>
            <span className="catalog-date">{FormatDay(item.updatedAt)}</span>
            <Icon name="chevron-right" className="vrow-go" size={13} />
          </button>)}
        {!visibleProfiles.length && <div className="catalog-empty">
          <span className="catalog-empty-icon"><Icon name="profiles" size={24} /></span>
          <p>{profiles.length ? '没有匹配的档案' : '还没有档案条目'}</p>
          {profiles.length > 0 && <button className="ghost-btn" type="button" onClick={ClearSearchAndFilters}>清空搜索与筛选</button>}
        </div>}
        </div>
      </div>
      {profiles.length > 0 && <footer className="catalog-card-footer">显示 {visibleProfiles.length} 条，共 {profiles.length} 条资料</footer>}
    </section>

    {dialog && <Modal open variant="dialog" className="details-dialog profile-details-dialog" dialogRef={dialogRef} closeDisabled={saveProfiles.isPending}
      title={dialog.mode === 'view' ? '档案详情' : editingItem ? '编辑档案' : '新增档案'} onClose={() => SetDialog(null)}
      footer={dialog.mode === 'view' ? <>
        <DialogButton className="detail-close" onClick={() => SetDialog(null)}>关闭详情</DialogButton>
        <DialogButton onClick={CopyEntry}><Icon name="copy" size={14} />复制内容</DialogButton>
        <DialogButton tone="accent" onClick={StartEditing}><Icon name="pencil-simple" size={14} />编辑档案</DialogButton>
      </> : <>
        {editingItem && <DialogButton className="is-danger detail-delete" disabled={saveProfiles.isPending} onClick={() => SetDeleteTarget(editingItem)}><Icon name="delete" size={14} />删除</DialogButton>}
        <DialogButton disabled={saveProfiles.isPending} onClick={() => SetDialog(null)}>取消</DialogButton>
        <DialogButton tone="accent" disabled={saveProfiles.isPending} onClick={SaveProfile}><Icon name="check-circle" size={14} />{saveProfiles.isPending ? '保存中…' : '保存资料'}</DialogButton>
      </>}>
          {dialog.mode === 'view' ? <>
            <section className="profile-detail-summary">
              <span className="profile-detail-category"><Icon name="profiles" size={15} />{ProfileCategoryLabel[dialog.item.category]}</span>
              <h2>{detailTitle}</h2>
              <p><Icon name="clock" size={14} />更新于 {FormatTime(dialog.item.updatedAt) || '未知时间'}</p>
            </section>
            <div className="profile-detail-content"><ProfileEntryView item={dialog.item} /></div>
          </> : <div className="drawer-form detail-form" inert={saveProfiles.isPending}>
            <div className="profile-draft-basics">
              <FormField label={<><i className="profile-field-required" aria-hidden="true">*</i>分类</>}><Select value={draft.category ?? 'project'} ariaLabel="资料分类" ariaRequired onChange={(value) => {
                const nextCategory = value as ProfileCategory;
                SetValidationAttempt(0);
                const changed = ChangeProfileDraftCategory(draft, nextCategory);
                const prepared = PrepareProfileEdit({ ...changed, category: nextCategory, content: changed.content ?? '' });
                SetDraft(prepared.draft);
                SetEditMode(prepared.mode);
              }} options={Categories.map((item) => ({ value: item, label: ProfileCategoryLabel[item] }))} /></FormField>
              <FormField label={<><i className="profile-field-required" aria-hidden="true">*</i>标题</>}><input id="profile-title" aria-required="true" aria-invalid={Boolean(validationAttempt && fieldErrors['profile-title'])} aria-describedby={validationAttempt && fieldErrors['profile-title'] ? 'profile-title-error' : undefined} value={draft.title ?? ''} onChange={(event) => SetDraft({ ...draft, title: event.target.value })} />{Boolean(validationAttempt && fieldErrors['profile-title']) && <small className="profile-field-error" id="profile-title-error">{fieldErrors['profile-title']}</small>}</FormField>
            </div>
            {editMode === 'text' ? <FormField label="档案内容">
              <ProfileTextarea id="profile-content" value={draft.content ?? ''}
                aria-invalid={Boolean(validationAttempt && fieldErrors['profile-content'])}
                aria-describedby={validationAttempt && fieldErrors['profile-content'] ? 'profile-content-error' : undefined}
                onChange={(event) => SetDraft((current) => ({ ...current, content: event.target.value }))} />
              {Boolean(validationAttempt && fieldErrors['profile-content']) && <small className="profile-field-error" id="profile-content-error">{fieldErrors['profile-content']}</small>}
            </FormField> : draft.category && <ProfileTemplateForm key={draft.category}
              category={draft.category} content={draft.content ?? ProfileTemplateForCategory(draft.category)}
              errors={validationAttempt ? fieldErrors : {}}
              onFieldChange={(sectionTitle, field, value) => SetDraft((current) => ({
                ...current, content: UpdateProfileField(current.content ?? ProfileTemplateForCategory(draft.category!), sectionTitle, field, value),
              }))} />}
          </div>}
    </Modal>}
    <Modal
      open={Boolean(deleteTarget)}
      title="删除这条资料？"
      onClose={() => { if (!saveProfiles.isPending) SetDeleteTarget(null); }}
      footer={<>
        <DialogButton disabled={saveProfiles.isPending} onClick={() => SetDeleteTarget(null)}>取消</DialogButton>
        <DialogButton disabled={saveProfiles.isPending} tone="danger" onClick={() => void ConfirmDeleteProfile()}>{saveProfiles.isPending ? '删除中…' : '确认删除'}</DialogButton>
      </>}
    >
      该操作不可撤销。
    </Modal>
  </div>;
}

export { ProfilesPage };
