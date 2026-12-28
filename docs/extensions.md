# 自定义恣肆

[首页](../README.md) · [架构与边界](architecture.md)

以下示例从源码根目录或便携包里的 `ZScode` 目录运行。便携包没有将 Node 加到系统 PATH 时，用 `.\vendor\node\node.exe` 代替 `node`。个人设置默认在用户目录的 `.zscode/settings.json`。请将需要的字段合入现有文件，保留其他个人选项，修改后重新启动。

## 写一个技能

在项目中建立 `.zscode/skills/inspect/SKILL.md`，或放在用户设置目录的 `skills/inspect/SKILL.md`。

```markdown
---
name: inspect
description: 找出测试入口并列出依据
read-only: true
tools: Read, Glob, Grep
---
检查 $ARGUMENTS。列出实际存在的测试命令、定义文件以及未验证的条件。
```

重启后用 `/skills` 查阅，输入 `/inspect package.json`。支持 `$ARGUMENTS`、`$ARGUMENTS[0]` 和 `$0`。文件头只解析单行键值和简单的工具列表。用户技能优先于项目同名项，内置命令保留。直接执行技能时工具列表取交集，不能给自己增加权限。

## 配置子助手

将下文存入 `.zscode/agents/reviewer.md`。项目中定义的角色一律只读，用户设置目录下的 `agents/` 可以自定义其他角色。

```markdown
---
name: reviewer
description: 检查提交前的风险
tools: Read, Glob, Grep
memory: project
read-only: true
---
只报告能从代码中定位的问题。给出路径、受影响行为和最小复现方法。
```

可以要求主助手“用 reviewer 核对刚才的改动，先返回两条有证据的问题”。`Agent` 的 `subagent_type` 选择角色，`name` 可指定别名，`run_in_background` 开启后台，`context` 支持 `isolated` 或 `fork`。用 `SendMessage` 继续同一个助手，`notify_when_idle` 可将追加任务排到忙碌的后台助手后面。用 `/agents` 看状态。匿名自定义角色按角色名关联记忆，有别名时按别名关联。只读助手能读取已启用的记忆，但不能调用写入工具。用户配置示例中的 `memoryScopes` 可进一步限制记忆范围。

## 扩展服务

### MCP

本地可以用仓库内的[回环样例服务](../tests/mcp-fixture.mjs)验证 stdio 握手。已安装 Node 的情况下，在仓库根目录新建 `demo.local.json`，只在本机使用。

```json
{
  "mcpServers": {
    "demo": { "command": "node", "args": ["tests/mcp-fixture.mjs"] }
  }
}
```

```powershell
.\ZScode.cmd --strict-mcp-config --mcp-config .\demo.local.json
```

输入 `/mcp` 应看到服务连接状态，再输入 `/tools` 查找 `mcp__demo__echo` 和 `mcp__demo__wait`。样例使用合成数据。便携环境可以把 `command` 改成包内 `node.exe` 的绝对路径。接入自己的服务时换成对应可执行文件和参数，也可使用 `{"type":"http","url":"https://example.org/mcp"}` 形式的 Streamable HTTP 服务描述，示例域名需替换。外部地址使用 HTTPS，本机回环允许 HTTP。

- 支持显式的 `--mcp-config` 文件或 JSON 字符串，个人设置的 `mcpServers`，以及已加载插件声明的服务。不会自行执行项目根目录下的 `.mcp.json`。以规划模式启动时，确认退出规划后才连接服务。运行中清单刷新失败的服务会下线，用 `/mcp` 查看原因，修复后重启。`--strict-mcp-config` 只连接命令行显式指定的清单。
- 客户端发起 2025-11-25 握手，可协商旧版。支持分页、工具列表变更通知、任务结果和资源调用。连接一个服务失败时可查 `/mcp`，其他服务仍能工作。异步工具须由服务声明任务能力。`McpTaskCheck` 使用 `task_id`，多服务重名时传 `server`，服务支持时可传 `cancel: true`。
- 只对明确提供的服务启用命令、环境、请求头和超时。不要把包含凭证的服务配置加入 Git。未内置远程 OAuth 登录流程、公共市场或全部协议扩展。外部服务返回值必须当作数据处理。

### LSP

内置 JavaScript 和 TypeScript 服务。可要求助手用 `LSP` 查询定义、引用、符号、悬浮信息、实现、调用层级或诊断。输入位置 `line` 和 `character` 从 1 开始。其他语言先在本机安装相应语言服务器，再将其加入设置，例如 `"languageServers": {"py":{"command":"pyright-langserver","args":["--stdio"],"languageId":"python"}}`。第三方语言服务未随包提供。

### 命令钩子和本地插件

