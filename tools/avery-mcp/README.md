# Avery MCP 接入指南

让 Codex 或其他本机 Agent 管理求职档案、从招聘网站采集岗位、跟踪投递进度，并在浏览器里填写网申。适用于 Windows 上运行的 Avery 桌面版。共 21 个工具，无简历管理和定时任务接口。

## 已经在这台电脑上使用 Codex

保持 Avery 运行，打开一个新的 Codex 会话，直接说：

> $avery 查一下得力集团有哪些招聘来源。从官网采集 2 个岗位进入候选池，等采集结束后列出职位、城市和申请链接。不要投递。

只想查已有岗位时，说“查本地岗位库”。采集会访问网站并写入候选池。更新投递进度只改本地看板。网申填写可能触发网站自动保存，最终提交由你操作。

## 把下面一段发给另一个 Agent

> 请接入本机 Avery。Windows 项目根目录为 `F:\Avery\project`，使用 Node 24。先检查已有 MCP 服务 `avery`，能调用 `workspace` 就直接使用。否则按下面的 stdio 配置注册，工具超时设 160 秒。若缺依赖或桌面端未启用，按本文“新环境安装”处理。用 `workspace`、`job_sources` 验证连接，验证时不写入业务数据。使用前读取 [Avery Skill](skills/avery/SKILL.md)。严禁直接修改数据库、代勾声明或提交申请。

```json
{
  "mcpServers": {
    "avery": {
      "command": "F:/node/node.exe",
      "args": ["F:/Avery/project/tools/avery-mcp/server.mjs"]
    }
  }
}
```

客户端若使用图形设置，选择标准输入输出（stdio），将 command 填入可执行文件，args 中的路径作为唯一参数。换电脑时改成当地的绝对路径。无需对外开放端口或提供模型 API Key。

## 新环境安装

在已安装主项目依赖的源码工作区，先启动一次 Avery 创建用户目录。以下命令适用于 PowerShell 7。已安装且能连通的环境无需重复配置。

```powershell
Set-Location F:\Avery\project
$env:Path = 'F:\node;' + $env:Path
npm.cmd ci --prefix tools/avery-mcp --ignore-scripts
npm.cmd run build
node tools/avery-mcp/enable.mjs on
```

完全退出旧版 Avery 并启动新构建。若关闭按钮只隐藏到托盘，请在托盘菜单选择“退出”。开发模式在两个终端分别运行 `npm.cmd run dev` 和 `npm.cmd start`。Codex 用户再执行：

```powershell
codex mcp add avery -- F:\node\node.exe F:\Avery\project\tools\avery-mcp\server.mjs
codex mcp get avery
New-Item -ItemType Directory -Force "$HOME/.agents/skills/avery"
Copy-Item tools/avery-mcp/skills/avery/* "$HOME/.agents/skills/avery/" -Recurse -Force
```

在 `~/.codex/config.toml` 已有的 `[mcp_servers.avery]` 节下设置 `tool_timeout_sec = 160`。Skill 是可选的调用指南。其他客户端可直接使用上面的 JSON。重新打开会话后验证：

```powershell
node tools/avery-mcp/client.mjs
node tools/avery-mcp/client.mjs job_sources '{"enabled":true,"pageSize":1}'
node tools/avery-mcp/codex-call.mjs jobs '{"pageSize":1}'
```

第一行只验证 21 个工具能被发现。第二行通过桌面端读取招聘来源。第三行仅适用于已注册 Avery 的 Codex，通过其 App Server 读取岗位。空工作区返回空列表也表示查询成功。

## 让 Agent 选择正确的工具

| 你要做什么 | 按顺序使用 |
| --- | --- |
| 看工作区 | `workspace` 获取数量和可用资料索引 |
| 建档、查看、修改 | `profiles` 传 category 获取模板 → `create_profile` → `profiles` 传 id 读全文 → `update_profile` 传 version |
| 分析并入库 | `profiles` + `job_candidates` → `evaluate_jobs` → `jobs`。按 taskId 分批提交，已处理岗位会移出候选池，继续从第一页读取 |
| 采集到候选池 | `job_sources` → `collect_jobs` → `collection_status` 等到结束 → `job_candidates` 查结果。需要停止时用 `cancel_collection` |
| 查询或录入单个岗位 | `jobs` 传 keyword 筛选，传 jobId 读 JD。手工新增用 `add_job` |
| 跟踪本地进度 | `applications` 查重 → `track` 创建 → `move` 改阶段或 `update_application` 改备注和日期 → `applications` 传 id 核对 |
| 代填申请，交给用户检查 | `form_open` 获取计划 → `form_execute` 填写 → `form_validate` 核对 → `form_plan` 检查剩余项 → `form_release` 交还页面 |

## 四个调用示例

下方是工具名及参数。尖括号替换成上一步返回的真实值。每个新写操作生成唯一 requestId，推荐 UUID。同一操作重试沿用原键和原参数。发生版本冲突时重新读取，核对新内容后再决定是否修改。

### 1. 档案

