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
