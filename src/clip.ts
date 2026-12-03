// ตัดรูปหลายเหลี่ยม: รูปธรรมดา (เว้าได้) ลบด้วยรูปนูน — ใช้กับเครื่องมือตัดช่องทาง
import type { Vec } from './types'

const area2 = (p: Vec[]) => { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a[0] * b[1] - b[0] * a[1] } return s / 2 }
export const polyArea = (p: Vec[]) => Math.abs(area2(p))

function inside(pt: Vec, poly: Vec[]): boolean {
  let c = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j]
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}

interface Node { p: Vec; next: Node; prev: Node; inter: boolean; other?: Node; alpha: number; visited: boolean }
function ring(pts: Vec[]): Node[] {
  const nodes = pts.map((p) => ({ p, inter: false, alpha: 0, visited: false }) as unknown as Node)
  nodes.forEach((n, i) => { n.next = nodes[(i + 1) % nodes.length]; n.prev = nodes[(i - 1 + nodes.length) % nodes.length] })
  return nodes
}
function segX(a: Vec, b: Vec, c: Vec, d: Vec): { t: number; u: number } | null {
  const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]]
  const den = r[0] * s[1] - r[1] * s[0]
  if (Math.abs(den) < 1e-14) return null
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den
  if (t <= 0 || t >= 1 || u <= 0 || u >= 1) return null
  return { t, u }
}
function insertSorted(start: Node, n: Node) {
  // แทรกระหว่าง start กับจุดยอดจริงถัดไป ตามค่า alpha
  let cur = start
  while (cur.next.inter && cur.next.alpha < n.alpha) cur = cur.next
  n.next = cur.next; n.prev = cur; cur.next.prev = n; cur.next = n
}

/**
 * P − Q (Q ต้องนูน)
 * คืนรายการชิ้นที่เหลือ · คืน null ถ้า Q อยู่ข้างใน P ทั้งหมด (จะกลายเป็นรู ซึ่งตึกทำไม่ได้)
 */
export function subtractConvex(P: Vec[], Qin: Vec[]): Vec[][] | null {
  // ขยับ Q นิดเดียวเพื่อเลี่ยงกรณีจุดทับเส้นพอดี
  const sc = 1e-7 * (1 + Math.max(...P.map((p) => Math.abs(p[0]) + Math.abs(p[1]))))
  const Q: Vec[] = Qin.map(([x, y], i) => [x + sc * Math.sin(i * 12.9898 + 1), y + sc * Math.cos(i * 78.233 + 2)])
  const pv = ring(P), qv = ring(Q)
  let count = 0
  for (let i = 0; i < pv.length; i++) {
    const a = pv[i], b = pv[(i + 1) % pv.length]
    for (let j = 0; j < qv.length; j++) {
      const c = qv[j], d = qv[(j + 1) % qv.length]
      const x = segX(a.p, b.p, c.p, d.p)
      if (!x) continue
      const p: Vec = [a.p[0] + (b.p[0] - a.p[0]) * x.t, a.p[1] + (b.p[1] - a.p[1]) * x.t]
      const n1 = { p, inter: true, alpha: x.t, visited: false } as unknown as Node
      const n2 = { p, inter: true, alpha: x.u, visited: false } as unknown as Node
      n1.other = n2; n2.other = n1
      insertSorted(a, n1); insertSorted(c, n2)
      count++
    }
  }
  if (count === 0) {
    if (inside(P[0], Q) && P.every((p) => inside(p, Q))) return []
    if (inside(Q[0], P)) return null
    return [P]
  }
  const mid = (a: Node, b: Node): Vec => [(a.p[0] + b.p[0]) / 2, (a.p[1] + b.p[1]) / 2]
  // เก็บจุดตัดทั้งหมดบน P
  const pInters: Node[] = []
  let n = pv[0]
  do { if (n.inter) pInters.push(n); n = n.next } while (n !== pv[0])
  const out: Vec[][] = []
  for (const start of pInters) {
    if (start.visited || inside(mid(start, start.next), Q)) continue // ต้องออกจาก Q ไปตาม P
    const poly: Vec[] = []
    let cur: Node = start
    let onP = true
    let guard = 0
    do {
      cur.visited = true
      if (cur.other) cur.other.visited = true
      poly.push(cur.p)
      if (onP) {
        // เดินตาม P ไปข้างหน้าจนเจอจุดตัด
        cur = cur.next
        while (!cur.inter) { poly.push(cur.p); cur = cur.next }
        // สลับไปที่ Q: เดินในส่วนที่อยู่ข้างใน P
        cur = cur.other!
        onP = false
      } else {
        const fwd = inside(mid(cur, cur.next), P)
        cur = fwd ? cur.next : cur.prev
        while (!cur.inter) { poly.push(cur.p); cur = fwd ? cur.next : cur.prev }
        cur = cur.other!
        onP = true
      }
    } while (cur !== start && guard++ < 100000)
    if (poly.length >= 3) out.push(poly)
  }
  return out
}

