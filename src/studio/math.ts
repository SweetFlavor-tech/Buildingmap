// คณิตศาสตร์ 3D ขนาดเล็ก (mat4 แบบ column-major เหมือน WebGL)
export type V3 = [number, number, number]
export type M3 = number[] // 9 ค่า แถวต่อแถว (row-major) ใช้กับการหมุน
export type M4 = Float32Array

export const v3 = {
  add: (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a: V3) => Math.hypot(a[0], a[1], a[2]),
  norm: (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l] },
}

export const DEG = Math.PI / 180

// ---------- การหมุน 3x3 (row-major) ----------
export function m3mul(a: M3, b: M3): M3 {
  const r = new Array(9).fill(0)
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j]
  return r
}
export const m3apply = (m: M3, v: V3): V3 => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]]
export const m3T = (m: M3): M3 => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]]
export const rotX = (a: number): M3 => { const c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, c, -s, 0, s, c] }
export const rotY = (a: number): M3 => { const c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 1, 0, -s, 0, c] }
export const rotZ = (a: number): M3 => { const c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, s, c, 0, 0, 0, 1] }
export function rotAxis(axis: V3, a: number): M3 {
  const [x, y, z] = v3.norm(axis), c = Math.cos(a), s = Math.sin(a), t = 1 - c
  return [t * x * x + c, t * x * y - s * z, t * x * z + s * y, t * x * y + s * z, t * y * y + c, t * y * z - s * x, t * x * z - s * y, t * y * z + s * x, t * z * z + c]
}

/** มุมแบบ Roblox Orientation: R = Ry(y) · Rx(x) · Rz(z) (องศา) */
export const eulerToM3 = (e: V3): M3 => m3mul(m3mul(rotY(e[1] * DEG), rotX(e[0] * DEG)), rotZ(e[2] * DEG))
export function m3ToEuler(m: M3): V3 {
  // m = Ry Rx Rz → m[5] (r12) = -sin(x)
  const sx = Math.max(-1, Math.min(1, -m[5]))
  const x = Math.asin(sx)
  let y: number, z: number
  if (Math.abs(sx) < 0.99999) { y = Math.atan2(m[2], m[8]); z = Math.atan2(m[3], m[4]) }
  else { y = Math.atan2(-m[6], m[0]); z = 0 }
  const r = (v: number) => { const d = Math.round((v / DEG) * 1000) / 1000; return d === -180 ? 180 : d === 0 ? 0 : d }
  return [r(x), r(y), r(z)]
}

