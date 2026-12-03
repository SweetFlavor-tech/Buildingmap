// การตัดช่องทางออกจากรูปตึก: รูปหลายเหลี่ยม − แถบตามเส้น (เขียนเอง ไม่ใช้ไลบรารี)
import type { Vec } from './types'
import { signedArea } from './geometry'

// ---------- ทำเส้นให้เรียบ (Ramer–Douglas–Peucker) ----------
export function simplify(pts: Vec[], tol: number): Vec[] {
  if (pts.length < 3) return pts.slice()
  const keep = new Uint8Array(pts.length)
  keep[0] = keep[pts.length - 1] = 1
  const stack: [number, number][] = [[0, pts.length - 1]]
  while (stack.length) {
    const [a, b] = stack.pop()!
    let md = -1, mi = -1
    const [ax, az] = pts[a], [bx, bz] = pts[b], L = Math.hypot(bx - ax, bz - az) || 1e-9
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((bx - ax) * (az - pts[i][1]) - (ax - pts[i][0]) * (bz - az)) / L
      if (d > md) { md = d; mi = i }
    }
    if (md > tol) { keep[mi] = 1; stack.push([a, mi], [mi, b]) }
  }
  return pts.filter((_, i) => keep[i])
}

// ---------- แถบตามเส้น = สี่เหลี่ยมต่อช่วง + วงกลมที่ข้อต่อ (ทุกชิ้นเป็นรูปนูน) ----------
export function bandPieces(path: Vec[], width: number): Vec[][] {
  const r = width / 2, out: Vec[][] = []
  let k = 0
  const jit = (p: Vec): Vec => { k++; return [p[0] + Math.sin(k * 12.9898) * 1e-6, p[1] + Math.cos(k * 78.233) * 1e-6] } // กันจุดซ้อนพอดีกับขอบตึก
  const circle = (c: Vec) => {
    const n = Math.max(12, Math.min(32, Math.round(r * 1.5)))
    const ring: Vec[] = []
    for (let i = 0; i < n; i++) { const t = (i / n) * Math.PI * 2 + 0.1; ring.push(jit([c[0] + Math.cos(t) * r, c[1] + Math.sin(t) * r])) }
    return ring
  }
  if (path.length === 1) return [circle(path[0])]
  out.push(circle(path[0]))
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i]
    const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz)
    if (L < 1e-6) continue
    const nx = (-dz / L) * r, nz = (dx / L) * r
    out.push([jit([a[0] + nx, a[1] + nz]), jit([b[0] + nx, b[1] + nz]), jit([b[0] - nx, b[1] - nz]), jit([a[0] - nx, a[1] - nz])])
    out.push(circle(b))
  }
  return out
}

// ---------- Greiner–Hormann: P − C ----------
interface Node { x: number; z: number; next: Node; prev: Node; inter: boolean; entry: boolean; alpha: number; other: Node | null; visited: boolean; nextPoly?: Node }

function makeList(pts: Vec[]): Node {
  let first: Node | null = null, last: Node | null = null
  for (const [x, z] of pts) {
    const n = { x, z, inter: false, entry: false, alpha: 0, other: null, visited: false } as unknown as Node
    if (!first) { first = n; n.next = n; n.prev = n } else { n.prev = last!; n.next = first; last!.next = n; first.prev = n }
    last = n
  }
  return first!
}
function pointIn(x: number, z: number, pts: Vec[]): boolean {
  let inside = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, zi] = pts[i], [xj, zj] = pts[j]
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}
function segInter(a: Node, b: Node, c: Node, d: Node): { ta: number; tc: number } | null {
  const rx = b.x - a.x, rz = b.z - a.z, sx = d.x - c.x, sz = d.z - c.z
  const den = rx * sz - rz * sx
  if (Math.abs(den) < 1e-14) return null
  const qx = c.x - a.x, qz = c.z - a.z
  const ta = (qx * sz - qz * sx) / den, tc = (qx * rz - qz * rx) / den
  if (ta <= 0 || ta >= 1 || tc <= 0 || tc >= 1) return null
  return { ta, tc }
}
/** ใส่จุดตัดลงระหว่าง a กับจุดจริงถัดไป เรียงตาม alpha */
function insertBetween(n: Node, a: Node) {
  let cur = a.next
  while (cur.inter && cur.alpha < n.alpha) cur = cur.next
  n.next = cur; n.prev = cur.prev; cur.prev.next = n; cur.prev = n
}

export type DiffResult = { kind: 'none' } | { kind: 'empty' } | { kind: 'hole' } | { kind: 'pieces'; polys: Vec[][] }

