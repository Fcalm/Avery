import { useUiStore } from '../../../app/UiStore';
import { Icon } from '../../../shared/components/Icon';
import { platformClient, Unwrap } from '../../../shared/platform/platformClient';

export function ResumeExportDirectoryButton() {
  const { ShowNotice } = useUiStore();

  async function OpenDirectory() {
    try {
      await Unwrap(platformClient.workspace.OpenResumeExportDirectory());
    } catch (error) {
      ShowNotice(error instanceof Error ? error.message : '无法打开简历导出文件夹。', 'error');
    }
  }

  return <button className="ghost-btn" type="button" aria-label="打开简历导出文件夹" title="打开简历导出文件夹" onClick={() => void OpenDirectory()}>
    <Icon name="folder-open" size={14} />
  </button>;
}
