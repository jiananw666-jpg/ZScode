import { emitKeypressEvents, type Key } from "node:readline"
import { stripVTControlCharacters } from "node:util"
import { entrance, rabbitRows, rabbitIcon, type PixelRun } from "./portrait.ts"
import { VERSION, modelLabel, official, defaultModel, pro, type Config, type Mode } from "./config.ts"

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
        red: "#ac453d",
        ice: "#2b5884",
        gold: "#86531d",
        muted: "#576377",
        border: "#acb8c7",
        body: "#1c2838",
        accent: "#216c60",
        band: "#e9edf3",
        menu: "#d9e8f4",
      }
    : {
        red: "#ffa785",
        ice: "#abc7fc",
        gold: "#f4c28d",
        muted: "#a0adbf",
        border: "#505969",
        body: "#edf1f8",
        accent: "#82d6bc",
        band: "#232830",
        menu: "#283a4f",
      }
}
type Color = keyof ReturnType<typeof palette>
function ink(config: Config, plain: boolean) {
  const colors = palette(config.light)
  return (s: string, c: Color, bold = false, background?: Color) =>
    !s || plain
      ? s
      : (background ? foreground(colors[background], true) : "") +
        foreground(colors[c]) +
        (bold ? CSI + "1m" : "") +
        s +
        reset
}
function pixels(row: PixelRun[]) {
  return row
    .map(
      (run) =>
        (run.fg ? foreground(run.fg) : "") + (run.bg ? foreground(run.bg, true) : "") + run.text + reset
    )
    .join("")
}
export function deskSize(columns: number, rows: number, plain: boolean) {
  if (plain || columns < 44 || rows < 16) return "text"
  return columns < 88 || rows < 28 ? "mini" : "full"
}
export function welcome(
  config: Config,
  path: string,
  columns: number,
  rows: number,
  plain: boolean,
  frame = entrance.length - 1
) {
  const p = ink(config, plain),
    cap = Math.max(1, columns - 1)
  const shape = deskSize(columns, rows, plain)
  const name = "恣肆 ZScode"
  if (shape === "text")
    return [
      p(truncate(name + "  v" + VERSION, cap), "red", true),
      p(truncate(path, cap, true), "muted"),
      ...(plain ? [truncate(config.model + "  ·  " + modes[config.mode], cap)] : []),
    ]
  const small = shape === "mini"
  const art = rabbitRows(small, entrance[frame]!.pose)
  const artWidth = small ? 21 : 33
  const contentWidth = Math.min(cap - 2, small ? 70 : 92)
  const gap = contentWidth < 60 ? 2 : 5
  const n = contentWidth - artWidth - gap
  const offset = " ".repeat(Math.max(1, Math.floor((cap - contentWidth) / 2)))
  const title = p(name, "red", true) + (n >= 20 ? p("  v" + VERSION, "muted") : "")
  const hint = (cmd: string, text: string) => p(cmd.padEnd(n >= 23 ? 11 : 8), "ice") + p(text, "muted")
  const info = [
    title,
    p(truncate(path, Math.min(n, 42), true), "muted"),
    "",
    ...(n >= 23
      ? [hint("/resume", "继续会话"), hint("/model", "切换模型"), hint("/help", "查看快捷键")]
      : [hint("/resume", "继续"), hint("/help", "帮助")]),
  ]
  const top = Math.floor((art.length - info.length) / 2)
  return art.map((row, i) => offset + pixels(row) + " ".repeat(gap) + (info[i - top] ?? ""))
}
export const modes: Record<Mode, string> = {
  default: "手动审批",
  auto: "自动审批",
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
  "/skills": "列出内置技能",
  "/agents": "查看子助手",
  "/tasks": "查看后台任务",
  "/usage": "查看会话用量",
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
  "/model flash": defaultModel,
  "/model pro": pro,
  "/theme dark": "深色终端",
  "/theme light": "浅色终端",
}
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
  const cap = cols - 1,
    p = ink(config, plain)
  const title = "恣肆 ZScode",
    version = "v" + VERSION
  if (plain || cols < 52)
    return [
      p(truncate(title + "  " + version, cap), "red", true),
      p(truncate(root, cap, true), "muted"),
    ]
  const info = [
    "",
    "",
    p(title, "red", true) + p("  " + version, "muted"),
    p(truncate(root, Math.min(42, cols - 19), true), "muted"),
    "",
  ]
  return rabbitIcon().map((row, i) => " " + pixels(row) + "   " + (info[i] ?? ""))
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
  private status: () => Mode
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
  private pinned = false
  private started = false
  private lines: string[] = []
  private pulse?: NodeJS.Timeout
  private pulseVisible = false
  private part = ""
  private continuing = false
  private formatted = false
  private replying = false
  private code = false
  constructor(
    config: Config,
    root: () => string,
    status: () => Mode,
    commands: string[],
    cancel: () => void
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
    emitKeypressEvents(process.stdin)
    process.stdin.setRawMode(true)
    process.stdin.on("keypress", this.keypress)
    process.stdin.on("end", this.end)
    process.stdout.on("resize", this.resize)
    process.stdin.resume()
    if (!this.plain) this.out(CSI + "?2004h")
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
    this.out(text + next)
    this.recent.push(captured)
    if (this.recent.length > this.rows) this.recent.shift()
  }
  line(s = "", color?: Color) {
    for (const line of wrap(s, this.cols - 1)) this.row(color ? this.color(line, color) : line)
  }
  section(title: string, rows: [string, string][]) {
    this.row(" " + this.color(title, "ice", true))
    const longest = Math.min(Math.max(0, ...rows.map(([k]) => width(k))), Math.floor(this.cols / 2))
    for (const [k, v] of rows) {
      const head =
        this.color(truncate(k, longest), "muted") + " ".repeat(Math.max(2, longest + 2 - width(k)))
      this.row("   " + head + truncate(v, this.cols - 6 - longest))
    }
    this.row()
  }
  private resize = () => {
    if (this.active) this.paint(true)
    else if (this.started && this.pinned) {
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
      this.priorHeight = this.rows
    }
    if (this.pending) this.redraw()
  }
  private paint(all = false) {
    if (!this.active) return
    const screen = welcome(this.config, this.root(), this.cols, this.rows, this.plain, this.frame)
    const top = Math.max(1, 1 + Math.floor((this.rows - screen.length - 5) / 3))
    let str = all ? CSI + "2J" : ""
    for (const [i, row] of screen.entries())
      if (i + top <= this.rows - Math.max(4, this.priorHeight) && (all || row !== this.lines[i]))
        str += move(i + top) + row + erase
    this.lines = screen
    if (str) this.out(hideCursor + str + move(this.cursorRow, this.cursorColumn) + showCursor)
  }
  start() {
    if (this.plain || this.rows < 10) {
      for (const s of welcome(this.config, this.root(), this.cols, this.rows, true)) this.row(s)
      this.started = true
      return
    }
    this.active = true
    this.frame = this.config.motion ? 0 : entrance.length - 1
    this.out(CSI + "?1049h")
    this.paint(true)
    if (this.config.motion && deskSize(this.cols, this.rows, false) !== "text") {
      this.timers = entrance.slice(1).map((f, i) =>
        setTimeout(() => {
          this.frame = i + 1
          this.paint()
        }, f.at)
      )
    }
  }
  private hide() {
    for (const timer of this.timers) clearTimeout(timer)
    this.timers = []
    if (this.active) this.out(reset + CSI + "?1049l" + showCursor)
    this.active = false
  }
  begin(fresh = false) {
    if (this.started && !fresh) return
    this.hide()
    this.started = true
    this.recent = []
    // 保留调用前的终端回滚记录，会话正文在主缓冲区正常滚动。
    if (!this.plain) this.out(hideCursor + next.repeat(this.rows - 1) + CSI + "2J" + move(1))
    for (const row of topBanner(this.config, this.root(), this.cols, this.plain)) this.row(row)
    this.row()
    if (!this.plain) this.out(showCursor)
  }
  private bands(s: string) {
    const cap = Math.max(4, this.cols - 5)
    return wrap(s, cap).map((line, i) => {
      const prefix = i ? "   " : " ❯ "
      const fill = this.plain ? "" : " ".repeat(Math.max(0, cap + 1 - width(line)))
      return this.color(prefix, "red", true, "band") + this.color(line + fill, "body", false, "band")
    })
  }
  user(s: string) {
    for (const band of this.bands(s)) this.row(band)
    this.row()
  }
  thinking() {
    if (this.plain || this.pulse) return
    const time = Date.now()
    const tick = () => {
      const elapsed = Date.now() - time
      const glyph = this.config.motion
        ? ["·", "✢", "✳", "✦", "✳", "✢"][Math.floor(elapsed / 240) % 6]
        : "✦"
      const hint = this.cols >= 36 ? "    Esc 中断" : ""
      this.pulseVisible = true
      this.out(
        hideCursor +
          "\r" +
          this.color(" " + glyph + " ", "red") +
          this.color(
            "思考中" + (elapsed >= 1000 ? " " + Math.floor(elapsed / 1000) + "s" : "") + hint,
            "muted"
          ) +
          erase
      )
    }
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
    if (this.code) return this.color(text, "ice")
    if (/^#{1,5} /.test(text)) return this.color(text.replace(/^#+ /, ""), "ice", true)
    return text
      .replace(/^[-*] /, "• ")
      .replace(/`([^`]+)`|\*\*([^*]+)\*\*/g, (_m, code, bold) =>
        code ? this.color(code, "ice") : this.color(bold, "body", true)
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
          "   " + this.color("─".repeat(Math.max(1, cap - width(label) - 1)) + " " + label, "border")
        this.out("\r" + fence + erase)
        this.row("", fence)
        this.formatted = true
      }
      return
    }
    const rows = wrap(line, cap)
    for (const [index, text] of rows.entries()) this.replyLine(text, done || index < rows.length - 1)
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
  tool(name: string, item: string, sub: boolean) {
    this.finishReply()
    const head = (sub ? "子助手 · " : "") + name
    const label = truncate(head, this.cols - 5)
    const file = truncate(item, this.cols - width(label) - 7, true)
    this.row(
      this.color(" • ", "gold") +
        this.color(label, "ice") +
        (file ? this.color("  " + file, "muted") : "")
    )
  }
  warn(text: string) {
    this.finishReply()
    for (const [i, s] of wrap(text, this.cols - 4).entries())
      this.row((i ? "   " : this.color(" ! ", "red", true)) + s)
    this.row()
  }
  private choices() {
    if (this.plain || !this.pending?.main || this.rows < 12 || this.cols < 32 || this.offset) return []
    const typed = this.editor.join("")
    if (!typed.startsWith("/")) return []
    if (/\s/.test(typed)) {
      return Object.keys(secondHints).filter(
        (v) =>
          v.startsWith(typed) &&
          v !== typed &&
          (!v.startsWith("/model ") || this.config.baseURL === official)
      )
    }
    return this.commands.filter((c) => c.startsWith(typed) && c !== typed)
  }
  private menu(list: string[], count: number) {
    if (!count) return []
    const from = Math.max(0, Math.min(list.length - count, this.selection - 1))
    return list.slice(from, from + count).map((key, i) => {
      const active = i + from === this.selection
      const label = truncate(
        (active ? " ❯ " : "   ") +
          key.padEnd(key.includes(" ") ? 25 : 15) +
          " " +
          (commandHints[key] ?? secondHints[key] ?? ""),
        this.cols - 1
      )
      return this.color(
        label + " ".repeat(Math.max(0, this.cols - 1 - width(label))),
        active ? "ice" : "muted",
        active,
        active ? "menu" : undefined
      )
    })
  }
  private footer(menu: boolean) {
    const cap = this.cols - 1
    if (menu)
      return this.color(truncate(" ↑↓ 选择    Tab 补全    Enter 执行    Esc 返回", cap), "muted")
    const tag = modes[this.status()]
    const model = truncate(modelLabel(this.config.model), cap - width(tag) - 9)
    const hint = this.color("? 快捷键  ", "muted")
    const left =
      this.color(
        " " + (this.status() === "auto" ? "» " : "· ") + tag,
        this.status() === "auto" ? "accent" : "gold"
      ) + (model ? this.color("  ·  " + model, "muted") : "")
    return width(left) > cap ? truncate(tag, cap) : fill(left, hint, cap)
  }
  private clearInput() {
    if (!this.priorHeight) return
    if (this.pinned) {
      this.out(
        hideCursor +
          this.restore(this.recent.length) +
          move(this.recent.length + 1) +
          CSI +
          "J" +
          showCursor
      )
      this.pinned = false
    } else this.out(hideCursor + "\r" + up(this.priorTop) + CSI + "J" + showCursor)
    this.priorHeight = 0
    this.priorTop = 0
  }
  // 列表和多行草稿只临时覆盖屏幕，收起时恢复底下的对话。
  private restore(end: number) {
    let out = ""
    for (let i = Math.max(0, this.rows - this.priorHeight); i < end; i++)
      out += move(i + 1) + (this.recent[i] ?? "") + erase
    return out
  }
  private redraw() {
    if (!this.pending) return
    const { label, placeholder, main } = this.pending
    const decorated = main && !this.plain && this.rows >= 7
    const prefix = decorated ? " ❯ " : truncate(label, this.cols - 4)
    const cap = this.cols - width(prefix) - 1
    const list = this.choices()
    const count = Math.max(0, Math.min(5, list.length, this.rows - 8))
    const visible = Math.min(6, Math.max(1, this.rows - count - 6))
    const layout = editorLayout(this.editor, this.caret, cap, decorated ? visible : 1)
    const editLines = layout.lines.map((text, i) => {
      const lead = i ? " ".repeat(width(prefix)) : this.color(prefix, decorated ? "red" : "gold", true)
      const hint =
        this.editor.length || !decorated ? "" : this.color(truncate(placeholder, cap), "muted")
      return lead + text + hint
    })
    this.cursorColumn = width(prefix) + layout.column + 1
    const bar = this.color("─".repeat(this.cols - 1), "border")
    const group = decorated
      ? [bar, ...editLines, bar, ...this.menu(list, count), this.footer(count > 0)]
      : editLines
    const caret = layout.row + (decorated ? 1 : 0)
    if (this.active || (this.started && (decorated || this.pinned))) {
      const top = this.rows - group.length + 1
      this.cursorRow = top + caret
      let str = hideCursor
      if (!this.active) {
        if (!this.pinned) {
          const cap = this.rows - 4
          str += next.repeat(Math.max(0, Math.min(this.rows - 1, this.recent.length) - cap))
          this.recent = this.recent.slice(-cap)
          this.pinned = true
        }
        str += this.restore(top - 1)
      } else if (this.priorHeight && this.priorHeight !== group.length) {
        this.priorHeight = group.length
        this.paint(true)
        str += hideCursor
      }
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
    this.paste = null
    if (p.main && value && value.trim() && this.past.at(-1) !== value) {
      this.past.push(value)
      if (this.past.length > 200) this.past.shift()
    }
    if (p.main && (value === null || ["/exit", "/quit"].includes(value.trim()))) process.stdin.pause()
    if (this.active) {
      if (value === null || value.trim()) this.hide()
      else if (this.priorHeight > 4) this.paint(true)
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
    this.editor = chars(text)
    this.caret = this.editor.length
    this.selection = 0
  }
  private insert(text: string) {
    const safe = printable(text)
    if (!safe) return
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
        if (this.pending.main && this.editor.length) {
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
    const choices = this.choices()
    if (name === "return" || name === "enter") {
      if (key.meta) {
        this.insert("\n")
        this.redraw()
        return
      }
      this.finish(choices[this.selection] ?? this.editor.join(""))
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
    } else if (name === "escape" || (key?.ctrl && name === "u")) {
      this.replace("")
      this.offset = 0
    } else if (key?.ctrl && name === "p" && this.pending.main && this.empty && !this.plain)
      this.replace("/")
    else if (name === "tab") {
      if (choices[this.selection]) this.replace(choices[this.selection]! + " ")
      else if (this.commands.includes(this.editor.join(""))) this.insert(" ")
    } else if ((name === "up" || name === "down") && this.pending.main) {
      if (choices.length)
        this.selection = (this.selection + (name === "down" ? 1 : -1) + choices.length) % choices.length
      else {
        if (!this.offset) this.scratch = this.editor.join("")
        this.offset = Math.max(0, Math.min(this.past.length, this.offset + (name === "up" ? 1 : -1)))
        this.replace(this.offset ? this.past[this.past.length - this.offset]! : this.scratch)
      }
    } else if (s && !key?.ctrl && !key?.meta && s.charCodeAt(0) >= 32) this.insert(s)
    this.redraw()
  }
  async approve(kind: string, detail: string) {
    this.finishReply()
    this.line(" ◇ " + kind, "gold")
    for (const s of wrap(detail, this.cols - 4)) this.row("   " + s)
    const answer = await this.input("   允许执行？[y/N] ")
    return /^(y|yes|是)$/i.test(answer?.trim() ?? "")
  }
  async ask(question: string, options: string[], multi: boolean) {
    this.finishReply()
    this.line(" ◇ " + question, "gold")
    options.forEach((v, i) => this.line("  " + (i + 1) + ". " + v))
    const answer = (await this.input(multi ? "多选，用逗号分隔  " : "回答  "))?.trim() ?? ""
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
