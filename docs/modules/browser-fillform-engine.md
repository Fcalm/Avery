# BrowserFillForm 执行链路

对外继续使用 `BrowserFillForm(plan) → BrowserFillForm(execute) → BrowserValidateForm`。来源由 Host 授权，执行只接受已审阅的事实选择；歧义字段保持待确认。

正式工具来源字段由 SDK 的 `BrowserFormSourceFieldValues` 统一声明，参数表与后端目录不能分别维护。GPA 参数表失配、标签页激活后的坐标与字典加载状态修复见 [执行失败修复记录](browser-fillform-execution-recovery.md)；此前直接接入后端的性能测试没有覆盖这一参数表失配。

已支持 ATSX 来源记录准备：`execute` 可以先按有明确名称的授权记录添加空行，返回 `completionScope=structure_preparation_only`。此时 `filledCount=0`，调用方须携带原 `continuationId` 重新规划和审阅，再填写新字段。规划不增行，已有记录不删除。增行绑定原文档，每次点击须观察到增加一条；结果未知时保留未决状态，禁止自动重放。

```mermaid
flowchart LR
    A[页面观察] --> B[字段模型与来源匹配]
    B --> C[来源审阅与执行计划]
    C --> D[控件适配执行]
    D --> E[独立回读与验证]
    E --> F[字段结果与高亮]
```

| 职责 | 模块 |
|---|---|
| 字段、事实、计划与错误模型 | `domain/form-model.ts`、`domain/browser-model.ts` |
| 字段别名、类型与区段定义 | `domain/form-catalog.ts` |
| 值、日期、枚举和薪资单位规则 | `domain/form-values.ts` |
| 目标定位和来源值比较 | `domain/form-verification.ts` |
| 完整地区路径凭据与失效 | `domain/form-selection-proof.ts`、`adapters/browser-region-proof.ts` |
| 页面识别、临时语义和回读 | `adapters/browser-form-observation.ts` |
| 来源支持的重复记录准备 | `adapters/browser-form-structure.ts` |
| 日期面板观察与候选 | `adapters/browser-date-controls.ts` |
| 下拉、单选和地区候选 | `adapters/browser-select-options.ts` |
| 控件回读及弹层收尾表达式 | `adapters/browser-form-verification.ts` |
| 已知即时提交的 Phoenix 单选 | `adapters/browser-phoenix-select.ts` |
| 控件状态机与执行端口 | `adapters/browser-form-driver.ts`、`application/browser-form-driver-port.ts` |
| 来源审阅、记录绑定与验证 | `application/browser-form-review.ts` |
| 私有计划、事实匹配与续填 | `application/browser-form-service.ts` |

已有导出入口保留转导出；新模块直接依赖对应职责的模块。领域模块不依赖页面脚本、浏览器进程或存储。

## 控件执行约束

- 即时提交的单选与“选择后确认”的面板分别处理；需要确认的常量面板优先选择实际单选图标。
- 计划绑定真实节点、文档和来源记录。节点被替换、记录变化或页面跳转后重新规划。
- 已知组件使用固定操作路径；不支持的组件回到通用状态机，不选择列表首项。
- 内部 `form-select` 不接受 selector 或脚本，按写事务处理取消、超时和断线，不自动重放。
- 所有正文继续使用 Chromium 原生输入。试验中的文本 setter 快路径出现状态保留回归，已移除；原生 date/month 使用浏览器类型对应的 setter 与回读。
- 整页扫描只在一次同步观察内缓存上下文；已绑定的 Phoenix 字段核验只访问原节点。状态改变、记录重排和导航后不复用旧上下文。
- 真实 DOM 记录身份与来源绑定使用的章节序号分开保存，章节序号不能充当节点身份。
- 月份控件按观察到的组件精度核验。Moka 明确只支持年月的生日组件单独声明精度，普通生日仍核验日；数值格式化不改变来源事实。
- 薪资只有在来源明确单位与周期时换算，原始来源和换算后的目标值分别保留。
- 校园实践与项目经历具有不同语义和来源范围，不能自动挪用项目资料填校园经历。
- 项目职位、项目链接、院系和语言记录分别保留自己的语义；同一语言记录不能混用另一种语言的掌握程度。
- 带缩进的多行字段保留全文；正文内部的章节标题或标签不能截断来源、切换分区或制造其他事实。
- 上传、协议、签名、最终提交和消息发送不属于自动填表执行范围。