```text
profiles {"category":"application"}
create_profile {"requestId":"<UUID>","category":"application","title":"个人信息","content":"[个人信息]\n姓名：<姓名>\n邮箱：<邮箱>"}
profiles {"id":"<档案ID>"}
update_profile {"requestId":"<新UUID>","id":"<档案ID>","version":"<读取时的version>","title":"网申个人资料"}
```

保留 template 的分区标题。没有分区标题时可能找不到可填资料。可选分类为 application、education、work、project、job_intention、skill_certificate、other。每段经历单独建档。更新时只传要改的属性，传 content 会替换这一条的完整正文。

### 2. 原生岗位采集

```text
job_sources {"company":"得力","enabled":true}
collect_jobs {"requestId":"<UUID>","channel":"company_website","sourceIds":["<sourceId>"],"targetCount":2}
collection_status {"taskId":"<taskId>","waitMs":10000}
job_candidates {"taskId":"<taskId>","pageSize":10}
profiles {"id":"<档案ID>"}
evaluate_jobs {"requestId":"<UUID>","taskId":"<taskId>","items":[{"jobId":"<候选的job.id>","valid":true,"matchScore":82,"recommendation":"你的嵌入式项目与岗位的设备联调要求吻合，建议补充串口故障定位案例并优先投递。"}]}
jobs {"sort":"matchScore","minMatchScore":80}
```

- 企业官网用 company_website，按公司筛选来源后传 sourceIds。省略 sourceIds 会使用全部启用来源。
- 校招汇总用 campus_aggregator，可加 company、graduationYear、batch。BOSS 直聘用 boss_zhipin，必须提供 keyword 和 city。两者均不传 sourceIds。
- BOSS 和飞书浏览器辅助采集可以传 `"engine":"ego"` 使用 ego lite，省略则跟随 Avery 的浏览器设置。Edge 和 Chrome 需要连接 Avery 扩展。如果 BOSS 返回登录、安全验证或列表读取失败，检查 `collection_status` 的 warnings，停止自动重试。用户在所选浏览器处理完成后，用新 requestId 重新采集。
- targetCount 默认 100，最大 1000。running 时继续查同一 taskId。省略 taskId 查询最近任务。区分 inserted 新增、existing 已有、failedWrites 写入失败。completed_with_shortage 表示数量不足，查看 warnings。取消保留已入池数据。候选仅保留最近 100 个任务，按身份去重。uncertain 仅记录日期或状态信息不足，默认有效。专业或届别不符只影响模型评分。脚本继续剔除明确过期的届别与批次。
- jobs 支持城市、学历、月薪、经验、公司规模、招聘类型、收藏与投递状态等筛选。读取完整 JD 用 jobId。

### 3. 投递进度

```text
applications {"jobId":"<jobId>"}
track {"requestId":"<UUID>","jobId":"<jobId>","status":"saved"}
move {"requestId":"<新UUID>","id":"<记录ID>","revision":1,"status":"applied"}
update_application {"requestId":"<新UUID>","id":"<记录ID>","revision":2,"nextStepAt":"2027-01-05","note":"等待笔试"}
applications {"id":"<记录ID>"}
```

示例中的阶段和版本号只作演示，按真实进度和最新 revision 填写。状态有 saved（待投递）、applied（已投递）、written_test（笔试）、interviewing（面试）、ended（结束）。日期格式 YYYY-MM-DD，用 null 清空。不要求创建简历。

### 4. 真实页面填写

```text
form_open {"url":"<用户确认的HTTPS申请地址>","engine":"ego","profileIds":["<授权档案ID>"]}
form_execute {"sessionId":"<会话ID>","continuationId":"<最新计划ID>","fieldIds":["<已核对的字段ID>"]}
form_validate {"sessionId":"<会话ID>"}
form_plan {"sessionId":"<会话ID>"}
form_release {"sessionId":"<会话ID>"}
```

只选择有 suggestion 且与档案、经历序号一致的空白字段。executed=false 表示尚未写入。只完成结构准备、页面变化或结果未知时，先回读再重新规划，禁止重放旧计划。按 fieldChecks 核对已填值。businessValid 说明来源是否一致，valid 说明页面校验是否通过。两者可能不同。

默认沿用桌面浏览器设置，engine 可选 ego、edge、chrome。一次仅一个表单会话，空闲约 10 分钟释放。默认交还页面，独立测试可在打开时传 keepPage=false。缺失资料、歧义项、附件、声明和提交都留给用户处理。

## 权限与排查

仅向可信本机客户端开放。启用后，能读取当前用户 Avery 数据目录的进程可以调用这些工具。不要分享 `%APPDATA%\avery\agent-access.json`。如需关闭，在项目根目录运行 `node tools/avery-mcp/enable.mjs off`。已完成的写入会保留。

- 能列出工具但查询离线时，检查桌面端是否启动了最新构建、接入是否开启、客户端是否与桌面端使用同一用户数据目录。
- 只有旧工具时，重新构建并重启 Avery 和 MCP 客户端。不要重复注册同名服务。
- 采集遇到登录或验证码时交给用户处理。写入超时先查询，避免重复操作。

[测试与复现](test/README.md) · [Codex MCP 配置](https://developers.openai.com/codex/mcp/) · [Codex Skills](https://developers.openai.com/codex/skills/) · [MCP 传输规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)
