# 恣肆 ZScode

在终端里读代码、讨论方案、修改文件和运行测试。用 TypeScript 实现，包含交互终端、模型适配、权限检查、25 个工具、子助手和按项目保存的会话。默认使用 DeepSeek，支持自定义聊天接口。

**[下载 Windows x64 便携包](https://github.com/jiananw666-jpg/ZScode/releases/download/v3.0.0/ZScode-3.0.0-Windows-x64.zip)** · [版本与校验值](https://github.com/jiananw666-jpg/ZScode/releases/tag/v3.0.0) · [下载源码](https://github.com/jiananw666-jpg/ZScode/archive/refs/heads/main.zip) · [工具测试记录](docs/verification.md)

![恣肆的像素兔与终端输入区](docs/terminal.png)

## 第一次使用

在 Windows x64 上完整解压便携包，打开里面的 `ZScode` 文件夹，在地址栏输入 `powershell` 并回车。运行下面三条命令。

```powershell
.\ZScode.cmd --doctor
.\ZScode.cmd --set-key
.\ZScode.cmd
```

- 第一条离线检查环境。第二条会在隐藏输入框中接收你自己的 DeepSeek 密钥，联网验证并按当前 Windows 用户加密保存。第三条在当前目录启动。
- 在其他项目使用时，进入项目目录，执行启动器的完整路径即可，例如 `& 'D:\Tools\ZScode\ZScode.cmd'`。首次进入目录先核对路径，信任后按 `y` 和回车。可把解压目录加入个人 PATH，之后输入 `ZScode`。
- 包内有 Node、Git 和 ripgrep。需要系统提供 Windows PowerShell。下载包不含账号、密钥、历史对话或模型权重。模型与搜索会使用自己的服务商额度。[查看服务计费](https://api-docs.deepseek.com/quick_start/pricing/)
- 想先试交互且不调用在线模型，可在便携包目录运行 `.\vendor\node\node.exe .\scripts\test-terminal.mjs first`，输入「询问」「搜索」或「委派」。模拟服务仅在本机回环地址监听，工具在临时示例项目中实际执行。

### 试一个任务

```text
请只读检查当前项目。找出启动入口、配置文件和测试命令，先不要改文件。
```

输入 `@README.md` 可引用文本，路径有空格时用 `@"docs/my file.md"`。Tab 补全命令，方向键回看输入，Alt + Enter 换行，Ctrl + C 中断。

| 想做的事 | 输入 |
| --- | --- |
| 看使用提示、可用工具和当前配置 | `/help`、`/tools`、`/status` |
| 先只读规划，再确认退出 | `/plan`，再次输入后确认 |
| 检查完整编码规范和三个内置技能 | `/rules`、`/skills` |
| 只读审查、精简实现、实际验证 | `/code-review`、`/simplify`、`/verify` 后接需求 |
| 当前模型、切换模型 | `/model`、`/model flash`、`/model pro` |
| 查看子助手、会话内提醒、取消任务 | `/agents`、`/tasks`、`/cancel 编号` |
| 新建会话、选择对话、压缩为新会话 | `/clear`、`/resume`、`/compact` |
| 设置[浅色](docs/terminal-light.png)或深色外观、退出 | `/theme light`、`/theme dark`、`/exit` |

## 运行方式与权限

在项目中可以单次调用，并通过 JSON 读取结果。例如已把 ZScode 加入 PATH 时可运行以下命令。

```powershell
ZScode --restricted -p "读 README.md，总结启动步骤" --output-format json
ZScode -p "找出 src 下的工具定义" --tools Read,Glob,Grep --no-session-persistence
ZScode --resume
```

- 默认手动确认编辑。`/permissions acceptEdits` 可在当前会话允许项目内直接编辑，`/permissions default` 恢复确认。命令、联网工具和创建工作树有单独的确认步骤。规划模式与 `/code-review` 限制修改项目的工具。
- `--restricted` 限制为本地只读工具，**模型请求仍会发送给配置的服务**。提交问题、项目指导文件、相关文件片段及工具结果可能进入模型上下文。请仅在有权处理这些内容的目录运行。
- `-p` 适合脚本，省去三个交互工具。需要确认的操作缺少授权会拒绝执行。`--allowedTools` 表示预授权，`--tools` 限制清单，`--disallowedTools` 禁用指定工具。PowerShell 以当前用户权限执行，不提供操作系统级沙箱，请先检查命令。
- `--no-session-persistence` 禁止写会话与报告，项目修改仍然生效。后台任务、定时提醒和子助手仅在当前交互进程存在，退出会话后不再运行。
- 文件读写限定在当前项目内，支持 4 MiB 以内的 UTF-8 文本和 Jupyter v4 笔记本。搜索默认跳过隐藏项、凭证文件和 node_modules。写入已有文件前需要先读取。
- 新建工作树需要已确认的非 C 盘绝对目录，可在仓库根目录 `AGENTS.md` 单独一行写 `ZSCODE_WORKTREE_ROOT=D:\Worktrees\Project`，或设置同名环境变量。两处指定时必须一致。退出时默认保留。仅会移除本次创建、无新提交且干净并经确认的副本，保留分支。

## 设置和编码规范

默认位置是用户目录下的 `.zscode`，可用 `ZSCODE_CONFIG_DIR` 指向另一个绝对路径。

| 文件 | 用途 |
| --- | --- |
| `settings.json` | 当前模型、服务地址、权限、主题和可选的工作树根目录 |
| `coding-rules.md` | 启动时读取的完整编码规范。首次从[随包模板](rules/coding.md)复制，以后保留个人修改，重启生效 |
| `deepseek.dpapi` | Windows 当前用户的加密凭证。换电脑请重新配置 |
| `conversations/`、`reports/` | 按项目区分的对话和本地核查报告 |

主助手和子助手每次请求都会收到完整的个人编码规范。项目可以在根目录加 `AGENTS.md` 或 `ZSCODE.md`。首次启动默认选用 `deepseek-flash`，也可指定 `deepseek-v4-pro`。设置 `ZSCODE_MOTION=0` 可保留像素兔并关闭入场动画。

接入其他服务时，设置 `ZSCODE_BASE_URL`、`ZSCODE_MODEL` 和独立的 `ZSCODE_API_KEY`。服务需支持 `POST /chat/completions`、工具调用与流式响应。地址支持 HTTPS 或本机回环 HTTP。搜索默认为同一服务的 `/v1/tools/search`，可以用 `settings.json` 中的 `searchURL` 指定兼容地址，跨域搜索另用 `ZSCODE_SEARCH_API_KEY`。请勿把密钥写入仓库。

## 从源码运行

准备 Node.js 24.13 或更高、Git、ripgrep 和 PowerShell。源码直接由 Node 加载，可先运行 `node src/cli.ts --doctor`。编译和测试需要安装锁定的开发依赖。

```powershell
npm ci --ignore-scripts
npm run verify
npm start
```

普通测试不使用在线模型，默认跳过公网抓取和真实 Git 工作树两项。完整测试见[验证说明](docs/verification.md)。便携包已包含开发依赖，可以直接用 `.\win-build.cmd` 编译。已验证平台为 Windows x64。

## 代码入口

| 模块 | 职责 |
| --- | --- |
| [cli.ts](src/cli.ts)、[terminal.ts](src/terminal.ts)、[portrait.ts](src/portrait.ts) | 启动、按键、终端排版和像素动画 |
| [config.ts](src/config.ts)、[api.ts](src/api.ts) | 本地配置、凭证读取、模型请求与流式事件 |
| [engine.ts](src/engine.ts)、[schema.ts](src/schema.ts) | 对话循环、工具参数校验、权限、委派、工作流 |
| [files.ts](src/files.ts)、[worktree.ts](src/worktree.ts)、[process.ts](src/process.ts) | 文件回读与修改、搜索、Git 工作树、命令与中止 |
| [network.ts](src/network.ts)、[history.ts](src/history.ts)、[tasks.ts](src/tasks.ts)、[scheduler.ts](src/scheduler.ts) | 网页访问、会话、子助手和进程内定时 |
| [rules](rules)、[tests](tests) | 完整规范、技能和可复现测试 |

[便携包组件说明](docs/components.md)
