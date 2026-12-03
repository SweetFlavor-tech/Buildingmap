// ตัววาด 3D ด้วย WebGL2 แบบเบา (ไม่ใช้ไลบรารี)
import type { Part } from './types'
import type { M4, V3 } from './math'
import { DEG, eulerToM3, lookAt, m4inv, m4mul, m4point, m4trs, ortho, perspective, v3 } from './math'
import type { Mesh } from './mesh'
import { buildUnitMesh, renderScale, unitMesh } from './mesh'

export interface Camera { target: V3; yaw: number; pitch: number; dist: number; ortho: boolean }
export interface GizmoSpec { center: V3; axes: [V3, V3, V3]; mode: 'move' | 'rotate' | 'scale'; len: number; active: number | null; hover: number | null }
export interface Hit { part: Part; t: number; point: V3; nLocal: V3 }

const VS = `#version 300 es
layout(location=0) in vec3 aPos; layout(location=1) in vec3 aN; layout(location=2) in vec3 aC;
uniform mat4 uVP; uniform mat4 uM; uniform mat3 uNM;
out vec3 vN; out vec3 vC;
void main(){ vN = uNM * aN; vC = aC; gl_Position = uVP * uM * vec4(aPos, 1.0); }`
const FS = `#version 300 es
precision highp float;
in vec3 vN; in vec3 vC; uniform vec3 uColor; uniform float uAlpha; uniform vec3 uTint; uniform float uTintAmt; uniform float uFlat;
out vec4 o;
void main(){
  vec3 n = normalize(vN); if(!gl_FrontFacing) n = -n;
  vec3 L = normalize(vec3(0.45, 0.85, 0.3));
  float d = max(dot(n, L), 0.0), hemi = 0.5 + 0.5 * n.y;
  vec3 base = uColor * vC;
  vec3 c = mix(base * (0.36 + 0.22 * hemi + 0.55 * d), base, uFlat);
  o = vec4(mix(c, uTint, uTintAmt), uAlpha);
}`
const LVS = `#version 300 es
layout(location=0) in vec3 aPos; layout(location=1) in vec4 aCol;
uniform mat4 uVP; out vec4 vC;
void main(){ vC = aCol; gl_Position = uVP * vec4(aPos, 1.0); }`
const LFS = `#version 300 es
precision highp float; in vec4 vC; out vec4 o; void main(){ o = vC; }`

const hex = (h: string): V3 => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255]
export const AXIS_COLORS: V3[] = [[0.9, 0.25, 0.25], [0.35, 0.78, 0.3], [0.25, 0.5, 0.95]]

interface GpuMesh { vao: WebGLVertexArrayObject; count: number; evao: WebGLVertexArrayObject; ecount: number }

export class Renderer {
  gl: WebGL2RenderingContext
  prog: WebGLProgram; lprog: WebGLProgram
  u: Record<string, WebGLUniformLocation | null> = {}
  lu: Record<string, WebGLUniformLocation | null> = {}
  gpu = new WeakMap<Mesh, GpuMesh>()
  lineBuf: WebGLBuffer; lineVao: WebGLVertexArrayObject
  w = 1; h = 1; dpr = 1
  cam: Camera = { target: [0, 0, 0], yaw: -0.65, pitch: 0.55, dist: 60, ortho: false }
  vp: M4 = new Float32Array(16); ivp: M4 = new Float32Array(16); eye: V3 = [0, 0, 0]
  sphere = buildUnitMesh('Ball'); cube = buildUnitMesh('Block')