// ---------- mat4 ----------
export function m4(): M4 { const m = new Float32Array(16); m[0] = m[5] = m[10] = m[15] = 1; return m }
export function m4mul(a: M4, b: M4): M4 {
  const r = new Float32Array(16)
  for (let c = 0; c < 4; c++) for (let rr = 0; rr < 4; rr++) {
    let s = 0
    for (let k = 0; k < 4; k++) s += a[k * 4 + rr] * b[c * 4 + k]
    r[c * 4 + rr] = s
  }
  return r
}
/** ประกอบ T·R·S จากตำแหน่ง การหมุน (3x3) และขนาด */
export function m4trs(t: V3, r: M3, s: V3): M4 {
  const m = new Float32Array(16)
  for (let c = 0; c < 3; c++) { m[c * 4] = r[c] * s[c]; m[c * 4 + 1] = r[3 + c] * s[c]; m[c * 4 + 2] = r[6 + c] * s[c] }
  m[12] = t[0]; m[13] = t[1]; m[14] = t[2]; m[15] = 1
  return m
}
export function m4inv(m: M4): M4 | null {
  const inv = new Float32Array(16)
  inv[0] = m[5] * m[10] * m[15] - m[5] * m[11] * m[14] - m[9] * m[6] * m[15] + m[9] * m[7] * m[14] + m[13] * m[6] * m[11] - m[13] * m[7] * m[10]
  inv[4] = -m[4] * m[10] * m[15] + m[4] * m[11] * m[14] + m[8] * m[6] * m[15] - m[8] * m[7] * m[14] - m[12] * m[6] * m[11] + m[12] * m[7] * m[10]
  inv[8] = m[4] * m[9] * m[15] - m[4] * m[11] * m[13] - m[8] * m[5] * m[15] + m[8] * m[7] * m[13] + m[12] * m[5] * m[11] - m[12] * m[7] * m[9]
  inv[12] = -m[4] * m[9] * m[14] + m[4] * m[10] * m[13] + m[8] * m[5] * m[14] - m[8] * m[6] * m[13] - m[12] * m[5] * m[10] + m[12] * m[6] * m[9]
  inv[1] = -m[1] * m[10] * m[15] + m[1] * m[11] * m[14] + m[9] * m[2] * m[15] - m[9] * m[3] * m[14] - m[13] * m[2] * m[11] + m[13] * m[3] * m[10]
  inv[5] = m[0] * m[10] * m[15] - m[0] * m[11] * m[14] - m[8] * m[2] * m[15] + m[8] * m[3] * m[14] + m[12] * m[2] * m[11] - m[12] * m[3] * m[10]
  inv[9] = -m[0] * m[9] * m[15] + m[0] * m[11] * m[13] + m[8] * m[1] * m[15] - m[8] * m[3] * m[13] - m[12] * m[1] * m[11] + m[12] * m[3] * m[9]
  inv[13] = m[0] * m[9] * m[14] - m[0] * m[10] * m[13] - m[8] * m[1] * m[14] + m[8] * m[2] * m[13] + m[12] * m[1] * m[10] - m[12] * m[2] * m[9]
  inv[2] = m[1] * m[6] * m[15] - m[1] * m[7] * m[14] - m[5] * m[2] * m[15] + m[5] * m[3] * m[14] + m[13] * m[2] * m[7] - m[13] * m[3] * m[6]
  inv[6] = -m[0] * m[6] * m[15] + m[0] * m[7] * m[14] + m[4] * m[2] * m[15] - m[4] * m[3] * m[14] - m[12] * m[2] * m[7] + m[12] * m[3] * m[6]
  inv[10] = m[0] * m[5] * m[15] - m[0] * m[7] * m[13] - m[4] * m[1] * m[15] + m[4] * m[3] * m[13] + m[12] * m[1] * m[7] - m[12] * m[3] * m[5]
  inv[14] = -m[0] * m[5] * m[14] + m[0] * m[6] * m[13] + m[4] * m[1] * m[14] - m[4] * m[2] * m[13] - m[12] * m[1] * m[6] + m[12] * m[2] * m[5]
  inv[3] = -m[1] * m[6] * m[11] + m[1] * m[7] * m[10] + m[5] * m[2] * m[11] - m[5] * m[3] * m[10] - m[9] * m[2] * m[7] + m[9] * m[3] * m[6]
  inv[7] = m[0] * m[6] * m[11] - m[0] * m[7] * m[10] - m[4] * m[2] * m[11] + m[4] * m[3] * m[10] + m[8] * m[2] * m[7] - m[8] * m[3] * m[6]
  inv[11] = -m[0] * m[5] * m[11] + m[0] * m[7] * m[9] + m[4] * m[1] * m[11] - m[4] * m[3] * m[9] - m[8] * m[1] * m[7] + m[8] * m[3] * m[5]
  inv[15] = m[0] * m[5] * m[10] - m[0] * m[6] * m[9] - m[4] * m[1] * m[10] + m[4] * m[2] * m[9] + m[8] * m[1] * m[6] - m[8] * m[2] * m[5]
  let det = m[0] * inv[0] + m[1] * inv[4] + m[2] * inv[8] + m[3] * inv[12]
  if (Math.abs(det) < 1e-12) return null
  det = 1 / det
  for (let i = 0; i < 16; i++) inv[i] *= det
  return inv
}
export function m4point(m: M4, p: V3): V3 {
  const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15]
  return [(m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / w, (m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w, (m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]) / w]
}
export const m4dir = (m: M4, d: V3): V3 => [m[0] * d[0] + m[4] * d[1] + m[8] * d[2], m[1] * d[0] + m[5] * d[1] + m[9] * d[2], m[2] * d[0] + m[6] * d[1] + m[10] * d[2]]

export function perspective(fovy: number, aspect: number, near: number, far: number): M4 {
  const f = 1 / Math.tan(fovy / 2), m = new Float32Array(16)
  m[0] = f / aspect; m[5] = f; m[10] = (far + near) / (near - far); m[11] = -1; m[14] = (2 * far * near) / (near - far)
  return m
}
export function ortho(w: number, h: number, near: number, far: number): M4 {
  const m = new Float32Array(16)
  m[0] = 2 / w; m[5] = 2 / h; m[10] = -2 / (far - near); m[14] = -(far + near) / (far - near); m[15] = 1
  return m
}
export function lookAt(eye: V3, target: V3, up: V3): M4 {
  const z = v3.norm(v3.sub(eye, target)), x = v3.norm(v3.cross(up, z)), y = v3.cross(z, x), m = new Float32Array(16)
  m[0] = x[0]; m[4] = x[1]; m[8] = x[2]; m[12] = -v3.dot(x, eye)
  m[1] = y[0]; m[5] = y[1]; m[9] = y[2]; m[13] = -v3.dot(y, eye)
  m[2] = z[0]; m[6] = z[1]; m[10] = z[2]; m[14] = -v3.dot(z, eye)
  m[15] = 1
  return m
}

/** จุดบนเส้น (o + t·d) ที่ใกล้รังสี (ro + s·rd) ที่สุด → คืน t */
export function closestOnLineToRay(o: V3, d: V3, ro: V3, rd: V3): number {
  const w = v3.sub(o, ro), a = v3.dot(d, d), b = v3.dot(d, rd), c = v3.dot(rd, rd), dd = v3.dot(d, w), e = v3.dot(rd, w)
  const den = a * c - b * b
  if (Math.abs(den) < 1e-9) return 0
  return (b * e - c * dd) / den
}
export function rayPlane(ro: V3, rd: V3, p: V3, n: V3): V3 | null {
  const den = v3.dot(rd, n)
  if (Math.abs(den) < 1e-9) return null
  const t = v3.dot(v3.sub(p, ro), n) / den
  return t < 0 ? null : v3.add(ro, v3.mul(rd, t))
}
