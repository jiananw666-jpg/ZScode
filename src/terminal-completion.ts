import { realpathSync } from "node:fs"
import { join } from "node:path"
import { opendir } from "node:fs/promises"
import { projectPath } from "./files.ts"

export interface Menu {
  kind: "命令" | "参数" | "文件"
  items: string[]
  message?: string
}

export function filterCommands(
  text: string,
  commands: string[],
  hints: Record<string, string>,
  parameters: Record<string, string>
): Menu | undefined {
  if (!text.startsWith("/") || text.includes("\n")) return
  const split = text.indexOf(" ")
  if (split >= 0) {
    const command = text.slice(0, split)
    if (!commands.includes(command)) return
    const options = Object.keys(parameters).filter((key) => key.startsWith(command + " "))
    const arg = text.slice(split + 1)
    if (!options.length || options.includes(text) || /\s/.test(arg)) return
    const items = options.filter(
      (key) => key.toLowerCase().startsWith(text.toLowerCase()) || parameters[key]?.includes(arg)
    )
    // 模型允许输入自定义名称，未命中预设也能原样提交。
    if (!items.length) return
    return { kind: "参数", items }
  }
  if (commands.includes(text) || ["/quit", "/cost"].includes(text)) return
  const query = text.slice(1).toLowerCase()
  const prefix: string[] = []
  const other: string[] = []
  for (const key of commands) {
    const name = key.slice(1).toLowerCase()
    if (name.startsWith(query)) prefix.push(key)
    else if (name.includes(query) || hints[key]?.toLowerCase().includes(query)) other.push(key)
  }
  return { kind: "命令", items: prefix.concat(other), message: "没有匹配命令" }
}

// 与提交时的引用语法一致。仅补全光标前正在输入的词，不改动两侧文字。
export function fileToken(before: string, after: string) {
  if (after && !/^\s/.test(after)) return
  const match = /(?:^|\s)(@(?:"([^"\n]*)|([^\s"]*)))$/u.exec(before)
  if (!match) return
  const start = before.length - match[1]!.length
  const head = before.slice(0, start)
  if ((head.match(/(?:^|\s)@(?:"[^"\n]+"|[^\s"]+)/g) ?? []).length >= 8) return
  const path = (match[2] ?? match[3]!).replaceAll("\\", "/")
  if (/^(?:\/|[a-z]:)|(?:^|\/)\.\.(?:\/|$)/i.test(path)) return
  const cut = path.lastIndexOf("/") + 1
  return {
    head,
    directory: path.slice(0, cut),
    query: path.slice(cut),
    quoted: match[2] !== undefined,
  }
}

export function insertFile(path: string) {
  const folder = path.endsWith("/")
  const quoted = /\s/.test(path)
  return "@" + (quoted ? '"' : "") + path + (folder ? "" : quoted ? '" ' : " ")
}

// 只列出当前层级的名称，不读取文件内容。切换目录时重新走项目路径校验。
export async function listFiles(
  root: string,
  config: string,
  directory: string,
  signal: AbortSignal
) {
  const privateDir = realpathSync.native(config)
  // 手动输入的中间目录也要逐层检查，避免经由联接点列出别处的文件。
  let dir = projectPath(root, ".", privateDir)
  for (const part of directory.split(/[\\/]/)) {
    if (!part || part === ".") continue
    if (/^\.|^node_modules$/i.test(part)) throw Error("此目录不提供补全")
    dir = projectPath(root, join(dir, part), privateDir)
  }
  const names: string[] = []
  const entries = await opendir(dir)
  let limited = false
  for await (const entry of entries) {
    if (signal.aborted) break
    const name = entry.name
    if (
      (!entry.isFile() && !entry.isDirectory()) ||
      entry.isSymbolicLink() ||
      /^(?:\.|node_modules$)|["\\\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/i.test(name)
    )
      continue
    try {
      projectPath(root, directory + name, privateDir)
    } catch {
      continue
    }
    names.push(name + (entry.isDirectory() ? "/" : ""))
    if (names.length === 1000) {
      limited = true
      break
    }
  }
  return { names: names.sort((a, b) => a.localeCompare(b, "zh-CN")), limited }
}
