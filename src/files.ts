import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import { randomUUID, createHash } from "node:crypto"
import { dirname, relative, resolve, isAbsolute, sep } from "node:path"
import { atomicWrite, bin, windows } from "./config.ts"
import { execute } from "./process.ts"
import { locked, projectId } from "./state.ts"
import { requiredText, type Args } from "./schema.ts"

export function inside(root: string, path: string) {
  const r = relative(root, path)
  return !isAbsolute(r) && r !== ".." && !r.startsWith(".." + sep)
}

const privateNames = [
  ".git",
  ".ssh",
  ".gnupg",
  ".zscode",
  ".aws",
  ".azure",
  ".kube",
  "id_rsa",
  "id_ed25519",
  ".npmrc",
  ".netrc",
  ".git-credentials",
]
const publicDotFiles = new Set([
  ".gitignore",
  ".gitattributes",
  ".gitmodules",
  ".editorconfig",
  ".prettierignore",
  ".eslintignore",
  ".dockerignore",
  ".npmignore",
  ".nvmrc",
  ".node-version",
  ".python-version",
  ".github",
  ".vscode",
  ".devcontainer",
  ".config-example",
])
function sensitive(root: string, path: string) {
  return relative(root, path)
    .split(sep)
    .some(
      (s) =>
        privateNames.includes(s.toLowerCase()) ||
        (s.startsWith(".") && !publicDotFiles.has(s.toLowerCase())) ||
        /\.(?:key|pem|dpapi|pfx)$/i.test(s)
    )
}

export function projectPath(root: string, target: string, configDir?: string) {
  if (!target.trim() || target.includes("\0")) throw Error("路径无效")
  if (
    windows &&
    (/^\\\\/.test(target) ||
      target.replace(/^[a-z]:/i, "").includes(":") ||
      target
        .split(/[\\/]/)
        .some(
          (s) =>
            /^(?:nul|prn|lpt\d|com\d|con|aux)(?:\.|$)/i.test(s) ||
            (![".", ".."].includes(s) && /[. ]$/.test(s))
        ))
  )
    throw Error("不能使用设备、远端或特殊路径")
  const base = realpathSync.native(root)
  const dest = resolve(base, target)
  if (!inside(base, dest) || sensitive(base, dest) || (configDir && inside(configDir, dest)))
    throw Error("路径不在允许的项目范围内")
  let node = dest
  while (node !== base) {
    try {
      if (lstatSync(node).isSymbolicLink()) throw Error("不能穿过符号链接或联接点")
      const actual = realpathSync.native(node)
      if (
        !inside(base, actual) ||
        sensitive(base, actual) ||
        (configDir && inside(configDir, actual))
      )
        throw Error("实际路径不在项目范围内")
      break
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
    }
    node = dirname(node)
  }
  return dest
}

function fileText(path: string, large = false) {
  const info = statSync(path)
  if (!info.isFile() || info.size > (large ? 32 : 4) * 1024 * 1024)
    throw Error("仅支持 " + (large ? 32 : 4) + " MiB 内的文本文件")
  const bytes = readFileSync(path)
  if (bytes.includes(0)) throw Error("不支持二进制文件")
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes)
  } catch {
    throw Error("文件编码不是 UTF-8，已保留原内容")
  }
}
function digest(text: string) {
  return createHash("sha256").update(text).digest("hex")
}

