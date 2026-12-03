import { useEffect, useRef, useState } from 'react'
import type { PointerEvent as RPE } from 'react'
import type { Part } from './types'
import type { M3, V3 } from './math'
import { DEG, closestOnLineToRay, eulerToM3, m3ToEuler, m3apply, m3mul, rayPlane, rotAxis, v3 } from './math'
import { Renderer } from './renderer'
import type { GizmoSpec } from './renderer'
import { makePart, mapParts, sbegin, scancel, scommit, send, sget, slive, stoast, sui, useS } from './store'
import { renderScale as renderScaleSafe } from './mesh'
import { getState as get2d } from '../store'
import { buildingCenter } from './sactions'

type Axis = 0 | 1 | 2
type Gest =
  | { kind: 'orbit'; x: number; y: number; yaw: number; pitch: number }
  | { kind: 'pan'; x: number; y: number; target: V3 }
  | { kind: 'gizmo'; mode: 'move' | 'rotate' | 'scale'; axis: Axis; dir: V3; center: V3; t0: number; p0: V3 | null; base: Part[] }
  | { kind: 'pull'; part: Part; k: Axis; sgn: number; n: V3; origin: V3; t0: number }
  | { kind: 'box'; x0: number; y0: number; x1: number; y1: number; add: boolean }
  | { kind: 'click'; x: number; y: number; id: string | null; shift: boolean }

/** โหมดแบบ Blender: G ย้าย / R หมุน / S ย่อขยาย */
interface Modal { kind: 'G' | 'R' | 'S'; axis: Axis | null; center: V3; base: Part[]; sx: number; sy: number; p0: V3 | null }

/** ใช้บอกส่วนอื่นว่ากำลังอยู่ในโหมด G/R/S (กันคีย์ลัดชนกัน) */
export const modalActive = { current: false }
/** กำลังวาดแล้วดึง (กันคีย์ตัวเลขชนกับคีย์ลัด) */
export const drawActive = { current: false }

interface Frame { origin: V3; n: V3; u: V3; v: V3; host?: Part; k?: Axis; sgn?: number; iu?: Axis; iv?: Axis; hu?: number; hv?: number }
interface Draw { shape: 'rect' | 'circle' | 'poly'; F: Frame; pts: [number, number][]; phase: 'base' | 'height'; h: number; typed: string }

/** กล่องขนาด size (ศูนย์กลาง 0) ลบช่อง [lo,hi] → กล่องที่เหลือไม่เกิน 6 ชิ้น (พิกัดของชิ้น) */
export function boxMinusBox(size: V3, lo: V3, hi: V3): { c: V3; size: V3 }[] {
  const H0: V3 = v3.mul(size, -0.5), H1: V3 = v3.mul(size, 0.5)
  const L: V3 = [0, 1, 2].map((k) => Math.max(H0[k], Math.min(H1[k], lo[k]))) as V3
  const U: V3 = [0, 1, 2].map((k) => Math.max(H0[k], Math.min(H1[k], hi[k]))) as V3
  const out: { c: V3; size: V3 }[] = []
  const add = (a: V3, b: V3) => {
    const sz = v3.sub(b, a)
    if (sz.every((x) => x > 0.01)) out.push({ c: v3.mul(v3.add(a, b), 0.5), size: sz })
  }
  // ตามแกน 0 ทั้งก้อน → แกน 1 ภายในช่วงแกน 0 → แกน 2 ภายในช่วงแกน 0,1
  add([H0[0], H0[1], H0[2]], [L[0], H1[1], H1[2]])
  add([U[0], H0[1], H0[2]], [H1[0], H1[1], H1[2]])
  add([L[0], H0[1], H0[2]], [U[0], L[1], H1[2]])
  add([L[0], U[1], H0[2]], [U[0], H1[1], H1[2]])
  add([L[0], L[1], H0[2]], [U[0], U[1], L[2]])
  add([L[0], L[1], U[2]], [U[0], U[1], H1[2]])
  return out
}

const snapV = (v: number, s: number) => (s > 0 ? Math.round(v / s) * s : Math.round(v * 1000) / 1000)
const AX_NAME = ['X', 'Y', 'Z']

