/** 工具 Schema 与脚本解释器共用方法清单；注册工具时无需提前加载 JS 解析器。 */
export const BrowserScriptMethods = {
  navigate: 'BrowserNavigate', snapshot: 'BrowserSnapshot', screenshot: 'BrowserScreenshot',
  readPage: 'BrowserReadPage', fill: 'BrowserFill', click: 'BrowserClick', press: 'BrowserPressKey',
  select: 'BrowserSelect', setChecked: 'BrowserSetChecked', uploadFile: 'BrowserUploadFile',
  fillForm: 'BrowserFillForm', validateForm: 'BrowserValidateForm', wait: 'BrowserWait',
  switchTab: 'BrowserSwitchTab', goBack: 'BrowserGoBack',
} as const;
export type BrowserScriptMethod = keyof typeof BrowserScriptMethods;
export const BrowserScriptArgumentCounts: Record<BrowserScriptMethod, readonly number[]> = {
  navigate: [1], snapshot: [0, 1], screenshot: [0], readPage: [0], fill: [2], click: [1], press: [1],
  select: [2], setChecked: [2], uploadFile: [2, 3], fillForm: [1], validateForm: [0], wait: [1], switchTab: [1], goBack: [0],
};
