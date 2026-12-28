import { emitKeypressEvents, type Key } from "node:readline"
import { stripVTControlCharacters } from "node:util"
import { entrance, rabbitRows } from "./portrait.ts"
import { VERSION, type Config, type Mode } from "./config.ts"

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
const width = (s: string) => chars(printable(s)).reduce((acc, c) => acc + size(c), 0)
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
        red: "#b32c40",
        ice: "#414974",
        gold: "#92572a",
        muted: "#646580",
        border: "#8a8bab",
        stamp: "#ffffff",
      }
    : {
        red: "#ff8179",
        ice: "#cbd6fe",
        gold: "#f2ca8e",
        muted: "#a1a4bc",
        border: "#736f8f",
        stamp: "#291820",
      }
}
export function deskSize(columns: number, rows: number, plain: boolean) {
  if (plain || columns < 44 || rows < 17) return "text"
  return columns < 70 || rows < 23 ? "mini" : "full"
}
export function welcome(
  config: Config,
  path: string,
  columns: number,
  rows: number,
  plain: boolean,
  frame = entrance.length - 1
) {
  const colors = palette(config.light)
  const p = (s: string, c: string, bold = false) =>
    plain ? s : foreground(c) + (bold ? CSI + "1m" : "") + s + reset
  const shape = deskSize(columns, rows, plain),
    small = shape === "mini"
  if (shape === "text")
    return [
      p(truncate("恣肆 ZScode  v" + VERSION, columns - 1), colors.red, true),
      truncate("模型  " + config.model, columns - 1),
      "目录  " + truncate(path, columns - 8, true),
    ]
  const offset = columns >= 96 ? 3 : 1
  const gap = columns >= 96 ? 5 : columns >= 70 ? 3 : 2
  const n = columns - offset - (small ? 21 : 33) - gap - 2
  const tag = foreground(colors.red, true) + foreground(colors.stamp) + CSI + "1m 恣肆 " + reset
  const brand =
    tag + p("  ZScode", colors.ice, true) + (n >= 25 ? p("   v" + VERSION, colors.muted) : "")
  const label = (k: string, v: string, tail = false) =>
    (n < 20 ? "" : p(k + "  ", colors.muted)) + p(truncate(v, n - (n < 20 ? 0 : 6), tail), colors.ice)
  const line =
    p("━━", colors.red) +
    p("━", colors.gold) +
    p("─".repeat(Math.min(n - 5, 33)), colors.border) +
    p(" ✦", colors.gold)
  const info = [
    brand,
    ...(small ? [] : [line]),
    "",
    label("模型", config.model),
    label("目录", path, true),
    "",
  ]
  const command = (key: string, desc: string) =>
    p(key.padEnd(small ? 9 : 11), colors.gold, true) + p(desc, colors.muted)
  info.push(command("/resume", small ? "继续" : "继续上次对话"))
  if (!small) info.push(command("/clear", "新建对话"))
  info.push(command("/help", small ? "帮助" : "查看帮助"))
  const art = rabbitRows(small, entrance[frame]!.pose)
  const inset = Math.floor((art.length - info.length) / 2)
  return art.map((row, i) => {
    let text = " ".repeat(offset)
    for (const run of row) {
      if (run.fg) text += foreground(run.fg)
      if (run.bg) text += foreground(run.bg, true)
      text += run.text + reset
    }
    return text + " ".repeat(gap) + (info[i - inset] ?? "")
  })
}
export const modes: Record<Mode, string> = {
  default: "手动确认",
  auto: "自动编辑 · 命令确认",
  acceptEdits: "自动接受编辑",
  plan: "只读规划",
}
const move = (row: number, col = 1) => CSI + row + ";" + col + "H"
type Pending = {
  resolve: (line: string | null) => void
  label: string
  placeholder: string
  main: boolean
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
  private root: string
  private past: string[] = []
  private offset = 0
  private scratch = ""
  private status: () => Mode
  private commands: string[]
  private paste: string | null = null
  private interrupted: () => void
  private closed = false
  private cursorColumn = 0
  private viewStart = 0
  private lines: string[] = []
  constructor(
    config: Config,
    root: string,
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
    return Math.max(12, process.stdout.columns || 80)
  }
  private get rows() {
    return Math.max(8, process.stdout.rows || 24)
  }
  private out(s: string) {
    process.stdout.write(s)
  }
  private color(s: string, c: keyof ReturnType<typeof palette>) {
    return this.plain ? s : foreground(palette(this.config.light)[c]) + s + reset
  }
  print(s: string, color?: "red" | "gold" | "muted" | "ice") {
    const safe = printable(s)
    this.out((color ? this.color(safe, color) : safe).replaceAll("\n", "\r\n"))
  }
  line(s = "", color?: "red" | "gold" | "muted" | "ice") {
    this.print(s + "\n", color)
  }
  private resize = () => {
    if (this.active) this.paint(true)
    this.redraw()
  }
  private paint(all = false) {
    if (!this.active) return
    const screen = welcome(this.config, this.root, this.cols, this.rows, this.plain, this.frame)
    const top = this.rows >= screen.length + 7 ? 2 : 1
    let str = all ? CSI + "2J" : ""
    for (const [i, row] of screen.entries())
      if (all || row !== this.lines[i]) str += move(i + top) + row + CSI + "K"
    this.lines = screen
    if (all) {
      const label = this.cols >= 48 ? " 恣肆  /  输入 " : ""
      str +=
        move(this.rows - 4) +
        this.color("╭──" + label + "─".repeat(this.cols - 4 - width(label)) + "╮", "border")
      str += move(this.rows - 2) + this.color("╰" + "─".repeat(this.cols - 2) + "╯", "border")
      str +=
        move(this.rows - 1) +
        this.color(
          truncate("  ◇ " + modes[this.status()] + " · ? 快捷键 · 编码规范 全文", this.cols - 1),
          "muted"
        )
    }
    if (str) this.out(CSI + "?25l" + str + move(this.rows - 3, this.cursorColumn || 4) + CSI + "?25h")
  }
  start() {
    if (this.plain || this.rows < 10) {
      for (const s of welcome(this.config, this.root, this.cols, this.rows, true)) this.line(s)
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
    if (this.active) this.out(reset + CSI + "?1049l" + CSI + "?25h")
    this.active = false
  }
  private redraw() {
    if (!this.pending) return
    const { label, placeholder } = this.pending
    const prefix = this.active ? "│◆ " : label
    const cap = Math.max(1, this.cols - width(prefix) - 2)
    const visible = (v: string) => (v === "\n" ? "↵" : v)
    let cols = 0
    this.viewStart = Math.min(this.viewStart, this.caret)
    for (let i = this.viewStart; i < this.caret; i++) cols += size(visible(this.editor[i]!))
    while (cols >= cap && this.viewStart < this.caret)
      cols -= size(visible(this.editor[this.viewStart++]!))
    while (this.viewStart > 0 && cols + size(visible(this.editor[this.viewStart - 1]!)) < cap)
      cols += size(visible(this.editor[--this.viewStart]!))
    let text = "",
      used = 0
    for (let i = this.viewStart; i < this.editor.length; i++) {
      const c = visible(this.editor[i]!)
      if (used + size(c) > cap) break
      used += size(c)
      text += c
    }
    this.cursorColumn = width(prefix) + cols + 1
    const hint = !this.editor.length && !this.plain ? truncate(placeholder, cap) : ""
    const start = this.active ? move(this.rows - 3) : "\r"
    const border = this.active
      ? this.color("│", "border") + this.color("◆ ", "red")
      : this.color(prefix, "red")
    const end = this.active
      ? " ".repeat(Math.max(0, this.cols - width(prefix) - used - width(hint) - 1)) +
        this.color("│", "border")
      : CSI + "K"
    this.out(start + border + text + this.color(hint, "muted") + end + CSI + this.cursorColumn + "G")
  }
  input(label = "◆ ", placeholder = "", main = false) {
    if (this.pending) throw Error("当前已有输入请求")
    if (this.closed) return Promise.resolve<string | null>(null)
    this.editor = []
    this.caret = 0
    this.viewStart = 0
    this.offset = 0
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
    if (this.active) this.hide()
    else if (p.main) this.out("\r" + CSI + "2K")
    else this.out("\r\n")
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
    this.viewStart = 0
  }
  private insert(text: string) {
    const safe = printable(text)
    if (!safe) return
    const part = chars(safe).slice(0, Math.max(0, 65536 - this.editor.length))
    this.editor = this.editor.slice(0, this.caret).concat(part, this.editor.slice(this.caret))
    this.caret += part.length
  }
  private keypress = (s: string | undefined, key: Key) => {
    const name = key?.name
    if (key?.ctrl && name === "c") {
      this.paste = null
      if (this.pending) {
        if (this.pending.main && this.editor.length) {
          this.replace("")
          this.redraw()
        } else {
          if (!this.pending.main) this.interrupted()
          this.finish(null)
        }
      } else this.interrupted()
      return
    }
    if (!this.pending) return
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
    if (name === "return" || name === "enter") {
      if (key.meta) {
        this.insert("\n")
        this.redraw()
        return
      }
      this.finish(this.editor.join(""))
      return
    }
    if (name === "left") this.caret = Math.max(0, this.caret - 1)
    else if (name === "right") this.caret = Math.min(this.editor.length, this.caret + 1)
    else if (name === "home" || (key?.ctrl && name === "a")) this.caret = 0
    else if (name === "end" || (key?.ctrl && name === "e")) this.caret = this.editor.length
    else if (name === "backspace" && this.caret > 0) this.editor.splice(--this.caret, 1)
    else if (name === "delete") this.editor.splice(this.caret, 1)
    else if (name === "escape" || (key?.ctrl && name === "u")) this.replace("")
    else if (name === "tab") {
      const a = this.editor.join("")
      const matches = this.commands.filter((c) => c.startsWith(a))
      if (a.startsWith("/") && matches.length === 1) this.replace(matches[0]! + " ")
    } else if ((name === "up" || name === "down") && this.pending.main) {
      if (!this.offset) this.scratch = this.editor.join("")
      this.offset = Math.max(0, Math.min(this.past.length, this.offset + (name === "up" ? 1 : -1)))
      this.replace(this.offset ? this.past[this.past.length - this.offset]! : this.scratch)
    } else if (s && !key?.ctrl && !key?.meta && s.charCodeAt(0) >= 32) this.insert(s)
    this.redraw()
  }
  async approve(kind: string, detail: string) {
    this.line("\n◇ " + kind + "  需要确认", "gold")
    this.line(detail)
    const answer = await this.input("确认？[y/N] ")
    return /^(y|yes|是)$/i.test(answer?.trim() ?? "")
  }
  async ask(question: string, options: string[], multi: boolean) {
    this.line("\n◇ " + question, "gold")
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