export default function Viewport() {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const R = useRef<Renderer | null>(null)
  const doc = useS((s) => s.doc)
  const ui = useS((s) => s.ui)
  const [err, setErr] = useState<string | null>(null)
  const [hud, setHud] = useState('')
  const [boxRect, setBoxRect] = useState<null | { x: number; y: number; w: number; h: number }>(null)
  const gest = useRef<Gest | null>(null)
  const modal = useRef<Modal | null>(null)
  const mouse = useRef<[number, number]>([0, 0])
  const hoverAxis = useRef<number | null>(null)
  const hoverFace = useRef<{ part: Part; k: Axis; sgn: number } | null>(null)
  const raf = useRef(0)
  const dr = useRef<Draw | null>(null)
  const cursor = useRef<V3 | null>(null)
  const cursor2 = useRef<[number, number] | null>(null)
  const hoverFrame = useRef<Frame | null>(null)
  const lastClick = useRef({ t: 0, x: 0, y: 0 })
  const spaceDown = useRef(false)

  // ---------- เริ่ม WebGL ----------
  useEffect(() => {
    try { R.current = new Renderer(canvasRef.current!) } catch (e) { setErr((e as Error).message); return }
    const el = wrapRef.current!
    const ro = new ResizeObserver(() => { const r = el.getBoundingClientRect(); R.current?.resize(r.width, r.height, Math.min(2, window.devicePixelRatio || 1)); draw() })
    ro.observe(el)
    const onFocus = (e: Event) => focusSelection(!!(e as CustomEvent).detail)
    const onView = (e: Event) => setView((e as CustomEvent).detail)
    window.addEventListener('nls-focus', onFocus)
    const onAssets = () => draw()
    window.addEventListener('nl-assets-changed', onAssets)
    window.addEventListener('nls-view', onView)
    return () => { ro.disconnect(); window.removeEventListener('nls-focus', onFocus); window.removeEventListener('nls-view', onView) }
  }, [])
  useEffect(() => { draw() }, [doc, ui])

  const selParts = () => { const s = sget(); return s.doc.parts.filter((p) => s.ui.selected.includes(p.id) && !p.hidden) }
  const editable = (ps: Part[]) => ps.length > 0 && ps.every((p) => !p.locked)
  const centerOf = (ps: Part[]): V3 => { const c: V3 = [0, 0, 0]; for (const p of ps) { c[0] += p.pos[0]; c[1] += p.pos[1]; c[2] += p.pos[2] } return v3.mul(c, 1 / ps.length) }

  function gizmoSpec(): GizmoSpec | null {
    const r = R.current, s = sget()
    if (!r || s.ui.gizmo === 'pull' || s.ui.drawShape) return null
    const ps = selParts()
    if (!editable(ps) || modal.current) return null
    const center = centerOf(ps)
    let axes: [V3, V3, V3] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
    if ((s.ui.space === 'local' || s.ui.gizmo === 'scale') && ps.length === 1) {
      const m = eulerToM3(ps[0].rot)
      axes = [[m[0], m[3], m[6]], [m[1], m[4], m[7]], [m[2], m[5], m[8]]]
    }
    const g = gest.current
    return { center, axes, mode: s.ui.gizmo, len: r.worldPerPx(center) * 90, active: g?.kind === 'gizmo' ? g.axis : null, hover: hoverAxis.current }
  }

  function draw() {
    cancelAnimationFrame(raf.current)
    raf.current = requestAnimationFrame(() => {
      const r = R.current
      if (!r) return
      const s = sget()
      const lines: number[] = []
      const hf = hoverFace.current
      if (s.ui.gizmo === 'pull' && hf) {
        // กรอบหน้าที่จะดึง
        const p = s.doc.parts.find((x) => x.id === hf.part.id) ?? hf.part
        const m = eulerToM3(p.rot), hs = v3.mul(p.size, 0.5)
        const o = [0, 1, 2].filter((i) => i !== hf.k)
        const corners: V3[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => {
          const l: V3 = [0, 0, 0]; l[hf.k] = hf.sgn * hs[hf.k]; l[o[0]] = a * hs[o[0]]; l[o[1]] = b * hs[o[1]]
          return v3.add(p.pos, m3apply(m, l))
        })
        for (let i = 0; i < 4; i++) lines.push(...corners[i], 0.1, 0.65, 1, 1, ...corners[(i + 1) % 4], 0.1, 0.65, 1, 1)
        const cn = corners.reduce((a, c) => v3.add(a, v3.mul(c, 0.25)), [0, 0, 0] as V3)
        const nn = m3apply(m, [hf.k === 0 ? hf.sgn : 0, hf.k === 1 ? hf.sgn : 0, hf.k === 2 ? hf.sgn : 0])
        lines.push(...cn, 0.1, 0.65, 1, 1, ...v3.add(cn, v3.mul(nn, r.worldPerPx(cn) * 50)), 0.1, 0.65, 1, 1)
      }
      // ---- ภาพร่างวาดแล้วดึง ----
      const D = dr.current
      if (s.ui.drawShape) {
        const O = D?.phase === 'height' && D.F.host && D.h < 0 ? [0.9, 0.15, 0.15, 1] : [1, 0.48, 0.1, 1]
        const base = D ? baseOutline(D, cursor2.current) : []
        const cp = cursor.current
        if (!D && cp) {
          const F = hoverFrame.current, k = r.worldPerPx(cp) * 8, u = F?.u ?? [1, 0, 0], vv = F?.v ?? [0, 0, 1]
          lines.push(...v3.add(cp, v3.mul(u, -k)), ...O, ...v3.add(cp, v3.mul(u, k)), ...O, ...v3.add(cp, v3.mul(vv, -k)), ...O, ...v3.add(cp, v3.mul(vv, k)), ...O)
          if (F?.host) { // กรอบหน้าบล็อกที่จะวาดลง
            const c4 = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => W(F, [a * F.hu!, b * F.hv!]))
            for (let i = 0; i < 4; i++) lines.push(...c4[i], 0.1, 0.65, 1, 0.9, ...c4[(i + 1) % 4], 0.1, 0.65, 1, 0.9)
          }
        }
        for (let i = 0; i < base.length; i++) {
          if (D?.shape === 'poly' && D.phase === 'base' && i === base.length - 1) break
          const a = base[i], b = base[(i + 1) % base.length]
          lines.push(...a, ...O, ...b, ...O)
        }
        if (D?.phase === 'height' && Math.abs(D.h) > 1e-6) {
          const top = base.map((p) => v3.add(p, v3.mul(D.F.n, D.h)))
          const step = Math.max(1, Math.floor(base.length / 16))
          for (let i = 0; i < top.length; i++) {
            lines.push(...top[i], ...O, ...top[(i + 1) % top.length], ...O)
            if (i % step === 0 || D.shape !== 'circle') lines.push(...base[i], 0.1, 0.65, 1, 1, ...top[i], 0.1, 0.65, 1, 1)
          }
        }
      }
      const md = modal.current
      if (md && md.axis != null) {
        const a: V3 = [0, 0, 0]; a[md.axis] = 1
        const c = [[0.9, 0.25, 0.25], [0.35, 0.78, 0.3], [0.25, 0.5, 0.95]][md.axis]
        lines.push(...v3.add(md.center, v3.mul(a, -5000)), c[0], c[1], c[2], 0.8, ...v3.add(md.center, v3.mul(a, 5000)), c[0], c[1], c[2], 0.8)
      }
      // รอยฐานตึกในผัง (ถ้าผูกไว้) วาดบนพื้นเป็นเส้นประสีส้ม
      if (s.doc.link) {
        const b = get2d().doc.buildings.find((x) => x.id === s.doc.link!.buildingId)
        if (b) {
          const c = buildingCenter(b)
          const pts = b.points.map(([x, z]) => [x - c[0], 0.02, z - c[2]] as V3)
          for (let i = 0; i < pts.length; i++) lines.push(...pts[i], 1, 0.48, 0.1, 0.9, ...pts[(i + 1) % pts.length], 1, 0.48, 0.1, 0.9)
        }
      }
      r.cam.ortho = s.ui.ortho
      ;(window as unknown as { __nlsTarget?: V3 }).__nlsTarget = r.cam.target
      r.render({ parts: s.doc.parts, selected: new Set(s.ui.selected), lines, gizmo: gizmoSpec(), grid: s.ui.showGrid, gridStep: s.ui.snap })
    })
  }

  // ---------- กล้อง ----------
  function setView(v: string) {
    const r = R.current; if (!r) return
    const map: Record<string, [number, number]> = { top: [0, 89.5], front: [0, 0], right: [90, 0], back: [180, 0], left: [-90, 0], persp: [-37, 32] }
    const t = map[v]; if (!t) return
    r.cam.yaw = t[0] * DEG; r.cam.pitch = t[1] * DEG
    if (v !== 'persp' && !sget().ui.ortho) sui({ ortho: true })
    if (v === 'persp') sui({ ortho: false })
    draw()
  }
  function focusSelection(all = false) {
    const r = R.current; if (!r) return
    const s = sget()
    const ps = !all && selParts().length ? selParts() : s.doc.parts.filter((p) => !p.hidden)
    if (!ps.length) { r.cam.target = [0, 0, 0]; r.cam.dist = 60; draw(); return }
    let mn: V3 = [Infinity, Infinity, Infinity], mx: V3 = [-Infinity, -Infinity, -Infinity]
    for (const p of ps) { const e = v3.len(p.size) / 2; for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], p.pos[k] - e); mx[k] = Math.max(mx[k], p.pos[k] + e) } }
    r.cam.target = v3.mul(v3.add(mn, mx), 0.5)
    r.cam.dist = Math.max(8, v3.len(v3.sub(mx, mn)) * 1.1)
    draw()
  }

  // ---------- ตัวจับ: ทดสอบการชี้ ----------
  function gizmoHit(sx: number, sy: number): Axis | null {
    const r = R.current, g = gizmoSpec()
    if (!r || !g) return null
    let best: Axis | null = null, bd = 9
    for (let k = 0; k < 3; k++) {
      if (g.mode === 'rotate') {
        const ring = r.ringPoints(g.center, g.axes[k], g.len, 48).map((p) => r.project(p))
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i], b = ring[(i + 1) % ring.length]
          if (a[2] <= 0 || b[2] <= 0) continue
          const d = segDist(sx, sy, a[0], a[1], b[0], b[1])
          if (d < bd) { bd = d; best = k as Axis }
        }
      } else {
        const a = r.project(g.center), b = r.project(v3.add(g.center, v3.mul(g.axes[k], g.len)))
        const d = segDist(sx, sy, a[0], a[1], b[0], b[1])
        if (d < bd && Math.hypot(b[0] - a[0], b[1] - a[1]) > 8) { bd = d; best = k as Axis }
      }
    }
    return best
  }

  const pos = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = canvasRef.current!.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }

  // ---------- โหมด G/R/S ----------
  function startModal(kind: 'G' | 'R' | 'S') {
    const ps = selParts()
    if (!ps.length) { stoast('เลือกชิ้นก่อน'); return }
    if (!editable(ps)) { stoast('ชิ้นที่เลือกถูกล็อก'); return }
    const [sx, sy] = mouse.current
    sbegin()
    const center = centerOf(ps)
    modalActive.current = true
    modal.current = { kind, axis: kind === 'R' ? 1 : null, center, base: ps.map((p) => ({ ...p })), sx, sy, p0: null }
    modal.current.p0 = modalPoint(modal.current, sx, sy)
    updateModal(sx, sy, false)
  }
  /** จุดอ้างอิงสำหรับโหมด G: ถ้าล็อกแกน ใช้จุดบนเส้นแกน ไม่งั้นใช้ระนาบหันหากล้อง */
  function modalPoint(m: Modal, sx: number, sy: number): V3 | null {
    const r = R.current!
    const { ro, rd } = r.ray(sx, sy)
    if (m.kind === 'G') {
      if (m.axis != null) { const a: V3 = [0, 0, 0]; a[m.axis] = 1; const t = closestOnLineToRay(m.center, a, ro, rd); return v3.add(m.center, v3.mul(a, t)) }
      return rayPlane(ro, rd, m.center, v3.norm(v3.sub(r.eye, m.center)))
    }
    if (m.kind === 'R') { const a: V3 = [0, 0, 0]; a[m.axis ?? 1] = 1; return rayPlane(ro, rd, m.center, a) }
    return null
  }
  function updateModal(sx: number, sy: number, free: boolean) {
    const m = modal.current, r = R.current
    if (!m || !r) return
    const s = sget()
    const snap = free ? 0 : s.ui.snap, rsnap = free ? 0 : s.ui.rotSnap
    const ids = m.base.map((p) => p.id)
    let next = s.doc
    if (m.kind === 'G') {
      const p1 = modalPoint(m, sx, sy)
      if (!m.p0 || !p1) return
      let d = v3.sub(p1, m.p0)
      d = [snapV(d[0], snap), snapV(d[1], snap), snapV(d[2], snap)]
      next = mapParts(s.doc, ids, (p) => { const b = m.base.find((x) => x.id === p.id)!; return { ...p, pos: v3.add(b.pos, d) } })
      setHud(`ย้าย${m.axis != null ? ' แกน ' + AX_NAME[m.axis] : ''}  ΔX ${d[0]}  ΔY ${d[1]}  ΔZ ${d[2]} studs · กด X/Y/Z ล็อกแกน · คลิก/Enter ยืนยัน · คลิกขวา/Esc ยกเลิก`)
    } else if (m.kind === 'R') {
      const ax: V3 = [0, 0, 0]; ax[m.axis ?? 1] = 1
      const p1 = modalPoint(m, sx, sy)
      if (!m.p0 || !p1) return
      const v0 = v3.sub(m.p0, m.center), v1 = v3.sub(p1, m.center)
      let ang = Math.atan2(v3.dot(ax, v3.cross(v0, v1)), v3.dot(v0, v1)) / DEG
      if (rsnap) ang = Math.round(ang / rsnap) * rsnap
      next = rotateParts(s.doc, m.base, ax, ang * DEG, m.center)
      setHud(`หมุนรอบแกน ${AX_NAME[m.axis ?? 1]}  ${Math.round(ang * 10) / 10}° · กด X/Y/Z เปลี่ยนแกน · คลิก/Enter ยืนยัน · คลิกขวา/Esc ยกเลิก`)
    } else {
      const c = r.project(m.center)
      const d0 = Math.max(4, Math.hypot(m.sx - c[0], m.sy - c[1])), d1 = Math.hypot(sx - c[0], sy - c[1])
      let f = d1 / d0
      f = free ? f : Math.round(f * 20) / 20
      f = Math.max(0.05, f)
      next = mapParts(s.doc, ids, (p) => {
        const b = m.base.find((x) => x.id === p.id)!
        const size: V3 = m.axis == null ? v3.mul(b.size, f) : (b.size.map((v, k) => (k === m.axis ? v * f : v)) as V3)
        const off = v3.sub(b.pos, m.center)
        const pp: V3 = m.axis == null ? v3.add(m.center, v3.mul(off, f)) : (b.pos.map((v, k) => (k === m.axis ? m.center[k] + off[k] * f : v)) as V3)
        return { ...p, size: size.map((v) => Math.max(0.05, Math.round(v * 1000) / 1000)) as V3, pos: pp }
      })
      setHud(`ย่อ/ขยาย${m.axis != null ? ' แกน ' + AX_NAME[m.axis] : ''} ×${f.toFixed(2)} · กด X/Y/Z ล็อกแกน · คลิก/Enter ยืนยัน · คลิกขวา/Esc ยกเลิก`)
    }
    slive(next)
  }
  function endModal(ok: boolean) {
    if (!modal.current) return
    modal.current = null
    modalActive.current = false
    setHud('')
    if (ok) send(); else scancel()
    draw()
  }

  // ---------- วาดแล้วดึง (แบบ Push/Pull) ----------
  /**
   * หาระนาบที่จะวาด
   * - สี่เหลี่ยมบนหน้าใดก็ได้ของ "บล็อก" → ระนาบของหน้านั้น (ดึงออก = ต่อเติม, ดันเข้า = เจาะรู)
   * - หน้าบนที่หันขึ้นของชิ้นอื่น → ระนาบแนวนอนที่ความสูงนั้น
   * - ไม่โดนอะไร → พื้น y = 0
   */
  function drawFrame(sx: number, sy: number, shape: Draw['shape']): Frame {
    const r = R.current!
    const hit = r.pick(sx, sy, sget().doc.parts)
    if (hit) {
      const m = eulerToM3(hit.part.rot), sc = renderScaleSafe(hit.part)
      const n = v3.norm(m3apply(m, [hit.nLocal[0] / sc[0], hit.nLocal[1] / sc[1], hit.nLocal[2] / sc[2]]))
      const f = faceAxis(hit.nLocal)
      if (shape === 'rect' && hit.part.shape === 'Block' && f && !hit.part.locked) {
        const ax = (i: number): V3 => [m[i], m[3 + i], m[6 + i]]
        const [iu, iv] = [0, 1, 2].filter((i) => i !== f.k) as [Axis, Axis]
        const lo: V3 = [0, 0, 0]; lo[f.k] = (f.sgn * hit.part.size[f.k]) / 2
        return { origin: v3.add(hit.part.pos, m3apply(m, lo)), n: v3.mul(ax(f.k), f.sgn), u: ax(iu), v: ax(iv), host: hit.part, k: f.k, sgn: f.sgn, iu, iv, hu: hit.part.size[iu] / 2, hv: hit.part.size[iv] / 2 }
      }
      if (n[1] > 0.99) return { origin: [0, Math.round(hit.point[1] * 1000) / 1000, 0], n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, 1] }
    }
    return { origin: [0, 0, 0], n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, 1] }
  }
  /** จุดบนระนาบ → พิกัด 2 มิติ (u,v) ที่ snap แล้ว (บนหน้าบล็อก: snap จากขอบ และไม่ให้เกินหน้า) */
  function framePoint(F: Frame, sx: number, sy: number, free: boolean): [number, number] | null {
    const r = R.current!
    const { ro, rd } = r.ray(sx, sy)
    const p = rayPlane(ro, rd, F.origin, F.n) ?? (() => { const t = closestOnLineToRay(F.origin, F.u, ro, rd); return v3.add(F.origin, v3.mul(F.u, t)) })()
    const d = v3.sub(p, F.origin)
    let a = v3.dot(d, F.u), b = v3.dot(d, F.v)
    const s = free ? 0 : sget().ui.snap
    if (F.host) {
      a = Math.max(-F.hu!, Math.min(F.hu!, snapV(a + F.hu!, s) - F.hu!))
      b = Math.max(-F.hv!, Math.min(F.hv!, snapV(b + F.hv!, s) - F.hv!))
    } else { a = snapV(a + F.origin[0] * 0, s); b = snapV(b, s) }
    return [a, b]
  }
  const W = (F: Frame, q: [number, number]): V3 => v3.add(F.origin, v3.add(v3.mul(F.u, q[0]), v3.mul(F.v, q[1])))
  function setDrawHud() {
    const D = dr.current, c = cursor2.current
    const shape = sget().ui.drawShape
    const nm = { rect: 'สี่เหลี่ยม', circle: 'วงกลม', poly: 'หลายเหลี่ยม' }[shape ?? 'rect']
    if (!D) {
      const F = hoverFrame.current
      setHud(`วาด${nm}: คลิกเพื่อเริ่ม${F?.host ? ` · บนหน้าของ ${F.host.name} (ดึงออก = ต่อเติม · ดันเข้า = เจาะรู)` : F ? ` · ระนาบสูง ${F.origin[1]}` : ''}${shape === 'rect' ? '' : ' · (เจาะรูได้ด้วยสี่เหลี่ยมบนบล็อก)'} · Esc ออก`)
      return
    }
    if (D.phase === 'base') {
      const p0 = D.pts[0]
      if (D.shape === 'rect' && c) setHud(`สี่เหลี่ยม ${Math.round(Math.abs(c[0] - p0[0]) * 1000) / 1000} × ${Math.round(Math.abs(c[1] - p0[1]) * 1000) / 1000} studs · คลิกมุมตรงข้าม`)
      else if (D.shape === 'circle' && c) { const rr = Math.hypot(c[0] - p0[0], c[1] - p0[1]); setHud(`วงกลม รัศมี ${Math.round(rr * 100) / 100} · ⌀ ${Math.round(rr * 200) / 100} studs · คลิกเพื่อกำหนดขนาด`) }
      else setHud(`หลายเหลี่ยม ${D.pts.length} จุด · คลิกจุดแรก/ดับเบิลคลิก/Enter เพื่อปิดรูป · Backspace ลบจุด`)
      return
    }
    const h = Math.round(D.h * 1000) / 1000
    const hole = D.F.host && h < 0
    const thick = D.F.host ? D.F.host.size[D.F.k!] : 0
    setHud(hole
      ? `เจาะ${-h >= thick - 1e-6 ? 'ทะลุ' : 'ลึก ' + -h + ' studs'} (หนา ${thick}) · ดันเข้า/ดึงออก หรือพิมพ์ตัวเลข (ติดลบ = เจาะ) แล้ว Enter · คลิกเพื่อยืนยัน · Esc ยกเลิก`
      : `${D.F.host ? 'ต่อเติมออก' : 'ดึงขึ้น'}: ${h} studs${D.typed ? ' (พิมพ์: ' + D.typed + ')' : ''} · ขยับเมาส์ หรือพิมพ์ตัวเลขแล้ว Enter${D.F.host ? ' (ติดลบ = เจาะรู)' : ''} · คลิกเพื่อสร้าง · Esc ยกเลิก`)
  }
  function baseOutline(D: Draw, c: [number, number] | null): V3[] {
    const p0 = D.pts[0]
    if (D.shape === 'rect') {
      const p1 = D.phase === 'height' ? D.pts[1] : c
      if (!p1) return []
      return [W(D.F, [p0[0], p0[1]]), W(D.F, [p1[0], p0[1]]), W(D.F, [p1[0], p1[1]]), W(D.F, [p0[0], p1[1]])]
    }
    if (D.shape === 'circle') {
      const p1 = D.phase === 'height' ? D.pts[1] : c
      if (!p1) return []
      const rr = Math.hypot(p1[0] - p0[0], p1[1] - p0[1])
      const out: V3[] = []
      for (let i = 0; i < 48; i++) { const t = (i / 48) * Math.PI * 2; out.push(W(D.F, [p0[0] + Math.cos(t) * rr, p0[1] + Math.sin(t) * rr])) }
      return out
    }
    return (D.phase === 'base' && c ? [...D.pts, c] : D.pts).map((q) => W(D.F, q))
  }
  function drawClick(sx: number, sy: number, dbl: boolean) {
    const shape = sget().ui.drawShape!
    const D = dr.current
    if (!D) {
      const F = drawFrame(sx, sy, shape)
      const p = framePoint(F, sx, sy, false)
      if (!p) return
      dr.current = { shape, F, pts: [p], phase: 'base', h: 0, typed: '' }
      drawActive.current = true
      cursor2.current = p
      setDrawHud(); draw(); return
    }
    if (D.phase === 'height') { finishDraw(); return }
    const p = framePoint(D.F, sx, sy, false)
    if (!p) return
    if (D.shape === 'poly') {
      const r = R.current!, f = r.project(W(D.F, D.pts[0]))
      if (D.pts.length >= 3 && (Math.hypot(f[0] - sx, f[1] - sy) < 10 || dbl)) { closePoly(); return }
      const last = D.pts[D.pts.length - 1]
      if (last[0] !== p[0] || last[1] !== p[1]) D.pts.push(p)
      setDrawHud(); draw(); return
    }
    const p0 = D.pts[0]
    if (D.shape === 'rect' && (p[0] === p0[0] || p[1] === p0[1])) { stoast('ลากให้มีทั้งความกว้างและความยาว'); return }
    if (D.shape === 'circle' && Math.hypot(p[0] - p0[0], p[1] - p0[1]) < 0.05) { stoast('ขยับเมาส์ออกจากจุดศูนย์กลางก่อน (หรือลดระยะ snap)'); return }
    D.pts.push(p)
    startHeight(sx, sy)
  }
  function closePoly() {
    const D = dr.current!
    if (D.pts.length < 3) { stoast('ต้องมีอย่างน้อย 3 จุด'); return }
    const [sx, sy] = mouse.current
    startHeight(sx, sy)
  }
  const heightRef = useRef<{ c: V3; t0: number } | null>(null)
  function startHeight(sx: number, sy: number) {
    const D = dr.current!, r = R.current!
    D.phase = 'height'
    const base = baseOutline(D, null)
    const c = base.reduce((a, p) => v3.add(a, v3.mul(p, 1 / base.length)), [0, 0, 0] as V3)
    const { ro, rd } = r.ray(sx, sy)
    heightRef.current = { c, t0: closestOnLineToRay(c, D.F.n, ro, rd) }
    D.h = 0
    setDrawHud(); draw()
  }
  function drawMove(sx: number, sy: number, free: boolean) {
    const D = dr.current, r = R.current!
    if (!D) {
      const F = drawFrame(sx, sy, sget().ui.drawShape!)
      hoverFrame.current = F
      const q = framePoint(F, sx, sy, free)
      cursor.current = q ? W(F, q) : null
      setDrawHud(); draw(); return
    }
    if (D.phase === 'base') { const q = framePoint(D.F, sx, sy, free); cursor2.current = q; cursor.current = q ? W(D.F, q) : null; setDrawHud(); draw(); return }
    const hr = heightRef.current!
    const { ro, rd } = r.ray(sx, sy)
    const s = free ? 0 : sget().ui.snap
    let h = snapV(closestOnLineToRay(hr.c, D.F.n, ro, rd) - hr.t0, s)
    if (D.F.host && h < 0) h = Math.max(h, -D.F.host.size[D.F.k!])
    D.h = h
    D.typed = ''
    setDrawHud(); draw()
  }
  function cancelDraw() { dr.current = null; drawActive.current = false; heightRef.current = null; cursor2.current = null; setDrawHud(); draw() }
  function finishDraw() {
    const D = dr.current
    if (!D) return
    const h = D.h
    if (Math.abs(h) < 0.05) { stoast('ขยับเมาส์เพื่อดึง/ดัน หรือพิมพ์ตัวเลขความสูง'); return }
    const F = D.F, host = F.host
    let doc = sget().doc
    const made: string[] = []
    if (host && h < 0) {
      if (D.shape !== 'rect') { stoast('เจาะรูได้ด้วยสี่เหลี่ยมเท่านั้น'); return }
      // ---- เจาะรู: แบ่งบล็อกเป็นชิ้นรอบช่อง ----
      const depth = Math.min(-h, host.size[F.k!])
      const lo: V3 = [0, 0, 0], hi: V3 = [0, 0, 0]
      const [a, b] = D.pts
      lo[F.iu!] = Math.min(a[0], b[0]); hi[F.iu!] = Math.max(a[0], b[0])
      lo[F.iv!] = Math.min(a[1], b[1]); hi[F.iv!] = Math.max(a[1], b[1])
      const face = (F.sgn! * host.size[F.k!]) / 2, back = face - F.sgn! * depth
      lo[F.k!] = Math.min(face, back); hi[F.k!] = Math.max(face, back)
      const pieces = boxMinusBox(host.size, lo, hi)
      const R3 = eulerToM3(host.rot)
      doc = { ...doc, parts: doc.parts.filter((x) => x.id !== host.id) }
      pieces.forEach((pc, i) => {
        const r2 = makePart(doc, 'Block', v3.add(host.pos, m3apply(R3, pc.c)).map((v) => Math.round(v * 1000) / 1000) as V3, pc.size.map((v) => Math.round(v * 1000) / 1000) as V3,
          { name: `${host.name}-${i + 1}`, rot: [...host.rot] as V3, color: host.color, material: host.material, transparency: host.transparency, anchored: host.anchored, canCollide: host.canCollide })
        doc = r2.doc; made.push(r2.part.id)
      })
      scommit(doc)
      sui({ selected: made })
      stoast(`เจาะ${depth >= host.size[F.k!] - 1e-6 ? 'ทะลุ' : 'ลึก ' + depth + ' studs'} แล้ว — ${host.name} แบ่งเป็น ${pieces.length} ชิ้น (Ctrl+Z ย้อนได้)`)
      cancelDraw()
      return
    }
    const hh = Math.abs(h)
    if (D.shape === 'rect') {
      const [a, b] = D.pts
      const cen2: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
      const pos = v3.add(W(F, cen2), v3.mul(F.n, h / 2))
      if (host) {
        const size: V3 = [0, 0, 0]; size[F.iu!] = Math.abs(b[0] - a[0]); size[F.iv!] = Math.abs(b[1] - a[1]); size[F.k!] = hh
        const r2 = makePart(doc, 'Block', pos.map((v) => Math.round(v * 1000) / 1000) as V3, size, { rot: [...host.rot] as V3, color: host.color, material: host.material })
        doc = r2.doc; made.push(r2.part.id)
      } else {
        const r2 = makePart(doc, 'Block', pos, [Math.abs(b[0] - a[0]), hh, Math.abs(b[1] - a[1])])
        doc = r2.doc; made.push(r2.part.id)
      }
    } else {
      const y0 = F.origin[1], yc = y0 + h / 2
      if (D.shape === 'circle') {
        const [a, b] = D.pts
        const dm = Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) * 2000) / 1000
        const r2 = makePart(doc, 'Cylinder', [a[0], yc, a[1]], [dm, hh, dm]); doc = r2.doc; made.push(r2.part.id)
      } else {
        const xs = D.pts.map((p) => p[0]), zs = D.pts.map((p) => p[1])
        const minX = Math.min(...xs), maxX = Math.max(...xs), minZ = Math.min(...zs), maxZ = Math.max(...zs)
        const w = Math.max(0.05, maxX - minX), d = Math.max(0.05, maxZ - minZ), cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2
        const profile = D.pts.map((p) => [Math.round(((p[0] - cx) / w) * 1e5) / 1e5, Math.round(((p[1] - cz) / d) * 1e5) / 1e5] as [number, number])
        const r2 = makePart(doc, 'Prism', [cx, yc, cz], [w, hh, d], { profile }); doc = r2.doc; made.push(r2.part.id)
      }
    }
    scommit(doc)
    sui({ selected: made })
    stoast(`สร้าง${D.shape === 'rect' ? 'บล็อก' : D.shape === 'circle' ? 'ทรงกระบอก' : 'ปริซึม'} ${hh} studs — วาดต่อได้เลย (Esc ออกจากเครื่องมือ)`)
    cancelDraw()
  }
  useEffect(() => { if (!ui.drawShape) { if (dr.current) cancelDraw(); else setHud('') } else setDrawHud() }, [ui.drawShape])

  const onDown = (e: RPE) => {
    const [sx, sy] = pos(e)
    mouse.current = [sx, sy]
    const r = R.current; if (!r) return
    canvasRef.current!.setPointerCapture(e.pointerId)
    if (modal.current) { endModal(e.button === 0); return }
    if (sget().ui.drawShape && e.button === 0 && !e.altKey && !spaceDown.current) {
      const now = performance.now(), L = lastClick.current
      const dbl = now - L.t < 350 && Math.hypot(sx - L.x, sy - L.y) < 6
      lastClick.current = dbl ? { t: 0, x: 0, y: 0 } : { t: now, x: sx, y: sy }
      drawClick(sx, sy, dbl); return
    }
    if (sget().ui.drawShape && e.button === 2 && dr.current) { cancelDraw(); return }
    if (e.button === 2 || (e.button === 0 && e.altKey)) { gest.current = { kind: 'orbit', x: sx, y: sy, yaw: r.cam.yaw, pitch: r.cam.pitch }; return }
    if (e.button === 1 || (e.button === 0 && spaceDown.current)) { gest.current = { kind: 'pan', x: sx, y: sy, target: [...r.cam.target] as V3 }; return }
    if (e.button !== 0) return
    const s = sget()
    // ตัวจับ
    const ax = gizmoHit(sx, sy)
    if (ax != null) {
      const g = gizmoSpec()!
      const { ro, rd } = r.ray(sx, sy)
      sbegin()
      const base = selParts().map((p) => ({ ...p }))
      if (g.mode === 'rotate') gest.current = { kind: 'gizmo', mode: 'rotate', axis: ax, dir: g.axes[ax], center: g.center, t0: 0, p0: rayPlane(ro, rd, g.center, g.axes[ax]), base }
      else gest.current = { kind: 'gizmo', mode: g.mode, axis: ax, dir: g.axes[ax], center: g.center, t0: closestOnLineToRay(g.center, g.axes[ax], ro, rd), p0: null, base }
      return
    }
    const hit = r.pick(sx, sy, s.doc.parts)
    // ดึงหน้า
    if (s.ui.gizmo === 'pull' && hit && !hit.part.locked) {
      const f = faceAxis(hit.nLocal)
      if (f) {
        const m = eulerToM3(hit.part.rot)
        const ln: V3 = [0, 0, 0]; ln[f.k] = f.sgn
        const n = m3apply(m, ln)
        const { ro, rd } = r.ray(sx, sy)
        sbegin()
        sui({ selected: [hit.part.id] })
        gest.current = { kind: 'pull', part: { ...hit.part }, k: f.k, sgn: f.sgn, n, origin: hit.point, t0: closestOnLineToRay(hit.point, n, ro, rd) }
        return
      }
    }
    if (hit) { gest.current = { kind: 'click', x: sx, y: sy, id: hit.part.id, shift: e.shiftKey || e.ctrlKey }; return }
    gest.current = { kind: 'box', x0: sx, y0: sy, x1: sx, y1: sy, add: e.shiftKey }
  }

  const onMove = (e: RPE) => {
    const [sx, sy] = pos(e)
    mouse.current = [sx, sy]
    const r = R.current; if (!r) return
    if (modal.current) { updateModal(sx, sy, e.shiftKey); return }
    if (sget().ui.drawShape && !gest.current) { drawMove(sx, sy, e.shiftKey); return }
    const g = gest.current
    const s = sget()
    if (!g) {
      // ไฮไลต์ตัวจับ / หน้า
      const ax = gizmoHit(sx, sy)
      let changed = ax !== hoverAxis.current
      hoverAxis.current = ax
      if (s.ui.gizmo === 'pull') {
        const hit = r.pick(sx, sy, s.doc.parts)
        const f = hit && !hit.part.locked ? faceAxis(hit.nLocal) : null
        const nf = hit && f ? { part: hit.part, k: f.k, sgn: f.sgn } : null
        const old = hoverFace.current
        if ((nf?.part.id ?? '') + nf?.k + nf?.sgn !== (old?.part.id ?? '') + old?.k + old?.sgn) changed = true
        hoverFace.current = nf
      } else if (hoverFace.current) { hoverFace.current = null; changed = true }
      canvasRef.current!.style.cursor = ax != null ? 'pointer' : s.ui.gizmo === 'pull' && hoverFace.current ? 'ns-resize' : 'default'
      if (changed) draw()
      return
    }
    const snap = e.shiftKey ? 0 : s.ui.snap
    switch (g.kind) {
      case 'orbit':
        r.cam.yaw = g.yaw - (sx - g.x) * 0.008
        r.cam.pitch = g.pitch + (sy - g.y) * 0.008
        draw(); break
      case 'pan': {
        const k = r.worldPerPx(r.cam.target)
        const fwd = v3.norm(v3.sub(r.cam.target, r.eye)), right = v3.norm(v3.cross(fwd, [0, 1, 0])), up = v3.cross(right, fwd)
        r.cam.target = v3.add(g.target, v3.add(v3.mul(right, -(sx - g.x) * k), v3.mul(up, (sy - g.y) * k)))
        draw(); break
      }
      case 'gizmo': {
        const { ro, rd } = r.ray(sx, sy)
        const ids = g.base.map((p) => p.id)
        if (g.mode === 'move') {
          const d = snapV(closestOnLineToRay(g.center, g.dir, ro, rd) - g.t0, snap)
          slive(mapParts(s.doc, ids, (p) => { const b = g.base.find((x) => x.id === p.id)!; return { ...p, pos: v3.add(b.pos, v3.mul(g.dir, d)).map((v) => Math.round(v * 1000) / 1000) as V3 } }))
          setHud(`ย้าย ${AX_NAME[g.axis]} ${d > 0 ? '+' : ''}${d} studs`)
        } else if (g.mode === 'scale') {
          const d = closestOnLineToRay(g.center, g.dir, ro, rd) - g.t0
          slive(mapParts(s.doc, ids, (p) => {
            const b = g.base.find((x) => x.id === p.id)!
            const size = [...b.size] as V3
            size[g.axis] = Math.max(snap || 0.05, snapV(b.size[g.axis] + 2 * d, snap))
            return { ...p, size }
          }))
          const one = g.base.length === 1 ? sget().doc.parts.find((p) => p.id === g.base[0].id) : null
          setHud(one ? `ขนาด ${AX_NAME[g.axis]} = ${one.size[g.axis]} studs` : 'ย่อ/ขยาย')
        } else {
          const p1 = rayPlane(ro, rd, g.center, g.dir)
          if (!g.p0 || !p1) return
          const v0 = v3.sub(g.p0, g.center), v1 = v3.sub(p1, g.center)
          let ang = Math.atan2(v3.dot(g.dir, v3.cross(v0, v1)), v3.dot(v0, v1)) / DEG
          const rs = e.shiftKey ? 0 : s.ui.rotSnap
          if (rs) ang = Math.round(ang / rs) * rs
          slive(rotateParts(s.doc, g.base, g.dir, ang * DEG, g.center))
          setHud(`หมุน ${Math.round(ang * 10) / 10}°`)
        }
        break
      }
      case 'pull': {
        const { ro, rd } = r.ray(sx, sy)
        const b = g.part
        let d = closestOnLineToRay(g.origin, g.n, ro, rd) - g.t0
        let ns = snapV(b.size[g.k] + d, snap)
        ns = Math.max(snap || 0.05, ns)
        d = ns - b.size[g.k]
        slive(mapParts(s.doc, [b.id], (p) => {
          const size = [...b.size] as V3; size[g.k] = ns
          return { ...p, size, pos: v3.add(b.pos, v3.mul(g.n, d / 2)).map((v) => Math.round(v * 1000) / 1000) as V3 }
        }))
        setHud(`ดึงหน้า: ขนาด ${AX_NAME[g.k]} = ${ns} studs (${d >= 0 ? '+' : ''}${Math.round(d * 1000) / 1000})`)
        break
      }
      case 'box':
        g.x1 = sx; g.y1 = sy
        setBoxRect({ x: Math.min(g.x0, sx), y: Math.min(g.y0, sy), w: Math.abs(sx - g.x0), h: Math.abs(sy - g.y0) })
        break
    }
  }

  const onUp = () => {
    const g = gest.current
    gest.current = null
    if (!g) return
    const s = sget()
    if (g.kind === 'gizmo' || g.kind === 'pull') { send(); setHud(''); draw() }
    else if (g.kind === 'click') {
      const id = g.id!
      if (g.shift) sui({ selected: s.ui.selected.includes(id) ? s.ui.selected.filter((x) => x !== id) : [...s.ui.selected, id] })
      else sui({ selected: [id] })
    } else if (g.kind === 'box') {
      setBoxRect(null)
      const r = R.current!
      if (Math.abs(g.x1 - g.x0) < 4 && Math.abs(g.y1 - g.y0) < 4) { if (!g.add) sui({ selected: [] }); return }
      const x0 = Math.min(g.x0, g.x1), x1 = Math.max(g.x0, g.x1), y0 = Math.min(g.y0, g.y1), y1 = Math.max(g.y0, g.y1)
      const found = s.doc.parts.filter((p) => { if (p.hidden) return false; const q = r.project(p.pos); return q[2] > 0 && q[0] >= x0 && q[0] <= x1 && q[1] >= y0 && q[1] <= y1 }).map((p) => p.id)
      sui({ selected: g.add ? Array.from(new Set([...s.ui.selected, ...found])) : found })
    }
  }

  const onWheel = (e: WheelEvent) => {
    e.preventDefault()
    const r = R.current; if (!r) return
    const f = Math.exp(e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0012))
    // ซูมเข้าหาตำแหน่งเมาส์
    const [sx, sy] = pos(e)
    const hit = r.pick(sx, sy, sget().doc.parts)
    const { ro, rd } = r.ray(sx, sy)
    const p = hit?.point ?? rayPlane(ro, rd, [0, 0, 0], [0, 1, 0])
    const nd = Math.max(1, Math.min(20000, r.cam.dist * f))
    if (p) r.cam.target = v3.add(p, v3.mul(v3.sub(r.cam.target, p), nd / r.cam.dist))
    r.cam.dist = nd
    draw()
  }
  useEffect(() => {
    const c = canvasRef.current!
    c.addEventListener('wheel', onWheel, { passive: false })
    return () => c.removeEventListener('wheel', onWheel)
  }, [])

  // ---------- คีย์บอร์ดเฉพาะวิวพอร์ต (โหมด G/R/S, มุมมอง) ----------
  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      const a = document.activeElement as HTMLInputElement | null
      if (a && (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || (a.tagName === 'INPUT' && /^(text|number|search|)$/.test(a.type)))) return
      if (sget().ui.dialog) return
      const c = e.code
      if (c === 'Space') { spaceDown.current = true; if (!e.repeat) e.preventDefault(); return }
      const D = dr.current
      if (sget().ui.drawShape && (D || c === 'Escape')) e.stopImmediatePropagation()
      if (sget().ui.drawShape) {
        if (c === 'Escape') { e.preventDefault(); if (D) cancelDraw(); else sui({ drawShape: null }); return }
        if (D) {
          if (c === 'Enter' || c === 'NumpadEnter') { e.preventDefault(); if (D.phase === 'base' && D.shape === 'poly') closePoly(); else if (D.phase === 'height') finishDraw(); return }
          if (D.phase === 'height' && (/^[0-9.]$/.test(e.key) || e.key === '-')) { e.preventDefault(); D.typed += e.key; const v = parseFloat(D.typed); if (isFinite(v)) D.h = v; setDrawHud(); draw(); return }
          if (c === 'Backspace') { e.preventDefault(); if (D.phase === 'height') { D.typed = D.typed.slice(0, -1); const v = parseFloat(D.typed); if (isFinite(v)) D.h = v } else if (D.shape === 'poly' && D.pts.length > 1) D.pts.pop(); else cancelDraw(); setDrawHud(); draw(); return }
        }
      }
      const m = modal.current
      if (m) {
        e.preventDefault()
        e.stopImmediatePropagation()
        if (c === 'Escape') { endModal(false); return }
        if (c === 'Enter' || c === 'NumpadEnter') { endModal(true); return }
        const axes: Record<string, Axis> = { KeyX: 0, KeyY: 1, KeyZ: 2 }
        if (c in axes) {
          const ax = axes[c]
          m.axis = m.axis === ax && m.kind !== 'R' ? null : ax
          m.p0 = modalPoint({ ...m, base: m.base }, m.sx, m.sy)
          updateModal(mouse.current[0], mouse.current[1], e.shiftKey)
          draw()
        }
        return
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return
      if (c === 'KeyG') { startModal('G'); return }
      if (c === 'KeyR') { startModal('R'); return }
      if (c === 'KeyS') { startModal('S'); return }
      const views: Record<string, string> = { Numpad7: 'top', Numpad1: 'front', Numpad3: 'right', Numpad9: 'back' }
      if (views[c]) { e.preventDefault(); setView(e.ctrlKey && c === 'Numpad1' ? 'back' : views[c]); return }
      if (c === 'Numpad5') { sui({ ortho: !sget().ui.ortho }); return }
      if (c === 'NumpadDecimal' || c === 'KeyF') { focusSelection(); return }
      if (c === 'Home') { focusSelection(true); return }
    }
    const ku = (e: KeyboardEvent) => { if (e.code === 'Space') spaceDown.current = false }
    const startDup = () => startModal('G')
    window.addEventListener('keydown', kd)
    window.addEventListener('keyup', ku)
    window.addEventListener('nls-grab', startDup)
    return () => { window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku); window.removeEventListener('nls-grab', startDup) }
  }, [])

  return (
    <div ref={wrapRef} className="relative min-w-0 flex-1 overflow-hidden bg-neutral-300">
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full touch-none" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}
        onPointerCancel={() => { gest.current = null; scancel() }} onContextMenu={(e) => e.preventDefault()} />
      {err && <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm">ไม่สามารถเปิดมุมมอง 3D ได้: {err}<br />ลองอัปเดตเบราว์เซอร์ หรือเปิดการเร่งกราฟิก (hardware acceleration)</div>}
      {hud && <div className="pointer-events-none absolute top-2 left-1/2 max-w-[90%] -translate-x-1/2 rounded-md bg-neutral-900/85 px-3 py-1 text-xs text-white">{hud}</div>}
      {boxRect && <div className="pointer-events-none absolute border border-dashed border-blue-500 bg-blue-500/10" style={{ left: boxRect.x, top: boxRect.y, width: boxRect.w, height: boxRect.h }} />}
      <div className="pointer-events-none absolute bottom-2 left-2 rounded-md bg-white/85 px-2 py-1 text-[11px] leading-4 text-neutral-600">
        คลิกขวาลาก = หมุนมุมมอง · คลิกกลาง/Space+ลาก = เลื่อน · ล้อ = ซูม · G/R/S = ย้าย/หมุน/ย่อขยาย (Blender) · Shift ค้าง = ไม่ snap
      </div>
      <ViewCube />
    </div>
  )
}

