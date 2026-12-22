/** 写入异常时记录原文档和内层串行批次已返回的成功回执数。 */
export type BrowserWriteFailureEvidence = {
  documentId?: string;
  completedBatchCommands?: number;
};


/** 浏览器适配器回传日期控件探测结果时使用稳定 ID。 */
export const BrowserDateAdapterIds = ['feishu', 'beisen', 'moka'] as const;
export type BrowserDateAdapterId = (typeof BrowserDateAdapterIds)[number];
