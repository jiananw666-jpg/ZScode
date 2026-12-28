# 恣肆 ZScode 4.0.1 验收记录

[逐项结果](verification.json) · [38 个工具及边界](architecture.md) · [交互预览](interaction.md) · [扩展示例](extensions.md)

在 Windows x64 和 WSL 的 Alpine Linux x86_64 上分别完成类型检查、依赖自检和 131 项回归。两次各通过 131 项，失败、取消和跳过均为零。通过清单包含 38 个内置工具和两个样例 MCP 工具。`--tools-list` 报告注册表，`/tools` 报告当前会话实际可用的工具，两者可能不同。

| 环境 | 依赖与实际验证 |
| --- | --- |
| Windows x64 | Node.js 24.14.0、Windows PowerShell 5.1、Git for Windows 2.56.0.windows.4、ripgrep 15.2.0，含 MinGit 的 Bash。验证 Windows 终端键盘、中文路径和最小 PATH 启动。 |
| Alpine Linux 3.23 x86_64，WSL | 隔离目录内的 Node.js 24.24.0、PowerShell 7.5.5、Git 2.52.0、Bash 5.3.3、ripgrep 15.1.0 和 musl 原生依赖。验证源码运行，未制作 Linux 二进制包。 |

## 如何复现

完整回归使用合成项目和可控的本机模型响应，不需要真实账号。测试会在 `.test-home` 下创建样例，单独的 Git 样例会创建和移除临时工作树。公网用例会读取 `https://example.com/`。需要自己的 Git 工作树测试目录时，请先按项目约定指定绝对路径。新建工作树不使用 C 盘。

**Windows**　先进入解压后的 `ZScode`。源码包先运行 `npm ci --ignore-scripts`。便携包可直接执行以下命令。

```powershell
.\ZScode.cmd --doctor
powershell.exe -NoProfile -NonInteractive -File .\scripts\verify.ps1 -WorktreeRoot 'D:\ZScode\.test-home\worktrees' -Web
```

**Linux 源码**　先安装首页列出的系统依赖，确认 `pwsh`、`bash`、`git` 和 `rg` 在 PATH 上。下面的工作树路径使用开发机的 WSL 挂载位置。请按本地约定替换。

```bash
npm ci --ignore-scripts
node src/cli.ts --doctor
export ZSCODE_TEST_WORKTREE_ROOT=/mnt/d/ZScode/.test-home/worktrees
export ZSCODE_TEST_WEB=1
npm run verify
```

没有指定 `ZSCODE_TEST_WORKTREE_ROOT` 或未启用公网访问时，对应用例会明确跳过。完整运行应看到 `notIncluded` 为空，`fail` 和 `skipped` 均为 0。测试名称见 [JSON 清单](verification.json)。

## 检查了哪些容易出错的地方

| 场景 | 核对结果 |
| --- | --- |
| 写入后网络中断 | 连续 500、503 后重试、请求取消和异常退出，回读实际文件、会话及回退点。未完成的模型工具请求不执行。 |
| 并发与恢复 | 四个进程续接同一会话，逐条核对轮次、工具配对和用量。多个进程基于同一个旧版本改同一文件时，只有一个能写入。 |
| 长期记忆和压缩 | 跨会话核验用户、项目、角色、关联主题及开关。超过默认预算的历史分批生成摘要，保留近期问答和原始记录。 |
| 文件操作 | 中文文本、部分读取、冲突、Notebook、PNG 解码、指定 PDF 页、Grep 前后文。回退时遇到后续修改会拒绝覆盖。 |
| 助手和工作流 | 并行和后台任务、追问、取消、依赖循环、计时去重、脚本限制、断点续跑。涉及写入的未知步骤不会自动重放。 |
| 扩展与编辑器 | 本地 stdio、HTTP 和分片 SSE 的 MCP 服务，异步结果、动态清单和断线隔离。真实 TypeScript 语言服务，技能、角色、插件及钩子。 |
| 终端及集成 | 验证开屏期间的首个按键、扩展告警、图像回包超时、缩放、中文标点、引用、命令筛选、草稿与会话恢复。Windows 下通过 ConPTY 运行 CMD 和 PowerShell，重放输出检查旧提示符残留。图像支持和缺失场景使用模拟终端回包。 |

## 在线模型抽样

以下命令会使用单独配置的真实服务额度，按需运行。源码环境可把 `.\vendor\node\node.exe` 换成 `node`。

```powershell
.\vendor\node\node.exe scripts/live-smoke.mjs --full --stream --flash --chat --vision
.\vendor\node\node.exe scripts/live-smoke.mjs --full --stream --chat --agent --web
```

实测 DeepSeek Flash 和 Pro 的主请求都带完整编码规范和 38 个工具定义。两种模型都自主调用 Grep 并返回样例内容。Flash 通过 Read 获取合成图片并识别颜色。Pro 的测试程序另行调用 Agent、ListAgents 和 SendMessage，子助手读文件并在追问时保留信息。程序同时调用真实搜索和网页读取。

38 个内置工具的逐项成功来自工具回归。在线测试只抽查以上场景，模型对其他任务的选择不固定。扩展互操作性使用可控的样例服务验证，其他服务、架构、真实生产负载和断电场景仍需各自验证。
