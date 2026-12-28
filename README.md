# 恣肆 ZScode

恣肆是一个可以在本机运行的终端编程助手，也可以作为 TypeScript 库嵌入其他应用。它能读项目、改文件、跑命令，把任务拆给子助手，并在中断后接着工作。模型由你配置，工具、权限、记忆和会话由本机管理。

**4.0.1**　[Windows x64 便携包](https://github.com/jiananw666-jpg/ZScode/releases/download/v4.0.1/ZScode-4.0.1-Windows-x64.zip) · [源码包](https://github.com/jiananw666-jpg/ZScode/releases/download/v4.0.1/ZScode-4.0.1-Source.zip) · [校验值](https://github.com/jiananw666-jpg/ZScode/releases/download/v4.0.1/SHA256SUMS.txt) · [所有版本](https://github.com/jiananw666-jpg/ZScode/releases)

![恣肆在终端中的起始界面](docs/terminal.png)

## 在 Windows 上开始

下载便携包并解压。进入含 `ZScode.cmd` 的目录，在 PowerShell 中运行以下命令。

```powershell
.\ZScode.cmd --doctor
.\ZScode.cmd --set-key
.\ZScode.cmd
```

第一条命令离线检查依赖。第二条使用隐藏输入接收你的 DeepSeek 密钥，联网验证后按当前 Windows 用户加密保存。已有有效配置时跳过这一步。便携包自带 Node、Git、Bash、ripgrep 和程序依赖，Windows PowerShell 由系统提供。模型和搜索使用你自己的服务额度，包中没有账号、密钥、历史记录或模型权重。

要打开自己的项目，先进入项目目录，再运行启动器。以下示例假设解压目录为 `D:\Tools\ZScode`。

```powershell
Set-Location -LiteralPath 'D:\Projects\demo'
& 'D:\Tools\ZScode\ZScode.cmd'
```

也可将启动器所在目录加入个人 PATH，之后在项目中输入 `ZScode`。首次进入默认需要确认目录。只想试界面时，可在便携包目录运行 `.\vendor\node\node.exe .\scripts\ui-demo.mjs`。演示用临时项目和本机模拟服务，无需密钥。

## 第一次对话

先输入 `/status` 看模型、权限和当前项目，输入 `/rules` 查看默认启用的编码规范。接下来可以试试这个任务。

```text
先只读检查 @README.md 和启动入口，告诉我这个项目怎么启动、怎么跑测试。
把发现的问题列成任务清单，等我选定一项再改。
```

![引用文件和查看工具调用的对话](docs/conversation.png)

输入 `/` 或按 `Ctrl+P` 找命令，输入 `@` 逐级找文件。`Ctrl+J` 换行，`Ctrl+O` 展开工具详情，`Esc` 或 `Ctrl+C` 中断。启动时自动让旧命令行离开当前视口，保留滚动历史。支持图像的 Windows Terminal 默认展示黑白人物线稿，窄屏和不支持图像的终端使用紧凑布局。[交互图解](docs/interaction.md)

| 你想做什么 | 命令 |
| --- | --- |
| 了解本次可用的能力 | `/help`、`/tools`、`/skills`、`/plugins`、`/mcp` |
| 切换模型和查看用量 | `/model flash`、`/model pro`、`/usage`、`/cost`、`/context` |
| 审查、简化或验证改动 | `/code-review`、`/simplify`、`/verify` 后接任务 |
| 进入或退出只读规划 | `/plan` |
| 查看任务、助手和监听器 | `/todos`、`/agents`、`/tasks`、`/cancel 编号` |
| 查看、修正或停用长期记忆 | `/memory`、`/memory replace project 编号 新内容`、`/memory off` |
| 查看改动并回退一组文件 | `/diff`、`/rewind`、`/rewind 检查点编号` |
| 查看长输出或运行工作流 | `/output 编号`、`/workflows run 文件`、`/workflows resume 编号` |
| 接着上次工作，或者从当前进度分支 | `/resume`、`/fork`、`/compact`、`/clear` |
| 切换外观或退出 | `/theme light`、`/theme dark`、`/exit` |

## 运行方式与权限

```powershell
ZScode --restricted -p "读 README.md，总结启动步骤" --output-format json
ZScode -p "找出 src 下的入口" --tools Read,Glob,Grep --no-session-persistence
ZScode --resume
```

- 新配置默认 `auto`。在已信任的目录内，专用文件编辑和[清单内的查询与检查](src/approval.ts)可自动执行。删除命令、联网、工作树、其他脚本等保留确认。`/permissions default` 改为逐项确认，`/permissions acceptEdits` 允许自动编辑，`/permissions auto` 恢复默认。
- `/permissions bypass` 将免确认保存为当前用户所有目录的设置，包括首次进入。仅本次可用 `--permission-mode bypassPermissions`。此模式能直接执行脚本、删除和联网，仅适用于可信环境。明确禁用的工具仍不可用，需求澄清仍可提问。
- `--restricted` 只开放本地只读工具，关闭扩展服务和长期记忆注入。模型请求仍会发送给配置的服务，可能包含项目指引、问题、文件片段和工具结果。请在有权处理这些内容的目录下使用。
- `--verbose` 在终端内额外展示工具结果摘要。非交互运行时将工具名、状态和耗时写入标准错误，标准输出格式保持不变。外部工具的诊断名称统一显示为 MCP。
- `--tools` 限定工具，`--disallowedTools` 禁用指定项，`--allowedTools` 用来预授权。`-p` 模式在未信任的目录中将默认自动审批降为手动，缺少确认渠道的操作会被拒绝。PowerShell、Bash、已配置的命令钩子和外部服务都可能以当前用户身份执行代码。只加载可信扩展。
- `--no-session-persistence` 停止新会话、检查点、报告和自动记忆写入。它仍可读取已有记忆，项目修改仍然生效。`/rewind` 只覆盖专用写入、编辑和笔记本工具，不能撤销终端命令或外部操作。
- 新工作树需要明确指定路径。Windows 只允许非 C 盘绝对目录。在目标仓库的 `AGENTS.md` 单独写一行 `ZSCODE_WORKTREE_ROOT=D:\Worktrees\Project`，或设置同名环境变量。两处都指定时路径必须相同。默认保留工作树，已有树和后续改动受保护。

## 配置与数据

默认在用户目录的 `.zscode` 下保存，可设置 `ZSCODE_CONFIG_DIR` 选择其他绝对路径。换机器请重新配置凭证，不要把整个个人目录随代码分享。升级直接使用新解压目录启动即可，已有规则和权限会保留。

| 文件或目录 | 用途 |
| --- | --- |
| `settings.json`、`deepseek.dpapi` | 本机设置和 Windows 加密凭证 |
| `coding-rules.md` | 首次从[完整规范](rules/coding.md)复制，以后保留个人改动 |
| `memory/`、`skills/`、`agents/` | 长期记忆、用户技能和自定义角色 |
| `conversations/`、`sessions/` | 会话、子助手、工作流、任务、长输出和持久提醒 |
| `checkpoints/`、`reports/` | 改写前的文件内容、核查结果 |

主助手和子助手会读取编码规范。可在项目内写 `AGENTS.md` 或 `ZSCODE.md`。默认模型为 `deepseek-flash`。使用其他兼容服务时设置 `ZSCODE_BASE_URL`、`ZSCODE_MODEL` 和该服务专用的 `ZSCODE_API_KEY`，需要支持 `POST /chat/completions`、工具调用和流式回复。地址支持 HTTPS 或本机回环 HTTP。跨域搜索使用单独的 `ZSCODE_SEARCH_API_KEY`。切勿将密钥写入仓库。

## 从源码运行

准备 Node.js 24.13+、npm、Git、ripgrep、Bash 和 PowerShell。在仓库目录运行以下命令。

```powershell
npm ci --ignore-scripts
npm run verify
node src/cli.ts --doctor
npm start
```

Windows x64 和 WSL 中的 Alpine Linux x86_64 已分别通过 131 项回归。便携包面向 Windows x64。Linux 需自行准备系统命令与对应架构的依赖。普通 `npm test` 跳过需要显式指定工作树目录和公网访问的用例，完整命令见[验收记录](docs/verification.md)。

[架构与工具清单](docs/architecture.md) · [扩展、SDK 和工作流示例](docs/extensions.md) · [测试与验收](docs/verification.md) · [组件来源](docs/components.md) · [项目约定](AGENTS.md)