  constructor(public canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', { antialias: true, alpha: false })
    if (!gl) throw new Error('เบราว์เซอร์นี้ไม่รองรับ WebGL2')
    this.gl = gl
    this.prog = this.program(VS, FS); this.lprog = this.program(LVS, LFS)
    for (const n of ['uVP', 'uM', 'uNM', 'uColor', 'uAlpha', 'uTint', 'uTintAmt', 'uFlat']) this.u[n] = gl.getUniformLocation(this.prog, n)
    this.lu.uVP = gl.getUniformLocation(this.lprog, 'uVP')
    this.lineBuf = gl.createBuffer()!
    this.lineVao = gl.createVertexArray()!
    gl.bindVertexArray(this.lineVao)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuf)
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0)
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 12)
    gl.bindVertexArray(null)
  }
  private program(vs: string, fs: string) {
    const gl = this.gl
    const sh = (t: number, s: string) => { const x = gl.createShader(t)!; gl.shaderSource(x, s); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(x) || 'shader'); return x }
    const p = gl.createProgram()!
    gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p)
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'link')
    return p
  }
  private upload(m: Mesh): GpuMesh {
    let g = this.gpu.get(m)
    if (g) return g
    const gl = this.gl
    const vao = gl.createVertexArray()!
    gl.bindVertexArray(vao)
    const pb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, pb); gl.bufferData(gl.ARRAY_BUFFER, m.pos, gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0)
    const nb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, nb); gl.bufferData(gl.ARRAY_BUFFER, m.nrm, gl.STATIC_DRAW)
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 0, 0)
    if (m.col) { const cb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, cb); gl.bufferData(gl.ARRAY_BUFFER, m.col, gl.STATIC_DRAW); gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 0, 0) }
    else gl.disableVertexAttribArray(2)
    const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.idx, gl.STATIC_DRAW)
    const evao = gl.createVertexArray()!
    gl.bindVertexArray(evao)
    const eb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, eb); gl.bufferData(gl.ARRAY_BUFFER, m.edges, gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0)
    gl.bindVertexArray(null)
    g = { vao, count: m.idx.length, evao, ecount: m.edges.length / 3 }
    this.gpu.set(m, g)
    return g
  }

  resize(w: number, h: number, dpr: number) {
    this.w = w; this.h = h; this.dpr = dpr
    this.canvas.width = Math.max(1, Math.round(w * dpr)); this.canvas.height = Math.max(1, Math.round(h * dpr))
  }
  updateCamera() {
    const c = this.cam
    c.pitch = Math.max(-89.5 * DEG, Math.min(89.5 * DEG, c.pitch))
    const dir: V3 = [Math.cos(c.pitch) * Math.sin(c.yaw), Math.sin(c.pitch), Math.cos(c.pitch) * Math.cos(c.yaw)]
    this.eye = v3.add(c.target, v3.mul(dir, c.dist))
    const view = lookAt(this.eye, c.target, [0, 1, 0])
    const aspect = this.w / this.h
    const near = Math.max(0.05, c.dist * 0.01), far = c.dist * 60 + 4000
    let proj: M4
    if (c.ortho) { const hh = c.dist * Math.tan(25 * DEG) * 2; proj = ortho(hh * aspect, hh, -far, far) }
    else proj = perspective(50 * DEG, aspect, near, far)
    this.vp = m4mul(proj, view)
    this.ivp = m4inv(this.vp) ?? this.ivp
  }
  /** รังสีจากตำแหน่งหน้าจอ (px, CSS) */
  ray(sx: number, sy: number): { ro: V3; rd: V3 } {
    const x = (sx / this.w) * 2 - 1, y = 1 - (sy / this.h) * 2
    const a = m4point(this.ivp, [x, y, -1]), b = m4point(this.ivp, [x, y, 1])
    return { ro: a, rd: v3.norm(v3.sub(b, a)) }
  }
  project(p: V3): [number, number, number] {
    const m = this.vp
    const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]
    const z = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14], w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15]
    return [((x / w + 1) / 2) * this.w, ((1 - y / w) / 2) * this.h, w]
  }
  /** ความยาวในโลกที่ดูเท่ากับ px พิกเซลที่ตำแหน่ง p */
  worldPerPx(p: V3) {
    if (this.cam.ortho) return (this.cam.dist * Math.tan(25 * DEG) * 2) / this.h
    const d = v3.len(v3.sub(p, this.eye))
    return (2 * d * Math.tan(25 * DEG)) / this.h
  }

  pick(sx: number, sy: number, parts: Part[]): Hit | null {
    const { ro, rd } = this.ray(sx, sy)
    let best: Hit | null = null
    for (const p of parts) {
      if (p.hidden) continue
      const M = m4trs(p.pos, eulerToM3(p.rot), renderScale(p))
      const inv = m4inv(M)
      if (!inv) continue
      const o = m4point(inv, ro)
      const d: V3 = [inv[0] * rd[0] + inv[4] * rd[1] + inv[8] * rd[2], inv[1] * rd[0] + inv[5] * rd[1] + inv[9] * rd[2], inv[2] * rd[0] + inv[6] * rd[1] + inv[10] * rd[2]]
      // AABB หน่วย
      let t0 = -Infinity, t1 = Infinity
      for (let k = 0; k < 3; k++) {
        if (Math.abs(d[k]) < 1e-12) { if (o[k] < -0.5 || o[k] > 0.5) { t0 = Infinity; break } continue }
        let a = (-0.5 - o[k]) / d[k], b = (0.5 - o[k]) / d[k]
        if (a > b) [a, b] = [b, a]
        t0 = Math.max(t0, a); t1 = Math.min(t1, b)
      }
      if (t0 > t1 || t1 < 0 || (best && t0 > best.t)) continue
      const m = unitMesh(p)
      for (let i = 0; i < m.idx.length; i += 3) {
        const ia = m.idx[i] * 3, ib = m.idx[i + 1] * 3, ic = m.idx[i + 2] * 3
        const A: V3 = [m.pos[ia], m.pos[ia + 1], m.pos[ia + 2]], B: V3 = [m.pos[ib], m.pos[ib + 1], m.pos[ib + 2]], C: V3 = [m.pos[ic], m.pos[ic + 1], m.pos[ic + 2]]
        const e1 = v3.sub(B, A), e2 = v3.sub(C, A), pv = v3.cross(d, e2), det = v3.dot(e1, pv)
        if (Math.abs(det) < 1e-12) continue
        const tv = v3.sub(o, A), u = v3.dot(tv, pv) / det
        if (u < 0 || u > 1) continue
        const qv = v3.cross(tv, e1), w = v3.dot(d, qv) / det
        if (w < 0 || u + w > 1) continue
        const t = v3.dot(e2, qv) / det
        if (t > 1e-6 && (!best || t < best.t)) best = { part: p, t, point: v3.add(ro, v3.mul(rd, t)), nLocal: v3.norm(v3.cross(e1, e2)) }
      }
    }
    return best
  }

  private drawMesh(m: Mesh, M: M4, nm: Float32Array, color: V3, alpha: number, tint: V3, tintAmt: number, flat = 0) {
    const gl = this.gl, g = this.upload(m)
    gl.uniformMatrix4fv(this.u.uM, false, M); gl.uniformMatrix3fv(this.u.uNM, false, nm)
    gl.uniform3fv(this.u.uColor, color); gl.uniform1f(this.u.uAlpha, alpha)
    gl.uniform3fv(this.u.uTint, tint); gl.uniform1f(this.u.uTintAmt, tintAmt); gl.uniform1f(this.u.uFlat, flat)
    gl.vertexAttrib3f(2, 1, 1, 1) // สีต่อจุดเริ่มต้น = ขาว (ใช้เมื่อชิ้นไม่มีสีต่อจุด)
    gl.bindVertexArray(g.vao); gl.drawElements(gl.TRIANGLES, g.count, gl.UNSIGNED_INT, 0)
  }
  private lines(data: number[], depth: boolean) {
    if (!data.length) return
    const gl = this.gl
    gl.useProgram(this.lprog); gl.uniformMatrix4fv(this.lu.uVP, false, this.vp)
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lineBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.DYNAMIC_DRAW)
    if (depth) gl.enable(gl.DEPTH_TEST); else gl.disable(gl.DEPTH_TEST)
    gl.bindVertexArray(this.lineVao); gl.drawArrays(gl.LINES, 0, data.length / 7)
  }

  render(o: { parts: Part[]; selected: Set<string>; lines?: number[]; gizmo?: GizmoSpec | null; grid: boolean; gridStep: number }) {
    const gl = this.gl
    this.updateCamera()
    gl.viewport(0, 0, this.canvas.width, this.canvas.height)
    gl.clearColor(0.86, 0.88, 0.9, 1); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)
    gl.enable(gl.DEPTH_TEST); gl.depthFunc(gl.LEQUAL); gl.disable(gl.CULL_FACE)
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)

    // ---- กริดพื้น ----
    if (o.grid) this.lines(this.gridLines(o.gridStep), true)

    // ---- ชิ้นงาน ----
    gl.useProgram(this.prog); gl.uniformMatrix4fv(this.u.uVP, false, this.vp)
    const orange: V3 = [1, 0.48, 0.1]
    const vis = o.parts.filter((p) => !p.hidden)
    const opaque = vis.filter((p) => p.transparency < 0.01), trans = vis.filter((p) => p.transparency >= 0.01)
    trans.sort((a, b) => v3.len(v3.sub(b.pos, this.eye)) - v3.len(v3.sub(a.pos, this.eye)))
    const drawPart = (p: Part) => {
      const R = eulerToM3(p.rot), s = renderScale(p)
      const M = m4trs(p.pos, R, s)
      const nm = new Float32Array([R[0] / s[0], R[3] / s[0], R[6] / s[0], R[1] / s[1], R[4] / s[1], R[7] / s[1], R[2] / s[2], R[5] / s[2], R[8] / s[2]])
      const sel = o.selected.has(p.id)
      this.drawMesh(unitMesh(p), M, nm, hex(p.color), 1 - p.transparency, orange, sel ? 0.18 : 0, p.material === 'Neon' ? 0.85 : 0)
    }
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1, 1)
    opaque.forEach(drawPart)
    gl.depthMask(false); trans.forEach(drawPart); gl.depthMask(true)
    gl.disable(gl.POLYGON_OFFSET_FILL)

    // ---- ขอบ: ชิ้นทั่วไปจาง ๆ, ชิ้นที่เลือกสีส้ม ----
    gl.useProgram(this.lprog); gl.uniformMatrix4fv(this.lu.uVP, false, this.vp)
    const edgeData: number[] = [], selEdges: number[] = []
    for (const p of vis) {
      const sel = o.selected.has(p.id)
      if (!sel && vis.length > 400) continue
      const m = unitMesh(p), M = m4trs(p.pos, eulerToM3(p.rot), renderScale(p))
      const col = sel ? [1, 0.48, 0.1, 1] : [0, 0, 0, 0.22]
      const out = sel ? selEdges : edgeData
      for (let i = 0; i < m.edges.length; i += 3) { const w = m4point(M, [m.edges[i], m.edges[i + 1], m.edges[i + 2]]); out.push(w[0], w[1], w[2], col[0], col[1], col[2], col[3]) }
    }
    this.lines(edgeData, true)
    this.lines(selEdges, false)
    if (o.lines?.length) this.lines(o.lines, false)

    // ---- ตัวจับ ----
    if (o.gizmo) this.drawGizmo(o.gizmo)
  }

  gridLines(step: number): number[] {
    const c = this.cam
    const cands = [1, 2, 4, 8, 16, 32, 64, 128, 256, 512]
    const base = Math.max(step || 1, cands.find((x) => x >= c.dist / 30) ?? 512)
    const n = 40, major = base * 8
    const cx = Math.round(c.target[0] / base) * base, cz = Math.round(c.target[2] / base) * base
    const out: number[] = []
    for (let i = -n; i <= n; i++) {
      const x = cx + i * base, z = cz + i * base
      const ax = Math.abs(x) < 1e-6, az = Math.abs(z) < 1e-6
      const mx = Math.abs(x / major - Math.round(x / major)) < 1e-6, mz = Math.abs(z / major - Math.round(z / major)) < 1e-6
      const colX = ax ? [0.25, 0.5, 0.95, 0.9] : [0, 0, 0, mx ? 0.22 : 0.09]
      const colZ = az ? [0.9, 0.25, 0.25, 0.9] : [0, 0, 0, mz ? 0.22 : 0.09]
      out.push(x, 0, cz - n * base, ...colX, x, 0, cz + n * base, ...colX)
      out.push(cx - n * base, 0, z, ...colZ, cx + n * base, 0, z, ...colZ)
    }
    return out
  }

  drawGizmo(g: GizmoSpec) {
    const gl = this.gl
    gl.clear(gl.DEPTH_BUFFER_BIT)
    const L: number[] = []
    const col = (k: number): number[] => { const c = g.active === k || g.hover === k ? [1, 0.85, 0.2] : AXIS_COLORS[k]; return [c[0], c[1], c[2], 1] }
    if (g.mode === 'rotate') {
      for (let k = 0; k < 3; k++) {
        const ring = this.ringPoints(g.center, g.axes[k], g.len, 64)
        const c = col(k)
        for (let i = 0; i < ring.length; i++) { const a = ring[i], b = ring[(i + 1) % ring.length]; L.push(...a, ...c, ...b, ...c) }
        // วงซ้อนเพื่อให้เส้นหนาขึ้น
        const ring2 = this.ringPoints(g.center, g.axes[k], g.len * 1.012, 64)
        for (let i = 0; i < ring2.length; i++) { const a = ring2[i], b = ring2[(i + 1) % ring2.length]; L.push(...a, ...c, ...b, ...c) }
      }
      this.lines(L, false)
      return
    }
    for (let k = 0; k < 3; k++) {
      const tip = v3.add(g.center, v3.mul(g.axes[k], g.len))
      const c = col(k)
      L.push(...g.center, ...c, ...tip, ...c)
    }
    this.lines(L, false)
    gl.useProgram(this.prog); gl.uniformMatrix4fv(this.u.uVP, false, this.vp)
    gl.enable(gl.DEPTH_TEST)
    for (let k = 0; k < 3; k++) {
      const tip = v3.add(g.center, v3.mul(g.axes[k], g.len))
      const s = this.worldPerPx(tip) * 11
      const c = col(k)
      const M = m4trs(tip, [1, 0, 0, 0, 1, 0, 0, 0, 1], [s, s, s])
      this.drawMesh(g.mode === 'scale' ? this.cube : this.sphere, M, new Float32Array([1 / s, 0, 0, 0, 1 / s, 0, 0, 0, 1 / s]), [c[0], c[1], c[2]], 1, [0, 0, 0], 0, 0.5)
    }
  }
  ringPoints(c: V3, axis: V3, r: number, n: number): V3[] {
    const a = Math.abs(axis[1]) < 0.9 ? v3.norm(v3.cross(axis, [0, 1, 0])) : v3.norm(v3.cross(axis, [1, 0, 0]))
    const b = v3.cross(axis, a)
    const out: V3[] = []
    for (let i = 0; i < n; i++) { const t = (i / n) * Math.PI * 2; out.push(v3.add(c, v3.add(v3.mul(a, Math.cos(t) * r), v3.mul(b, Math.sin(t) * r)))) }
    return out
  }
}