## 字段结果与高亮

来源验证、高亮和续填使用同一份最新预期值。完成字段必须匹配来源；地区仅展示城市时，还必须保留同节点的完整路径凭据。再次点击、输入、文本变化、记录变化或节点替换都会使证明失效。

用户指定红色集合对齐牛客，歧义另行提示。因此 `unfilledFieldCount` 表示红色数量，`pendingConfirmationCount` 表示黄色待确认数量，`referenceSkippedFieldCount` 表示参照插件规则省略的空地区，`unresolvedFieldCount` 是三者总数。省略显示不代表已经填写。黄色使用独立属性和 CSS 提示，不改写业务标题正文。

在本次北森样本上，红色 22 项的数量、顺序、标题和 `rgba(255, 0, 0, 0.3)` 颜色均与牛客一致；婚育、学位、排名和到岗日期 4 项单独显示待确认。空白籍贯遵循用户选择的参照红色规则，计入未解决项。

## 飞书与 Moka 实测（2026-12-12）

来源为同一份牛客在线简历的原始 126 项快照；逐字段来源审计独立于填写器生成的预期值。只填写测试页，不提交申请。

| 样本 | 牛客提取／匹配 | Avery 提取／语义识别 | Avery 来源核验 | 红色标签 |
|---|---|---|---|---|
| 飞书 ATSX | 28／28 | 28／28 | 21 项可确定来源全部匹配 | 同 6 个标签，对应 7 个逻辑字段 |
| Moka | 24／20 | 24／20 个真实控件单元 | 14 个逻辑值匹配，其中 12 次写入、2 项原有值只核验 | 同 4 个标签 |

`extraction.businessFieldCount` 是逻辑业务字段数量；`identifiedFieldCount` 是实际观察到的控件单元数量；`matchedFieldCount` 是这些单元中已识别语义的数量。Moka 的年月由两个 Select 组成，手机还包含区号，禁用的毕业摘要也属于提取单元；执行仍按逻辑目标处理，不能用单元数量冒充写入次数。相同匹配计数不等于已经证明云端返回的是相同匹配集合。

飞书已按来源新增两条项目和一条语言记录，排除顶部账号菜单及相邻帮助文字，使用共享业务标题标红。Moka 的生日按组件年月精度核验，前一个菜单完成后按同一 Dropdown 收尾，避免遮挡下一字段。

Moka 的“学历性质”来源为“全日制”，实际选项为“统招／自考／MBA-EMBA”，因此保留黄色待确认。“意向工作城市”来源为空，牛客留存记录同样为空且出现站点必填错误，但未标红；Avery 按参照省略红色并计入 `referenceSkippedFieldCount`，不会宣称已完成。该样本总未解决 6 项 = 红色 4 + 待确认 1 + 参照省略 1。

最新脱敏轮次和耗时见 `browser-fillform-new-sites-benchmark.json`。这些结果只覆盖已测样本；公开配置中的 UD 飞书组件等其他变体仍需真实页面验证。

最终直接使用 `D:/Avery/project` 构建完成的三站实测：飞书规划和填写共 12.57 秒（牛客 19.37 秒），Moka 9.35 秒（牛客 13.07 秒），北森 12.18 秒（牛客 28.37 秒）。三站红色标题集合和颜色均逐项对齐。Moka 14 个可确定逻辑值、飞书 21 项、北森 24 项均核验通过；上述计数没有把待确认或参照省略的空值算作完成。全仓 Vitest 1792 通过、2 跳过，原目录完整构建通过。

## 牛客插件结构与调研依据