interface Cell {
  id?: string
  cell_type: string
  source: string[]
  metadata: object
  outputs?: unknown[]
  execution_count?: null
}
function changeCell(input: Args, raw: string) {
  const nb = JSON.parse(raw.replace(/^\uFEFF/, "")) as {
    nbformat: number
    nbformat_minor: number
    cells: Cell[]
  }
  if (nb.nbformat !== 4 || !Array.isArray(nb.cells)) throw Error("仅支持 Jupyter v4 笔记本")
  const mode = input.edit_mode ?? "replace"
  const index =
    typeof input.cell_id === "string"
      ? nb.cells.findIndex((c) => c.id === input.cell_id)
      : typeof input.cell_index === "number"
        ? input.cell_index
        : mode === "insert"
          ? nb.cells.length
          : -1
  if (index < 0 || index > (mode === "insert" ? nb.cells.length : nb.cells.length - 1))
    throw Error("找不到指定单元格")
  if (mode === "delete") nb.cells.splice(index, 1)
  else {
    if (typeof input.new_source !== "string") throw Error("缺少 new_source")
    const previous = mode === "insert" ? undefined : nb.cells[index]
    const kind = String(input.cell_type ?? previous?.cell_type ?? "code")
    const cell: Cell = {
      ...previous,
      cell_type: kind,
      metadata: previous?.metadata ?? {},
      source: input.new_source.match(/[^\n]*\n|[^\n]+$/g) ?? [],
    }
    if (!cell.id && nb.nbformat_minor >= 5) cell.id = randomUUID().slice(0, 8)
    if (kind === "code") {
      cell.outputs = []
      cell.execution_count = null
    } else {
      delete cell.outputs
      delete cell.execution_count
    }
    nb.cells.splice(index, mode === "insert" ? 0 : 1, cell)
  }
  return JSON.stringify(nb, null, 1) + "\n"
}

