# ZScode 3.0.1 验证记录

Windows x64，Node.js 24.14.0，Windows PowerShell 5.1，Git for Windows 2.56.0.windows.4，ripgrep 15.2.0。完整回归共 39 项，全部通过，零跳过。

[逐项记录与实网抽样结果](verification.json) · [工具实现](../src/engine.ts) · [测试用例](../tests/tools.test.mjs)

## 交互与审批

- 实际启动 Windows 伪终端，验证输入中文、命令选择、粘贴换行、终止生成、清屏和恢复历史。检查深色及浅色显示，将宽度从 120 列缩至 58 列再恢复，另测 80 列及 42 列。[对话示例](conversation.png)和[审批选项](commands.png)根据终端输出绘制，示例对话连接本机测试服务。
- 新配置在可信项目默认自动审批。验证实际写入、重新读取和编辑，以及单条目录查询、Git 状态和变更摘要、Node 语法检查和指定测试。自动审批未要求点击确认，切到手动后同样的命令要求确认。模拟拒绝复合命令、外发、删除和越界读取，检查目标文件未变。明确拒绝同一请求后，本轮不再重复询问。未信任目录中的单次命令无法自动写入。
- 直接查询当前模型时验证调用次数为零，切换模型后立刻返回新标识。带其他任务的问题仍交给模型。官方接口同一测试请求使用版本展示名称返回 HTTP 400，改用 `deepseek-flash` 返回 HTTP 200。新版本在发出请求前规范化该名称。

## 25 个工具分别做了什么

完整验收在同一个工具执行入口记录成功返回，并与固定的 25 项清单比较。仅出现在帮助或模型参数中的名称不计入通过。

| 工具 | 观察结果 |
| --- | --- |
| Read、Write、Edit | 在临时项目创建中文文件，按行读取，替换后回读。外部写入后拒绝覆盖。 |
| NotebookEdit | 真实插入、替换和删除 Jupyter v4 单元，清理过期输出，保留元数据。 |
| Glob、Grep | 运行 rg，检查路径、忽略大小写、空结果、行号与凭证排除。 |
| PowerShell、TaskStop | 本机命令写入文件并回读，检查错误退出和假密钥隔离。终止已运行的后台命令，确认延迟写入没有发生。另测中断子助手。 |
| AskUserQuestion | 验证提问回传。另在交互终端选择第二个选项，确认收到选项内容。 |
| EnterPlanMode、ExitPlanMode | 进入只读模式、拒绝写入、取消退出、确认退出，检查权限恢复。 |
| EnterWorktree、ExitWorktree | 在空白测试仓库提交样例，向指定目录创建临时工作树，读取文件。目录有改动时拒绝移除。保留测试文件后，移除干净副本并核对 Git 登记。 |
| Agent、ListAgents、SendMessage | 子助手读取单独的示例文件。主助手查询状态、按编号追问，核对返回的四位数字。 |
| WebSearch、WebFetch | 用本机服务检查搜索参数与域名筛选，另实测在线搜索和抓取公开示例页。拒绝明文、回环和带凭证地址。 |
| Skill | 对三个内置技能分别读取文件并核对发送给模型的指令。审查模式拦截模型提出的写请求。 |
| Workflow、ReportFindings | 顺序执行多步操作，遇错停止。将核查结果保存到隔离目录并读取 JSON 核对。 |
| CronCreate、CronList、CronDelete、ScheduleWakeup | 在独立进程的内存中创建、列出、取消和触发任务，推进测试时钟验证去重和一次性到期。没有创建系统计划任务。 |

## 服务验证范围

完整回归使用本机 HTTP 测试服务提供可重复的模型响应。测试使用真实读写、命令、Git 和终端交互。另通过 DeepSeek 官方接口做了独立的收费抽样，验证 Flash 普通对话、模型列表和搜索，验证 Pro 主助手调用 Grep，子助手调用 Read、查询和追问，检查全部 5 次模型请求均包含规范全文。在线检索与网页读取也得到预期内容。未让在线模型自行选择全部 25 个工具。

未验证其他操作系统、其他模型服务、生产环境或第三方扩展。进程内定时任务不会跨会话运行。不同模型对工具的选择可能不同。

## 本机复现

在便携包根目录运行，先用已批准的非 C 盘路径替换示例目录。脚本调用自带编译器和程序，在 `.test-home` 下创建独立样例，使用指定的工作树目录，联网部分只抓取 `https://example.com/`。无需真实密钥。

```powershell
.\scripts\verify.ps1 -WorktreeRoot 'D:\YourApprovedTestFolder' -Web
```

如未启用 `-Web`，公开网页测试会跳过。开发环境运行 `npm run verify` 默认还会跳过工作树，须先指定 `ZSCODE_TEST_WORKTREE_ROOT`。检查输出中的 `successful` 和 `notIncluded` 可以确认当次实际覆盖清单。

下列两条命令仅在需要测试官方在线服务时手动运行。会使用已配置的账户及额度。使用本地示例项目，不读取所在业务项目的文件。

```powershell
.\vendor\node\node.exe scripts/service-check.mjs --live
.\vendor\node\node.exe scripts/live-smoke.mjs --agent --web --chat
```
