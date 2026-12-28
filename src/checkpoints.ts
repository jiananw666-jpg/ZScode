import { existsSync, readFileSync, statSync, readdirSync, mkdirSync, unlinkSync } from "node:fs"
import { join, dirname, relative } from "node:path"
import { randomUUID } from "node:crypto"
import { atomicWrite, readJSON } from "./config.ts"
import { fingerprint, locked } from "./state.ts"
import { ProjectFiles } from "./files.ts"

interface Change {
  path: string
  before: string | null
  after: string
  mode: number
}
interface Snapshot {
  id: string
  root: string
  group: string
  time: string
  entries: Change[]
  reverted?: boolean
}
function current(path: string) {
  if (!existsSync(path)) return null
  if (!statSync(path).isFile() || statSync(path).size > 4 * 1024 * 1024)
    throw Error("回退目标已变化")
  return fingerprint(readFileSync(path, "utf8"))
}

export class Checkpoints {
  private folder: string
  private enabled: boolean
  constructor(dir: string, id: string, enabled: boolean) {
    this.folder = join(dir, "checkpoints", id)
    this.enabled = enabled
  }
  private path(id: string) {
    if (!/^[0-9a-f-]{36}$/.test(id)) throw Error("无效检查点编号")
    return join(this.folder, id + ".json")
  }
  capture(
    files: ProjectFiles,
    group: string,
    dest: string,
    before: string | null,
    after: string,
    mode: number
  ) {
    if (!this.enabled) return
    const path = this.path(group)
    locked(path, () => {
      const doc = readJSON<Snapshot>(path, {
        id: group,
        root: files.root,
        group,
        time: new Date().toISOString(),
        entries: [],
      })
      const name = relative(files.root, dest)
      if (doc.root !== files.root || doc.reverted) throw Error("检查点目录已切换")
      const item = doc.entries.find((e) => e.path === name)
      if (item) {
        if (before === null || item.after !== fingerprint(before))
          throw Error("本轮文件被外部修改，请重新发起任务")
        item.after = fingerprint(after)
      } else doc.entries.push({ path: name, before, after: fingerprint(after), mode })
      atomicWrite(path, JSON.stringify(doc) + "\n")
    })
    return group
  }
  list(root: string) {
    if (!this.enabled || !existsSync(this.folder)) return []
    return readdirSync(this.folder)
      .filter((n) => /^[a-f0-9-]{36}\.json$/.test(n))
      .map((n) => readJSON<Snapshot | null>(join(this.folder, n), null))
      .filter((s): s is Snapshot => !!s && s.root === root && !s.reverted)
      .map((s) => ({ id: s.id, time: s.time, files: s.entries.map((e) => e.path) }))
      .sort((a, b) => b.time.localeCompare(a.time))
  }
  rewind(files: ProjectFiles, id: string) {
    if (!this.enabled) throw Error("当前会话未保存检查点")
    const path = this.path(id)
    return files.transaction(() =>
      locked(path, () => {
        const doc = readJSON<Snapshot | null>(path, null)
        if (!doc || doc.reverted || doc.root !== files.root || doc.id !== id)
          throw Error("检查点不可用")
        const work = doc.entries.map((e) => {
          const dest = files.path(e.path),
            before = e.before === null ? null : fingerprint(e.before),
            now = current(dest)
          if (now !== e.after && now !== before) throw Error("文件后来已被修改，保留现状 " + e.path)
          return { e, dest, before, now }
        })
        const restored: string[] = []
        for (const { e, dest, before, now } of work) {
          if (before === now) continue
          if (files.path(e.path) !== dest || current(dest) !== e.after)
            throw Error("文件在回退期间变化，请重新核对 " + e.path)
          if (e.before === null) unlinkSync(dest)
          else {
            mkdirSync(dirname(dest), { recursive: true })
            atomicWrite(dest, e.before, e.mode & 0o777)
          }
          if (current(dest) !== before) throw Error("文件回退校验失败 " + e.path)
          restored.push(e.path)
        }
        atomicWrite(path, JSON.stringify({ ...doc, reverted: true }) + "\n")
        return restored
      })
    )
  }
}
export function checkpointGroup() {
  return randomUUID()
}