export class ProjectFiles {
  root: string
  private configDir: string
  private seen = new Map<string, { hash: string; ranges: [number, number][] }>()
  private remember(file: string, raw: string, start: number, end: number) {
    const hash = digest(raw),
      prior = this.seen.get(file)
    const ranges = prior?.hash === hash ? prior.ranges : []
    ranges.push([start, end])
    ranges.sort((a, b) => a[0] - b[0])
    const merged: [number, number][] = []
    for (const range of ranges) {
      const last = merged.at(-1)
      if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1])
      else merged.push(range)
    }
    this.seen.set(file, { hash, ranges: merged })
  }
  constructor(root: string, dir: string) {
    this.root = realpathSync.native(root)
    this.configDir = realpathSync.native(dir)
  }
  path(p: string) {
    return projectPath(this.root, p, this.configDir)
  }
  transaction<T>(update: () => T) {
    // 多个终端和回退共用项目写锁，只在最终核对及落盘时持有。
    return locked(
      resolve(this.configDir, "locks", projectId(windows ? this.root.toLowerCase() : this.root)),
      update
    )
  }
  read(input: Args) {
    const file = this.path(requiredText(input, "file_path"))
    const raw = fileText(file, input.allow_large === true)
    const lines = raw.split(/\r?\n/)
    const start = Number(input.offset ?? 1) - 1,
      limit = Number(input.limit ?? 500)
    const content = lines
      .slice(start, start + limit)
      .map((v, i) => String(start + i + 1) + "\t" + v)
      .join("\n")
    if (content.length <= 58000 && start < lines.length)
      this.remember(file, raw, start, Math.min(start + limit, lines.length))
    return {
      file: relative(this.root, file),
      lineCount: lines.length,
      content: content.slice(0, 58000),
      more: content.length > 58000 || start + limit < lines.length,
    }
  }
  async write(
    name: string,
    input: Args,
    confirm: (path: string, detail: string) => Promise<void>,
    snapshot?: (
      path: string,
      before: string | null,
      after: string,
      mode: number
    ) => string | undefined
  ) {
    const target = requiredText(input, name === "NotebookEdit" ? "notebook_path" : "file_path")
    const dest = this.path(target)
    if (name === "NotebookEdit" && !dest.toLowerCase().endsWith(".ipynb"))
      throw Error("目标必须是 .ipynb 文件")
    const existed = existsSync(dest)
    if (!existed && name !== "Write") throw Error("目标不存在")
    const old = existed ? fileText(dest) : ""
    const read = this.seen.get(dest)
    if (existed && read?.hash !== digest(old)) throw Error("需要先读取最新内容，避免覆盖其他修改")
    const full =
      !existed ||
      (!!read && read.ranges[0]?.[0] === 0 && read.ranges[0][1] >= old.split(/\r?\n/).length)
    if (name === "Write" && !full)
      throw Error("仅查看过部分内容，不能覆盖全文。请分段读完文件或用 Edit 局部修改")
    let text: string
    if (name === "Write") text = input.content as string
    else if (name === "Edit") {
      const before = input.old_string as string,
        after = input.new_string as string
      if (!before || before === after) throw Error("替换内容为空或没有变化")
      const parts = old.split(before)
      if (parts.length === 1) throw Error("没有匹配的原文")
      if (parts.length > 2 && !input.replace_all) throw Error("原文匹配多处，请补充上下文")
      text = parts.join(after)
    } else text = changeCell(input, old)
    if (text.includes("\0") || Buffer.byteLength(text) > 4 * 1024 * 1024)
      throw Error("写入内容超过限制或属于二进制数据")
    if (text === old && existed) return { changed: false, path: target }
    const description =
      (existed ? "改写 " : "新建 ") +
      relative(this.root, dest) +
      "\n" +
      (name === "Edit"
        ? "- " +
          String(input.old_string).slice(0, 440) +
          "\n+ " +
          String(input.new_string).slice(0, 900)
        : text.slice(0, 1200))
    await confirm(dest, description)
    return this.transaction(() => {
      if (
        this.path(target) !== dest ||
        existsSync(dest) !== existed ||
        (existed && fileText(dest) !== old)
      )
        throw Error("确认期间文件已变化，请先重新读取")
      mkdirSync(dirname(dest), { recursive: true })
      this.path(target)
      const mode = existed ? statSync(dest).mode & 0o777 : 0o600
      const checkpoint = snapshot?.(dest, existed ? old : null, text, mode)
      atomicWrite(dest, text, mode)
      if (full) this.remember(dest, text, 0, text.split(/\r?\n/).length)
      else this.seen.set(dest, { hash: digest(text), ranges: [] })
      return {
        changed: true,
        ...(checkpoint ? { checkpoint } : {}),
        path: relative(this.root, dest),
        bytes: Buffer.byteLength(text),
      }
    })
  }
  async search(name: string, input: Args, signal: AbortSignal) {
    const path = this.path(String(input.path ?? "."))
    const pattern = requiredText(input, "pattern")
    const args = [
      "--no-config",
      "--no-follow",
      "--color",
      "never",
      "--no-messages",
      "--max-filesize",
      "4M",
    ]
    const glob = name === "Glob"
    if (glob) args.push("--files", "--glob", pattern)
    else {
      if (input.glob) args.push("--glob", String(input.glob))
      if (input["-i"]) args.push("-i")
      if (input.type) args.push("--type", requiredText(input, "type"))
      if (input.multiline) args.push("--multiline", "--multiline-dotall")
      if (input["-o"]) args.push("--only-matching")
      if (input.output_mode === "count") args.push("-c")
      else if (input.output_mode === "files_with_matches") args.push("-l")
      else {
        if (input["-n"] !== false) args.push("-n")
        args.push("-H", "--max-columns", "1000", "--max-columns-preview")
        const both = input["-C"] ?? input.context
        if (both !== undefined) args.push("-C", String(both))
        if (input["-A"] !== undefined) args.push("-A", String(input["-A"]))
        if (input["-B"] !== undefined) args.push("-B", String(input["-B"]))
      }
      args.push("-e", pattern)
    }
    for (const exclude of [
      ...privateNames,
      ".*",
      "*.key",
      "*.pem",
      "*.pfx",
      "*.dpapi",
      "node_modules",
    ]) {
      args.push("--iglob", "!" + exclude)
    }
    if (inside(this.root, this.configDir)) {
      const exclude = relative(this.root, this.configDir)
        .split(sep)
        .join("/")
        .replace(/([\\*?[\]{}])/g, "\\$1")
      args.push("--iglob", "!/" + exclude + "/**")
    }
    const output = await execute(
      bin.rg,
      [...args, "--", relative(this.root, path) || "."],
      this.root,
      signal,
      25000
    )
    if (output.exitCode > 1 || output.exitCode < 0)
      throw Error(output.stderr || "搜索失败，请检查文件权限")
    const lines = output.stdout ? output.stdout.split(/\r?\n/) : []
    const limit = Number(input.limit ?? input.head_limit ?? 180)
    const start = Number(input.offset ?? 0)
    return { matches: lines.slice(start, start + limit), more: lines.length > start + limit }
  }
}
