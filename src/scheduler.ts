import { randomUUID } from "node:crypto"

interface Scheduled {
  id: string
  prompt: string
  recurring: boolean
  cron?: string
  wakeAt?: number
  created: number
  lastMinute?: number
}
function cronField(value: string, lo: number, hi: number) {
  const set = new Set<number>()
  for (const part of value.split(",")) {
    const match = /^(\*|\d{1,2})(?:-(\d{1,2}))?(?:\/(\d{1,2}))?$/.exec(part)
    if (!match) throw Error("cron 格式错误 " + part)
    const from = match[1] === "*" ? lo : Number(match[1])
    const to = match[2] ? Number(match[2]) : match[1] === "*" || match[3] ? hi : from
    const step = Number(match[3] ?? 1)
    if (from < lo || from > to || to > hi || step < 1 || (match[1] === "*" && match[2]))
      throw Error("cron 数值超出范围")
    for (let i = from; i <= to; i += step) set.add(i)
  }
  return set
}
function parseCron(cron: string) {
  const values = cron.trim().split(/\s+/)
  if (values.length !== 5) throw Error("需要五段式 cron")
  const [minute, hour, day, month, week] = values as [string, string, string, string, string]
  const m = cronField(minute, 0, 59),
    h = cronField(hour, 0, 23),
    d = cronField(day, 1, 31),
    mo = cronField(month, 1, 12),
    w = cronField(week, 0, 7)
  return (time: Date) => {
    const sameDay = d.has(time.getDate()),
      sameWeek = w.has(time.getDay()) || (time.getDay() === 0 && w.has(7))
    return (
      m.has(time.getMinutes()) &&
      h.has(time.getHours()) &&
      mo.has(time.getMonth() + 1) &&
      (day === "*" || week === "*" ? sameDay && sameWeek : sameDay || sameWeek)
    )
  }
}

export class Scheduler {
  private tasks = new Map<string, { data: Scheduled; match?: (d: Date) => boolean }>()
  add(
    prompt: string,
    timing: { cron: string; recurring: boolean } | { delay: number },
    now = Date.now()
  ) {
    if (!prompt.trim() || this.tasks.size >= 32) throw Error("任务内容为空或数量超过限制")
    const id = randomUUID().slice(0, 12)
    const data: Scheduled = { id, prompt, created: now, recurring: false }
    if ("delay" in timing) {
      data.wakeAt = now + 1000 * timing.delay
      this.tasks.set(id, { data })
    } else {
      data.cron = timing.cron
      data.recurring = timing.recurring
      this.tasks.set(id, { data, match: parseCron(data.cron) })
    }
    return { ...data }
  }
  list() {
    return [...this.tasks.values()].map((t) => ({ ...t.data }))
  }
  remove(id: string) {
    if (!this.tasks.delete(id)) throw Error("找不到任务 " + id)
    return { cancelled: id }
  }
  due(now = Date.now()) {
    const minute = Math.floor(now / 60000),
      due: Scheduled[] = []
    for (const [id, { data, match }] of this.tasks) {
      if (
        data.wakeAt !== undefined
          ? data.wakeAt > now
          : minute <= Math.floor(data.created / 60000) ||
            data.lastMinute === minute ||
            !match?.(new Date(now))
      )
        continue
      if (!data.recurring) this.tasks.delete(id)
      else data.lastMinute = minute
      due.push({ ...data })
    }
    return due
  }
}
