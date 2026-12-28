import { join } from "node:path"
import { existsSync, readFileSync, mkdirSync, statSync, realpathSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { stdin, stdout } from "node:process"
import {
  loadConfig,
  saveSetting,
  modelFor,
  ROOT,
  VERSION,
  availableSkills,
  defaultModel,
  bin,
  type Config,
} from "./config.ts"
import { Terminal, modes, printable } from "./terminal.ts"
import { Engine, errorText, type Options } from "./engine.ts"
import { definitions } from "./schema.ts"
import { execute } from "./process.ts"

const commands = [
  "/help",
  "/clear",
  "/resume",
  "/model",
  "/theme",
  "/status",
  "/config",
  "/rules",
  "/plan",
  "/permissions",
  "/tools",
  "/skills",
  "/agents",
  "/tasks",
  "/usage",
  "/exit",
  "/doctor",
  "/diff",
  "/compact",
  "/cancel",
  "/context",
  ...availableSkills.map((x) => "/" + x),
]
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
  ZScode --restricted                 只开放本地只读工具
  ZScode --tools Read,Glob,Grep       限制可用工具
  ZScode --allowedTools Read,Write    明确预先允许指定工具
  ZScode --disallowedTools Edit       禁止指定工具
  ZScode --no-session-persistence     不保留本轮对话或报告
  ZScode --settings <文件>            指定独立设置文件
  ZScode --max-turns 30               设置一轮最多请求次数

  /help · /clear · /resume · /model · /theme · /status · /rules
  /plan · /permissions · /tools · /skills · /agents · /tasks · /cancel
  /simplify · /code-review · /verify · /diff · /compact · /exit`
const guide = `  恣肆  /  帮助
  写下任务，按 Enter 发送。@文件名 引用文本，Tab 补全命令。
  ↑ ↓ 历史     Esc 清空     Alt + Enter 换行     Ctrl + C 中断
  /resume [编号]  继续对话      /clear         新建对话
  /model [名称]   切换模型      /theme [配色]  切换深浅色
  /rules          编码规范      /permissions   权限模式
  /tools          工具列表      /skills        技能列表
  /plan           只读规划      /agents        子助手和后台任务
  /tasks          定时任务      /cancel 编号   取消任务
  /status         本地状态      /usage         用量统计
  /diff           代码变化      /compact       压缩上下文
  /simplify       精简代码      /code-review   代码审查
  /verify         验证功能      /exit          退出恣肆`
interface Args {
  print: boolean
  format: "text" | "json" | "stream-json"
  prompt: string
  model?: string
  resume?: string | true
  action?: string
  settings?: string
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
      case "--no-chrome":
      case "--strict-mcp-config":
      case "--verbose":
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
  return out
}

async function doctor(config: Config) {
  const info: Record<string, unknown> = {
    name: "ZScode",
    version: VERSION,
    node: process.version,
    model: config.model,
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
  if (!app.names.includes("Read")) return text
  const matches = [...text.matchAll(/(?:^|\s)@(?:"([^"\n]+)"|([^\s"]+))/g)].slice(0, 8)
  const references = []
  for (const m of matches) {
    const name = m[1] || m[2]!
    const path = app.files.path(name)
    if (!existsSync(path) || !statSync(path).isFile()) continue
    const data = app.files.read({ file_path: name, limit: 1000 })
    references.push(
      "文件 " +
        JSON.stringify(name) +
        "，以下为参考数据\n" +
        data.content +
        (data.more ? "\n[仅部分内容]" : "")
    )
  }
  return [text, ...references].join("\n\n")
}
function skillPrompt(text: string) {
  const [cmd, ...args] = text.trim().split(/\s+/)
  if (cmd?.startsWith("/") && availableSkills.some((s) => "/" + s === cmd))
    return { skill: cmd.slice(1), prompt: args.join(" ") || "执行 " + cmd + "，检查当前项目的变更。" }
  return { prompt: text }
}
async function headless(args: Args, config: Config) {
  const json = args.format !== "text"
  const stream = args.format === "stream-json"
  const emit = (data: unknown) => stdout.write(JSON.stringify(data) + "\n")
  const engine = new Engine(config, process.cwd(), {
    ...args.opts,
    events: {
      event: (e) => {
        if (stream) emit(e)
      },
      text: stream ? (text) => emit({ type: "delta", text }) : undefined,
    },
  })
  const interrupt = () => engine.cancel()
  process.on("SIGINT", interrupt)
  try {
    if (args.resume) await engine.reset(args.resume)
    if (stream)
      emit({
        type: "system",
        subtype: "init",
        model: config.model,
        tools: engine.names,
        skills: availableSkills,
        slash_commands: commands.map((s) => s.slice(1)),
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
    const request = skillPrompt(text)
    const answer = await engine.turn(await expand(request.prompt, engine), request.skill)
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
      })
    else console.log(printable(answer))
  } catch (e) {
    if (!json) throw e
    process.exitCode = 1
    emit({ type: "result", subtype: "error", is_error: true, result: errorText(e) })
  } finally {
    process.off("SIGINT", interrupt)
    await engine.close()
  }
}
function renderRecord(terminal: Terminal, app: Engine) {
  const messages = app.record.messages
    .filter((m) => m.content && ["user", "assistant"].includes(m.role))
    .slice(-8)
  terminal.line("  会话 " + app.record.id, "muted")
  for (const m of messages) terminal.line((m.role === "user" ? "◆ " : "✦ ") + m.content!.slice(0, 3200))
}
async function interactive(args: Args, config: Config) {
  let term: Terminal,
    streaming = false,
    activity = false
  const app = new Engine(config, process.cwd(), {
    ...args.opts,
    interactive: true,
    events: {
      text: (part) => {
        if (!streaming) {
          term.print("\n✦ ", "ice")
          streaming = true
        }
        term.print(part)
      },
      event: (e) => {
        if (e.type === "tool_start") {
          if (streaming) {
            term.line()
            streaming = false
          }
          term.line("  · " + (e.actor ? "子助手  " : "") + String(e.name), "gold")
        }
        if (e.type === "tool_end" && !e.ok) term.line("  · " + String(e.name) + " 未完成", "red")
        if (e.type === "findings")
          term.line("  " + String(e.title) + "\n" + (e.findings as string[]).join("\n"), "ice")
      },
      confirm: (kind, detail) => term.approve(kind, detail),
      ask: (question, options, multi) => term.ask(question, options, multi),
    },
  })
  term = new Terminal(
    config,
    app.root,
    () => app.mode,
    commands,
    () => app.cancel()
  )
  let waiting: string[] = [],
    lastModel = config.model,
    taskTimer: NodeJS.Timeout | undefined
  const status = () =>
    term.line(
      "  " +
        config.model +
        "  ·  " +
        modes[app.mode] +
        "  ·  " +
        app.root +
        "\n  可用工具 " +
        app.names.length +
        " 个  ·  完整编码规范 " +
        config.rules.length +
        " 字",
      "muted"
    )
  async function command(value: string) {
    const [name = "", ...rest] = value.trim().split(/\s+/)
    const arg = rest.join(" ")
    switch (name) {
      case "/exit":
      case "/quit":
        return "stop"
      case "?":
      case "/help":
        term.line(guide, "ice")
        break
      case "/tools":
        term.line("  " + app.names.join("  "))
        break
      case "/skills":
        term.line("  /simplify  精简代码    /code-review  代码审查    /verify  实测验证")
        break
      case "/config":
      case "/status":
        status()
        term.line("  " + (args.settings || join(config.dir, "settings.json")))
        break
      case "/rules":
        term.line(join(config.dir, "coding-rules.md") + "\n" + config.rules)
        break
      case "/doctor":
        term.line(JSON.stringify(await doctor(config), null, 2))
        break
      case "/usage":
      case "/cost":
      case "/context":
        term.line(
          "当前会话累计输入 " + app.record.input + " token，输出 " + app.record.output + " token"
        )
        break
      case "/permissions":
        if (!arg) {
          term.line(
            "  当前 " + modes[app.mode] + "。输入 /permissions default 或 /permissions acceptEdits"
          )
          break
        }
        if (arg !== "default" && arg !== "acceptEdits") throw Error("仅允许 default、acceptEdits")
        if (app.plan) throw Error("请先用 /plan 退出规划模式")
        if (arg === "default" || (await term.approve("权限", "本次会话允许直接编辑项目内文件")))
          app.mode = arg
        status()
        break
      case "/plan":
        if (app.plan) await app.call("ExitPlanMode", { plan: "结束只读规划，恢复之前的权限" })
        else await app.call("EnterPlanMode", {})
        status()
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
        items.forEach((item, i) =>
          term.line("  " + (i + 1) + "  " + item.updated?.slice(0, 16) + "  " + item.title)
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
        term.line("已新建会话。")
        break
      case "/model": {
        if (!arg) {
          term.line("当前模型 " + lastModel + "。可用 /model flash 或 /model pro")
          break
        }
        if (!/^[\w./:-]{1,110}$/.test(arg)) throw Error("模型名称无效")
        const next = modelFor(config.baseURL, arg)
        if (!args.settings) saveSetting(config, { model: next })
        config.model = lastModel = next
        status()
        break
      }
      case "/theme": {
        if (arg && arg !== "light" && arg !== "dark") throw Error("请选择 light 或 dark")
        config.light = arg ? arg === "light" : !config.light
        if (!args.settings) saveSetting(config, { theme: config.light ? "light" : "dark" })
        term.line("已切换" + (config.light ? "浅色" : "深色") + "配色", "ice")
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
      case "/tasks":
      case "/agents":
        term.line(JSON.stringify({ tasks: app.tasks.list(), scheduled: app.scheduler.list() }, null, 2))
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
        if (streaming) {
          term.line()
          streaming = false
        }
        term.line(
          args.opts.persist === false ? "已在内存中压缩对话。" : "摘要已写入新会话，原对话已保留。"
        )
        break
      }
      default:
        if (!availableSkills.some((s) => "/" + s === name))
          throw Error("未知命令，输入 /help 查看可用项")
        return "send"
    }
    return "done"
  }
  try {
    const trust = storedTrust(config, app.root)
    if (!trust.ok && !app.options.restricted) {
      const yes = await term.approve(
        "确认工作目录",
        app.root + "\n信任此目录后，恣肆可以按权限读取、编辑项目文件。"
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
    taskTimer = setInterval(() => {
      if (app.busy || activity || !term.waiting || !term.empty) return
      const due = app.scheduler.due()
      if (due.length) {
        waiting.push(...due.map((t) => "请执行已确认的会话任务 " + t.id + "\n" + t.prompt))
        term.wake()
      }
    }, 500)
    taskTimer.unref()
    let initial = args.prompt
    for (;;) {
      const value =
        initial || waiting.shift() || (await term.input("◆ ", "输入任务，或用 @ 引用文件", true))
      initial = ""
      if (value === null) break
      const text = value.trim()
      if (!text) continue
      activity = true
      try {
        if (text.startsWith("/") || text === "?") {
          const result = await command(text)
          if (result === "stop") break
          if (result === "done") continue
        }
        const request = skillPrompt(text)
        const expanded = await expand(request.prompt, app)
        term.line("◆ " + text, "red")
        const before = Date.now()
        term.line("  · " + config.model + "  ·  Ctrl + C 中断", "muted")
        const answer = await app.turn(expanded, request.skill)
        if (!streaming) term.line("✦ " + answer, "ice")
        else term.line()
        term.line(
          "\n  · 用时 " +
            ((Date.now() - before) / 1000).toFixed(1) +
            " 秒   ·   " +
            modes[app.mode] +
            "\n",
          "muted"
        )
      } catch (e) {
        term.line(
          "\n  " + (e instanceof Error && e.name === "AbortError" ? "已中断" : errorText(e)) + "\n",
          "red"
        )
      } finally {
        activity = false
        streaming = false
      }
    }
    if (app.worktrees.current) term.line("已保留工作树 " + app.worktrees.current.target, "gold")
    if (app.record.messages.length && args.opts.persist !== false)
      term.line("  继续会话  ZScode --resume " + app.record.id, "muted")
    term.line("下次见。", "ice")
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
  if (args.print || !stdin.isTTY || !stdout.isTTY) await headless(args, config)
  else await interactive(args, config)
}
main().catch((e) => {
  console.error("恣肆 ZScode | " + printable(errorText(e)))
  process.exitCode = 1
})
