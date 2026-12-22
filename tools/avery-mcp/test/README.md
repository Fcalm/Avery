# Avery MCP 验证记录

## 隔离测试

从项目根目录运行。使用项目 output 下独立的 test-data 目录启动另一个真实桌面实例，将 AVERY_SMOKE_USER_DATA 与 AVERY_USER_DATA 指向该目录，在该目录启用接入。不要设置 AVERY_DESKTOP_SMOKE。运行 `node tools/avery-mcp/test/career.mjs`，会创建合成档案与本地投递，向得力招聘官网发起真实岗位查询，检查重复请求、入库去重、取消、状态及版本冲突。该脚本限隔离环境使用，结果写入 test-data 旁的 career-results.json。

| 复现场景 | 原因和修复 | 验证 |
|---|---|---|
| 更新档案或投递时另一个客户端已编辑 | 整体回写会覆盖其他字段。在业务 Worker 内按单项版本合并，保留其他信息。 | external-access、profile-repository 和 career.mjs |
| 档案只有字段行，计划无建议 | 表单来源需要明确分区。按 category 返回桌面模板，计划无资料时给出提示。 | 合成档案按模板填写后获取姓名、邮箱和电话建议 |
| Lever 必填字段全部未命中 | 英文标题严格匹配未去掉重星号。只去掉边界标记，避免短词误匹配。 | external-access 的 Lever 用例及真实申请页试填 |
| Moka 职位显示 null-null年 | 经验上下界为 null。没有下界时不生成经验要求。 | ats-collection 的空值用例 |
| 连续采集状态偶发 EPERM | Windows 替换目标文件时被短暂占用。仅对同一临时文件的原子替换有限重试。 | 连续真实采集、重复和取消测试 |
| 查询最近采集任务报参数无效 | 路由元组需要显式 undefined。与桌面 preload 使用同一传参方式。 | 外部接口单测及真实任务 ID 回读 |

## ego lite 模拟站

需要本机已安装可用的 ego lite。测试入口只连接仓库内的模拟站，用合成资料和模拟 PDF 完成填表目标。测试专用的 demo 工具用于添加经历、操作日期等控件和独立评分。正式 MCP 未注册这些工具。

```powershell
New-Item -ItemType Directory -Force output
$run = 'output/avery-' + [guid]::NewGuid().ToString('N')
$hostProcess = Start-Process -FilePath (Get-Command node.exe).Source -ArgumentList "tools/avery-mcp/test/drive.mjs host $run.pipe" -WindowStyle Hidden -PassThru
while (!(Test-Path "$run.pipe") -and !$hostProcess.HasExited) { Start-Sleep -Milliseconds 200 }
if ($hostProcess.HasExited) { throw '模拟服务启动失败' }
try {
  node tools/avery-mcp/test/replay.mjs $run "$run.pipe"
  if ($LASTEXITCODE) { throw '复验失败，检查本轮日志' }
} finally {
  node tools/avery-mcp/test/drive.mjs call "$run.pipe" '[["close"]]'
}
Get-Content "$run-result.json" -Raw | ConvertFrom-Json | Select-Object status,truth,privacy,receipt,resume
```

独立评分以 report.verified、report.passed 和逐项 checks 为准。填写目标保留真实性和隐私声明给用户，所以草稿的 formValid 为 false。检查数包括状态和资料校验，不能当作一次批量填写的字段数。

## 岗位采集回归

BOSS 在 ego lite 中出现过首屏无卡片、后续请求转入安全验证的情况。旧逻辑将未加载列表计作来源耗尽。现在首次读取失败后复核页面，只有明确的空结果提示才按零岗位结束。运行 boss-collection-metadata 测试，覆盖空白、登录提示、安全验证和真实空结果。遇到站点验证时停止采集，等待用户操作。

## 网申问题与回归覆盖

| 复现场景 | 根因及修复 | 验证 |
| --- | --- | --- |
| 二次扫描计划失效，学校等候选失焦丢失 | 临时标记清理改动原生组合框和候选角色。保留页面原有语义，清理自身标记。 | 同一模拟站批量核实从 19/25 到 25/25，失焦丢失从 6 到 0。 |
| 已选的单选组仍显示缺项 | 按每个选项判断必填。改为按表单和组名判断整个组。 | 回放检查三组实际值和 form_validate 的 issues。 |
| 选择英语等级后英语成绩无法回读 | 选填标记变为星号。只读校验忽略标记变化，仍要求同一文档、唯一 ID、标签正文和业务值一致。 | external-access 覆盖值不符、标签变化和重复 ID。回放要求 businessValid 为真。 |
| 原生下拉写入后立即重绘 | 原节点丢失。仅在同文档、唯一匹配且业务值一致时认可新节点，无法证明时回读。 | external-access 和 personal-browser-cdp-runtime 覆盖重绘和错误文档。 |
| 后续经历错误复用首段资料，过期日期仍可选 | 保留经历顺序，排除标题推断，规划与执行时检查可到岗日期。 | external-access 覆盖跨段、来源缺失、日期、会话和版本冲突。 |
| Edge 附加目标或响应被错误拒绝 | 兼容目标可选 pid，并检验展平后的 CDP 会话标识。 | personal-browser-cdp-runtime 覆盖合法与错配响应。 |
