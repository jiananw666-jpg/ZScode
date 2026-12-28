import { emitKeypressEvents, type Key } from "node:readline"
import { stripVTControlCharacters } from "node:util"
import {
  fileToken,
  filterCommands,
  insertFile,
  listFiles,
  type Menu,
} from "./terminal-completion.ts"
import { entrance, lineRows, canDraw, createDrawing } from "./portrait.ts"
import {
  VERSION,
  modelLabel,
  official,
  defaultModel,
  pro,
  type Config,
  type Mode,
} from "./config.ts"

const CSI = "\x1b[",
  reset = CSI + "0m"
const foreground = (hex: string, bg = false) => {
  const c = Number.parseInt(hex.slice(1), 16)
  return CSI + (bg ? 48 : 38) + ";2;" + (c >> 16) + ";" + ((c >> 8) & 255) + ";" + (c & 255) + "m"
}
const segments = new Intl.Segmenter("zh", { granularity: "grapheme" })
const chars = (t: string) => Array.from(segments.segment(t), (s) => s.segment)
function size(char: string) {
  const n = char.codePointAt(0) ?? 0
  if (!n || n === 0xfe0f || n === 0x200d) return 0
  if (
    (n >= 0x1100 && n <= 0x115f) ||
    (n >= 0x2e80 && n <= 0xa4cf) ||
    (n >= 0xac00 && n <= 0xd7a3) ||
    (n >= 0xf900 && n <= 0xfaff) ||
    (n >= 0xfe10 && n <= 0xfe6f) ||
    (n >= 0xff01 && n <= 0xff60) ||
    (n >= 0x1f000 && n <= 0x1faff) ||
    (n >= 0x20000 && n <= 0x3fffd) ||
    char.includes("\ufe0f")
  )
    return 2
  return 1
}
export function printable(s: string) {
  return stripVTControlCharacters(s.replace(/\r\n/g, "\n")).replace(
    /[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,
    " "
  )
}
// 仅对终端的工具摘要隐藏常见凭证，审批时仍能核对完整命令。
export function previewText(s: string) {
  return printable(s)
    .replace(/\b(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{12,}|github_pat_[\w-]{12,})/gi, "…")
    .replace(/(\bBearer\s+)[^\s'"]+/gi, "$1…")
    .replace(
      /((?:password|passwd|secret|token|api[_-]?key|authorization|cookie)["']?\s*[:=]\s*).*/gi,
      "$1…"
    )
}
export const width = (s: string) => chars(printable(s)).reduce((acc, c) => acc + size(c), 0)
function truncate(text: string, n: number, tail = false) {
  if (n < 1) return ""
  const a = chars(printable(text).replaceAll("\n", " "))
  if (a.reduce((count, c) => count + size(c), 0) <= n) return a.join("")
  let result = "",
    left = n - 1
  for (const x of tail ? a.reverse() : a) {
    left -= size(x)
    if (left < 0) break
    result = tail ? x + result : result + x
  }
  if (tail) {
    const sep = result.search(/[\\/]/)
    if (sep > 0 && sep < result.length - 1) result = result.slice(sep)
  }
  return tail ? "…" + result : result + "…"
}
export function palette(light: boolean) {
  return light
    ? {
        strong: "#171717",
        secondary: "#333333",
        notice: "#414141",
        muted: "#606060",
        border: "#b9b9b9",
        body: "#141414",
        accent: "#202020",
        band: "#eeeeee",
        menu: "#dddddd",
      }
    : {
        strong: "#fafafa",
        secondary: "#d9d9d9",
        notice: "#c0c0c0",
        muted: "#aaaaaa",
        border: "#505050",
        body: "#f4f4f4",
        accent: "#ffffff",
        band: "#222222",
        menu: "#3c3c3c",
      }
}
type Color = keyof ReturnType<typeof palette>
function ink(config: Config, plain: boolean) {
  const colors = palette(config.light)
  return (s: string, c: Color, bold = false, background?: Color) => {
    if (!s || plain) return s
    // 无底色的文字继承终端前景。反差由终端主题决定，避免在白底上写白字。
    const color = background
      ? foreground(colors[background], true) + foreground(colors[c])
      : c === "border"
        ? foreground("#777777")
        : c === "muted"
          ? CSI + "2m"
          : CSI + "39m"
    return color + (bold ? CSI + "1m" : "") + s + reset
  }
}
export function deskSize(columns: number, rows: number, plain: boolean) {
  if (plain || columns < 44 || rows < 12) return "text"
  return columns < 88 || rows < 28 ? "mini" : "full"
}

export function arrangement(columns: number, rows: number, plain = false) {
  const mode = deskSize(columns, rows, plain)
  const stacked = columns < 50 || rows < 18
  const height =
    mode === "text"
      ? 3
      : Math.min(14, rows - 7, Math.floor((columns - (columns < 66 ? 30 : 34)) / 1.66))
  const figure = stacked || mode === "text" ? 0 : Math.ceil(height * 1.66)
  const gap = figure ? (columns >= 66 ? 4 : 3) : 0
  const info = Math.min(figure ? 43 : 36, columns - figure - gap - 5)
  const margin = columns >= 66 ? 2 : 1
  return {
    height: figure ? height : Math.max(3, Math.min(10, rows - 6)),
    figure,
    gap,
    info,
    margin,
  }
}

export function welcome(
  config: Config,
  path: string,
  columns: number,
  rows: number,
  plain: boolean,
  frame = entrance.length - 1,
  graphicRows = 0,
  status: Mode | "restricted" = config.mode
) {
  const p = ink(config, plain),
    cap = Math.max(1, columns - 1)
  const name = "恣肆 ZScode"
  if (deskSize(columns, rows, plain) === "text")
    return [
      p(truncate(name + "  v" + VERSION, cap), "body", true),
      p(truncate(path, cap, true), "muted"),
      truncate(modelLabel(config.model) + "  ·  " + modes[status], cap),
    ]
  const { height, figure, gap, info: n, margin } = arrangement(columns, rows)
  const heading = p(name, "strong", true) + p("  v" + VERSION, "muted")
  if (!graphicRows || !figure) {
    const mark = lineRows(7, 4, frame)
    const available = cap - 13
    const broad = available >= 50
    const actions = broad
      ? p("/resume", "body", true) +
        p(" 继续会话    ", "muted") +
        p("Ctrl+P", "body", true) +
        p(" 命令    ", "muted") +
        p("Ctrl+J", "body", true) +
        p(" 换行", "muted")
      : p("/resume", "body") + p(" 继续   ", "muted") + p("Ctrl+P", "body") + p(" 命令", "muted")
    const info = [heading, p(truncate(path, Math.min(43, available), true), "muted"), "", actions]
    return mark.map((row, i) => "  " + p(row, "strong") + "   " + info[i])
  }
  const hint = (key: string, desc: string) => p(key.padEnd(10), "body", true) + p(desc, "muted")
  const info = [
    ...Array<string>(graphicRows).fill(""),
    p("ZScode  v" + VERSION, "muted"),
    p(truncate(path, n, true), "body"),
    "",
    hint("/resume", "继续会话"),
    hint("Ctrl+P", "选择命令"),
    ...(n >= 25 ? [hint("@", "引用文件")] : []),
  ]
  const offset = Math.max(0, Math.floor((height - info.length) / 2))
  return Array.from(
    { length: height },
    (_, i) => " ".repeat(margin + figure + gap) + (info[i - offset] ?? "")
  )
}

export function startLayout(
  config: Config,
  path: string,
  columns: number,
  rows: number,
  plain: boolean,
  graphics: boolean,
  status: Mode | "restricted" = config.mode
) {
  const { figure, height, margin, gap, info } = arrangement(columns, rows, plain)
  let art: ReturnType<typeof createDrawing> | undefined
  if (figure && graphics && !plain) {
    try {
      art = createDrawing(height, figure, info, config.light)
    } catch {
      /* 缺少线稿时使用字符轮廓。 */
    }
  }
  const layout = welcome(
    config,
    path,
    columns,
    rows,
    plain,
    entrance.length - 1,
    art?.titleRows,
    status
  )
  const top = rows >= layout.length + 7 ? 2 : 1
  const titleRow = layout.findIndex((row) => printable(row).trim() === "ZScode  v" + VERSION)
  return {
    top,
    bottom: top + layout.length,
    frame(i: number, full: boolean) {
      if (art && titleRow >= art.titleRows) {
        const header = full
          ? layout.map((row, k) => move(top + k) + row + erase).join("") +
            move(top + titleRow - art.titleRows, margin + figure + gap + 1) +
            art.heading
          : ""
        return header + art.frame(i, full, top, margin + 1)
      }
      const lines = welcome(config, path, columns, rows, plain, i, 0, status)
      return lines.map((row, k) => move(top + k) + row + erase).join("")
    },
  }
}

export const modes: Record<Mode | "restricted", string> = {
  restricted: "本地只读",
  default: "手动审批",
  auto: "自动审批",
  bypassPermissions: "免确认",
  acceptEdits: "自动编辑",
  plan: "只读规划",
}
export const commandHints: Record<string, string> = {
  "/model": "查看或切换模型",
  "/resume": "继续之前的会话",
  "/clear": "新建会话",
  "/plan": "切换只读规划",
  "/permissions": "调整审批方式",
  "/help": "查看全部命令和快捷键",
  "/tools": "查看可用工具",
  "/theme": "切换深浅色",
  "/status": "查看当前配置",
  "/config": "查看配置位置",
  "/rules": "查看完整编码规范",
  "/skills": "列出可用技能",
  "/agents": "查看子助手",
  "/tasks": "查看后台任务",
  "/workflows": "运行、查看或继续工作流",
  "/output": "按编号查看长工具输出",
  "/fork": "从当前对话开启独立分支",
  "/memory": "查看和管理记忆",
  "/rewind": "查看检查点和回退文件",
  "/mcp": "查看外部工具服务",
  "/todos": "查看待办事项",
  "/plugins": "查看插件",
  "/usage": "查看会话用量",
  "/cost": "查看按配置单价估算的费用",
  "/exit": "退出恣肆",
  "/doctor": "检查本地环境",
  "/diff": "查看文件变动",
  "/compact": "压缩会话上下文",
  "/cancel": "取消指定任务",
  "/context": "查看上下文用量",
  "/simplify": "精简代码",
  "/code-review": "只读审查代码",
  "/verify": "验证功能",
}
const secondHints: Record<string, string> = {
  "/permissions auto": "自动审批编辑和常规检查",
  "/permissions default": "手动审批",
  "/permissions acceptEdits": "自动接受编辑",
  "/permissions bypass": "所有目录免确认，含脚本与联网",
  "/model flash": defaultModel,
  "/model pro": pro,
  "/theme dark": "深色终端",
  "/theme light": "浅色终端",
  "/memory list": "查看长期记忆",
  "/memory add": "添加偏好或约定",
  "/memory replace": "纠正一条记忆",
  "/memory forget": "按编号删除记忆",
  "/memory off": "关闭记忆",
  "/memory on": "重新启用记忆",
  "/workflows run": "执行项目内的任务图或脚本",
  "/workflows resume": "继续指定工作流",
}
const localHints = Object.fromEntries(
  Object.entries(secondHints).filter(([name]) => !name.startsWith("/model "))
)
const move = (row: number, col = 1) => CSI + row + ";" + col + "H"
const up = (n: number) => (n > 0 ? CSI + n + "A" : "")
const hideCursor = CSI + "?25l",
  showCursor = CSI + "?25h",
  erase = CSI + "K",
  next = "\r\n"
function fill(left: string, right: string, cap: number) {
  const blank = cap - width(left) - width(right)
  return blank >= 2 ? left + " ".repeat(blank) + right : left
}
export function wrap(text: string, cap: number) {
  const lines: string[] = []
  let now = "",
    x = 0
  for (const ch of chars(printable(text))) {
    const sizeOf = size(ch)
    if (ch === "\n" || (x + sizeOf > cap && x)) {
      lines.push(now)
      now = ""
      x = 0
      if (ch === "\n") continue
    }
    now += ch
    x += sizeOf
  }
  lines.push(now)
  return lines
}

export function topBanner(config: Config, root: string, cols: number, plain: boolean) {
  const p = ink(config, plain),
    cap = Math.max(1, cols - 1)
  const title = "恣肆 ZScode"
  if (cols < 46 || plain)
    return [
      p(truncate(title + "  v" + VERSION, cap), "body", true),
      p(truncate(root, cap, true), "muted"),
    ]
  const left =
    " " +
    p(title, "body", true) +
    p("   /   ", "border") +
    p(truncate(root, Math.min(cap - 31, 43), true), "muted")
  return [fill(left, p("v" + VERSION + "  ", "muted"), cap), p("─".repeat(cap), "border")]
}
type Pending = {
  resolve: (line: string | null) => void
  label: string
  placeholder: string
  main: boolean
}
export function editorLayout(editor: string[], caret: number, cap: number, maxRows: number) {
  const widthLimit = Math.max(2, cap)
  const lines = [""]
  let x = 0,
    column = 0,
    row = 0
  for (let i = 0; i <= editor.length; i++) {
    const c = editor[i] ?? ""
    if ((c !== "\n" && x + size(c) > widthLimit) || (x >= widthLimit && i === caret && !c)) {
      lines.push("")
      x = 0
    }
    if (i === caret) {
      row = lines.length - 1
      column = x
    }
    if (c === "\n") {
      lines.push("")
      x = 0
    } else {
      lines[lines.length - 1] += c
      x += size(c)
    }
  }
  const from = Math.max(0, Math.min(row - Math.floor(maxRows / 2), lines.length - maxRows))
  return { lines: lines.slice(from, from + maxRows), row: row - from, column }
}
interface ToolEntry {
  requestId?: string
  name: string
  label: string
  item: string
  started: number
  duration?: number
  ok?: boolean
  result: string
}

const toolLabel: Record<string, string> = {
  Read: "读取",
  Write: "写入",
  Edit: "编辑",
  Glob: "查找",
  Grep: "搜索",
  PowerShell: "运行",
  WebSearch: "联网搜索",
  WebFetch: "读取网页",
  Agent: "子助手",
  Workflow: "工作流",
  AskUserQuestion: "询问",
  NotebookEdit: "编辑笔记本",
  Bash: "运行 Bash",
  Monitor: "监听",
  Memory: "记忆",
  ToolSearch: "查找工具",
  TaskCreate: "创建任务",
  TaskGet: "读取任务",
  TaskList: "列出任务",
  TaskUpdate: "更新任务",
  TodoWrite: "整理待办",
  TaskStop: "停止任务",
  ListAgents: "查看助手",
  SendMessage: "继续委派",
  LSP: "代码分析",
  McpTaskCheck: "检查外部任务",
  ListMcpResourcesTool: "列出资源",
  ReadMcpResourceTool: "读取资源",
  Skill: "加载技能",
  ReportFindings: "核查结果",
  CronCreate: "添加定时任务",
  CronList: "查看定时任务",
  CronDelete: "移除定时任务",
  ScheduleWakeup: "设置唤醒",
  EnterPlanMode: "进入规划",
  ExitPlanMode: "退出规划",
  EnterWorktree: "进入工作树",
  ExitWorktree: "退出工作树",
}
function duration(ms: number) {
  return ms < 1000 ? ms + " ms" : (ms / 1000).toFixed(1) + " s"
}
export class Terminal {
  private config: Config
  private plain: boolean
  private timers: NodeJS.Timeout[] = []
  private pending?: Pending
  private active = false
  private editor: string[] = []
  private caret = 0
  private frame = 0
  private root: () => string
  private past: string[] = []
  private offset = 0
  private scratch = ""
  private status: () => Mode | "restricted"
  private commands: string[]
  private paste: string | null = null
  private interrupted: () => void
  private closed = false
  private selection = 0
  private cursorColumn = 1
  private cursorRow = 1
  private priorTop = 0
  private priorHeight = 0
  private recent: string[] = []
  private beforeResize?: string[]
  private intro = false
  private started = false
  private layout?: ReturnType<typeof startLayout>
  private pulse?: NodeJS.Timeout
  private pulseVisible = false
  private fileAccess: () => boolean
  private files?: {
    root: string
    directory: string
    controller: AbortController
    data?: Awaited<ReturnType<typeof listFiles>>
    error?: string
  }
  private dismissed = false
  private detailIndex = 0
  private detailScroll = 0
  private detailOpen = false
  private lastTools: ToolEntry[] = []
  private tokenCount: () => number
  private part = ""
  private continuing = false
  private formatted = false
  private replying = false
  private toolOutput = false
  private code = false
  constructor(
    config: Config,
    root: () => string,
    status: () => Mode | "restricted",
    commands: string[],
    cancel: () => void,
    tokenCount: () => number = () => 0,
    // 兼容旧入口。有工具筛选时，只有入口明确允许才展示文件名。
    fileAccess: () => boolean = () =>
      !process.argv.some((s) => /^--(?:tools|disallowedTools|disallowed-tools)(?:=|$)/.test(s))
  ) {
    this.config = config
    this.root = root
    this.plain =
      process.env.NO_COLOR !== undefined ||
      process.env.TERM === "dumb" ||
      process.env.ZSCODE_READER === "1"
    this.status = status
    this.commands = commands
    this.interrupted = cancel
    this.tokenCount = tokenCount
    this.fileAccess = fileAccess
    emitKeypressEvents(process.stdin)
    process.stdin.setRawMode(true)
    process.stdin.on("keypress", this.keypress)
    process.stdin.on("end", this.end)
    process.stdout.on("resize", this.resize)
    process.stdin.resume()
    if (!this.plain) this.out(CSI + "?2004h")
  }
  private get graphics() {
    // 仅凭 WT_SESSION 不能判断当前宿主和中间层是否透传图像。
    return canDraw(this.plain) && process.env.ZSCODE_ART === "sixel"
  }
  private get cols() {
    return Math.max(10, process.stdout.columns || 80)
  }
  private get rows() {
    return Math.max(6, process.stdout.rows || 24)
  }
  private out(s: string) {
    process.stdout.write(s)
  }
  private color(s: string, c: Color, bold = false, background?: Color) {
    return ink(this.config, this.plain)(s, c, bold, background)
  }
  private row(text = "", captured = text) {
    this.beforeResize = undefined
    this.toolOutput = false
    this.out(text + next)
    this.recent.push(captured)
    if (this.recent.length > this.rows) this.recent.shift()
  }
  line(s = "", color?: Color) {
    this.stopThinking()
    for (const line of wrap(s, this.cols - 1)) this.row(color ? this.color(line, color) : line)
  }
  section(title: string, rows: [string, string][]) {
    this.row(" " + this.color(title, "secondary", true))
    const longest = Math.min(Math.max(0, ...rows.map(([k]) => width(k))), Math.floor(this.cols / 2))
    for (const [k, v] of rows) {
      const head =
        this.color(truncate(k, longest), "muted") + " ".repeat(Math.max(2, longest + 2 - width(k)))
      this.row("   " + head + truncate(v, this.cols - 6 - longest))
    }
    this.row()
  }
  private resize = () => {
    if (this.rows < 10) this.detailOpen = false
    if (this.active) this.paint(true)
    else if (this.started && this.waiting && !this.plain) {
      this.out(hideCursor + CSI + "2J" + move(1))
      this.priorHeight = this.priorTop = 0
      if (this.intro) {
        this.textWelcome()
        this.redraw()
        return
      }
      this.beforeResize ??= this.recent
      this.recent = this.beforeResize
        .flatMap((text) => {
          if (width(text) <= this.cols - 1) return [text]
          // 去掉消息底色的右侧填充，避免每段对话多出空行。
          const clean = printable(text).trimEnd()
          if (clean.startsWith(" ❯ ")) return this.bands(clean.slice(3))
          if (clean.startsWith(" ● "))
            return wrap(clean.slice(3), this.cols - 4).map(
              (line, i) => (i ? "   " : this.color(" ● ", "accent")) + line
            )
          return wrap(clean, this.cols - 1)
        })
        .slice(-(this.rows - 4))
      this.out(this.recent.map((row) => row + erase + next).join(""))
    }
    if (this.pending) this.redraw()
  }
  private paint(all = false) {
    if (!this.active) return
    const room = this.rows - Math.max(0, this.priorHeight - 4)
    if (all || !this.layout)
      this.layout = startLayout(
        this.config,
        this.root(),
        this.cols,
        room,
        this.plain,
        this.graphics,
        this.status()
      )
    const str = (all ? CSI + "2J" : "") + this.layout.frame(this.frame, all)
    if (str) this.out(hideCursor + str + move(this.cursorRow, this.cursorColumn) + showCursor)
  }
  private textWelcome() {
    this.recent = []
    const simple = this.plain || this.rows < 10
    const lines = welcome(
      this.config,
      this.root(),
      this.cols,
      this.rows,
      simple,
      entrance.length - 1,
      0,
      this.status()
    )
    if (!simple) this.row()
    for (const line of lines) this.row(line)
    if (!simple) this.row()
  }
  start() {
    // 文字界面紧跟当前命令行，宿主滚动历史始终可用。只有线稿需要独立画布。
    if (!this.graphics || this.rows < 10 || !arrangement(this.cols, this.rows).figure) {
      this.intro = this.started = true
      this.textWelcome()
      return
    }
    this.active = true
    this.frame = this.config.motion ? 0 : entrance.length - 1
    this.out(CSI + "?1049h")
    this.paint(true)
    if (this.frame === 0) {
      this.timers = entrance.slice(1).map((f, i) =>
        setTimeout(() => {
          this.frame = i + 1
          this.paint()
        }, f)
      )
    }
  }
  private hide() {
    for (const timer of this.timers) clearTimeout(timer)
    this.timers = []
    if (this.active) this.out(reset + CSI + "?1049l" + showCursor)
    this.active = false
    this.layout = undefined
  }
  begin(fresh = false) {
    this.intro = false
    if (this.started && !fresh) return
    this.hide()
    this.started = true
    this.recent = []
    this.lastTools = []
    this.detailOpen = false
    if (!this.plain && fresh) this.out(hideCursor + CSI + "2J" + move(1))
    for (const row of topBanner(this.config, this.root(), this.cols, this.plain)) this.row(row)
    this.row()
    if (!this.plain) this.out(showCursor)
  }
  private bands(s: string) {
    const cap = Math.max(4, this.cols - 5)
    return wrap(s, cap).map((line, i) => {
      const prefix = i ? "   " : " ❯ "
      const fill = this.plain ? "" : " ".repeat(Math.max(0, cap + 1 - width(line)))
      return (
        this.color(prefix, "strong", true, "band") + this.color(line + fill, "body", false, "band")
      )
    })
  }
  user(s: string) {
    for (const band of this.bands(s)) this.row(band)
    this.row()
  }
  thinking() {
    if (this.plain || this.pulse || this.pending || this.closed) return
    const time = Date.now()
    const tick = () => {
      const elapsed = Date.now() - time
      const glyph = this.config.motion
        ? ["·", "✢", "✳", "✦", "✳", "✢"][Math.floor(elapsed / 240) % 6]
        : "✦"
      const task = this.lastTools.findLast((entry) => entry.ok === undefined)
      const running = task ? task.label + "中" : "思考中"
      const seconds = Math.floor((task ? Date.now() - task.started : elapsed) / 1000)
      const timeLabel = seconds > 0 ? " · " + seconds + " s" : ""
      const hint = this.cols >= 36 ? "    Esc 中断" : ""
      const lead = " " + glyph + " "
      const space = this.cols - width(lead + hint + timeLabel) - 1
      const text = running + (task?.item ? "  " + task.item : "")
      this.pulseVisible = true
      this.out(
        hideCursor +
          "\r" +
          this.color(lead, "strong") +
          this.color(truncate(text, space), "body") +
          this.color(truncate(timeLabel + hint, this.cols - width(lead) - 1), "muted") +
          erase
      )
    }
    tick()
    this.pulse = setInterval(tick, this.config.motion ? 240 : 1000)
    this.pulse.unref()
  }
  stopThinking() {
    clearInterval(this.pulse)
    this.pulse = undefined
    if (this.pulseVisible) this.out("\r" + CSI + "2K" + showCursor)
    this.pulseVisible = false
  }
  private format(text: string) {
    if (this.plain) return text
    if (this.code) return this.color(text, "secondary")
    if (/^#{1,5} /.test(text)) return this.color(text.replace(/^#+ /, ""), "secondary", true)
    return text
      .replace(/^[-*] /, "• ")
      .replace(/`([^`]+)`|\*\*([^*]+)\*\*/g, (_m, code, bold) =>
        code ? this.color(code, "secondary") : this.color(bold, "body", true)
      )
  }
  private replyLine(text: string, done: boolean) {
    const prefix = this.formatted ? "   " : this.color(" ● ", "accent")
    const styled = prefix + this.format(text)
    this.out("\r" + styled + erase)
    if (done) {
      this.formatted = true
      this.row("", styled)
    }
  }
  append(part: string) {
    this.stopThinking()
    if (this.toolOutput) this.row()
    this.replying = true
    this.part += printable(part.replaceAll("\t", "  "))
    const lines = this.part.split("\n")
    this.part = lines.pop()!
    for (const line of lines) this.flushLine(line, true)
    if (this.part) this.flushLine(this.part, false)
  }
  private flushLine(line: string, done: boolean) {
    const cap = this.cols - 4
    if (!this.plain && /^```/.test(line) && !this.continuing) {
      if (done) {
        this.code = !this.code
        const label = this.code ? truncate(line.slice(3).trim() || "代码", cap - 2) : ""
        const fence =
          "   " +
          this.color("─".repeat(Math.max(1, cap - width(label) - 1)) + " " + label, "border")
        this.out("\r" + fence + erase)
        this.row("", fence)
        this.formatted = true
      }
      return
    }
    const rows = wrap(line, cap)
    for (const [index, text] of rows.entries())
      this.replyLine(text, done || index < rows.length - 1)
    this.continuing = !done && (this.continuing || rows.length > 1)
    if (!done) this.part = rows.at(-1)!
  }
  finishReply(fallback = "") {
    this.stopThinking()
    if (!this.replying && fallback) this.append(fallback)
    if (this.replying) {
      if (this.part) this.flushLine(this.part, true)
      this.row()
    }
    this.replying = this.formatted = this.continuing = this.code = false
    this.part = ""
  }
  tool(name: string, item: string, sub: boolean, requestId?: string) {
    this.finishReply()
    const prefix = sub ? "子助手 · " : ""
    const entry: ToolEntry = {
      name: prefix + name,
      requestId,
      label: prefix + (toolLabel[name] ?? name),
      item: previewText(item).replace(/\s+/g, " ").slice(0, 400),
      started: Date.now(),
      result: "",
    }
    this.lastTools.push(entry)
    if (this.plain) this.line("   " + entry.label + "中  " + entry.item)
    else this.thinking()
  }
  toolResult(name: string, sub: boolean, ok: boolean, summary: string, requestId?: string) {
    this.stopThinking()
    const head = (sub ? "子助手 · " : "") + name
    const active = this.lastTools.findLast(
      (t) => t.name === head && t.ok === undefined && (!requestId || t.requestId === requestId)
    )
    if (!active) {
      if (!ok) this.line("   " + name + " 未完成", "strong")
      return
    }
    active.duration = Date.now() - active.started
    active.ok = ok
    active.result = previewText(summary).trim().slice(0, 800) || (ok ? "调用结束" : "未完成")
    const elapsed = this.cols >= 42 ? "   " + duration(active.duration) : ""
    const cap = this.cols - 1 - width(elapsed)
    const label = truncate("   " + (ok ? "✓ " : "! ") + active.label, cap)
    const item = truncate(active.item, cap - width(label) - 2, name !== "PowerShell")
    this.row(
      this.color(label, ok ? "muted" : "strong", !ok) +
        this.color(item ? "  " + item : "", "body") +
        this.color(elapsed, "muted")
    )
    if (!ok) this.line("     未完成  " + truncate(active.result, this.cols - 14), "notice")
    this.toolOutput = true
    // 保留正在执行的父调用，子步骤的结束顺序可能与开始顺序不同。
    this.lastTools.splice(this.lastTools.indexOf(active), 1)
    this.lastTools.push(active)
    const completed = this.lastTools.filter((t) => t.ok !== undefined)
    if (completed.length > 10) this.lastTools.splice(this.lastTools.indexOf(completed[0]!), 1)
    if (this.lastTools.some((t) => t.ok === undefined)) this.thinking()
  }
  private detailRows() {
    if (!this.detailOpen || this.rows < 10) return []
    const cap = this.cols - 1
    const index = this.lastTools.length - 1 - this.detailIndex
    const t = this.lastTools[index]
    if (!t) return [this.color(truncate("  暂无工具调用    Ctrl+O 收起", cap), "muted")]
    const count = index + 1 + "/" + this.lastTools.length
    const title = (cap < 32 ? "  工具  " : "  最近的工具调用  ") + count
    const toggle =
      this.lastTools.length > 1
        ? cap < 48
          ? "← → 切换  "
          : "← → 切换    Ctrl+O 收起  "
        : "Ctrl+O 收起  "
    const tag = t.ok === undefined ? "执行中" : t.ok ? "已返回" : "未完成"
    const summary =
      t.name + "  ·  " + tag + (t.duration !== undefined ? "  ·  " + duration(t.duration) : "")
    const lines = wrap((t.item ? t.item + "\n" : "") + t.result, Math.max(2, cap - 5))
    const page = Math.max(1, Math.min(this.rows - 9, 8))
    this.detailScroll = Math.max(0, Math.min(this.detailScroll, lines.length - page))
    const body = lines.slice(this.detailScroll, this.detailScroll + page)
    const scroll =
      lines.length > page
        ? "↑↓ " +
          (this.detailScroll + 1) +
          "–" +
          (this.detailScroll + body.length) +
          "/" +
          lines.length +
          "  "
        : ""
    return [
      this.color(fill(truncate(title, cap), toggle, cap), "body", true),
      this.color(fill(truncate("  " + summary, cap), scroll, cap), "muted"),
      ...body.map((s) => this.color("  │  ", "border") + this.color(s, "secondary")),
    ]
  }
  warn(text: string) {
    this.finishReply()
    for (const [i, s] of wrap(text, this.cols - 4).entries())
      this.row((i ? "   " : this.color(" ! ", "strong", true)) + s)
    this.row()
  }
  private choices(): Menu | undefined {
    if (
      this.plain ||
      !this.pending?.main ||
      this.rows < 10 ||
      this.cols < 24 ||
      this.offset ||
      this.dismissed ||
      this.detailOpen
    )
      return
    const typed = this.editor.join("")
    if (!typed.includes("@") && !typed.startsWith("/")) {
      this.forgetFiles()
      return
    }
    const args = this.config.baseURL === official ? secondHints : localHints
    const commands = filterCommands(typed, this.commands, commandHints, args)
    if (commands) return commands
    const token = this.reference()
    if (!token || !this.fileAccess()) {
      this.forgetFiles()
      return
    }
    const { directory, query } = token
    const root = this.root()
    if (!this.files || this.files.root !== root || this.files.directory !== directory) {
      this.forgetFiles()
      const controller = new AbortController()
      this.files = { root, directory, controller }
      const request = this.files
      listFiles(root, this.config.dir, directory, controller.signal).then(
        (data) => {
          if (this.files !== request) return
          request.data = data
          this.redraw()
        },
        () => {
          if (this.files !== request) return
          request.error = "无法列出此目录"
          this.redraw()
        }
      )
    }
    const { data, error } = this.files
    if (!data) return { kind: "文件", items: [], message: error ?? "正在查找文件…" }
    if (!token.quoted && data.names.includes(query)) return
    const search = query.toLowerCase()
    const items = data.names.filter((name) => name.toLowerCase().includes(search))
    return {
      kind: "文件",
      items,
      message: data.limited ? "前 1000 项中无匹配" : "没有匹配文件",
    }
  }
  private reference() {
    const before = this.editor.slice(0, this.caret).join("")
    if (!before.includes("@")) return
    return fileToken(before, this.editor[this.caret] ?? "")
  }
  private forgetFiles() {
    this.files?.controller.abort()
    this.files = undefined
  }
  private acceptFile(item: string) {
    const token = this.reference()
    if (!token || !this.files || this.files.root !== this.root() || !this.fileAccess()) return
    const after = this.editor.slice(this.caret)
    const ref = insertFile(token.directory + item)
    this.replace(token.head + (after.length ? ref.trimEnd() : ref))
    this.editor = this.editor.concat(after)
  }
  private menu(menu: Menu | undefined, count: number) {
    if (!menu || !count) return []
    const { items, kind } = menu
    const cap = this.cols - 1
    if (!items.length) return [this.color(truncate("   " + menu.message, cap), "notice")]
    const from = Math.max(0, Math.min(items.length - count, this.selection - 1))
    const visible = items.slice(from, from + count)
    const longest = kind === "文件" ? 0 : Math.max(...items.map(width)) + 3
    return visible.map((key, i) => {
      const active = i + from === this.selection
      const hint = kind === "文件" ? "" : (commandHints[key] ?? secondHints[key] ?? "")
      const text =
        (active ? " ❯ " : "   ") + key + (hint ? " ".repeat(longest - width(key)) + hint : "")
      const label = truncate(text, cap)
      return this.color(
        label + (active ? " ".repeat(Math.max(0, cap - width(label))) : ""),
        active ? "secondary" : "muted",
        active,
        active ? "menu" : undefined
      )
    })
  }
  private footer(menu?: Menu) {
    const cap = this.cols - 1
    if (menu) {
      const count = menu.items.length
      const name = menu.kind + (count ? " " + (this.selection + 1) + "/" + count : "")
      const insert = menu.kind === "文件" || menu.items[0]?.startsWith("/permissions ")
      const help = !count
        ? "Esc 收起"
        : insert
          ? "↑↓ 选择    Tab / Enter 插入    Esc 收起"
          : "↑↓ 选择    Tab 补全    Enter 执行    Esc 收起"
      const compact = !count ? help : insert ? "Tab 插入" : "Tab 补全"
      const label = this.color("  " + name, "body", true)
      const keys = width(help + name) + 6 <= cap ? help : compact
      return fill(label, this.color(keys + (cap < 30 ? "" : "  "), "muted"), cap)
    }
    const mode = this.status()
    const count = this.tokenCount()
    const tag = (mode === "bypassPermissions" ? "»» " : "") + modes[mode]
    const left = this.color(truncate("  " + tag, cap), "body", true)
    const model = truncate(modelLabel(this.config.model), cap - width(left) - 5)
    const cost = count ? "  ·  " + count.toLocaleString("en-US") + " tokens" : ""
    let status = left + (model ? this.color("  ·  " + model, "muted") : "")
    const shortcut = this.detailOpen ? "Esc 收起" : this.lastTools.length ? "Ctrl+O 工具" : "/ 命令"
    const hint = this.editor.length ? (this.intro ? "Enter 发送" : "Ctrl+J 换行") : "? 帮助"
    if (width(status + cost + shortcut) + 6 <= cap) status += this.color(cost, "muted")
    const keys = width(status + shortcut + hint) + 8 <= cap ? shortcut + "   " + hint : shortcut
    return fill(status, this.color(keys + "  ", "muted"), cap)
  }
  private clearInput() {
    if (!this.priorHeight) return
    this.out(hideCursor + "\r" + up(this.priorTop) + CSI + "J" + showCursor)
    this.priorHeight = this.priorTop = 0
  }
  private redraw() {
    if (!this.pending) return
    const { label, placeholder, main } = this.pending
    const decorated = main && !this.plain && this.rows >= 7
    const prefix = decorated ? "│ ❯ " : truncate(label, this.cols - 4)
    const cap = this.cols - width(prefix) - (decorated ? 3 : 1)
    const list = this.choices()
    const count = list ? Math.min(5, list.items.length || 1, this.rows - 7) : 0
    if (this.selection >= (list?.items.length ?? 0)) this.selection = 0
    const details = decorated && !count ? this.detailRows() : []
    const visible = Math.min(6, Math.max(1, this.rows - count - details.length - 6))
    const layout = editorLayout(this.editor, this.caret, cap, decorated ? visible : 1)
    const editLines = layout.lines.map((text, i) => {
      if (!decorated) return truncate(label, this.cols - 4) + text
      const lead = this.color("│", "border") + this.color(i ? "   " : " ❯ ", "body", true)
      const hint = this.editor.length ? "" : this.color(truncate(placeholder, cap), "muted")
      const end = this.color("│", "border")
      return lead + text + hint + " ".repeat(Math.max(1, cap + 1 - width(text + hint))) + end
    })
    this.cursorColumn = width(prefix) + layout.column + 1
    const bar = "─".repeat(this.cols - 3)
    const group = decorated
      ? [
          ...details,
          this.color("╭" + bar + "╮", "border"),
          ...editLines,
          this.color("╰" + bar + "╯", "border"),
          ...this.menu(list, count),
          this.footer(list),
        ]
      : editLines
    const caret = layout.row + (decorated ? 1 + details.length : 0)
    if (this.active) {
      if (this.priorHeight && this.priorHeight !== group.length) {
        this.priorHeight = group.length
        this.paint(true)
      }
      const last = this.rows - group.length + 1
      const top = Math.min(last, (this.layout?.bottom ?? 0) + 1)
      this.cursorRow = top + caret
      let str = hideCursor
      for (const [i, line] of group.entries()) str += move(top + i) + line + erase
      this.out(str + move(this.cursorRow, this.cursorColumn) + showCursor)
    } else {
      const lines = group
      const start = "\r" + up(this.priorTop)
      const rest = up(lines.length - caret - 1) + CSI + this.cursorColumn + "G"
      this.out(
        hideCursor +
          start +
          lines.join(erase + next) +
          erase +
          (this.priorHeight > lines.length ? CSI + "J" : "") +
          rest +
          showCursor
      )
      this.priorTop = caret
    }
    this.priorHeight = group.length
  }
  input(label = "❯ ", placeholder = "", main = false) {
    if (this.pending) throw Error("当前已有输入请求")
    if (this.closed) return Promise.resolve<string | null>(null)
    this.editor = []
    this.dismissed = false
    this.caret = this.offset = this.selection = this.priorTop = this.priorHeight = 0
    this.scratch = ""
    return new Promise<string | null>((resolve) => {
      this.pending = { resolve, label, placeholder, main }
      this.redraw()
    })
  }
  get waiting() {
    return this.pending?.main === true
  }
  get empty() {
    return this.editor.length === 0
  }
  private finish(value: string | null) {
    const p = this.pending
    if (!p) return
    this.pending = undefined
    this.forgetFiles()
    this.paste = null
    this.detailOpen = false
    if (p.main && value && value.trim() && this.past.at(-1) !== value) {
      this.past.push(value)
      if (this.past.length > 200) this.past.shift()
    }
    if (p.main && (value === null || ["/exit", "/quit"].includes(value.trim())))
      process.stdin.pause()
    if (this.active) {
      if (value === null || value.trim()) this.hide()
      else if (this.priorHeight > 4) {
        this.priorHeight = 4
        this.paint(true)
      }
    } else if (p.main) this.clearInput()
    else this.row("", truncate(p.label + (value ?? ""), this.cols - 1))
    p.resolve(value)
  }
  wake() {
    if (this.waiting && this.empty) this.finish("")
  }
  private end = () => {
    this.closed = true
    this.finish(null)
    this.interrupted()
  }
  private replace(text: string) {
    this.dismissed = false
    this.editor = chars(text)
    this.caret = this.editor.length
    this.selection = 0
  }
  private insert(text: string) {
    const safe = printable(text)
    if (!safe) return
    this.dismissed = false
    const part = chars(safe.slice(0, 65536)).slice(0, Math.max(0, 65536 - this.editor.length))
    this.editor = this.editor.slice(0, this.caret).concat(part, this.editor.slice(this.caret))
    this.caret += part.length
    this.selection = this.offset = 0
  }
  private keypress = (s: string | undefined, key: Key) => {
    const name = key?.name
    if (key?.ctrl && name === "c") {
      this.paste = null
      if (this.pending) {
        if (this.pending.main && (this.editor.length || this.detailOpen)) {
          this.detailOpen = false
          this.replace("")
          this.offset = 0
          this.redraw()
        } else {
          if (!this.pending.main) this.interrupted()
          this.finish(null)
        }
      } else this.interrupted()
      return
    }
    if (!this.pending) {
      if (name === "escape") this.interrupted()
      return
    }
    if (name === "paste-start") {
      this.paste = ""
      return
    }
    if (name === "paste-end" && this.paste !== null) {
      this.insert(this.paste.replace(/\r\n?/g, "\n"))
      this.paste = null
      this.redraw()
      return
    }
    if (this.paste !== null) {
      if (this.paste.length < 65536) this.paste += s ?? key.sequence ?? ""
      return
    }
    if (key?.ctrl && name === "d" && !this.editor.length) {
      this.finish(null)
      return
    }
    if (this.pending.main && !this.plain && this.rows >= 10 && key?.ctrl && name === "o") {
      this.detailIndex = this.detailScroll = 0
      this.selection = 0
      this.detailOpen = !this.detailOpen
      this.redraw()
      return
    }
    if (name === "escape" && this.detailOpen) {
      this.detailOpen = false
      this.redraw()
      return
    }
    if (this.detailOpen && ["up", "down", "left", "right"].includes(name ?? "")) {
      if (name === "up" || name === "down") this.detailScroll += name === "up" ? -1 : 1
      else {
        this.detailIndex = Math.max(
          0,
          Math.min(this.lastTools.length - 1, this.detailIndex + (name === "left" ? 1 : -1))
        )
        this.detailScroll = 0
      }
      this.redraw()
      return
    }
    if (this.pending.main && !this.plain && key.ctrl && name === "l") {
      this.resize()
      return
    }
    const menu = this.choices()
    const choices = menu?.items ?? []
    const selected = choices[this.selection]
    if (name === "escape" && menu) {
      this.dismissed = true
      this.selection = 0
      this.forgetFiles()
      this.redraw()
      return
    }
    if (name === "return" || name === "enter" || (key.ctrl && name === "j")) {
      if (key.meta || (name === "enter" && s === "\n") || (key.ctrl && name === "j")) {
        this.insert("\n")
        this.redraw()
        return
      }
      if (menu?.kind === "文件" && (selected || (!this.files?.data && !this.files?.error))) {
        if (selected) this.acceptFile(selected)
        this.redraw()
        return
      }
      // 审批方式可能改变后续操作权限。候选先回填，完整命令再交给入口处理。
      if (menu?.kind === "参数" && selected?.startsWith("/permissions ")) {
        this.replace(selected)
        this.redraw()
        return
      }
      this.finish(selected ?? this.editor.join(""))
      return
    }
    if (name === "left") this.caret = Math.max(0, this.caret - 1)
    else if (name === "right") this.caret = Math.min(this.editor.length, this.caret + 1)
    else if (name === "home" || (key?.ctrl && name === "a")) this.caret = 0
    else if (name === "end" || (key?.ctrl && name === "e")) this.caret = this.editor.length
    else if (name === "backspace" || name === "delete") {
      if (name === "backspace" && this.caret > 0) this.editor.splice(--this.caret, 1)
      if (name === "delete") this.editor.splice(this.caret, 1)
      this.selection = this.offset = 0
      this.dismissed = false
    } else if (name === "escape" || (key?.ctrl && name === "u")) {
      this.replace("")
      this.offset = 0
    } else if (key?.ctrl && name === "p" && this.pending.main && this.empty && !this.plain)
      this.replace("/")
    else if (name === "tab") {
      if (selected && menu?.kind === "文件") this.acceptFile(selected)
      else if (selected) this.replace(selected + " ")
      else if (this.commands.includes(this.editor.join(""))) this.insert(" ")
    } else if ((name === "up" || name === "down") && this.pending.main) {
      if (menu && !choices.length) return
      if (choices.length)
        this.selection =
          (this.selection + (name === "down" ? 1 : -1) + choices.length) % choices.length
      else {
        if (!this.offset) this.scratch = this.editor.join("")
        this.offset = Math.max(
          0,
          Math.min(this.past.length, this.offset + (name === "up" ? 1 : -1))
        )
        this.replace(this.offset ? this.past[this.past.length - this.offset]! : this.scratch)
      }
    } else if (s && !key?.ctrl && !key?.meta && s.charCodeAt(0) >= 32) this.insert(s)
    this.redraw()
  }
  async approve(kind: string, detail: string) {
    this.finishReply()
    this.line(" ◇ " + kind, "notice")
    for (const s of wrap(detail, this.cols - 4)) this.row("   " + s)
    const answer = await this.input("   允许执行？[y/N] ")
    if (this.lastTools.some((entry) => entry.ok === undefined)) this.thinking()
    return /^(y|yes|是)$/i.test(answer?.trim() ?? "")
  }
  async ask(question: string, options: string[], multi: boolean) {
    this.finishReply()
    this.line(" ◇ " + question, "notice")
    options.forEach((v, i) => this.line("  " + (i + 1) + ". " + v))
    const answer = (await this.input(multi ? "多选，用逗号分隔  " : "回答  "))?.trim() ?? ""
    if (this.lastTools.some((entry) => entry.ok === undefined)) this.thinking()
    if (options.length && /^[\d,， ]+$/.test(answer)) {
      const ids = answer.split(/[,，]/).map(Number)
      if ((!multi && ids.length > 1) || ids.some((i) => i < 1 || i > options.length))
        throw Error("选择超出范围")
      return ids.map((i) => options[i - 1]).join("，")
    }
    return answer
  }
  close() {
    this.stopThinking()
    this.closed = true
    this.finish(null)
    this.hide()
    process.stdin.off("keypress", this.keypress)
    process.stdin.off("end", this.end)
    process.stdout.off("resize", this.resize)
    process.stdin.pause()
    if (!this.plain) this.out(reset + CSI + "?2004l" + CSI + "?25h")
    process.stdin.setRawMode(false)
    process.stdin.unref()
    process.stdin.destroy()
  }
}