function ViewCube() {
  const btn = 'rounded border border-neutral-300 bg-white/90 px-1.5 py-0.5 text-[11px] hover:bg-orange-50'
  const go = (v: string) => window.dispatchEvent(new CustomEvent('nls-view', { detail: v }))
  return (
    <div className="absolute top-2 right-2 flex flex-col items-end gap-1">
      <div className="flex gap-1">
        <button className={btn} onClick={() => go('top')} title="Numpad 7">บน</button>
        <button className={btn} onClick={() => go('front')} title="Numpad 1">หน้า</button>
        <button className={btn} onClick={() => go('right')} title="Numpad 3">ขวา</button>
        <button className={btn} onClick={() => go('persp')}>มุมเอียง</button>
      </div>
      <button className={btn} onClick={() => window.dispatchEvent(new Event('nls-focus'))} title="F / Numpad .">⌖ โฟกัสที่เลือก</button>
    </div>
  )
}

function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy
  let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0
  t = Math.max(0, Math.min(1, t))
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
}
function faceAxis(n: V3): { k: Axis; sgn: number } | null {
  for (let k = 0; k < 3; k++) if (Math.abs(n[k]) > 0.99) return { k: k as Axis, sgn: Math.sign(n[k]) }
  return null
}
/** หมุนกลุ่มชิ้นรอบแกนโลก axis ผ่านจุด center */
export function rotateParts(doc: import('./types').StudioDoc, base: Part[], axis: V3, ang: number, center: V3) {
  const Rm: M3 = rotAxis(axis, ang)
  return mapParts(doc, base.map((p) => p.id), (p) => {
    const b = base.find((x) => x.id === p.id)!
    const Rn = m3mul(Rm, eulerToM3(b.rot))
    const off = m3apply(Rm, v3.sub(b.pos, center))
    return { ...p, rot: m3ToEuler(Rn), pos: v3.add(center, off).map((v) => Math.round(v * 1000) / 1000) as V3 }
  })
}
