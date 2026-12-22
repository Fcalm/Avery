/** 控件执行器仅通过该端口访问当前任务页，不持有进程或简历存储。 */
export type BrowserFormCommandEnvelope = { success?: boolean; data?: any; error?: string; message?: string };

export type BrowserFormDriverPort = {
  runCommand: (command: string[], options?: { signal?: AbortSignal; deadline?: number; json?: boolean; stdin?: string }) => Promise<BrowserFormCommandEnvelope>;
  delay: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  pageRevision: () => number;
};
