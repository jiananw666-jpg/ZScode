// 一个字符容纳上下两个像素。留空的格子沿用终端背景。
const ink: Record<string, string> = {
  k: "#766179",
  b: "#74454a",
  r: "#d94f60",
  R: "#ff7e72",
  p: "#ffb3ae",
  s: "#fff1e3",
  h: "#e0e2f4",
  H: "#fffdfb",
  d: "#b3b3d9",
  y: "#ffe29f",
  g: "#d1935a",
  W: "#ffffff",
  t: "#f8c46e",
  c: "#fbd4ca",
}

const portrait = [
  "    kk                  kk       ",
  "    kHkk               kHHk      ",
  "    kHpHk     ggggg   kHpHk      ",
  "    kHppHk  gyHHHyytgkHppHk      ",
  "    khHppHkkdhhhhhhdkHppcHk      ",
  "    ygkHpppHhHHhhhHhhHppHk       ",
  "   gyggkHHpphrrhhhrrrhpHHk       ",
  "   gtgkhHkrpRRrhhhrRRRrkkhHk     ",
  "    gkkHkrRhhhRRrRRhhhRrkHkk     ",
  "    kHHkkrRyyyyrrryyyyRrkgggg    ",
  "   kHhkHhkrRRRrRrRrRRRrkhyHHyg   ",
  "  kHhkHhhhhrrrkhhhkrrrhhgyHHytgg ",
  "  khHkHhhhhhhhhhhhhhhhhdyyttttgg ",
  "  kHkhHhdhhhHhhdhHHhhhhgtytgtyg  ",
  " khHkhhhhhHhhhdhhhHhHhhhdyttgghk ",
  " kHhkHHhhHhhhdhhhhhHhhhhhgggghHk ",
  " kHHkhdhhhhhhdhhdhhhhhdhhhdhkHHk ",
  " khHkhkrdhhhhdhhdhhhhdhhdrkhkHhk ",
  "  kHhhRrhhhdddhhhdhhhddhhrRhhHk  ",
  "  kdhkrkdhdddchddhhccddhdkrkddk  ",
  "   khhkrdhsssssscsssssshdrkhhk   ",
  "    kgyydhsbbbsssssbbbshdyygk    ",
  "    kgytdhbsssbsssbsssbhdtygk    ",
  "   khggrhhssssssssssssshhrgghk   ",
  "  kHhkrddhpppsssssssppphddrkhHk  ",
  "  khhhkrdhcccssbsbssccchdrkhhhk  ",
  "  khhhhkdhksssssbssssskhdkhhhhk  ",
  "  kHhhdkhhhkkcsssssckkhhhkdhhHk  ",
  "  kdddkkkkdhkkccscckkhdkkkkdddk  ",
  "   khHk kHhhHHhhHhhHHhhHk kHhk   ",
  "   khk kHHhhhhrRRRrhhhhHHk khk   ",
  "   kk  khHHhhrRrkrRrhhHHhk  kk   ",
]

const icon = [
  "  k      k  ",
  " kHk    kHk ",
  " kHpkggkpHk ",
  "  kRrRRrRk  ",
  " khhhrhhyyk ",
  " khhHhhHhhk ",
  "khhsssssshhk",
  "khssbssbsshk",
  "khppsssspphk",
  " khssbbsshk ",
  " khkcssckhk ",
  "  kHRrrRHk  ",
]

const mini = [
  "    kk         kk    ",
  "   kHpk       kpHk   ",
  "   kHphkgggggkhpHk   ",
  "   kHppHkyyykHppHk   ",
  "  gkhHrrrhhhrrrHhk   ",
  " gyghkRryrRryrRkhgg  ",
  "  gkHhrRRrRrRRrhgyyg ",
  "  khHhhrrhhhrrhhgytg ",
  " khhHhHhhhHhhhHhhggk ",
  " khdhhhhdhhhdhhhhdhk ",
  " kdhkrhddhdhddhrkdhk ",
  "  krkhsssscsssshkrk  ",
  "  khkhsbbssssbbskhk  ",
  "  khkhbssbsbssbhkhk  ",
  "  gyhhppssssspphhyg  ",
  " khhkhsssbsbssshkhhk ",
  "khhdkhkkssbsskkhkdhhk",
  " kk  kHhkkckkhHk  kk ",
]

export const entrance = [
  { at: 0, pose: "hello" },
  { at: 230, pose: "lift" },
  { at: 460, pose: "shine" },
  { at: 730, pose: "smile" },
  { at: 1050, pose: "glow" },
  { at: 1430, pose: "shine" },
  { at: 1780, pose: "settle" },
  { at: 2110, pose: "rest" },
] as const
type Pose = (typeof entrance)[number]["pose"]
export interface PixelRun {
  text: string
  fg: string | undefined
  bg: string | undefined
}

export function rabbitIcon() {
  return pixelRows(icon.map((line) => [...line]))
}

export function rabbitRows(small: boolean, pose: Pose): PixelRun[][] {
  const grid = (small ? mini : portrait).map((row) => [...row])
  const set = (y: number, x: number, part: string) => grid[y]!.splice(x, part.length, ...part)
  // 耳根固定，耳尖向外轻摆后回到原位。
  const angle = pose === "hello" ? 2 : pose === "lift" || pose === "smile" ? 1 : 0
  const leftEnd = small ? 8 : 10
  const rightStart = small ? 13 : 21
  for (let y = 0; y < Math.min(angle * 2, small ? 2 : 4); y++) {
    const offset = small || y >= 2 ? 1 : angle
    const row = grid[y]!
    const space = " ".repeat(offset)
    set(y, 0, row.slice(offset, leftEnd).join("") + space)
    set(y, rightStart, space + row.slice(rightStart, -offset).join(""))
  }
  if (pose === "hello" || pose === "lift") {
    const y = small ? 14 : 24
    const blush = small ? "cc" : "ccc"
    set(y, small ? 6 : 10, blush)
    set(y, small ? 13 : 20, blush)
  }
  if (!small && (pose === "smile" || pose === "glow")) {
    set(25, 10, "cpp")
    set(25, 20, "ppc")
  }
  // 星光与蝴蝶结错开，不遮挡五官。
  const x = small ? 19 : 30
  if (pose !== "hello" && pose !== "rest") set(2, x, "y")
  if (pose === "shine" || pose === "glow" || pose === "smile") {
    set(1, x, "y")
    set(2, x - 1, "yWy")
    set(3, x, "y")
  }
  if (pose === "glow") {
    set(1, 1, "y")
    set(2, 0, "yWy")
    set(3, 1, "y")
    set(small ? 5 : 7, small ? 6 : 11, "W")
  }
  return pixelRows(grid)
}
function pixelRows(grid: string[][]) {
  const lines: PixelRun[][] = []
  for (let y = 0; y < grid.length; y += 2) {
    const line: PixelRun[] = []
    for (let x = 0; x < grid[0]!.length; x++) {
      const top = ink[grid[y]![x]!],
        bottom = ink[grid[y + 1]![x]!]
      const fg = top ?? bottom,
        bg = top ? bottom : undefined
      const ch = top ? "▀" : bottom ? "▄" : " "
      const prev = line.at(-1)
      if (prev && prev.fg === fg && prev.bg === bg) prev.text += ch
      else line.push({ text: ch, fg, bg })
    }
    lines.push(line)
  }
  return lines
}
