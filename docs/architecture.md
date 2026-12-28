# 恣肆运行架构

[返回首页](../README.md) · [接入指南](extensions.md) · [验证方法](verification.md)

## 一轮请求如何完成

```mermaid
flowchart TD
  A[交互终端 / 单次命令 / JSON 控制通道 / SDK] --> B[Engine 会话]
  B --> C[加载规则、项目指引、相关记忆和可用工具]
  C --> D{上下文超过预算}
  D -->|是| E[保留近几轮及完整工具对，生成早期摘要]
  E --> F[请求模型]
  D -->|否| F
  F --> G{收到完整工具调用}
  G -->|有| H[校验参数、执行前钩子、重新校验与权限决策]
  H --> I[只读分组 / 串行修改 / 子助手与工作流]
  I --> J[记录结果、检查点和后置通知]
  J --> C
  G -->|无| K[保存最终回复与用量，更新明确偏好]
  F -->|取消或断线| L[保存已展示文字，标记未完成]
  L --> M[恢复时先核实已有副作用]
```

| 入口 | 职责 |
| --- | --- |
| [cli.ts](../src/cli.ts)、[terminal.ts](../src/terminal.ts)、[terminal-completion.ts](../src/terminal-completion.ts)、[portrait.ts](../src/portrait.ts) | 命令、审批、键盘编辑、文件候选和单色界面 |
| [index.ts](../src/index.ts)、[channel.ts](../src/channel.ts) | 供宿主复用的会话对象、一次性查询、逐行 JSON、取消和审批回传 |
| [engine.ts](../src/engine.ts)、[api.ts](../src/api.ts)、[context.ts](../src/context.ts)、[usage.ts](../src/usage.ts) | 推理循环、传输、上下文整理、调用上限和用量 |
| [history.ts](../src/history.ts)、[state.ts](../src/state.ts)、[memory.ts](../src/memory.ts) | 按项目区分的会话、跨进程更新、用户和项目知识 |
| [schema.ts](../src/schema.ts)、[approval.ts](../src/approval.ts)、[config.ts](../src/config.ts) | 参数合同、权限和个人设置 |
| [files.ts](../src/files.ts)、[media.ts](../src/media.ts)、[checkpoints.ts](../src/checkpoints.ts) | 路径边界、读取和搜索、原子替换、文件回退 |
| [tasks.ts](../src/tasks.ts)、[board.ts](../src/board.ts)、[scheduler.ts](../src/scheduler.ts)、[worktree.ts](../src/worktree.ts) | 后台进程、子助手、依赖清单、会话内调度、Git 工作树 |
| [workflow.ts](../src/workflow.ts)、[script.ts](../src/script.ts) | 任务图校验、分组执行、脚本解释器、断点续跑 |
| [extensions.ts](../src/extensions.ts)、[rpc.ts](../src/rpc.ts)、[mcp.ts](../src/mcp.ts)、[lsp.ts](../src/lsp.ts) | 技能、角色、钩子、插件、外部工具和语言服务 |
| [process.ts](../src/process.ts)、[network.ts](../src/network.ts)、[monitor.ts](../src/monitor.ts) | 系统命令、搜索、网页读取和事件监听 |

## 38 个内置工具

`--tools-list` 给出内置注册表，交互中的 `/tools` 给出当前实际可用清单。启动参数、会话模式、角色、技能与 MCP 服务都会改变可用清单。启用 `deferTools` 时只向模型先发送常用工具定义，其他定义用 `ToolSearch` 按需加载。工具检索服从相同的权限过滤。

| 能力 | 名称 | 操作边界 |
| --- | --- | --- |
| 文件和检索 | Read、Write、Edit、NotebookEdit、Glob、Grep | 文本、图片、PDF 文本、笔记本单元格和带上下文的代码搜索 |
| 命令和监听 | PowerShell、Bash、Monitor | 前后台命令、命令输出或 WebSocket 实时消息，可取消 |
| 网络与交互 | WebSearch、WebFetch、AskUserQuestion | 搜索服务、受限网页读取、单选或多选提问 |
| 模式和工作树 | EnterPlanMode、ExitPlanMode、EnterWorktree、ExitWorktree | 只读规划、进入项目指定位置的独立工作树 |
| 子助手 | Agent、ListAgents、SendMessage、TaskStop | 分派、查询、续接和停止，后台与并行子助手只读 |
| 任务管理 | TaskCreate、TaskGet、TaskList、TaskUpdate、TodoWrite | 负责人、任务状态、前置关系、循环依赖检查、简明待办 |
| 调度 | CronCreate、CronList、CronDelete、ScheduleWakeup | 本地时间、可选持久化，需要交互进程运行 |
| 扩展服务 | McpTaskCheck、ListMcpResourcesTool、ReadMcpResourceTool、LSP | 查询或取消外部异步任务，列资源、读资源、查定义引用和诊断 |
| 执行与知识 | ToolSearch、Skill、Memory、Workflow、ReportFindings | 延迟加载、技能、可编辑记忆、工作流和本机会话报告 |