本地样本版本为 1.0.9，构建标识 `dd11de04d3d88710240e5259d586db155dfac70f`。Manifest V3 的 service worker 负责标签页、权限和通信；注入的页面脚本执行提取、控件操作和提示。`activeTab` 是用户点击插件后授予当前站点的临时权限，符合 [Chrome activeTab 文档](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab)。脚本注入机制参见 [Chrome scripting API](https://developer.chrome.com/docs/extensions/reference/api/scripting)。

```mermaid
flowchart LR
    A[插件入口和权限] --> B[页面字段与区块提取]
    B --> C[云端匹配和配置]
    C --> D[本地组件适配执行]
    D --> E[增量观察和结果高亮]
    E --> B
```

`page/content/main.entry.js` 包含 `/api/sparta/resume-fill-plugin/fill-form` 的客户端调用。请求包含 `element_dict`、`url`、`simple_fragment`、`resume_uuid`、`task_id`；响应包含 `fields`、`identified_fields_count`、`empty_fields_count`、`unidentified_fields_count`、`fill_form_id`。配套接口负责页面配置、模块数量、选择器及页面/分组/选项截图。

客户端按组件家族执行，不是每家企业单独维护一套脚本。公开的 [平台选择器配置](https://static.nowcoder.com/sparta/sparta-spider/autofill/platform-selectors.json) 包含 ANT、EL、MOKAH、BEISEN、ATSX、HOTJOB、FEISHU。本次下载 SHA256 为 `e94b7316698c239edc1cb68d5812f0a69d34648c68bfce783af3567478fe3578`。配置缓存、集中匹配、本地确定执行和后续重扫共同减少逐字段往返。

服务端匹配算法、模型和提示词不在插件包内。以上只还原可观察的客户端流程及请求协议，没有声称取得云端源码。产品用途可交叉参考 [牛客官方介绍](https://www.nowcoder.com/my/resume-plugin-intro) 和 [牛客团队说明](https://www.nowcoder.com/discuss/864183883103772672)。

## 实测与验收范围

测试页面为广州影子科技北森网申页。同一浏览器中先测试牛客，再以同源资料逐轮测试 Avery；不提交申请。Avery 使用真实生产 `AgentBrowserRuntime`、`BrowserFormDriver` 和 `PersonalBrowserCdpRuntime`，只将 CDP 传输绑定到被管理的测试页，没有伪造填写结果。原始资料与逐字段证据在本地忽略目录保存；本文件和配套指标不含简历值或投递参数。

| 检查 | 牛客首次实测 | Avery 最终状态 |
|---|---:|---:|
| 业务字段 | 51 | 51，另有 5 个附件 |
| 识别/规范语义 | 45 | 45 |
| 来源核验通过的实际完成项 | 未独立报告 | 24 |
| 页面原有默认内容 | 2 | 2，未冒充新增填写 |
| 红色标签 | 22 | 22，集合、顺序、颜色一致 |
| 单独待确认 | 未提供 | 4 |

牛客报告完成 29，但页面实际非空 28，其中 2 项原本就非空；其代码还将部分不可见/禁用跳过项计为成功。该计数不能直接当作 29 次可靠写入。Avery 未伪造完成计数：24 项实际完成并匹配来源；另外修复了民族、户口所在地的空填，以及月薪/年薪单位转换。婚育、学位、排名不做无依据推断，已过期的到岗日期不推断成一个时间窗口。

原目录最终三次“识别/规划 + 执行”为 18.86、19.45、21.10 秒，中位数 19.45 秒；牛客首次基线 28.37 秒，减少 31.44%。逐轮耗时和关键回归结果记录在 `browser-fillform-benchmark.json`。独立验证耗时未混入一方。性能会受页面、网络和机器负载影响；这是此样本的端到端数据，两种策略的动作数量不同。

额外在仓库原生表单 Fixture 的真实浏览器页面测试了文本、日期、月份、原生选择和续填：两批共 10 项匹配，服务端提交次数为 0。95 组、1,054 项后端测试通过；全仓 Vitest 为 1,779 项通过、2 项跳过，工具说明更新后的相关 141 项复核通过；整个项目构建通过。代码已同步到 `D:/Avery/project`，仅同步本轮增量。检查期间两份前端文件出现并行改动，本轮没有写入或回滚它们。

当前证据覆盖一个真实北森页面和本地原生控件回归。Moka、飞书等适配器已有相关回归测试，但尚未完成这些站点的牛客实时对照；因此不能据此声称全站能力 100% 已证明。
