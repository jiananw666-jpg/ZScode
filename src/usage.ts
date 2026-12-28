export type Meter = { model: string; input: number; output: number; cached: number }
export type Pricing = {
  currency: string
  models: Record<string, { input: number; output: number; cachedInput?: number }>
}
type Counters = { input: number; output: number; meters?: Meter[] }
const validCount = (n: unknown): n is number =>
  typeof n === "number" && Number.isSafeInteger(n) && n >= 0

export function reading(
  model: string,
  r: { input: number; output: number; cached?: number }
): Meter {
  const input = validCount(r.input) ? r.input : 0,
    output = validCount(r.output) ? r.output : 0
  const cached = validCount(r.cached) && r.cached <= input ? r.cached : 0
  return { model, input, output, cached }
}
export function mergeMeters(items: Meter[] | undefined, delta: Meter[]) {
  const merged = new Map<string, Meter>()
  for (const r of [...(items ?? []), ...delta]) {
    const m = merged.get(r.model)
    if (!m) merged.set(r.model, { ...r })
    else {
      m.input += r.input
      m.output += r.output
      m.cached += r.cached
    }
  }
  return Array.from(merged.values())
}

// 只按调用者填写的当前单价估算，未定价、旧记录漏计或明细不完整时不显示误导性的总价。
export function estimate(record: Counters, pricing?: Pricing) {
  if (!pricing?.models || !/^[A-Z]{3}$/.test(pricing.currency)) return
  let amount = 0,
    input = 0,
    output = 0
  for (const r of record.meters ?? []) {
    const rate = Object.hasOwn(pricing.models, r.model) ? pricing.models[r.model] : undefined
    if (
      !rate ||
      ![rate.input, rate.output, rate.cachedInput ?? rate.input].every(
        (n) => Number.isFinite(n) && n >= 0
      )
    )
      return
    input += r.input
    output += r.output
    amount +=
      ((r.input - r.cached) * rate.input +
        r.cached * (rate.cachedInput ?? rate.input) +
        r.output * rate.output) /
      1e6
  }
  if (
    !Number.isFinite(amount) ||
    (!input && !output) ||
    input !== record.input ||
    output !== record.output
  )
    return
  return { currency: pricing.currency, amount }
}