/** รูปนูนที่ประกอบกันเป็นแถบตามเส้นทาง (สี่เหลี่ยมต่อช่วง + วงกลมที่ข้อต่อ) */
export function bandPieces(path: Vec[], width: number, sides = 12): { quads: Vec[][]; disks: Vec[][] } {
  const h = width / 2, quads: Vec[][] = [], disks: Vec[][] = []
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i]
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy)
    if (L < 1e-9) continue
    const nx = (-dy / L) * h, ny = (dx / L) * h
    quads.push([[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]])
  }
  for (const p of path) {
    const d: Vec[] = []
    for (let k = 0; k < sides; k++) { const t = (k / sides) * Math.PI * 2 + 0.13; d.push([p[0] + Math.cos(t) * h, p[1] + Math.sin(t) * h]) }
    disks.push(d)
  }
  return { quads, disks }
}

function clean(p: Vec[]): Vec[] {
  let q = p.map(([x, y]) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100] as Vec)
  q = q.filter((v, i) => { const w = q[(i + 1) % q.length]; return Math.hypot(v[0] - w[0], v[1] - w[1]) > 0.02 })
  // ตัดจุดที่อยู่บนเส้นตรงเดียวกัน
  let changed = true
  while (changed && q.length > 3) {
    changed = false
    for (let i = 0; i < q.length; i++) {
      const a = q[(i - 1 + q.length) % q.length], b = q[i], c = q[(i + 1) % q.length]
      const cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
      const L = Math.hypot(c[0] - a[0], c[1] - a[1]) || 1
      if (Math.abs(cr) / L < 0.01) { q.splice(i, 1); changed = true; break }
    }
  }
  return q
}

/** ตัดตึกด้วยแถบกว้าง width ตามเส้น path → ชิ้นที่เหลือ · hole = เส้นไม่ผ่านขอบ (จะเกิดรู) */
export function cutByPath(P: Vec[], path: Vec[], width: number, minArea = 4): { pieces: Vec[][]; hole: boolean; changed: boolean } {
  const { quads, disks } = bandPieces(path, width)
  let pieces: Vec[][] = [P]
  let hole = false
  for (const C of [...quads, ...disks]) {
    const next: Vec[][] = []
    for (const pc of pieces) {
      const r = subtractConvex(pc, C)
      if (r === null) { hole = true; next.push(pc) } else next.push(...r)
    }
    pieces = next
  }
  pieces = pieces.map(clean).filter((p) => p.length >= 3 && polyArea(p) >= minArea)
  const changed = !(pieces.length === 1 && Math.abs(polyArea(pieces[0]) - polyArea(P)) < 0.01)
  return { pieces, hole, changed }
}

/** ลดจุดของเส้นมือวาด (Ramer–Douglas–Peucker) */
export function simplify(pts: Vec[], eps: number): Vec[] {
  if (pts.length < 3) return pts
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1
  const st: [number, number][] = [[0, pts.length - 1]]
  while (st.length) {
    const [a, b] = st.pop()!
    let best = -1, bd = eps
    const A = pts[a], B = pts[b], L = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((B[0] - A[0]) * (A[1] - pts[i][1]) - (A[0] - pts[i][0]) * (B[1] - A[1])) / L
      if (d > bd) { bd = d; best = i }
    }
    if (best >= 0) { keep[best] = 1; st.push([a, best], [best, b]) }
  }
  return pts.filter((_, i) => keep[i])
}
