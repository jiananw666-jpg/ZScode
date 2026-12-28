import { createHash, randomUUID } from "node:crypto"
import {
  existsSync,
  linkSync,
  mkdirSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { dirname } from "node:path"
import { atomicWrite, readJSON } from "./config.ts"

export const fingerprint = (text: string) => createHash("sha256").update(text).digest("hex")
export const projectId = (root: string) => fingerprint(root).slice(0, 20)
export function alive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return (e as NodeJS.ErrnoException).code !== "ESRCH"
  }
}

// 单独争夺过期锁的清理权。清理者复核所有者，避免多个等待者误删刚换手的新锁。
function releaseStale(lock: string, temp: string, depth = 0) {
  try {
    const last = readFileSync(lock, "utf8")
    if (alive(Number(last.split(" ")[0])) || Date.now() - statSync(lock).mtimeMs < 250 || depth > 2)
      return
    const guard = lock + ".reap." + fingerprint(last).slice(0, 10)
    try {
      linkSync(temp, guard)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e
      releaseStale(guard, temp, depth + 1)
      return
    }
    try {
      if (readFileSync(lock, "utf8") === last) unlinkSync(lock)
    } finally {
      unlinkSync(guard)
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
  }
}
// 锁文件发布前先写好所有者，不把生成回复的等待时间计入临界区。
export function locked<T>(path: string, update: () => T): T {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const lock = path + ".lock",
    temp = lock + "." + randomUUID()
  const owner = process.pid + " " + randomUUID(),
    pause = new Int32Array(new SharedArrayBuffer(4))
  writeFileSync(temp, owner, { flag: "wx", mode: 0o600 })
  let taken = false
  try {
    const until = Date.now() + 8000
    for (;;) {
      try {
        linkSync(temp, lock)
        taken = true
        break
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e
        releaseStale(lock, temp)
        if (Date.now() > until) throw Error("会话状态正由另一进程更新，请稍后再试")
        Atomics.wait(pause, 0, 0, 15)
      }
    }
    return update()
  } finally {
    if (taken && existsSync(lock) && readFileSync(lock, "utf8") === owner) unlinkSync(lock)
    unlinkSync(temp)
  }
}
export function changeJSON<T>(path: string, initial: T, update: (state: T) => void) {
  return locked(path, () => {
    const state = readJSON<T>(path, initial)
    update(state)
    atomicWrite(path, JSON.stringify(state) + "\n")
    return state
  })
}
