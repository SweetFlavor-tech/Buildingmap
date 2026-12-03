import type { Vec } from './types'

export const STUD_M = 0.28

export const dist = (a: Vec, b: Vec) => Math.hypot(b[0] - a[0], b[1] - a[1])
export const round2 = (v: number) => Math.round(v * 100) / 100
export const roundV = (p: Vec): Vec => [round2(p[0]), round2(p[1])]

/** พื้นที่แบบมีเครื่องหมาย: ระบบพิกัด +z ชี้ลงจอ ค่าบวก = ตามเข็มนาฬิกาเมื่อมองจากบน */
export function signedArea(pts: Vec[]): number {
  let s = 0
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i]
    const [x2, z2] = pts[(i + 1) % pts.length]
    s += x1 * z2 - x2 * z1
  }
  return s / 2
}

export const ensureCW = (pts: Vec[]): Vec[] => (signedArea(pts) < 0 ? [...pts].reverse() : pts)

export function perimeter(pts: Vec[]): number {
  let L = 0
  for (let i = 0; i < pts.length; i++) L += dist(pts[i], pts[(i + 1) % pts.length])
  return L
}

export function centroid(pts: Vec[]): Vec {
  const A = signedArea(pts)
  if (Math.abs(A) < 1e-6) {
    let x = 0, z = 0
    for (const p of pts) { x += p[0]; z += p[1] }
    return [x / pts.length, z / pts.length]
  }
  let cx = 0, cz = 0
  for (let i = 0; i < pts.length; i++) {
    const [x1, z1] = pts[i]
    const [x2, z2] = pts[(i + 1) % pts.length]
    const f = x1 * z2 - x2 * z1
    cx += (x1 + x2) * f
    cz += (z1 + z2) * f
  }
  return [cx / (6 * A), cz / (6 * A)]
}

export interface BBox { minX: number; minZ: number; maxX: number; maxZ: number }

export function bbox(lists: Vec[][]): BBox {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity
  for (const pts of lists) for (const [x, z] of pts) {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  return { minX, minZ, maxX, maxZ }
}

export function pointInPoly(p: Vec, pts: Vec[]): boolean {
  let inside = false
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, zi] = pts[i], [xj, zj] = pts[j]
    if ((zi > p[1]) !== (zj > p[1]) && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) inside = !inside
  }
  return inside
}

export function closestOnSeg(p: Vec, a: Vec, b: Vec): { q: Vec; t: number; d: number } {
  const dx = b[0] - a[0], dz = b[1] - a[1]
  const L = dx * dx + dz * dz
  let t = L ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / L : 0
  t = Math.max(0, Math.min(1, t))
  const q: Vec = [a[0] + t * dx, a[1] + t * dz]
  return { q, t, d: dist(p, q) }
}

export function rotatePts(pts: Vec[], c: Vec, ang: number): Vec[] {
  const co = Math.cos(ang), si = Math.sin(ang)
  return pts.map(([x, z]) => {
    const dx = x - c[0], dz = z - c[1]
    return [c[0] + dx * co - dz * si, c[1] + dx * si + dz * co] as Vec
  })
}

export function scalePts(pts: Vec[], anchor: Vec, sx: number, sz: number): Vec[] {
  return pts.map(([x, z]) => [anchor[0] + (x - anchor[0]) * sx, anchor[1] + (z - anchor[1]) * sz] as Vec)
}

/** จุดรอบวงกลม/วงรี (n ด้าน) เรียงตามเข็มนาฬิกา มีจุดตรงแกน X/Z เมื่อ n หาร 4 ลงตัว */
export function ellipsePts(c: Vec, rx: number, rz: number, n: number): Vec[] {
  const out: Vec[] = []
  for (let i = 0; i < n; i++) {
    const a = (2 * Math.PI * i) / n
    out.push([c[0] + rx * Math.cos(a), c[1] + rz * Math.sin(a)])
  }
  return out
}

