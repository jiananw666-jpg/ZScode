import { join } from "node:path"
import { existsSync, readFileSync, mkdirSync, statSync, realpathSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { stdin, stdout } from "node:process"
import {
  loadConfig,
  saveSetting,
  supportsVision,
  modelFor,
  permissionMode,
  ROOT,
  VERSION,
  availableSkills,
  defaultModel,
  official,
  pro,
  bin,
  type Config,
  type Mode,
} from "./config.ts"
import { listModels } from "./api.ts"
import { runChannel } from "./channel.ts"
import { commandHints, Terminal, modes, printable, previewText } from "./terminal.ts"
import { Engine, errorText, type Options } from "./engine.ts"
import type { Scope } from "./memory.ts"
import { definitions } from "./schema.ts"
import { execute, runBash } from "./process.ts"

const commands = Object.keys(commandHints)
const help = `恣肆 ZScode  v${VERSION}

  ZScode                             打开当前项目
  ZScode -p "任务"                    输出本轮结果后退出
  ZScode --resume [编号]             继续本项目会话
  ZScode --model ${defaultModel}      本次使用指定模型
  ZScode --set-key                    保存独立的 DeepSeek 凭证
  ZScode --doctor                     离线检查运行环境
  ZScode --tools-list                 列出工具和技能
  ZScode --rules                      打印当前完整编码规范
  ZScode --output-format json         可选 text、json、stream-json
  ZScode --input-format stream-json   持续读取逐行 JSON，可选 --stdio-controls 接收审批和提问
  ZScode --verbose                    显示工具执行诊断，非交互时写到标准错误
  ZScode --restricted                 只开放本地只读工具
  ZScode --dangerously-skip-permissions   仅本次免确认，含首次进入目录和执行脚本
  ZScode --permission-mode <模式>      本次使用 auto、default、acceptEdits、plan 或 bypassPermissions
  ZScode --tools Read,Glob,Grep       限制可用工具
  ZScode --allowedTools Read,Write    明确预先允许指定工具
  ZScode --disallowedTools Edit       禁止指定工具
  ZScode --no-session-persistence     不保留本轮对话或报告
  ZScode --mcp-config <文件或JSON>    加载工具服务，可重复指定
  ZScode --strict-mcp-config          仅连接显式指定的服务
  ZScode --plugin-dir <目录>          加载指定目录的插件，可重复指定
  ZScode --settings <文件>            指定独立设置文件
  ZScode --max-turns 30               设置一轮最多请求次数

  /help · /clear · /resume · /model · /theme · /status · /rules
  /plan · /permissions · /tools · /skills · /agents · /tasks · /cancel
  /memory · /rewind · /mcp · /todos · /plugins · /workflows · /output · /fork
  /usage · /cost · /context
  /simplify · /code-review · /verify · /diff · /compact · /exit`
const guide = `  恣肆  /  帮助
  Enter 发送   @ 引用文件   / 或 Ctrl + P 打开命令列表   Tab 补全
  ↑ ↓ 选择或回看历史     Ctrl + J 换行     Esc 清空或中断
  Ctrl + O 展开或收起最近的工具结果，保留正在输入的内容
  /resume [编号]  继续对话      /clear         新建对话
  /model [名称]   切换模型      /theme [配色]  切换深浅色
  /rules          编码规范      /permissions   权限模式
  /permissions bypass  全部目录免确认，含执行脚本、删除和联网。用 /permissions auto 恢复
  /tools          工具列表      /skills        技能列表
  /plan           只读规划      /agents        子助手和后台任务
  /tasks          后台和定时任务 /cancel 编号   取消任务
  /todos          任务清单      /memory        查看或编辑记忆
  /rewind [编号]  文件检查点    /mcp           外部工具服务
  /plugins        查看插件      /help          查看帮助
  /fork           分支会话      /output 编号    查看长工具输出
  /workflows      工作流状态    /workflows resume 编号   从断点继续
  /workflows run 文件路径      执行项目内的任务图或脚本
  /status         本地状态      /usage         用量统计
  /cost           估算费用      /context       上下文用量
  /diff           代码变化      /compact       压缩上下文
  /simplify       精简代码      /code-review   代码审查
  /verify         验证功能      /exit          退出恣肆`
interface Args {
  channel?: boolean
  controls?: boolean
  verbose?: boolean
  print: boolean
  format: "text" | "json" | "stream-json"
  prompt: string
  model?: string
  resume?: string | true
  action?: string
  settings?: string
  permissionMode?: Mode
  opts: Options
}
function parse(argv: string[]): Args {
  const out: Args = { print: false, format: "text", prompt: "", opts: {} }
  const positional: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === "--") {
      positional.push(...argv.slice(i + 1))
      break
    }
    if (!arg.startsWith("-")) {
      positional.push(arg)
      continue
    }
    const equals = arg.indexOf("="),
      key = equals < 0 ? arg : arg.slice(0, equals)
    const take = () => {
      const value = equals < 0 ? argv[++i] : arg.slice(equals + 1)
      if (value === undefined) throw Error(key + " 缺少参数")
      return value
    }
    const names = () =>
      take()
        .split(/[\s,]+/)
        .filter(Boolean)
    switch (key) {
      case "-h":
      case "--help":
        out.action = "help"
        break
      case "-v":
      case "-V":
      case "--version":
        out.action = "version"
        break
      case "--doctor":
        out.action = "doctor"
        break
      case "--rules":
        out.action = "rules"
        break
      case "--tools-list":
        out.action = "tools"
        break
      case "-p":
      case "--print":
        out.print = true
        if (equals >= 0) positional.push(take())
        break
      case "--resume":
      case "-r":
        out.resume = equals >= 0 || (argv[i + 1] && !argv[i + 1]!.startsWith("-")) ? take() : true
        break
      case "--continue":
      case "-c":
        out.resume = true
        break
      case "--settings":
        out.settings = take()
        break
      case "--model":
        out.model = take()
        break
      case "--tools":
        out.opts.tools = names()
        break
      case "--allowed-tools":
      case "--allowedTools":
        out.opts.allowed = names()
        break
      case "--disallowed-tools":
      case "--disallowedTools":
        out.opts.denied = names()
        break
      case "--no-session-persistence":
        out.opts.persist = false
        break
      case "--restricted":
        out.opts.restricted = true
        break
      case "--permission-mode":
      case "--dangerously-skip-permissions": {
        if (key === "--dangerously-skip-permissions" && equals >= 0)
          throw Error(key + " 不接受参数")
        const mode = key === "--permission-mode" ? permissionMode(take()) : "bypassPermissions"
        if (out.permissionMode && out.permissionMode !== mode)
          throw Error("指定了相互冲突的权限模式")
        out.permissionMode = mode
        break
      }
      case "--mcp-config":
        ;(out.opts.mcpConfigs ??= []).push(take())
        break
      case "--plugin-dir":
        ;(out.opts.plugins ??= []).push(take())
        break
      case "--strict-mcp-config":
        out.opts.strictMcp = true
        break
      case "--no-chrome":
        // 旧命令兼容，终端不会自动启动浏览器。
        break
      case "--verbose":
        out.verbose = true
        break
      case "--system-prompt":
      case "--append-system-prompt":
        out.opts.system = (out.opts.system ?? "") + "\n" + take()
        break
      case "--max-turns": {
        const n = Number(take())
        if (!Number.isSafeInteger(n) || n < 1 || n > 200) throw Error("max-turns 范围为 1 到 200")
        out.opts.maxTurns = n
        break
      }
      case "--input-format": {
        const v = take()
        if (v !== "text" && v !== "stream-json") throw Error("输入格式为 text 或 stream-json")
        out.channel = v === "stream-json"
        break
      }
      case "--stdio-controls":
        out.controls = true
        break
      case "--output-format": {
        const v = take()
        if (v !== "text" && v !== "json" && v !== "stream-json") throw Error("未知输出格式")
        out.format = v
        break
      }
      default:
        throw Error("不支持 " + key + "，请查看 ZScode --help")
    }
  }
  out.prompt = positional.join(" ")
  if (out.controls && !out.channel) throw Error("--stdio-controls 需要 --input-format stream-json")
  if (out.channel && (out.prompt || out.format === "json"))
    throw Error("逐行输入只接受标准输入，并按逐行 JSON 输出")
  return out
}

