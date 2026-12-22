import type { BrowserAutomationPort } from '@avery/agent-sdk';

export type BrowserTaskCleanupOutcome = {
  status: 'confirmed' | 'status_unknown' | 'failed';
  browserTaskId: string | null;
  code?: string;
  message?: string;
  closedTabs: number;
  /** 页面保留且任务权限已收回时记录；不等于仍可由原任务继续操作。 */
  retainedTabs?: number;
  /** null means the extension could not report an exact count. */
  unknownTabs: number | null;
};

export interface EgoWorkspaceBinding {
  id: number;
  name: string;
  state: 'agent' | 'delegated' | 'released';
  targetId?: string;
  ownedTargetIds?: string[];
  keep?: boolean;
}

/** 当前会话的持久空间绑定。 */
export interface BrowserWorkspaceScope {
  read(): EgoWorkspaceBinding | undefined;
  save(workspace: EgoWorkspaceBinding | undefined): Promise<void>;
}

/** Agent 仅经任务端口访问浏览器，桥接和工作区协议由适配器持有。 */
export interface AgentBrowserSessionPort extends BrowserAutomationPort {
  Close(): Promise<void>;
  GetBrowserTaskId?(): string | undefined;
  SetWorkspaceScope?(scope?: BrowserWorkspaceScope): void;
  SuspendWorkspace?(): Promise<BrowserTaskCleanupOutcome>;
  CloseTask?(options?: { deadline: number }): Promise<BrowserTaskCleanupOutcome | void>;
  ResetPageReferences(): void;
}


export { BrowserDateAdapterIds } from '../domain/browser-model';
export type { BrowserDateAdapterId, BrowserWriteFailureEvidence } from '../domain/browser-model';
