import { randomUUID } from "node:crypto"

import { changeJSON } from "./state.ts"
import { readJSON } from "./config.ts"
interface Scheduled {
  durable?: boolean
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
  private path?: string
  private local: Scheduled[] = []
  constructor(path?: string) {
    this.path = path
  }
  private recorded() {
    return this.path ? readJSON<Scheduled[]>(this.path, []) : []
  }
  add(
    prompt: string,
    timing: { cron: string; recurring: boolean } | { delay: number },
    now = Date.now(),
    durable = false
  ) {
    if (!prompt.trim() || this.list().length >= 32) throw Error("任务内容为空或数量超过限制")
    const data: Scheduled = {
      id: randomUUID().slice(0, 12),
      prompt,
      created: now,
      recurring: false,
    }
    if ("delay" in timing) {
      if (!Number.isInteger(timing.delay) || timing.delay < 1 || timing.delay > 604800)
        throw Error("延迟秒数应为 1 到 604800")
      data.wakeAt = now + timing.delay * 1000
    } else {
      parseCron(timing.cron)
      data.cron = timing.cron
      data.recurring = timing.recurring
    }
    if (durable) {
      if (!this.path) throw Error("未启用会话持久化，无法保存定时任务")
      data.durable = true
      changeJSON<Scheduled[]>(this.path, [], (tasks) => {
        if (tasks.length >= 32) throw Error("定时任务超过限制")
        tasks.push(data)
      })
    } else this.local.push(data)
    return { ...data }
  }
  list() {
    return [...this.local, ...this.recorded()].map((t) => ({ ...t }))
  }
  remove(id: string) {
    function removeOne(tasks: Scheduled[]) {
      const i = tasks.findIndex((t) => t.id === id)
      if (i < 0) throw Error("找不到任务 " + id)
      tasks.splice(i, 1)
    }
    if (this.local.some((t) => t.id === id) || !this.path) removeOne(this.local)
    else changeJSON<Scheduled[]>(this.path, [], removeOne)
    return { cancelled: id }
  }
  clearWakeups() {
    const ids = this.list()
      .filter((t) => t.wakeAt !== undefined)
      .map((t) => t.id)
    for (const id of ids) this.remove(id)
    return { cancelled: ids }
  }
  due(now = Date.now()) {
    const minute = Math.floor(now / 60000),
      due: Scheduled[] = []
    function ready(t: Scheduled) {
      if (t.wakeAt !== undefined) return t.wakeAt <= now
      return (
        minute > Math.floor(t.created / 60000) &&
        minute > (t.lastMinute ?? -1) &&
        !!t.cron &&
        parseCron(t.cron)(new Date(now))
      )
    }
    function claim(tasks: Scheduled[]) {
      for (const t of tasks.filter(ready)) {
        if (!t.recurring) tasks.splice(tasks.indexOf(t), 1)
        else t.lastMinute = minute
        due.push({ ...t })
      }
    }
    claim(this.local)
    if (this.path && this.recorded().some(ready)) changeJSON<Scheduled[]>(this.path, [], claim)
    return due
  }
}
