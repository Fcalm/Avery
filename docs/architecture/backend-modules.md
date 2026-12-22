# Avery 后端与 Agent 代码结构

| 层 | 位置 | 内容 |
| --- | --- | --- |
| 领域 | `apps/backend/src/modules/<业务>/domain` | 岗位条件与校招届别、定时任务触发和领取规则、目标预算、评测证据与统计 |
| 应用 | `apps/backend/src/modules/<业务>/application`、`packages/agent-core` | 会话与 Agent Run、目标审核、岗位采集、档案保存、定时执行、评分，以及这些用例定义的端口 |
| 适配 | `apps/backend/src/modules/<业务>/adapters`、`apps/backend/src/infra`、`apps/desktop`、`src/features` | SQLite 和文件持久化、浏览器工作区与网站来源、模型与评测环境、进程通信、桌面与页面入口 |
| 组合入口 | `apps/backend/src/index.ts`、`business-store.ts`、`worker-host.ts` | 装配端口与实现，维持 Utility Process、Worker、IPC 和启动顺序 |

后端按岗位、投递、档案、简历、会话、自动化、Agent、浏览器、评测、设置、文件和工作空间归组。同一个岗位模型由岗位模块共享，同一个任务调度规则供创建、编辑、后台领取复用。业务模块按实际职责设置目录。

岗位采集从应用层调用任务存储、来源和入库端口。文件适配器保存进度与缓存，网站适配器处理企业官网和浏览器读取，岗位筛选规则由采集与岗位库查询共用。

Agent 用例负责会话、运行状态、目标和快照，通过端口调用浏览器、文件资源、用户模块和 Worker。交互会话、定时任务和隔离测评复用同一套 Agent 运行用例。

新增或修改功能时，从对应业务模块进入。领域规则可依赖领域规则和共享类型，应用层可依赖领域、应用端口和通用运行库。技术实现向内实现端口，由组合入口完成接线。依赖方向由 `tests/unit/backend/module-dependencies.test.ts` 校验。