export const fmtStuds = (v: number) => (Math.abs(v) >= 100 ? Math.round(v).toString() : (Math.round(v * 10) / 10).toString())
export const fmtM = (studs: number) => {
  const m = studs * STUD_M
  return m >= 1000 ? (m / 1000).toFixed(2) + ' กม.' : (m >= 100 ? Math.round(m) : Math.round(m * 10) / 10) + ' ม.'
}

const SEG_ANGLE = Math.PI / 16 // ~11.25° ต่อช่วง

/** วงกลมที่ผ่าน 3 จุด (null ถ้าเกือบอยู่ในแนวเส้นตรง) */
export function circleFrom3(a: Vec, b: Vec, c: Vec): { c: Vec; r: number } | null {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]))
  if (Math.abs(d) < 1e-9) return null
  const a2 = a[0] * a[0] + a[1] * a[1], b2 = b[0] * b[0] + b[1] * b[1], c2 = c[0] * c[0] + c[1] * c[1]
  const ux = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d
  const uz = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d
  return { c: [ux, uz], r: Math.hypot(a[0] - ux, a[1] - uz) }
}

/** จุดภายในของส่วนโค้งจาก a ไป b ที่ผ่าน m (ไม่รวม a, b) — คืน [] ถ้าเกือบตรง */
export function arcThrough(a: Vec, m: Vec, b: Vec): { pts: Vec[]; r: number } {
  const L = dist(a, b)
  const cr = circleFrom3(a, m, b)
  // ความโก่ง (ระยะจาก m ถึงเส้น ab) น้อยมาก = ถือว่าตรง
  const sag = L ? Math.abs((b[0] - a[0]) * (a[1] - m[1]) - (a[0] - m[0]) * (b[1] - a[1])) / L : 0
  if (!cr || sag < Math.max(0.5, L * 0.01)) return { pts: [], r: Infinity }
  const ang = (p: Vec) => Math.atan2(p[1] - cr.c[1], p[0] - cr.c[0])
  const TAU = Math.PI * 2
  const norm = (v: number) => ((v % TAU) + TAU) % TAU
  const ta = ang(a)
  let sweep = norm(ang(b) - ta)
  if (norm(ang(m) - ta) > sweep) sweep -= TAU // ไปอีกทางจึงจะผ่าน m
  const n = Math.max(2, Math.min(48, Math.ceil(Math.abs(sweep) / SEG_ANGLE)))
  const pts: Vec[] = []
  for (let k = 1; k < n; k++) {
    const t = ta + (sweep * k) / n
    pts.push([cr.c[0] + cr.r * Math.cos(t), cr.c[1] + cr.r * Math.sin(t)])
  }
  return { pts, r: cr.r }
}

