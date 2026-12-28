import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync } from "node:fs"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"
import { bin, windows } from "./config.ts"
import { inside } from "./files.ts"
import { execute } from "./process.ts"

export type Approval = (kind: string, description: string) => Promise<void>
type Lease = {
  external?: boolean
  repo: string
  previous: string
  target: string
  branch: string
  start: string
}
async function git(cwd: string, args: string[], signal: AbortSignal) {
  const result = await execute(bin.git, ["-c", "core.quotepath=false", ...args], cwd, signal, 55000)
  if (result.exitCode) throw Error(result.stderr || "Git 操作失败")
  return result.stdout
}
function normalizeDirectory(folder: string) {
  if (!isAbsolute(folder) || (windows && (/^c:/i.test(folder) || !/^([a-z]):[\\/]/i.test(folder))))
    throw Error("工作树需要指定非 C 盘的绝对路径")
  const dir = resolve(folder)
  if (windows && /^c:/i.test(dir)) throw Error("请指定非 C 盘工作树目录")
  return dir
}
export class Worktrees {
  current?: Lease
  async enter(
    cwd: string,
    base: string | undefined,
    name: string,
    confirm: Approval,
    signal: AbortSignal,
    path?: string
  ) {
    if (this.current) throw Error("已有活动工作树，请先退出")
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,58}$/.test(name)) throw Error("工作树名无效")
    const repo = realpathSync.native(await git(cwd, ["rev-parse", "--show-toplevel"], signal))
    const agents = join(repo, "AGENTS.md")
    const guide = existsSync(agents) ? readFileSync(agents, "utf8") : ""
    const specified = guide.match(/^\s*ZSCODE_WORKTREE_ROOT\s*=\s*(.+?)\s*$/m)?.[1]?.trim()
    if (!base && !specified)
      throw Error("项目未指定工作树目录。请先确认非 C 盘路径并设置 ZSCODE_WORKTREE_ROOT。")
    const folder = normalizeDirectory(specified || base!)
    if (specified && base && folder !== normalizeDirectory(base))
      throw Error("项目指定目录和当前配置不一致，需核对路径")
    if (path) {
      const target = normalizeDirectory(path)
      if (
        !inside(folder, target) ||
        target === repo ||
        target === folder ||
        realpathSync.native(target).toLowerCase() !== target.toLowerCase()
      )
        throw Error("已有工作树必须位于指定目录中，且不能是重定向")
      const registered = (await git(repo, ["worktree", "list", "--porcelain", "-z"], signal)).split(
        "\0"
      )
      if (
        !registered.some(
          (line) => line.startsWith("worktree ") && resolve(line.slice(9)) === target
        )
      )
        throw Error("此仓库没有登记该工作树")
      const branch = await git(target, ["branch", "--show-current"], signal)
      const start = await git(target, ["rev-parse", "--verify", "HEAD"], signal)
      await confirm("EnterWorktree", "进入现有工作树 " + target + "\n分支 " + branch)
      signal.throwIfAborted()
      if (realpathSync.native(target).toLowerCase() !== target.toLowerCase())
        throw Error("工作树路径已变化")
      this.current = { repo, previous: cwd, target, branch, start, external: true }
      return { path: target, branch }
    }
    const target = join(folder, name)
    if (existsSync(target) || inside(target, repo) || inside(join(repo, ".git"), target))
      throw Error("不使用既有目录或仓库内部元数据目录")
    const branch = "zscode/" + name
    const start = await git(repo, ["rev-parse", "--verify", "HEAD"], signal)
    const guidance = guide
      ? "\n请核对 " +
        agents +
        "\n" +
        guide
          .split(/\r?\n/)
          .filter((line) => /worktree|工作树/i.test(line))
          .slice(0, 6)
          .join("\n")
          .slice(0, 1100)
      : ""
    await confirm(
      "EnterWorktree",
      "仓库 " + repo + "\n分支 " + branch + "\n新建工作树 " + target + guidance
    )
    signal.throwIfAborted()
    let parent = folder
    while (!existsSync(parent) && dirname(parent) !== parent) parent = dirname(parent)
    if (realpathSync.native(parent).toLowerCase() !== parent.toLowerCase())
      throw Error("工作树目录含重定向，未创建目录")
    mkdirSync(folder, { recursive: true })
    const actual = realpathSync.native(folder)
    if (
      resolve(actual).toLowerCase() !== folder.toLowerCase() ||
      normalizeDirectory(actual) !== actual ||
      existsSync(target)
    )
      throw Error("目录在确认期间变化或存在重定向")
    await git(repo, ["worktree", "add", "-b", branch, "--", target, start], signal)
    const canonical = realpathSync.native(target)
    this.current = { previous: cwd, repo, target: canonical, branch, start }
    return { path: canonical, branch }
  }
  private async checkLease(lease: Lease, signal: AbortSignal) {
    const { repo, target, branch, start } = lease
    if (
      lstatSync(target).isSymbolicLink() ||
      realpathSync.native(target) !== target ||
      basename(target) !== branch.split("/")[1]
    )
      throw Error("工作树路径已变更")
    const registered = (await git(repo, ["worktree", "list", "--porcelain", "-z"], signal)).split(
      "\0"
    )
    if (
      !registered.some(
        (line) => line.startsWith("worktree ") && resolve(line.slice(9)) === resolve(target)
      )
    )
      throw Error("工作树不属于此仓库")
    if (
      (await git(target, ["branch", "--show-current"], signal)) !== branch ||
      (await git(target, ["rev-parse", "HEAD"], signal)) !== start ||
      (await git(target, ["status", "--porcelain", "--ignored", "--untracked-files=all"], signal))
    )
      throw Error("工作树有变更或新提交，已保留。使用 keep 返回。")
  }
  async exit(action: "keep" | "remove", confirm: Approval, signal: AbortSignal) {
    const lease = this.current
    if (!lease) throw Error("当前会话没有创建过工作树")
    if (action === "remove") {
      if (lease.external) throw Error("仅能保留已有工作树")
      await this.checkLease(lease, signal)
      await confirm(
        "ExitWorktree",
        "移除本次创建的干净工作树 " + lease.target + "\n保留分支 " + lease.branch
      )
      await this.checkLease(lease, signal)
      await git(lease.repo, ["worktree", "remove", "--", lease.target], signal)
    }
    this.current = undefined
    return {
      path: lease.previous,
      branch: lease.branch,
      kept: action === "keep",
      worktree: lease.target,
    }
  }
}