export function diffConvex(P: Vec[], C: Vec[]): DiffResult {
  const sP = makeList(P), sC = makeList(C)
  // จุดยอดจริงของแต่ละวง
  const realP: Node[] = [], realC: Node[] = []
  { let n = sP; do { realP.push(n); n = n.next } while (n !== sP) }
  { let n = sC; do { realC.push(n); n = n.next } while (n !== sC) }
  let count = 0
  for (let i = 0; i < realP.length; i++) {
    const a = realP[i], b = realP[(i + 1) % realP.length]
    for (let j = 0; j < realC.length; j++) {
      const c = realC[j], d = realC[(j + 1) % realC.length]
      const r = segInter(a, b, c, d)
      if (!r) continue
      const x = a.x + (b.x - a.x) * r.ta, z = a.z + (b.z - a.z) * r.ta
      const n1 = { x, z, inter: true, entry: false, alpha: r.ta, other: null, visited: false } as unknown as Node
      const n2 = { x, z, inter: true, entry: false, alpha: r.tc, other: null, visited: false } as unknown as Node
      n1.other = n2; n2.other = n1
      insertBetween(n1, a); insertBetween(n2, c)
      count++
    }
  }
  if (count === 0) {
    if (pointIn(P[0][0], P[0][1], C)) return { kind: 'empty' }
    if (pointIn(C[0][0], C[0][1], P)) return { kind: 'hole' }
    return { kind: 'none' }
  }
  // ทำเครื่องหมายเข้า/ออก (ผลต่าง: เดินตาม P ไปหน้า, ตาม C ถอยหลัง)
  let fwdP = !pointIn(sP.x, sP.z, C) ? true : false
  // สำหรับ P − C: จุดตัดบน P ที่ "ออกจาก C" คือจุดเริ่มเดินไปข้างหน้า
  { let n = sP; do { if (n.inter) { n.entry = !fwdP ? true : false; fwdP = !fwdP } n = n.next } while (n !== sP) }
  let inP = pointIn(sC.x, sC.z, P)
  { let n = sC; do { if (n.inter) { n.entry = inP; inP = !inP } n = n.next } while (n !== sC) }
  const polys: Vec[][] = []
  const firstUnvisited = () => { let n = sP; do { if (n.inter && !n.visited) return n; n = n.next } while (n !== sP); return null }
  let start: Node | null
  let guard = 0
  while ((start = firstUnvisited()) && guard++ < 1000) {
    const out: Vec[] = []
    let cur: Node = start
    out.push([cur.x, cur.z])
    let steps = 0
    do {
      cur.visited = true; if (cur.other) cur.other.visited = true
      if (cur.entry) { do { cur = cur.next; out.push([cur.x, cur.z]) } while (!cur.inter && steps++ < 100000) }
      else { do { cur = cur.prev; out.push([cur.x, cur.z]) } while (!cur.inter && steps++ < 100000) }
      cur = cur.other!
    } while (!cur.visited && steps++ < 100000)
    out.pop() // จุดสุดท้ายซ้ำกับจุดแรก
    const clean = dedupe(out)
    if (clean.length >= 3 && Math.abs(signedArea(clean)) > 1e-6) polys.push(clean)
  }
  return { kind: 'pieces', polys }
}
function dedupe(pts: Vec[]): Vec[] {
  const out: Vec[] = []
  for (const p of pts) { const l = out[out.length - 1]; if (!l || Math.hypot(l[0] - p[0], l[1] - p[1]) > 1e-7) out.push(p) }
  while (out.length > 1 && Math.hypot(out[0][0] - out[out.length - 1][0], out[0][1] - out[out.length - 1][1]) < 1e-7) out.pop()
  return out
}

/** ตัดแถบ (รายการรูปนูน) ออกจากรูปเดียว → ได้รูปที่เหลือ (อาจหลายรูป) */
export function cutPolygon(poly: Vec[], pieces: Vec[][]): { polys: Vec[][]; touched: boolean; holeSkipped: boolean } {
  let cur: Vec[][] = [poly]
  let touched = false, holeSkipped = false
  let pending = pieces.slice()
  for (let pass = 0; pass < 3 && pending.length; pass++) {
    const deferred: Vec[][] = []
    for (const C of pending) {
      const next: Vec[][] = []
      let deferThis = false
      for (const P of cur) {
        const r = diffConvex(P, C)
        if (r.kind === 'none') next.push(P)
        else if (r.kind === 'empty') touched = true
        else if (r.kind === 'hole') { next.push(P); deferThis = true }
        else { touched = true; next.push(...r.polys) }
      }
      if (deferThis) deferred.push(C)
      cur = next
    }
    pending = deferred
  }
  if (pending.length) holeSkipped = true
  return { polys: cur, touched, holeSkipped }
}

/** ตัดซ้ำจนกว่าจะไม่เหลือส่วนที่ต้องตัด และปัดเศษชิ้นเล็ก */
export function polyArea(p: Vec[]) { return Math.abs(signedArea(p)) }