/** ทำมุมโค้งที่จุดยอด i ด้วยรัศมี r — คืนรายการจุดใหม่ และรัศมีที่ใช้จริง (ถูกจำกัดตามความยาวขอบ) */
export function filletVertex(pts: Vec[], i: number, r: number): { pts: Vec[]; r: number } | null {
  const n = pts.length
  const p = pts[i], a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n]
  const la = dist(p, a), lb = dist(p, b)
  if (la < 1e-6 || lb < 1e-6 || r <= 0) return null
  const ua: Vec = [(a[0] - p[0]) / la, (a[1] - p[1]) / la]
  const ub: Vec = [(b[0] - p[0]) / lb, (b[1] - p[1]) / lb]
  const cos = Math.max(-1, Math.min(1, ua[0] * ub[0] + ua[1] * ub[1]))
  const theta = Math.acos(cos) // มุมภายในระหว่างสองขอบ
  if (theta < 1e-3 || Math.PI - theta < 1e-3) return null // เส้นตรงหรือย้อนกลับ
  let t = r / Math.tan(theta / 2)
  const tMax = Math.min(la, lb) * 0.5
  if (t > tMax) { t = tMax; r = t * Math.tan(theta / 2) }
  const p1: Vec = [p[0] + ua[0] * t, p[1] + ua[1] * t]
  const p2: Vec = [p[0] + ub[0] * t, p[1] + ub[1] * t]
  const bis: Vec = [ua[0] + ub[0], ua[1] + ub[1]]
  const bl = Math.hypot(bis[0], bis[1])
  const h = r / Math.sin(theta / 2)
  const c: Vec = [p[0] + (bis[0] / bl) * h, p[1] + (bis[1] / bl) * h]
  const a1 = Math.atan2(p1[1] - c[1], p1[0] - c[0])
  let sweep = Math.atan2(p2[1] - c[1], p2[0] - c[0]) - a1
  while (sweep > Math.PI) sweep -= 2 * Math.PI
  while (sweep < -Math.PI) sweep += 2 * Math.PI
  const segs = Math.max(2, Math.ceil(Math.abs(sweep) / SEG_ANGLE))
  const arc: Vec[] = []
  for (let k = 0; k <= segs; k++) { const tt = a1 + (sweep * k) / segs; arc.push([c[0] + r * Math.cos(tt), c[1] + r * Math.sin(tt)]) }
  return { pts: [...pts.slice(0, i), ...arc, ...pts.slice(i + 1)], r }
}

/** ทำมุมโค้งทุกจุดยอดพร้อมกัน (คำนวณจากรูปเดิม ส่วนโค้งจึงไม่ทับกัน) */
export function filletAll(pts: Vec[], r: number): Vec[] {
  const out: Vec[] = []
  const n = pts.length
  for (let i = 0; i < n; i++) {
    // ข้ามมุมที่หักน้อย (เช่น จุดบนส่วนโค้งเดิม) ไม่ให้จุดงอกเพิ่ม
    const p = pts[i], a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n]
    const turn = Math.abs(Math.atan2((p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0]), (p[0] - a[0]) * (b[0] - p[0]) + (p[1] - a[1]) * (b[1] - p[1])))
    if (turn < (25 * Math.PI) / 180) { out.push(p); continue }
    const res = filletVertex(pts, i, r)
    if (!res) { out.push(pts[i]); continue }
    out.push(...res.pts.slice(i, i + res.pts.length - pts.length + 1))
  }
  return out
}

// ================= Pen (เส้นโค้งเบซิเยร์) =================
/** จุดยึดของ Pen: p = ตำแหน่ง, h = ด้ามจับขาออก (ขาเข้าเป็นด้านตรงข้ามแบบสมมาตร) */
export interface PenAnchor { p: Vec; h?: Vec }
export const handleIn = (a: PenAnchor): Vec | undefined => (a.h ? [2 * a.p[0] - a.h[0], 2 * a.p[1] - a.h[1]] : undefined)

function bez(a: Vec, c1: Vec, c2: Vec, b: Vec, t: number): Vec {
  const u = 1 - t
  return [
    u * u * u * a[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * b[0],
    u * u * u * a[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * b[1],
  ]
}

/** แปลงเส้น Pen เป็นรายการจุด (ช่วงตรงคงไว้เป็นจุดเดียว ช่วงโค้งแบ่งย่อยตามความยาว) */
export function flattenPen(an: PenAnchor[], closed: boolean): Vec[] {
  const n = an.length
  const out: Vec[] = []
  const segs = closed ? n : n - 1
  for (let i = 0; i < segs; i++) {
    const a = an[i], b = an[(i + 1) % n]
    const c1 = a.h ?? a.p, c2 = handleIn(b) ?? b.p
    out.push(a.p)
    if (!a.h && !b.h) continue
    const L = dist(a.p, c1) + dist(c1, c2) + dist(c2, b.p)
    const k = Math.max(6, Math.min(40, Math.ceil(L / 6)))
    for (let j = 1; j < k; j++) out.push(bez(a.p, c1, c2, b.p, j / k))
  }
  if (!closed && n) out.push(an[n - 1].p)
  return out
}