只在个人设置或显式加载的插件中声明钩子。下面是 Windows 下阻止 `Write` 的示例，可在独立的测试设置文件中使用。

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Write",
        "hooks": [
          {"type":"command","shell":"PowerShell","command":"Write-Output '{\"decision\":\"block\",\"reason\":\"review required\"}'","timeoutMs":5000}
        ]
      }
    ]
  }
}
```

支持 `SessionStart`、`UserPromptSubmit`、`PreToolUse`、`PostToolUse`、`PostToolUseFailure`、`SubagentStart`、`SubagentStop`、`Stop`、`SessionEnd`。命令从 stdin 读取含事件名、目录和会话编号的 JSON。匹配支持精确名称、`|` 分隔和末尾通配符。前置钩子可以返回 `hookSpecificOutput.updatedInput`，修改后的参数仍需校验和审批。前置拒绝会阻止相应操作，后置通知失败会显示警告，不能撤销已完成的动作。限制模式、只读执行和后台执行不启动命令钩子。

本地插件目录包含 `plugin.json`，最简内容为 `{"name":"quality"}`。可含 `skills/`、`agents/`、`hooks/hooks.json`、`.mcp.json`。用 `--plugin-dir 绝对目录` 一次性加载，或在个人设置中填写 `plugins` 路径数组。用 `/plugins` 检查。插件技能带命名空间，例如 `/quality:inspect`。插件 MCP 命令及参数支持 `$ZSCODE_PLUGIN_ROOT`。钩子和服务可执行本机程序，请先读过内容再启用。

## 编排多步任务

### 不调用模型的任务图

将示例保存为项目里的 `inspect.json`，执行 `/workflows run inspect.json`。前两个只读步骤可以同时跑。最后一步拿到前面读取的文件名，重复检索其中的文本。

```json
{
  "steps": [
    {"id":"doc","tool":"Read","args":{"file_path":"README.md","limit":4},"dependsOn":[]},
    {"id":"files","tool":"Glob","args":{"pattern":"src/*.ts"},"dependsOn":[]},
    {"id":"check","tool":"Grep","args":{"pattern":"ZScode","path":"{{doc.file}}"},"dependsOn":["doc","files"]}
  ]
}
```

SDK 和文件中的每一步都可用对象或 JSON 字符串填写 `args`。省略依赖时默认等待此前步骤。`{{args.name}}` 引用工具传入的参数，`{{步骤编号.字段}}` 引用结果。任务图最多 60 步，显式并发只允许受支持的读取和只读子助手。`/workflows` 查看状态，用 `/workflows resume 编号` 继续。会话恢复后仍可使用。已存储结果可复用，若上次中断时写操作的实际结果未知，检查文件后再决定新任务。

### 需要模型的脚本

将下文作为函数体保存为 `review.js`，执行 `/workflows run review.js`。脚本由本地 WebAssembly 解释器运行，不能直接读取文件、加载模块或访问宿主网络。示例会产生两次子助手请求，后续调用取决于任务执行情况。

```js
phase("并行核对")
const findings = await parallel([
  () => agent("阅读 README.md，列出启动前提", { label: "文档" }),
  () => agent("阅读 package.json，列出实际测试命令", { label: "测试" })
])
log("核对完成", findings.length)
return findings
```

可使用 `args`、`agent`、`parallel`、`pipeline`、`phase`、`log` 和 `return`。`agent` 默认为只读，可用 `schema` 校验常见 JSON 类型、枚举和必填字段。可写任务需单独 `await agent(任务, {mode:"edit"})`，并服从现有权限。脚本续跑会重新解释控制逻辑，按顺序和实际参数校验并复用完成的结果。请避免依赖随机数和当前时钟。

## 在其他程序中使用

### TypeScript / JavaScript

从本仓库根目录运行，将以下内容存成 `example.mjs`。若在已编译的目录上集成，可改成 `./dist/index.js` 导入。

```js
import { openSession } from "./src/index.ts"

const session = await openSession({
  cwd: process.cwd(),
  restricted: true,
  persist: false,
  events: { text: part => process.stdout.write(part) }
})
try {
  await session.turn("当前模型是什么")
  const info = await session.call("Read", { file_path: "README.md", limit: 2 })
  console.log(info.content)
} finally {
  await session.close()
}
```

单次查询用 `query(prompt, options)`，返回文本、会话编号、模型和用量。`openSession` 适合多轮调用，可用 `resume` 恢复，`cancel()` 中断。宿主可以传入 `complete` 适配模型、`events.confirm` 处理审批、`events.ask` 处理问题、`events.event` 接收工具事件、`signal` 传入取消信号。自定义模型必须返回完整消息，宿主仍应校验请求来源和输出内容。

### 逐行 JSON

运行 `ZScode --input-format stream-json --stdio-controls`，每行输入一个 JSON 对象，程序会依次处理任务，并发接收控制消息。首行输出包含会话编号、模型、工具和技能。只发任务可省略 `--stdio-controls`，此时没有确认通道的操作将被拒绝。

```jsonl
{"type":"user","request_id":"job1","content":"当前模型是什么"}
{"type":"control_request","request_id":"q1","request":{"subtype":"status"}}
```

中断当前任务请发送 `{"type":"control_request","request_id":"stop1","request":{"subtype":"interrupt"}}`。程序发起 `can_use_tool` 或 `question` 请求时，回复 `{"type":"control_response","request_id":"收到的请求编号","answer":false}`。授权须明确传入布尔值 `true`，回答问题传非空字符串。超时、关闭输入或中断均不会默认同意。用 `request_id` 区分每个任务的 `delta` 和 `result`，以最终结果确认成功。

## 可选设置

下方示例仅演示格式。价格是虚构样例，每百万 token 计价，使用前请按自己的服务账单填写，模型名要与请求时使用的标识一致。`/cost` 使用当前单价估算整个会话，含子助手和自动摘要。明细缺失、存在未定价模型或没有用量时不显示总价。最终费用以服务商实际结算为准。

```json
{
  "deferTools": true,
  "autoMemoryEnabled": true,
  "autoMemoryCapture": true,
  "memoryScopes": {"reviewer":"project"},
  "autoCompactChars": 360000,
  "pricing": {
    "currency": "CNY",
    "models": {"example-model":{"input":2,"cachedInput":1,"output":5}}
  }
}
```