## 记录与恢复

- **保存时机**。一轮开始时写入问题，工具返回时保存实际结果，已展示的流式文字定期暂存。收到完整模型回复后才执行工具。流中断时标明未完成，缺失结果以未知状态补齐，不自动重放。突然断电可能损失最近尚未落盘的文字。外部操作与会话保存不在同一个事务里，恢复时仍要回读实际状态。
- **多个终端**。按会话和轮次编号合并，持锁期间只处理本次更新。已结束的后台助手按模型累计用量，避免用旧对话覆盖其他进程写入的轮次。恢复时跳过仍活跃的未完成轮次。状态目录需支持本机文件锁所用的硬链接与原子改名。
- **自动压缩**。默认对话预算为 360000 个估算字符，可用 `autoCompactChars` 调整，最小 4000。超过 80% 时对较早轮次分批请求摘要。近期问题和工具配对保留，原始消息仍在历史文件中。摘要失败时保留历史并提示重试。单轮太大时先缩短工具返回，仍超限会明确报错。`/context` 显示对话估算值，不含系统提示和工具定义。`/compact` 手工创建摘要会话，`/fork` 从现有对话建立独立分支。
- **长输出**。启用持久化后，超长工具结果保存到 `sessions/<会话>/outputs`。用 `/output 完整编号 [起点]` 查看。命令本身的输出上限仍生效。
- **回退**。本会话内一次请求对同一文件的多次专用编辑共享检查点，保留首次修改前的版本。`/rewind` 列出编号，`/rewind 编号` 逐个核对后恢复。发现后续外部改动会拒绝覆盖。回退不删除对话，不会撤销命令行、外部服务或数据库写入。进程在多文件回退中途终止时，可核对后再执行同一编号。
- **本机隐私**。密钥按用户单独配置。会话、记忆、已读图片、命令结果和检查点可能包含项目原文，保存在本机目录中。请限制该目录的访问权限。删除长期记忆不会清除旧会话中的原文，切换项目也不会删除历史。

## 记忆如何生效

默认开启。说“我偏好两空格缩进”会记到用户层，说“当前项目记住 打包前使用 build-runner”会记到项目层。自动捕获采用明确表达的稳定偏好和约定，不自动摘抄网页、工具输出或助手回答。模型也可在允许时调用 `Memory` 写入核实过的项目知识。条目过滤常见凭证格式，仍请勿提交密钥。

| 范围 | 默认位置，相对于用户设置目录 | 可见性 |
| --- | --- | --- |
| 用户 | `memory/user/MEMORY.md` | 跨项目 |
| 项目 | `memory/projects/<项目标识>/MEMORY.md` | 当前项目，`autoMemoryDirectory` 可指定单独绝对路径 |
| 子助手 | `memory/agents/<项目标识或 shared>/<范围>/<名称标识>/MEMORY.md` | 按角色或指定名称隔离，支持 `project`、`local`、`user`、`off` |

索引一行一条，可包含指向同目录主题文件的文件名。按当前任务匹配并补入少量相关内容，子助手按自己的任务检索。每个索引最多 200 条，每条最多 500 字，注入长度另有限制。大项目宜拆分主题文件。

```text
/memory
/memory add project 测试前先生成本地样例
/memory list project
/memory replace project 1 使用隔离的测试目录
/memory list agent reviewer
/memory forget project 1
/memory off
/memory on
```

操作前先按 `list` 中的当前编号核对。`/memory off` 停止加载和新增，保留现有文件。只想关闭自动捕获时使用 `autoMemoryCapture: false`。`--disallowedTools Memory` 可禁止模型读取和写入长期记忆。

## 执行边界

同一批无工具钩子的独立读取最多四路并行，编辑、审批和外部调用按序处理。后台助手、命令和监听器可以与前台对话重叠。子助手复用同一执行循环，默认独立上下文，`context: "fork"` 只继承可见对话文字。后台或并行子助手改由前台追问时保留只读限制。重启后继续同一子助手也受已有工具清单约束。子助手不能继续递归创建助手。每个会话最多五个活跃任务。

单轮主助手默认最多 30 次模型循环，子助手最多 12 次，受 `--max-turns` 限制。部分临时连接错误以及 429、500、502、503、504 在允许的退避时间内最多重试两次。只重试模型请求，不自动重放已经执行过的文件或服务操作。`/usage` 统计服务返回的 token，计费估算需要单独提供价格。

操作系统级别的文件权限、进程隔离、网络代理及备份由运行环境提供。专用工具的路径检查和应用内审批无法限制一个已获准的任意脚本。命令钩子与显式接入的扩展服务可以在会话开始时执行，开启前请核实配置来源。