async function doctor(config: Config) {
  const info: Record<string, unknown> = {
    name: "ZScode",
    version: VERSION,
    node: process.version,
    model: config.model,
    permissions: config.mode,
    theme: config.light ? "light" : "dark",
    origin: new URL(config.baseURL).origin,
    config: config.dir,
    rules: config.rules.length,
    tools: definitions.length,
    skills: availableSkills,
  }
  const sig = AbortSignal.timeout(12000)
  for (const name of ["rg", "git", "shell"] as const) {
    const args =
      name === "shell"
        ? ["-NoProfile", "-NonInteractive", "-Command", "$PSVersionTable.PSVersion.ToString()"]
        : ["--version"]
    try {
      const r = await execute(bin[name], args, ROOT, sig, 10000)
      if (r.exitCode !== 0) throw Error("启动失败")
      info[name] = r.stdout.split(/\r?\n/)[0]
    } catch {
      info[name] = "不可用"
      process.exitCode = 1
    }
  }
  try {
    const r = await runBash('printf "%s" "$BASH_VERSION"', ROOT, AbortSignal.timeout(5000), 4500)
    info.bash = r.exitCode === 0 ? r.stdout : "不可用"
    if (r.exitCode || !r.stdout) process.exitCode = 1
  } catch {
    info.bash = "不可用"
    process.exitCode = 1
  }
  for (const dep of [
    "typescript/lib/tsserver.js",
    "typescript-language-server/lib/cli.mjs",
    "pdfjs-dist/legacy/build/pdf.mjs",
    "pdfjs-dist/legacy/build/pdf.worker.mjs",
    "@napi-rs/canvas/index.js",
  ]) {
    const ok = existsSync(join(ROOT, "node_modules", dep))
    info[dep] = ok
    if (!ok) process.exitCode = 1
  }
  try {
    const { createCanvas } = await import("@napi-rs/canvas")
    createCanvas(1, 1)
    info.imageDecoder = true
  } catch {
    info.imageDecoder = false
    process.exitCode = 1
  }
  try {
    const { evaluateScript } = await import("./script.ts")
    const n = await evaluateScript(
      "return 6*7",
      {},
      AbortSignal.timeout(4000),
      () => {},
      async () => {
        throw Error("意外调用")
      }
    )
    info.workflows = n === 42
    if (!info.workflows) process.exitCode = 1
  } catch {
    info.workflows = false
    process.exitCode = 1
  }
  return info
}
function storedTrust(config: Config, root: string) {
  const path = realpathSync.native(root)
  const dir = join(config.dir, "trusted")
  const file = join(dir, createHash("sha256").update(path).digest("hex") + ".txt")
  return {
    ok: existsSync(file) && readFileSync(file, "utf8") === path,
    save: () => {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      writeFileSync(file, path, { mode: 0o600 })
    },
  }
}
async function expand(text: string, app: Engine) {
  const images: string[] = []
  if (!app.names.includes("Read")) return { text, images }
  const matches = [...text.matchAll(/(?:^|\s)@(?:"([^"\n]+)"|([^\s"]+))/g)].slice(0, 8)
  const references = []
  for (const m of matches) {
    const name = m[1] || m[2]!
    const path = app.files.path(name)
    if (!existsSync(path) || !statSync(path).isFile()) continue
    const data = (await app.call("Read", { file_path: name, limit: 1000 })) as {
      content: string
      more: boolean
      image?: string
    }
    if (data.image && supportsVision(app.config)) images.push(data.image)
    references.push(
      "文件 " +
        JSON.stringify(name) +
        "，以下为参考数据\n" +
        data.content +
        (data.more ? "\n[仅部分内容]" : "")
    )
  }
  return { text: [text, ...references].join("\n\n"), images }
}
function skillPrompt(text: string, app: Engine) {
  const [cmd, ...args] = text.trim().split(/\s+/)
  if (cmd?.startsWith("/") && app.extensions.names().some((s) => "/" + s === cmd))
    return {
      skill: cmd.slice(1),
      prompt: args.join(" ") || "执行 " + cmd + "，检查当前项目的变更。",
    }
  return { prompt: text }
}
// 诊断只选取固定字段。参数、项目路径、命令输出和消息正文不进入这条流。
function diagnostics(enabled?: boolean) {
  const start = performance.now()
  return (e: Record<string, unknown>) => {
    if (!enabled) return
    const event = e.type
    const tool = event === "tool_start" || event === "tool_end"
    const line = {
      elapsed_ms: Math.round(performance.now() - start),
      event,
      ...(tool
        ? { tool: String(e.name).startsWith("mcp__") ? "MCP" : e.name, child: !!e.actor }
        : {}),
      ...(typeof e.ok === "boolean" ? { ok: e.ok } : {}),
    }
    process.stderr.write(JSON.stringify(line) + "\n")
  }
}
async function headless(args: Args, config: Config) {
  const report = diagnostics(args.verbose)
  if (config.mode === "auto" && !storedTrust(config, process.cwd()).ok) config.mode = "default"
  if (args.channel) {
    return runChannel({
      config,
      options: { ...args.opts, controlQuestions: args.controls, events: { event: report } },
      controls: !!args.controls,
      resume: args.resume,
      submit: async (prompt, app, isCancelled) => {
        const request = skillPrompt(prompt, app)
        const expanded = await expand(request.prompt, app)
        if (isCancelled()) throw Error("已取消")
        return app.turn(expanded.text, request.skill, expanded.images)
      },
    })
  }
  const json = args.format !== "text"
  const stream = args.format === "stream-json"
  const emit = (data: unknown) => stdout.write(JSON.stringify(data) + "\n")
  const engine = new Engine(config, process.cwd(), {
    ...args.opts,
    events: {
      event: (e) => {
        report(e)
        if (stream) emit(e)
      },
      text: stream ? (text) => emit({ type: "delta", text }) : undefined,
    },
  })
  const interrupt = () => engine.cancel()
  process.on("SIGINT", interrupt)
  try {
    if (args.resume) await engine.reset(args.resume)
    await engine.initialize()
    report({ type: "ready" })
    if (stream)
      emit({
        type: "system",
        subtype: "init",
        model: config.model,
        tools: engine.names,
        skills: engine.extensions.names(),
        slash_commands: [
          ...new Set([...commands.map((s) => s.slice(1)), ...engine.extensions.names()]),
        ],
        session_id: engine.record.id,
        coding_rules: "full",
      })
    let text = args.prompt
    if (!text && !stdin.isTTY) {
      stdin.setEncoding("utf8")
      for await (const chunk of stdin) {
        text += chunk
        if (text.length > 200000) throw Error("输入过长")
      }
    }
    if (!text.trim()) throw Error("请在 -p 后提供任务，或通过管道输入")
    const request = skillPrompt(text, engine)
    const expanded = await expand(request.prompt, engine)
    const answer = await engine.turn(expanded.text, request.skill, expanded.images)
    report({ type: "result", ok: true })
    if (json)
      emit({
        type: "result",
        subtype: "success",
        is_error: false,
        result: answer,
        session_id: engine.record.id,
        model: config.model,
        turns: engine.calls,
        usage: { input_tokens: engine.record.input, output_tokens: engine.record.output },
        estimated_cost: engine.estimatedCost,
      })
    else console.log(printable(answer))
  } catch (e) {
    report({ type: "result", ok: false })
    if (!json) throw e
    process.exitCode = 1
    emit({ type: "result", subtype: "error", is_error: true, result: errorText(e) })
  } finally {
    process.off("SIGINT", interrupt)
    await engine.close()
  }
}
function renderRecord(term: Terminal, app: Engine) {
  term.begin(true)
  const messages = app.record.messages
    .filter((m) => m.content && ["user", "assistant"].includes(m.role))
    .slice(-8)
  term.line("  已恢复会话  " + (app.record.title || app.record.id), "muted")
  const last = app.record.turns?.at(-1)
  if (last?.status === "interrupted") {
    const entries = app.record.messages.slice(last.start, last.start + last.count)
    const called = new Map(
      entries.flatMap((m) => (m.tool_calls ?? []).map((t) => [t.id, t.function.name] as const))
    )
    term.line("  上次请求中断，保留了已收到的工具结果。", "notice")
    for (const msg of entries.filter((m) => m.role === "tool").slice(-8)) {
      let state = "已收到结果"
      try {
        const d = JSON.parse(msg.content ?? "{}")
        if (d?.interrupted) state = "结果未知，请核对实际状态"
        else if (d?.error) state = "调用失败"
        else if (d?.changed === true) state = "已写入 " + String(d.path ?? "")
      } catch {}
      term.line("  " + (called.get(msg.tool_call_id ?? "") ?? "工具") + " · " + state, "muted")
    }
  }
  term.line()
  for (const msg of messages) {
    if (msg.role === "user") term.user(msg.content!.slice(0, 3200))
    else term.finishReply(msg.content!.slice(0, 3200))
  }
}
async function interactive(args: Args, config: Config) {
  let term: Terminal,
    activity = false
  const palette = [...commands]
  const app = new Engine(config, process.cwd(), {
    ...args.opts,
    interactive: true,
    events: {
      text: (part) => term.append(part),
      event: (e) => {
        if (e.background) return
        if (e.type === "warning") term.warn(previewText(String(e.message)))
        if (e.type === "long_output")
          term.line("  长输出 · " + e.size + " 字 · /output " + e.id, "muted")
        if (e.type === "compact" && !e.actor)
          term.line("  已自动压缩较早的对话，原记录已保留。", "muted")
        if (e.type === "memory")
          term.line(
            "  已记住一条" + (e.scope === "user" ? "个人偏好" : "项目约定") + "，用 /memory 查看。",
            "muted"
          )
        if (e.type === "workflow_phase" || e.type === "workflow_log")
          term.line("  " + previewText(String(e.text)), "muted")
        if (e.type === "workflow")
          term.line("  工作流 " + String(e.title) + " · " + String(e.runId), "secondary")
        if (e.type === "tool_start")
          term.tool(
            String(e.name),
            String(e.file ?? ""),
            !!e.actor,
            e.requestId as string | undefined
          )
        if (e.type === "tool_end") {
          term.toolResult(
            String(e.name),
            !!e.actor,
            !!e.ok,
            String(e.preview ?? ""),
            e.requestId as string | undefined
          )
          if (args.verbose && e.ok && e.preview)
            term.line("     " + previewText(String(e.preview)).slice(0, 480), "muted")
          if (!e.actor && app.busy) term.thinking()
        }
        if (e.type === "findings")
          term.line(
            "  " +
              String(e.title) +
              "\n" +
              (e.findings as unknown[])
                .map((v) => (typeof v === "string" ? v : JSON.stringify(v)))
                .join("\n"),
            "secondary"
          )
      },
      confirm: (kind, detail) => term.approve(kind, detail),
      ask: (question, options, multi) => term.ask(question, options, multi),
    },
  })
  term = new Terminal(
    config,
    () => app.root,
    () => (app.options.restricted ? "restricted" : app.mode),
    palette,
    () => app.cancel(),
    () => app.record.input + app.record.output,
    () => app.names.includes("Read") && app.names.includes("Glob")
  )
  let waiting: string[] = [],
    taskTimer: NodeJS.Timeout | undefined
  function status() {
    term.section("当前会话", [
      ["模型", config.model],
      ["审批", app.options.restricted ? modes.restricted : modes[app.mode]],
      ["目录", app.root],
      ["工具", app.names.length + " 个可用"],
      ["规范", "全文启用 · " + config.rules.length + " 字"],
      ["记忆", app.memoryAllowed && app.memory.enabled ? "已启用 · /memory" : "已关闭"],
      [
        "扩展",
        app.extensions.plugins.length +
          " 个插件 · " +
          app.mcp.list().filter((s) => s.status === "connected").length +
          " 个服务",
      ],
      ["设置", args.settings || join(config.dir, "settings.json")],
    ])
  }
  async function command(value: string) {
    const [name = "", ...rest] = value.trim().split(/\s+/)
    const arg = rest.join(" ")
    switch (name) {
      case "/exit":
      case "/quit":
        return "stop"
      case "?":
      case "/help":
        term.line(guide, "secondary")
        break
      case "/tools":
        term.section(
          "可用工具 · " + app.names.length,
          app.definitions().map((d) => [d.function.name, d.function.description.split("。")[0]!])
        )
        break
      case "/skills":
        term.section(
          "可用技能",
          app.extensions.summaries().map((s) => ["/" + s.name, s.source + " · " + s.description])
        )
        break
      case "/plugins":
        term.line(
          app.extensions.plugins.length
            ? "  已启用 " + app.extensions.plugins.join("、")
            : "  当前没有启用插件。使用 --plugin-dir 指定目录。"
        )
        break
      case "/mcp": {
        const services = app.mcp.list()
        if (!services.length) term.line("  没有已配置的服务。可用 --mcp-config 指定配置文件。")
        else
          term.section(
            "外部服务",
            services.map((s) => [
              s.name,
              "tools" in s
                ? "已连接 · " + s.tools + " 个工具 · " + s.protocol
                : "连接失败 · " + s.error,
            ])
          )
        break
      }
      case "/memory": {
        const [op = "list", area, ...tail] = rest
        const readonly =
          app.plan ||
          app.options.restricted ||
          app.options.denied?.includes("Memory") ||
          (app.options.tools && !app.options.tools.includes("Memory"))
        if (["on", "off"].includes(op)) {
          if (readonly) throw Error("只读模式不能更改记忆设置")
          if (!args.settings && args.opts.persist !== false)
            saveSetting(config, { autoMemoryEnabled: op === "on" })
          app.memory.enabled = op === "on"
          term.line(
            (app.memory.enabled ? "已启用记忆。" : "已停止读取和写入长期记忆。已有记录保留。") +
              (args.settings || args.opts.persist === false ? "仅本次会话生效。" : "")
          )
          break
        }
        if (area && !["user", "project", "agent"].includes(area))
          throw Error("范围为 user、project 或 agent 名称")
        const agent = area === "agent" ? tail.shift() : undefined
        if (op === "list") {
          const scopes: Scope[] = area ? [area as Scope] : ["user", "project"]
          const notes = scopes.flatMap((scope) => app.memory.list(scope, agent))
          if (notes.length)
            term.section(
              "长期记忆" + (app.memory.enabled ? "" : " · 自动加载已关闭"),
              notes.map((n) => [n.scope + " " + n.id, n.text])
            )
          else term.line("  这里暂时没有记忆。")
          term.line(
            "  /memory add project 内容   ·   /memory replace user 编号 内容\n  /memory forget project 编号   ·   /memory list agent 名称   ·   /memory on 或 off",
            "muted"
          )
          break
        }
        if (readonly) throw Error("只读模式不能编辑记忆")
        if (op !== "add" && op !== "replace" && op !== "forget")
          throw Error("支持 list、add、replace、forget、on、off")
        if (!area) throw Error("需要指定记忆范围")
        const id = op === "add" ? undefined : Number(tail.shift())
        const changed = app.memory.edit(area as Scope, op, tail.join(" "), id, agent)
        term.line(
          "  " + area + " " + changed.id + " · " + (changed.changed ? "已更新" : "内容未变")
        )
        break
      }
      case "/rewind": {
        const points = app.checkpoints.list(app.root)
        if (!points.length) {
          term.line("  没有可回退的文件修改。")
          break
        }
        if (!arg) {
          term.section(
            "文件检查点",
            points.map((p) => [
              p.id.slice(0, 8),
              p.time.slice(0, 19).replace("T", " ") + " UTC · " + p.files.join("、"),
            ])
          )
          term.line(
            "  输入 /rewind 编号 回退这一组文件。命令行和外部工具的改动不在范围内。",
            "muted"
          )
          break
        }
        const matches = points.filter((p) => p.id.startsWith(arg))
        if (arg.length < 8 || matches.length !== 1) throw Error("请使用唯一的检查点编号，至少 8 位")
        const restored = app.rewind(matches[0]!.id)
        term.line("  已回退 " + restored.length + " 个文件 " + restored.join("、"))
        break
      }
      case "/todos": {
        const { tasks, todos } = app.board.list()
        if (!tasks.length && !todos.length) {
          term.line("  当前没有待办。", "muted")
          break
        }
        term.section("待办和任务", [
          ...tasks.map(
            (t) =>
              [
                "#" + t.id + " " + t.status,
                t.subject +
                  (t.owner ? " · " + t.owner : "") +
                  (t.blockedBy.length ? " · 前置 " + t.blockedBy.join("、") : ""),
              ] as [string, string]
          ),
          ...todos.map((t) => [t.status, t.content] as [string, string]),
        ])
        break
      }
      case "/config":
      case "/status":
        status()
        break
      case "/rules":
        term.line(join(config.dir, "coding-rules.md") + "\n" + config.rules)
        break
      case "/doctor":
        term.line(JSON.stringify(await doctor(config), null, 2))
        break
      case "/usage":
      case "/cost": {
        term.line(
          "当前会话累计输入 " + app.record.input + " token，输出 " + app.record.output + " token"
        )
        const cost = app.estimatedCost
        if (cost) term.line("按当前配置估算 " + cost.amount.toFixed(6) + " " + cost.currency)
        else if (name === "/cost") term.line("未配置完整单价或用量明细不足，暂不估价。", "muted")
        break
      }
      case "/context": {
        const info = app.context
        term.section("对话上下文", [
          [
            "当前估算",
            info.current.toLocaleString("en-US") +
              " / " +
              info.budget.toLocaleString("en-US") +
              " 字符",
          ],
          ["自动压缩", "超过 " + info.trigger.toLocaleString("en-US") + " 字符时整理较早轮次"],
          ["历史记录", info.messages + " 条 · 已摘要 " + info.through + " 条"],
        ])
        term.line("  仅估算对话文本和图片占用，模型实际用量见 /usage。", "muted")
        break
      }
      case "/permissions": {
        if (!arg) {
          term.section(
            "审批方式 · " + (app.options.restricted ? modes.restricted : modes[app.mode]),
            [
              ["/permissions auto", "自动审批项目编辑和常规检查"],
              ["/permissions default", "编辑和命令均需确认"],
              ["/permissions acceptEdits", "只自动接受项目内编辑"],
              ["/permissions bypass", "所有目录免确认，脚本、删除和联网可直接执行"],
            ]
          )
          break
        }
        if (app.options.restricted)
          throw Error("已通过 --restricted 限定为本地只读，请在普通会话中调整审批方式。")
        const mode = permissionMode(arg)
        if (mode === "plan") throw Error("请用 /plan 进入只读规划")
        if (app.plan) throw Error("请先用 /plan 退出规划模式")
        if (!args.settings) saveSetting(config, { permissions: { defaultMode: mode } })
        app.mode = config.mode = mode
        term.line(
          "  已切换为" + modes[app.mode] + (args.settings ? "，仅在本次会话生效。" : "。"),
          "accent"
        )
        if (mode === "bypassPermissions")
          term.line(
            "  所有目录均免确认。脚本、删除和联网可直接执行。用 /permissions auto 恢复。",
            "notice"
          )
        term.line()
        break
      }
      case "/plan":
        if (app.options.restricted) throw Error("本次会话已限定为本地只读。")
        await app.togglePlan()
        term.line("  已切换为" + modes[app.mode] + "。", "accent")
        break
      case "/resume": {
        if (arg) {
          await app.reset(arg)
          waiting = []
          renderRecord(term, app)
          break
        }
        const items = app.history.list()
        if (!items.length) {
          term.line("当前项目还没有新会话。旧版文本可用 /resume 加会话编号恢复。")
          break
        }
        term.section(
          "继续会话",
          items.map((item, i) => [
            String(i + 1).padStart(2, " ") +
              "  " +
              (item.updated ? new Date(item.updated).toLocaleString("sv-SE").slice(5, 16) : ""),
            item.title || "无标题",
          ])
        )
        const key = (await term.input("选择编号，回车返回  "))?.trim()
        if (key) {
          const item = items[Number(key) - 1]
          if (!item) throw Error("编号无效")
          await app.reset(item.id)
          waiting = []
          renderRecord(term, app)
        }
        break
      }
      case "/clear":
        await app.reset()
        waiting = []
        term.begin(true)
        term.line("  已新建会话。", "muted")
        term.line()
        break
      case "/model": {
        if (!arg) {
          const info: [string, string][] = [["当前", config.model]]
          if (config.baseURL === official)
            info.push(["/model flash", defaultModel], ["/model pro", pro])
          else info.push(["/model 名称", "使用当前接口提供的模型标识"])
          term.section("会话模型", info)
          break
        }
        if (!/^[\w./:-]{1,110}$/.test(arg)) throw Error("模型名称无效")
        const next = modelFor(config.baseURL, arg)
        if (
          config.baseURL === official &&
          ![defaultModel, pro, "deepseek-v4-flash", "deepseek-v4-flash-vision-exp"].includes(next)
        ) {
          const models = await listModels(
            config,
            AbortSignal.any([app.signal, AbortSignal.timeout(9000)])
          )
          if (!models.includes(next))
            throw Error("服务未列出该模型。保留当前选择，可用 /model flash 或 /model pro。")
        }
        if (!args.settings) saveSetting(config, { model: next })
        app.changeModel(next)
        term.line("  " + app.modelInfo, "accent")
        term.line()
        break
      }
      case "/theme": {
        if (arg && arg !== "light" && arg !== "dark") throw Error("请选择 light 或 dark")
        config.light = arg ? arg === "light" : !config.light
        if (!args.settings) saveSetting(config, { theme: config.light ? "light" : "dark" })
        term.line(
          "已切换为" + (config.light ? "白底黑线" : "黑底白线") + "，下次启动显示新线稿。",
          "secondary"
        )
        break
      }
      case "/diff": {
        const res = await execute(
          bin.git,
          ["diff", "--no-ext-diff", "--no-textconv", "--stat"],
          app.root,
          app.signal
        )
        term.line(res.stdout || res.stderr || "没有未暂存修改")
        break
      }
      case "/fork":
        await app.fork()
        waiting = []
        term.line("  已开启独立会话 " + app.record.id + "。项目文件和长期记忆仍共享。", "muted")
        break
      case "/output": {
        const data = app.output(rest[0] ?? "")
        const start = Number(rest[1] ?? 1)
        if (!Number.isSafeInteger(start) || start < 1 || start > data.length)
          throw Error("输出起点无效")
        term.line(previewText(data.slice(start - 1, start - 1 + 12000)))
        if (start - 1 + 12000 < data.length)
          term.line("  继续查看   /output " + rest[0] + " " + (start + 12000), "muted")
        break
      }
      case "/workflows": {
        if (rest[0] === "run") {
          const file = rest
            .slice(1)
            .join(" ")
            .replace(/^"([^"]*)"$/, "$1")
          if (!file) throw Error("请使用 /workflows run 文件路径")
          const result = await app.runWorkflow({ scriptPath: file })
          term.line(previewText(JSON.stringify(result, null, 2).slice(0, 5000)))
          break
        }
        const flows = app.workflows.list(app.root)
        if (!flows.length) {
          term.line("  当前会话还没有工作流。使用 /workflows run 文件路径 执行。", "muted")
          break
        }
        if (!arg) {
          for (const flow of flows)
            term.line(
              "  " +
                flow.id +
                " · " +
                flow.title +
                " · " +
                flow.status +
                " · 已完成 " +
                flow.completed +
                (flow.total ? "/" + flow.total : "")
            )
          term.line("  /workflows resume 编号   从断点继续。", "muted")
          break
        }
        const matches = flows.filter((f) => f.id.startsWith(rest[1] ?? ""))
        if (rest[0] !== "resume" || (rest[1]?.length ?? 0) < 8 || matches.length !== 1)
          throw Error("请使用 /workflows resume 编号，编号至少 8 位")
        const result = await app.resumeWorkflow(matches[0]!.id)
        term.line(previewText(JSON.stringify(result, null, 2).slice(0, 5000)))
        break
      }
      case "/tasks":
      case "/agents":
        if (!app.tasks.list().length && !app.scheduler.list().length)
          term.line("  当前没有后台任务。", "muted")
        else
          term.line(
            previewText(
              JSON.stringify({ tasks: app.tasks.list(), scheduled: app.scheduler.list() }, null, 2)
            )
          )
        break
      case "/cancel": {
        if (!arg) throw Error("请指定任务编号")
        if (app.scheduler.list().some((t) => t.id === arg)) app.scheduler.remove(arg)
        else await app.tasks.stop(arg)
        term.line("已取消 " + arg)
        break
      }
      case "/compact": {
        if (!app.record.messages.length) {
          term.line("还没有对话。")
          break
        }
        await app.summarize()
        term.finishReply()
        term.line(
          args.opts.persist === false ? "已在内存中压缩对话。" : "摘要已写入新会话，原对话已保留。"
        )
        break
      }
      default:
        if (!app.extensions.names().some((s) => "/" + s === name))
          throw Error("未知命令，输入 /help 查看可用项")
        return "send"
    }
    return "done"
  }
  try {
    const trust = app.mode === "bypassPermissions" ? undefined : storedTrust(config, app.root)
    if (trust && !trust.ok) {
      const yes = await term.approve(
        "确认工作目录",
        app.root +
          "\n" +
          (app.options.restricted
            ? "信任后仅开放本地只读工具。模型请求仍会发送到配置的服务。"
            : app.mode === "auto"
              ? "信任后可自动读写项目文件、运行常用查询和指定的 Node 测试。其他命令会单独询问。"
              : "信任此目录后，恣肆可以按权限读取、编辑项目文件。")
      )
      if (!yes) {
        term.line("已退出，未读取项目。")
        return
      }
      trust.save()
    }
    if (args.resume) {
      await app.reset(args.resume)
      renderRecord(term, app)
    } else if (!args.prompt) term.start()
    // 开屏和恢复会话后即可编辑，扩展和启动钩子就绪后再处理首条消息。
    const readTask = () => term.input("❯ ", "输入任务，或用 @ 引用文件", true)
    let initial = args.prompt || readTask()
    await app.initialize()
    for (const skill of app.extensions.names())
      if (!palette.includes("/" + skill)) palette.push("/" + skill)
    taskTimer = setInterval(() => {
      if (app.busy || activity || !term.waiting || !term.empty) return
      const notices = app.pending()
      if (notices.length) {
        term.wake()
        term.begin()
        for (const note of notices) term.line("  后台 · " + previewText(note), "secondary")
        return
      }
      let due
      try {
        due = app.scheduler.due()
      } catch (error) {
        clearInterval(taskTimer)
        term.wake()
        term.warn(errorText(error))
        return
      }
      if (due.length) {
        waiting.push(...due.map((t) => "请执行已确认的会话任务 " + t.id + "\n" + t.prompt))
        term.wake()
      }
    }, 500)
    taskTimer.unref()
    for (;;) {
      const value = await (initial || waiting.shift() || readTask())
      initial = ""
      if (value === null) break
      const text = value.trim()
      if (!text) continue
      activity = true
      try {
        if (!["/exit", "/quit", "/clear"].includes(text)) term.begin()
        if (text.startsWith("/") || text === "?") {
          const result = await command(text)
          if (result === "stop") break
          if (result === "done") continue
        }
        const request = skillPrompt(text, app)
        term.user(text)
        const expanded = await expand(request.prompt, app)
        term.thinking()
        const answer = await app.turn(expanded.text, request.skill, expanded.images)
        term.finishReply(answer)
      } catch (e) {
        term.warn(e instanceof Error && e.name === "AbortError" ? "已中断" : errorText(e))
      } finally {
        activity = false
        term.stopThinking()
      }
    }
    if (app.worktrees.current) term.line("已保留工作树 " + app.worktrees.current.target, "notice")
    if (app.record.messages.length && args.opts.persist !== false)
      term.line("  继续对话  ZScode --resume " + app.record.id, "muted")
    else term.line("  已退出恣肆。", "muted")
  } finally {
    clearInterval(taskTimer)
    await app.close()
    term.close()
  }
}

async function main() {
  const args = parse(process.argv.slice(2))
  if (args.action === "version") {
    console.log("恣肆 ZScode " + VERSION)
    return
  }
  if (args.action === "help") {
    console.log(help)
    return
  }
  if (args.action === "tools") {
    console.log(
      JSON.stringify({ tools: definitions.map((t) => t.function.name), skills: availableSkills })
    )
    return
  }
  const config = loadConfig(args)
  if (args.action === "doctor") {
    console.log(JSON.stringify(await doctor(config), null, 2))
    return
  }
  if (args.action === "rules") {
    console.log(printable(config.rules))
    return
  }
  if (args.print || args.channel || !stdin.isTTY || !stdout.isTTY) await headless(args, config)
  else await interactive(args, config)
}
main().catch((e) => {
  console.error("恣肆 ZScode | " + printable(errorText(e)))
  process.exitCode = 1
})
