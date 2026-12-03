import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as RPointerEvent, MouseEvent as RMouseEvent } from 'react'
import type { Building, Doc, Vec, WorldObj } from './types'
import type { PenAnchor } from './geometry'
import {
  beginGesture, cancelGesture, commit, endGesture, getState, isEditable, liveDoc, mapBuildings,
  newBuilding, redo, setUI, toast, undo, useStore,
} from './store'
import { arcThrough, flattenPen, handleIn, bbox, centroid, closestOnSeg, dist, ellipsePts, ensureCW, fmtM, fmtStuds, rotatePts, roundV, scalePts, signedArea } from './geometry'
import { ANGLE_STEP_DEG, SNAP_PX, roleColor } from './constants'
import { footprintChanged, readModels } from './studio/store'
import { cutByPath, polyArea, simplify } from './clip'
import { noteModelRotation } from './actions'
import { BgLayer, BgPanel, bgPointerDown, loadBg, setBg, useBg } from './background'
import { groupSelection, ungroupSelection } from './groups'
import { copyName } from './naming'
import { copySelection, cutSelection, deleteSelection, duplicateSelection, heightStep, mirrorSelection, nudge, paste, reorder, rotateSelection, toggleFlag } from './actions'

type Guide =
  | { kind: 'vertex'; at: Vec }
  | { kind: 'edge'; a: Vec; b: Vec; at: Vec }
  | { kind: 'align'; at: Vec; lines: [Vec, Vec][] }
  | { kind: 'angle'; from: Vec; at: Vec }
  | { kind: 'right'; at: Vec; a: Vec; b: Vec }

interface SnapResult { p: Vec; guide?: Guide }

type Gesture =
  | { kind: 'pan'; sx: number; sy: number; vx: number; vy: number }
  | { kind: 'move'; start: Vec; base: Doc; ids: string[]; moved: boolean; sx: number; sy: number }
  | { kind: 'vertex'; id: string; i: number; moved: boolean }
  | { kind: 'box'; a: Vec; add: boolean }
  | { kind: 'rect'; a: Vec }
  | { kind: 'circle'; c: Vec }
  | { kind: 'cut'; pts: Vec[]; straight: boolean }
  | { kind: 'pen'; i: number; sx: number; sy: number; dragging: boolean }
  | { kind: 'bend'; id: string; i: number; base: Doc; a: Vec; b: Vec; moved: boolean }
  | { kind: 'scale'; base: Doc; ids: string[]; anchor: Vec; corner: Vec }
  | { kind: 'rotate'; base: Doc; ids: string[]; c: Vec; a0: number }

/** กรอบฐานของวัตถุ 3D บนแมพ (กล่องครอบที่หมุนตามวัตถุ) */
function objFootprint(o: WorldObj): Vec[] | null {
  if (!o.parts.length) return null
  let mnx = Infinity, mnz = Infinity, mxx = -Infinity, mxz = -Infinity
  for (const p of o.parts) { const e = Math.hypot(p.size[0], p.size[2]) / 2; mnx = Math.min(mnx, p.pos[0] - e); mxx = Math.max(mxx, p.pos[0] + e); mnz = Math.min(mnz, p.pos[2] - e); mxz = Math.max(mxz, p.pos[2] + e) }
  if (o.parts.length === 1) { const p = o.parts[0], a = ((p.rot[1] || 0) * Math.PI) / 180, hx = p.size[0] / 2, hz = p.size[2] / 2; const loc: Vec[] = [[-hx, -hz], [hx, -hz], [hx, hz], [-hx, hz]].map(([x, z]) => [p.pos[0] + x * Math.cos(a) + z * Math.sin(a), p.pos[2] - x * Math.sin(a) + z * Math.cos(a)]); return place(o, loc) }
  return place(o, [[mnx, mnz], [mxx, mnz], [mxx, mxz], [mnx, mxz]])
}
function place(o: WorldObj, loc: Vec[]): Vec[] {
  const a = (o.rot * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a)
  return loc.map(([x, z]) => [o.pos[0] + (x * c + z * s) * o.scale, o.pos[2] + (-x * s + z * c) * o.scale])
}
const centroidCache = new WeakMap<Vec[], Vec>()
const cachedCentroid = (pts: Vec[]) => {
  let c = centroidCache.get(pts)
  if (!c) { c = centroid(pts); centroidCache.set(pts, c) }
  return c
}
const ptsAttr = (pts: Vec[]) => pts.map((p) => p[0] + ',' + p[1]).join(' ')

const BuildingShape = memo(function BuildingShape({ b, selected }: { b: Building; selected: boolean }) {
  const pts = ptsAttr(b.points)
  return (
    <g>
      {selected && <polygon points={pts} fill="none" stroke="#2f80ff" strokeWidth={6} strokeOpacity={0.45} vectorEffect="non-scaling-stroke" strokeLinejoin="round" pointerEvents="none" />}
      <polygon
        data-bid={b.id}
        points={pts}
        fill={roleColor(b.role)}
        fillOpacity={b.locked ? 0.6 : 0.92}
        stroke={b.accent}
        strokeWidth={selected ? 2.4 : 1.6}
        strokeDasharray={b.climbable ? undefined : '6 4'}
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
      />
    </g>
  )
})

/** Shift ค้างตอนลาก = snap แบบไม้บรรทัด: ให้ขอบซ้าย/กลาง/ขวา (และบน/กลาง/ล่าง) ของที่ลาก ตรงแนวกับตึกอื่น
 *  แต่ละแกนแยกกัน · ไม่ดูดให้ตึกชิดกัน · แกนที่ไม่เจอแนว → ปัดตามกริด */
function alignMove(base: Doc, ids: string[], dx: number, dz: number, tol: number, step: number, reach: number): { dx: number; dz: number; lines: [Vec, Vec][]; at: Vec } {
  const idSet = new Set(ids)
  const moving = base.buildings.filter((b) => idSet.has(b.id))
  const others = base.buildings.filter((b) => !idSet.has(b.id) && !b.hidden)
  const mb = bbox(moving.map((b) => b.points))
  const mx = [mb.minX, (mb.minX + mb.maxX) / 2, mb.maxX].map((v) => v + dx)
  const mz = [mb.minZ, (mb.minZ + mb.maxZ) / 2, mb.maxZ].map((v) => v + dz)
  type T = { v: number; lo: number; hi: number }
  const tx: T[] = [], tz: T[] = []
  const gx = (ob: { minX: number; maxX: number; minZ: number; maxZ: number }) => Math.max(0, ob.minX - (mb.maxX + dx), (mb.minX + dx) - ob.maxX)
  const gz = (ob: { minX: number; maxX: number; minZ: number; maxZ: number }) => Math.max(0, ob.minZ - (mb.maxZ + dz), (mb.minZ + dz) - ob.maxZ)
  for (const o of others) {
    const ob = bbox([o.points])
    if (Math.hypot(gx(ob), gz(ob)) > reach) continue // ไกลเกินไป ไม่เอามาเทียบ
    for (const v of [ob.minX, (ob.minX + ob.maxX) / 2, ob.maxX, ...o.points.map((p) => p[0])]) tx.push({ v, lo: ob.minZ, hi: ob.maxZ })
    for (const v of [ob.minZ, (ob.minZ + ob.maxZ) / 2, ob.maxZ, ...o.points.map((p) => p[1])]) tz.push({ v, lo: ob.minX, hi: ob.maxX })
  }
  const best = (ms: number[], ts: T[]) => {
    let r: { off: number; d: number } | null = null
    for (const m of ms) for (const t of ts) { const d = Math.abs(t.v - m); if (d < tol && (!r || d < r.d)) r = { off: t.v - m, d } }
    return r
  }
  const bx = best(mx, tx), bz = best(mz, tz)
  if (bx) dx += bx.off; else if (step) dx = Math.round(dx / step) * step
  if (bz) dz += bz.off; else if (step) dz = Math.round(dz / step) * step
  // เส้นนำ: ทุกแนวที่ตรงกันพอดีหลัง snap
  const lines: [Vec, Vec][] = []
  const z0 = mb.minZ + dz, z1 = mb.maxZ + dz, x0 = mb.minX + dx, x1 = mb.maxX + dx
  const fx = [x0, (x0 + x1) / 2, x1], fz = [z0, (z0 + z1) / 2, z1]
  if (bx) { const seen = new Set<number>(); for (const t of tx) for (const m of fx) if (Math.abs(t.v - m) < 0.01 && !seen.has(Math.round(t.v * 100))) { seen.add(Math.round(t.v * 100)); lines.push([[t.v, Math.min(z0, t.lo) - 10], [t.v, Math.max(z1, t.hi) + 10]]) } }
  if (bz) { const seen = new Set<number>(); for (const t of tz) for (const m of fz) if (Math.abs(t.v - m) < 0.01 && !seen.has(Math.round(t.v * 100))) { seen.add(Math.round(t.v * 100)); lines.push([[Math.min(x0, t.lo) - 10, t.v], [Math.max(x1, t.hi) + 10, t.v]]) } }
  return { dx, dz, lines, at: [(x0 + x1) / 2, (z0 + z1) / 2] }
}

type Line = { p: Vec; d: Vec; from: Vec } // จุดบนเส้น, ทิศ (หน่วย), จุดเริ่มวาดเส้นนำ
const unit = (v: Vec): Vec => { const L = Math.hypot(v[0], v[1]) || 1; return [v[0] / L, v[1] / L] }
const lineDist = (q: Vec, l: Line) => Math.abs((q[0] - l.p[0]) * l.d[1] - (q[1] - l.p[1]) * l.d[0])
const projLine = (q: Vec, l: Line): Vec => { const t = (q[0] - l.p[0]) * l.d[0] + (q[1] - l.p[1]) * l.d[1]; return [l.p[0] + l.d[0] * t, l.p[1] + l.d[1] * t] }
function interLines(a: Line, b: Line): Vec | null {
  const den = a.d[0] * b.d[1] - a.d[1] * b.d[0]
  if (Math.abs(den) < 1e-6) return null
  const t = ((b.p[0] - a.p[0]) * b.d[1] - (b.p[1] - a.p[1]) * b.d[0]) / den
  return [a.p[0] + a.d[0] * t, a.p[1] + a.d[1] * t]
}

/** Shift ค้างตอนลากจุดยอด = snap แบบไม้บรรทัด: วางจุดบน "แนวต่อ" ของขอบตึกอื่น (ให้ขอบอยู่ในแนวเดียวกัน)
 *  หรือแนวตั้ง/แนวนอนของจุดยอดอื่น · ถ้าใกล้ 2 แนว → วางที่จุดตัด · ไม่ดูดติดจุด/ขอบ */
function rulerPoint(doc: Doc, raw: Vec, excl: { id: string; i: number }, tol: number, reach: number): SnapResult {
  const lines: Line[] = []
  const far = (q: Vec) => Math.hypot(q[0] - raw[0], q[1] - raw[1]) > reach
  for (const b of doc.buildings) {
    if (b.hidden) continue
    const n = b.points.length
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      const own = b.id === excl.id
      if (!(own && i === excl.i) && !far(b.points[i])) {
        const v = b.points[i]
        lines.push({ p: v, d: [0, 1], from: v }, { p: v, d: [1, 0], from: v }) // แนวตั้ง/แนวนอนผ่านจุดยอด
      }
      if (own && (i === excl.i || j === excl.i)) continue // ขอบที่ติดกับจุดที่ลาก
      const a = b.points[i], c = b.points[j]
      if (Math.hypot(c[0] - a[0], c[1] - a[1]) < 1e-6 || (far(a) && far(c))) continue
      lines.push({ p: a, d: unit([c[0] - a[0], c[1] - a[1]]), from: Math.hypot(raw[0] - a[0], raw[1] - a[1]) > Math.hypot(raw[0] - c[0], raw[1] - c[1]) ? a : c })
    }
  }
  const near = lines.map((l) => ({ l, d: lineDist(raw, l) })).filter((x) => x.d < tol).sort((a, b) => a.d - b.d)
  if (!near.length) return { p: raw }
  const l1 = near[0].l
  let p = projLine(raw, l1)
  const used: Line[] = [l1]
  for (const x of near.slice(1)) {
    const q = interLines(l1, x.l)
    if (q && Math.hypot(q[0] - raw[0], q[1] - raw[1]) < tol * 1.5) { p = q; used.push(x.l); break }
  }
  const guide: [Vec, Vec][] = used.map((l) => {
    const t = (p[0] - l.from[0]) * l.d[0] + (p[1] - l.from[1]) * l.d[1], ext = Math.min(15, reach * 0.1) * Math.sign(t || 1)
    return [l.from, [p[0] + l.d[0] * ext, p[1] + l.d[1] * ext]] as [Vec, Vec]
  })
  return { p: roundV(p), guide: { kind: 'align', at: p, lines: guide } }
}

/** ตอนลากทั้งตึก + Shift: หาขอบที่ขนานกัน (ต่างไม่เกิน 2°) แล้วเลื่อนให้อยู่ในแนวเดียวกัน (เช่นตึกเอียงให้ขอบบนตรงกัน) */
function collinearMove(base: Doc, ids: string[], dx: number, dz: number, tol: number, reach: number): { dx: number; dz: number; d: number; line: [Vec, Vec] } | null {
  const idSet = new Set(ids)
  const edges = (pts: Vec[], ox = 0, oz = 0) => pts.map((a, i) => { const b = pts[(i + 1) % pts.length]; return [[a[0] + ox, a[1] + oz], [b[0] + ox, b[1] + oz]] as [Vec, Vec] })
  const mov = base.buildings.filter((b) => idSet.has(b.id)).flatMap((b) => edges(b.points, dx, dz))
  const oth = base.buildings.filter((b) => !idSet.has(b.id) && !b.hidden).flatMap((b) => edges(b.points))
  const cos2 = Math.cos((2 * Math.PI) / 180)
  let best: { dx: number; dz: number; d: number; line: [Vec, Vec] } | null = null
  for (const [a, b] of mov) {
    const da = unit([b[0] - a[0], b[1] - a[1]])
    if (Math.hypot(b[0] - a[0], b[1] - a[1]) < 1) continue
    for (const [c, e] of oth) {
      const dc = unit([e[0] - c[0], e[1] - c[1]])
      if (Math.abs(da[0] * dc[0] + da[1] * dc[1]) < cos2) continue
      if (Math.min(...[a, b].flatMap((x) => [c, e].map((y) => Math.hypot(x[0] - y[0], x[1] - y[1])))) > reach) continue
      const l: Line = { p: c, d: dc, from: c }
      const m: Vec = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
      const d = lineDist(m, l)
      if (d >= tol || (best && d >= best.d)) continue
      const q = projLine(m, l)
      const ox = q[0] - m[0], oz = q[1] - m[1]
      // เส้นนำครอบทั้งสองขอบ
      const pts = [a, b, c, e].map((v) => [v[0] + (v === a || v === b ? ox : 0), v[1] + (v === a || v === b ? oz : 0)] as Vec)
      const ts = pts.map((v) => (v[0] - c[0]) * dc[0] + (v[1] - c[1]) * dc[1])
      const t0 = Math.min(...ts) - 10, t1 = Math.max(...ts) + 10
      best = { dx: dx + ox, dz: dz + oz, d, line: [[c[0] + dc[0] * t0, c[1] + dc[1] * t0], [c[0] + dc[0] * t1, c[1] + dc[1] * t1]] }
    }
  }
  return best
}

/** Ctrl ค้างตอนลากจุดยอด = บังคับให้มุมนั้นเป็น 90° (จุดเลื่อนไปบนวงกลมที่มีเส้นผ่านศูนย์กลางเป็นจุดข้างเคียง — ทฤษฎีบทธาลีส) */
function rightAnglePoint(pts: Vec[], i: number, raw: Vec): SnapResult | null {
  const n = pts.length
  if (n < 3) return null
  const a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n]
  const c: Vec = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], r = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2
  if (r < 1e-6) return null
  let v: Vec = [raw[0] - c[0], raw[1] - c[1]]
  if (Math.hypot(v[0], v[1]) < 1e-6) v = [-(b[1] - a[1]), b[0] - a[0]]
  const u = unit(v)
  const p = roundV([c[0] + u[0] * r, c[1] + u[1] * r])
  return { p, guide: { kind: 'right', at: p, a, b } }
}

export default function Canvas() {
  const doc = useStore((s) => s.doc)
  const ui = useStore((s) => s.ui)
  const wrapRef = useRef<HTMLDivElement>(null)
  const svgRef = useRef<SVGSVGElement>(null)
  const [size, setSize] = useState({ w: 0, h: 0 })
  const [view, setView] = useState({ s: 0.3, x: 0, y: 0 })
  const vref = useRef(view)
  vref.current = view
  const [mouse, setMouse] = useState<Vec | null>(null)
  const [draft, setDraft] = useState<Vec[]>([])
  const draftRef = useRef(draft)
  draftRef.current = draft
  const [snapRes, setSnapRes] = useState<SnapResult | null>(null)
  const [boxSel, setBoxSel] = useState<{ a: Vec; b: Vec } | null>(null)
  const [rectDraft, setRectDraft] = useState<{ a: Vec; b: Vec } | null>(null)
  const [pen, setPen] = useState<PenAnchor[]>([])
  const penRef = useRef(pen)
  penRef.current = pen
  const mouseRef = useRef<Vec | null>(null)
  const [cutPath, setCutPath] = useState<Vec[] | null>(null)
  const [circleDraft, setCircleDraft] = useState<{ c: Vec; rx: number; rz: number } | null>(null)
  const circleRef = useRef(circleDraft)
  circleRef.current = circleDraft
  const gest = useRef<Gesture | null>(null)
  const bgDrag = useRef<{ sx: number; sz: number; ox: number; oz: number } | null>(null)
  const bgState = useBg()
  useEffect(() => { loadBg() }, [])
  const spaceDown = useRef(false)
  const lastDown = useRef({ t: 0, x: 0, y: 0 })
  const lastRaw = useRef<{ w: Vec; shift: boolean; alt: boolean } | null>(null)
  const fitted = useRef(false)

  const layer = ui.layers.buildings
  const visible = useMemo(() => (layer.visible ? doc.buildings.filter((b) => !b.hidden) : []), [doc.buildings, layer.visible])
  const selSet = useMemo(() => new Set(ui.selected), [ui.selected])

  // ---------- ขนาดและมุมมอง ----------
  useLayoutEffect(() => {
    const el = wrapRef.current!
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect()
      setSize({ w: r.width, h: r.height })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const fitView = () => {
    const { w, h } = sizeRef.current
    if (!w || !h) return
    const d = getState().doc
    setView({ s: Math.min(w / (d.size.w * 1.1), h / (d.size.h * 1.1)), x: w / 2, y: h / 2 })
  }
  const sizeRef = useRef(size)
  const zoomToSelection = () => {
    const st = getState()
    const list = st.doc.buildings.filter((b) => st.ui.selected.includes(b.id) && !b.hidden)
    if (!list.length) { toast('ยังไม่ได้เลือกอะไร'); return }
    const bb = bbox(list.map((b) => b.points))
    const { w, h } = sizeRef.current
    const s = Math.min(60, Math.min(w / ((bb.maxX - bb.minX) * 1.4 + 20), h / ((bb.maxZ - bb.minZ) * 1.4 + 20)))
    setView({ s, x: w / 2 - ((bb.minX + bb.maxX) / 2) * s, y: h / 2 - ((bb.minZ + bb.maxZ) / 2) * s })
  }
  sizeRef.current = size
  useEffect(() => {
    if (!fitted.current && size.w && size.h) { fitted.current = true; fitView() }
  }, [size.w, size.h])
  useEffect(() => {
    const onFit = () => fitView()
    window.addEventListener('nl-fit', onFit)
    return () => window.removeEventListener('nl-fit', onFit)
  }, [])

  const minS = () => Math.min(sizeRef.current.w, sizeRef.current.h) / (Math.max(getState().doc.size.w, getState().doc.size.h) * 4)
  const zoomAt = (sx: number, sy: number, f: number) => {
    setView((v) => {
      const s = Math.min(60, Math.max(minS(), v.s * f))
      const wx = (sx - v.x) / v.s, wz = (sy - v.y) / v.s
      return { s, x: sx - wx * s, y: sy - wz * s }
    })
  }
  useEffect(() => {
    const svg = svgRef.current!
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const r = svg.getBoundingClientRect()
      const k = e.deltaMode === 1 ? 0.05 : 0.0015
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * k * (e.ctrlKey ? 3 : 1)))
    }
    svg.addEventListener('wheel', onWheel, { passive: false })
    return () => svg.removeEventListener('wheel', onWheel)
  }, [])

  const screenPt = (e: { clientX: number; clientY: number }): Vec => {
    const r = svgRef.current!.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }
  const toWorld = (sp: Vec): Vec => {
    const v = vref.current
    return [(sp[0] - v.x) / v.s, (sp[1] - v.y) / v.s]
  }
  const S = (p: Vec): Vec => [view.x + p[0] * view.s, view.y + p[1] * view.s]

  // ---------- ระบบ snap ----------
  function snapPoint(raw: Vec, o: { shift: boolean; alt: boolean; prev?: Vec; excl?: { id: string; i: number }; extra?: Vec[] }): SnapResult {
    const st = getState()
    const step = st.ui.snapOn ? st.ui.snap : 0
    const tol = SNAP_PX / vref.current.s
    const half = { w: st.doc.size.w / 2, h: st.doc.size.h / 2 }
    const clampP = (p: Vec): Vec => [Math.max(-half.w, Math.min(half.w, p[0])), Math.max(-half.h, Math.min(half.h, p[1]))]
    if (o.shift && o.prev) {
      const a = Math.PI * ANGLE_STEP_DEG / 180
      const ang = Math.round(Math.atan2(raw[1] - o.prev[1], raw[0] - o.prev[0]) / a) * a
      let len = dist(o.prev, raw)
      if (step && !o.alt) len = Math.round(len / step) * step
      const p = clampP([o.prev[0] + Math.cos(ang) * len, o.prev[1] + Math.sin(ang) * len])
      return { p, guide: { kind: 'angle', from: o.prev, at: p } }
    }
    if (o.alt || !st.ui.snapOn) return { p: clampP(raw) }
    const bs = st.ui.layers.buildings.visible ? st.doc.buildings.filter((b) => !b.hidden) : []
    // 1) จุดยอด
    let best: Vec | null = null, bd = tol
    const verts: Vec[] = []
    for (const b of bs) b.points.forEach((p, i) => { if (!(o.excl && o.excl.id === b.id && o.excl.i === i)) verts.push(p) })
    if (o.extra) verts.push(...o.extra)
    for (const v of verts) { const d = dist(v, raw); if (d < bd) { bd = d; best = v } }
    if (best) return { p: [best[0], best[1]], guide: { kind: 'vertex', at: best } }
    // 2) ขอบ
    let eb: { q: Vec; a: Vec; b: Vec } | null = null
    bd = tol
    for (const b of bs) {
      const n = b.points.length
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n
        if (o.excl && o.excl.id === b.id && (o.excl.i === i || o.excl.i === j)) continue
        const r = closestOnSeg(raw, b.points[i], b.points[j])
        if (r.d < bd) { bd = r.d; eb = { q: r.q, a: b.points[i], b: b.points[j] } }
      }
    }
    if (eb) return { p: eb.q, guide: { kind: 'edge', a: eb.a, b: eb.b, at: eb.q } }
    // 3) ตาราง + แนวตรงกับจุดยอดอื่น (เส้นนำ)
    let p: Vec = step ? [Math.round(raw[0] / step) * step, Math.round(raw[1] / step) * step] : [raw[0], raw[1]]
    let ax: Vec | null = null, az: Vec | null = null, dx = tol, dz = tol
    for (const v of verts) {
      const ddx = Math.abs(v[0] - raw[0]), ddz = Math.abs(v[1] - raw[1])
      if (ddx < dx) { dx = ddx; ax = v }
      if (ddz < dz) { dz = ddz; az = v }
    }
    if (ax) p = [ax[0], p[1]]
    if (az) p = [p[0], az[1]]
    p = clampP(p)
    const lines: [Vec, Vec][] = []
    if (ax) lines.push([ax, p])
    if (az) lines.push([az, p])
    return { p, guide: lines.length ? { kind: 'align', at: p, lines } : undefined }
  }

  const previewFor = (w: Vec, shift: boolean, alt: boolean): SnapResult | null => {
    const tool = getState().ui.tool
    if (tool === 'polygon') {
      const d = draftRef.current
      return snapPoint(w, { shift, alt, prev: d[d.length - 1], extra: d })
    }
    if (tool === 'pen') {
      const a = penRef.current
      return snapPoint(w, { shift, alt, prev: a[a.length - 1]?.p, extra: a.map((x) => x.p) })
    }
    if (tool === 'rect' || tool === 'circle') return snapPoint(w, { shift: false, alt })
    return null
  }

  // ---------- จบรูปหลายเหลี่ยม ----------
  function closePolygon() {
    let pts = draftRef.current.map(roundV)
    pts = pts.filter((p, i) => i === 0 || dist(p, pts[i - 1]) > 0.01)
    if (pts.length > 2 && dist(pts[0], pts[pts.length - 1]) < 0.01) pts.pop()
    if (pts.length < 3) { toast('ต้องมีอย่างน้อย 3 จุด'); return }
    if (Math.abs(signedArea(pts)) < 1) { toast('รูปเล็กเกินไป'); return }
    const { doc: nd, b } = newBuilding(getState().doc, ensureCW(pts))
    commit(nd)
    setUI({ selected: [b.id], selVertex: null })
    setDraft([])
  }
  function finishPen() {
    const an = penRef.current
    if (an.length < 2) { toast('ต้องมีอย่างน้อย 2 จุด (และมีส่วนโค้ง) หรือ 3 จุด'); return }
    let pts = flattenPen(an, true).map(roundV)
    pts = pts.filter((p, i) => dist(p, pts[(i + 1) % pts.length]) > 0.01)
    if (pts.length < 3 || Math.abs(signedArea(pts)) < 1) { toast('รูปเล็กหรือแบนเกินไป — ลากเพื่อสร้างส่วนโค้ง หรือเพิ่มจุด'); return }
    if (pts.length > 600) { toast('จุดเยอะเกินไป'); return }
    const { doc: nd, b } = newBuilding(getState().doc, ensureCW(pts))
    commit(nd)
    setUI({ selected: [b.id], selVertex: null })
    setPen([])
  }
  const cancelDraw = () => { setCutPath(null); if (gest.current?.kind === 'cut') gest.current = null; setPen([]); setDraft([]); setRectDraft(null); setCircleDraft(null); if (gest.current?.kind === 'rect' || gest.current?.kind === 'circle') gest.current = null }

  // ---------- เมาส์ ----------
  const onPointerDown = (e: RPointerEvent<SVGSVGElement>) => {
    const sp = screenPt(e), w = toWorld(sp)
    const now = performance.now()
    const dbl = now - lastDown.current.t < 350 && Math.hypot(sp[0] - lastDown.current.x, sp[1] - lastDown.current.y) < 6
    lastDown.current = dbl ? { t: 0, x: 0, y: 0 } : { t: now, x: sp[0], y: sp[1] }
    const target = e.target as Element
    const handle = target.closest('[data-h]')?.getAttribute('data-h') ?? null
    const bid = target.closest('[data-bid]')?.getAttribute('data-bid') ?? null
    if (e.button === 1 || (e.button === 0 && spaceDown.current) || (e.button === 2 && !handle)) {
      svgRef.current!.setPointerCapture(e.pointerId)
      gest.current = { kind: 'pan', sx: sp[0], sy: sp[1], vx: vref.current.x, vy: vref.current.y }
      return
    }
    if (e.button !== 0) return
    const bgr = bgPointerDown(w)
    if (bgr === 'handled') return
    if (bgr) { svgRef.current!.setPointerCapture(e.pointerId); bgDrag.current = bgr; return }
    svgRef.current!.setPointerCapture(e.pointerId)
    const st = getState()
    const tool = st.ui.tool

    if (tool === 'pen') {
      if (st.ui.layers.buildings.locked || !st.ui.layers.buildings.visible) { toast('เลเยอร์ตึกถูกซ่อนหรือล็อกอยู่'); return }
      const an = penRef.current
      const r = snapPoint(w, { shift: e.shiftKey, alt: e.altKey, prev: an[an.length - 1]?.p, extra: an.map((x) => x.p) })
      if (an.length >= 2) {
        const f = S(an[0].p)
        if (Math.hypot(f[0] - sp[0], f[1] - sp[1]) <= SNAP_PX || dbl) { finishPen(); return }
      }
      const last = an[an.length - 1]
      if (last && dist(last.p, r.p) < 0.01) return
      setPen([...an, { p: r.p }])
      gest.current = { kind: 'pen', i: an.length, sx: sp[0], sy: sp[1], dragging: false }
      return
    }
    if (tool === 'polygon') {
      if (st.ui.layers.buildings.locked || !st.ui.layers.buildings.visible) { toast('เลเยอร์ตึกถูกซ่อนหรือล็อกอยู่'); return }
      const d = draftRef.current
      const r = snapPoint(w, { shift: e.shiftKey, alt: e.altKey, prev: d[d.length - 1], extra: d })
      if (d.length >= 3) {
        const f = S(d[0])
        if (Math.hypot(f[0] - sp[0], f[1] - sp[1]) <= SNAP_PX || dbl) { closePolygon(); return }
      }
      const last = d[d.length - 1]
      if (!last || dist(last, r.p) > 0.01) setDraft([...d, r.p])
      return
    }
    if (tool === 'rect') {
      if (st.ui.layers.buildings.locked || !st.ui.layers.buildings.visible) { toast('เลเยอร์ตึกถูกซ่อนหรือล็อกอยู่'); return }
      const a = snapPoint(w, { shift: false, alt: e.altKey }).p
      gest.current = { kind: 'rect', a }
      setRectDraft({ a, b: a })
      return
    }
    if (tool === 'cut') {
      const sel = st.doc.buildings.filter((b) => st.ui.selected.includes(b.id) && isEditable(b))
      if (!sel.length) { toast('เลือกตึกที่จะตัดก่อน — กด V แล้วคลิกหรือลากกรอบเลือก แล้วกลับมาที่ ✂ (S)'); return }
      gest.current = { kind: 'cut', pts: [w], straight: e.shiftKey }
      setCutPath([w])
      return
    }
    if (tool === 'circle') {
      if (st.ui.layers.buildings.locked || !st.ui.layers.buildings.visible) { toast('เลเยอร์ตึกถูกซ่อนหรือล็อกอยู่'); return }
      const c = snapPoint(w, { shift: false, alt: e.altKey }).p
      gest.current = { kind: 'circle', c }
      setCircleDraft({ c, rx: 0, rz: 0 })
      return
    }

    // ---- เครื่องมือเลือก ----
    const sel = st.ui.selected
    const selB = st.doc.buildings.filter((b) => sel.includes(b.id))
    const editable = selB.length > 0 && selB.every(isEditable)
    if (handle && editable) {
      if (handle.startsWith('v:')) {
        const i = +handle.slice(2)
        setUI({ selVertex: { id: sel[0], i } })
        beginGesture()
        gest.current = { kind: 'vertex', id: sel[0], i, moved: false }
        return
      }
      if (handle.startsWith('m:')) {
        const i = +handle.slice(2), pts = selB[0].points
        beginGesture()
        setUI({ selVertex: null })
        gest.current = { kind: 'bend', id: sel[0], i, base: st.doc, a: pts[i], b: pts[(i + 1) % pts.length], moved: false }
        return
      }
      const bb = bbox(selB.map((b) => b.points))
      const corners: Vec[] = [[bb.minX, bb.minZ], [bb.maxX, bb.minZ], [bb.maxX, bb.maxZ], [bb.minX, bb.maxZ]]
      beginGesture()
      if (handle.startsWith('s:')) {
        const c = +handle.slice(2)
        gest.current = { kind: 'scale', base: st.doc, ids: sel, corner: corners[c], anchor: corners[(c + 2) % 4] }
      } else if (handle === 'rot') {
        const c: Vec = [(bb.minX + bb.maxX) / 2, (bb.minZ + bb.maxZ) / 2]
        gest.current = { kind: 'rotate', base: st.doc, ids: sel, c, a0: Math.atan2(w[1] - c[1], w[0] - c[0]) }
      }
      return
    }
    // ดับเบิลคลิกบนขอบ = เพิ่มจุด
    if (dbl && selB.length === 1 && editable) {
      const b = selB[0]
      const tol = (SNAP_PX + 2) / vref.current.s
      let best = -1, bd = tol, q: Vec = [0, 0]
      for (let i = 0; i < b.points.length; i++) {
        const r = closestOnSeg(w, b.points[i], b.points[(i + 1) % b.points.length])
        if (r.d < bd) { bd = r.d; best = i; q = r.q }
      }
      if (best >= 0) {
        const pts = [...b.points]
        pts.splice(best + 1, 0, roundV(q))
        commit(mapBuildings(st.doc, [b.id], (x) => ({ ...x, points: pts })))
        setUI({ selVertex: { id: b.id, i: best + 1 } })
        beginGesture()
        gest.current = { kind: 'vertex', id: b.id, i: best + 1, moved: false }
        return
      }
    }
    const hit = bid ? st.doc.buildings.find((b) => b.id === bid) : null
    // กลุ่ม: ดับเบิลคลิก = เข้าไปแก้ทีละตึก · คลิกตึกนอกกลุ่ม = ออก
    if (hit && dbl && hit.group && st.ui.groupEdit !== hit.group) {
      setUI({ groupEdit: hit.group, selected: [hit.id], selVertex: null })
      toast('แก้ไขภายในกลุ่ม — คลิกที่ว่างหรือกด Esc เพื่อออก')
      return
    }
    if (st.ui.groupEdit && (!hit || hit.group !== st.ui.groupEdit)) setUI({ groupEdit: null })
    if (hit && !st.ui.layers.buildings.locked) {
      let ids = getState().ui.selected
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        ids = ids.includes(hit.id) ? ids.filter((x) => x !== hit.id) : [...ids, hit.id]
        setUI({ selected: ids, selVertex: null })
        return
      }
      if (!ids.includes(hit.id)) { setUI({ selected: [hit.id], selVertex: null }); ids = getState().ui.selected }
      else if (st.ui.selVertex) setUI({ selVertex: null })
      const movable = st.doc.buildings.filter((b) => ids.includes(b.id) && isEditable(b)).map((b) => b.id)
      if (movable.length) {
        beginGesture()
        gest.current = { kind: 'move', start: w, base: getState().doc, ids: movable, moved: false, sx: sp[0], sy: sp[1] }
      }
      return
    }
    if (!e.shiftKey && (sel.length || st.ui.selVertex)) setUI({ selected: [], selVertex: null })
    gest.current = { kind: 'box', a: w, add: e.shiftKey }
    setBoxSel({ a: w, b: w })
  }

  const onPointerMove = (e: RPointerEvent<SVGSVGElement>) => {
    const sp = screenPt(e), w = toWorld(sp)
    setMouse(w)
    mouseRef.current = w
    lastRaw.current = { w, shift: e.shiftKey, alt: e.altKey }
    if (bgDrag.current) { const d = bgDrag.current; setBg({ x: d.ox + w[0] - d.sx, z: d.oz + w[1] - d.sz }, false); return }
    const g = gest.current
    if (!g) { setSnapRes(previewFor(w, e.shiftKey, e.altKey)); return }
    const st = getState()
    switch (g.kind) {
      case 'pan':
        setView((v) => ({ ...v, x: g.vx + sp[0] - g.sx, y: g.vy + sp[1] - g.sy }))
        break
      case 'move': {
        if (!g.moved && Math.hypot(sp[0] - g.sx, sp[1] - g.sy) < 3) return
        g.moved = true
        let dx = w[0] - g.start[0], dz = w[1] - g.start[1]
        if (e.shiftKey && !e.altKey) {
          // กด Shift ค้าง = snap แบบไม้บรรทัด (เรียงแนวกับตึกอื่น ใช้ได้แม้ปิด snap)
          const tolW = st.ui.rulerTol / vref.current.s, reachW = st.ui.rulerReach / vref.current.s
          const cl = collinearMove(g.base, g.ids, dx, dz, tolW, reachW)
          if (cl && cl.d < tolW * 0.6) {
            dx = cl.dx; dz = cl.dz
            setSnapRes({ p: cl.line[0], guide: { kind: 'align', at: cl.line[0], lines: [cl.line] } })
          } else {
            const m = alignMove(g.base, g.ids, dx, dz, tolW, st.ui.snap || 1, reachW)
            dx = m.dx; dz = m.dz
            setSnapRes(m.lines.length ? { p: m.at, guide: { kind: 'align', at: m.at, lines: m.lines } } : null)
          }
        } else {
          const step = st.ui.snapOn ? st.ui.snap : 0
          if (step && !e.altKey) { dx = Math.round(dx / step) * step; dz = Math.round(dz / step) * step }
          setSnapRes(null)
        }
        liveDoc(mapBuildings(g.base, g.ids, (b) => ({ ...b, points: b.points.map((p) => [p[0] + dx, p[1] + dz] as Vec) })))
        break
      }
      case 'vertex': {
        const ra = (e.ctrlKey || e.metaKey) ? rightAnglePoint(st.doc.buildings.find((b) => b.id === g.id)?.points ?? [], g.i, w) : null
        const r = ra ?? (e.shiftKey && !e.altKey
          ? rulerPoint(st.doc, w, { id: g.id, i: g.i }, st.ui.rulerTol / vref.current.s, st.ui.rulerReach / vref.current.s)
          : snapPoint(w, { shift: false, alt: e.altKey, excl: { id: g.id, i: g.i } }))
        g.moved = true
        setSnapRes(r)
        liveDoc(mapBuildings(st.doc, [g.id], (b) => { const pts = [...b.points]; pts[g.i] = r.p; return { ...b, points: pts } }))
        break
      }
      case 'box':
        setBoxSel({ a: g.a, b: w })
        break
      case 'rect': {
        let b = snapPoint(w, { shift: false, alt: e.altKey }).p
        if (e.shiftKey) {
          const s = Math.max(Math.abs(b[0] - g.a[0]), Math.abs(b[1] - g.a[1]))
          b = [g.a[0] + Math.sign(b[0] - g.a[0] || 1) * s, g.a[1] + Math.sign(b[1] - g.a[1] || 1) * s]
        }
        setRectDraft({ a: g.a, b })
        break
      }
      case 'pen': {
        if (!g.dragging && Math.hypot(sp[0] - g.sx, sp[1] - g.sy) < 4) return
        g.dragging = true
        let h = w
        const step = st.ui.snapOn && !e.altKey ? st.ui.snap : 0
        if (step) h = [Math.round(h[0] / step) * step, Math.round(h[1] / step) * step]
        setPen((an) => an.map((a, k) => (k === g.i ? { ...a, h } : a)))
        setSnapRes(null)
        break
      }
      case 'bend': {
        g.moved = true
        let m = w
        const step = st.ui.snapOn && !e.altKey ? st.ui.snap : 0
        if (step) m = [Math.round(m[0] / step) * step, Math.round(m[1] / step) * step]
        const arc = arcThrough(g.a, m, g.b)
        bendR.current = arc.r
        liveDoc(mapBuildings(g.base, [g.id], (b) => {
          const pts = [...b.points]
          pts.splice(g.i + 1, 0, ...arc.pts)
          return { ...b, points: pts }
        }))
        break
      }
      case 'cut': {
        if (g.straight || e.shiftKey) g.pts = [g.pts[0], w]
        else { const last = g.pts[g.pts.length - 1]; if (dist(last, w) * vref.current.s > 3) g.pts = [...g.pts, w] }
        setCutPath(g.pts)
        break
      }
      case 'circle': {
        const step = st.ui.snapOn ? st.ui.snap : 0
        const rs = (v: number) => (step && !e.altKey ? Math.round(v / step) * step : Math.round(v * 10) / 10)
        if (e.shiftKey) setCircleDraft({ c: g.c, rx: rs(Math.abs(w[0] - g.c[0])), rz: rs(Math.abs(w[1] - g.c[1])) })
        else { const r = rs(dist(g.c, w)); setCircleDraft({ c: g.c, rx: r, rz: r }) }
        break
      }
      case 'scale': {
        let p = w
        const step = st.ui.snapOn ? st.ui.snap : 0
        if (step && !e.altKey) p = [Math.round(p[0] / step) * step, Math.round(p[1] / step) * step]
        const ddx = g.corner[0] - g.anchor[0], ddz = g.corner[1] - g.anchor[1]
        let sx = ddx ? (p[0] - g.anchor[0]) / ddx : 1
        let sz = ddz ? (p[1] - g.anchor[1]) / ddz : 1
        if (e.shiftKey) { const u = Math.max(Math.abs(sx), Math.abs(sz)); sx = u * Math.sign(sx || 1); sz = u * Math.sign(sz || 1) }
        const fix = (v: number) => (Math.abs(v) < 0.01 ? 0.01 * Math.sign(v || 1) : v)
        sx = fix(sx); sz = fix(sz)
        liveDoc(mapBuildings(g.base, g.ids, (b) => ({ ...b, points: ensureCW(scalePts(b.points, g.anchor, sx, sz)) })))
        break
      }
      case 'rotate': {
        let a = Math.atan2(w[1] - g.c[1], w[0] - g.c[0]) - g.a0
        if (e.shiftKey) { const st15 = Math.PI * ANGLE_STEP_DEG / 180; a = Math.round(a / st15) * st15 }
        liveDoc(mapBuildings(g.base, g.ids, (b) => ({ ...b, points: rotatePts(b.points, g.c, a) })))
        setSnapRes({ p: w, guide: undefined })
        rotDeg.current = (a * 180) / Math.PI
        break
      }
    }
  }
  const rotDeg = useRef(0)
  const bendR = useRef(Infinity)

  const onPointerUp = (e: RPointerEvent<SVGSVGElement>) => {
    if (bgDrag.current) { bgDrag.current = null; setBg({}); return }
    const g = gest.current
    gest.current = null
    if (!g) return
    const st = getState()
    switch (g.kind) {
      case 'move':
        setSnapRes(null)
        if (g.moved) {
          liveDoc(mapBuildings(st.doc, g.ids, (b) => ({ ...b, points: b.points.map(roundV) })))
          endGesture()
        } else cancelGesture()
        break
      case 'vertex':
        if (g.moved) {
          liveDoc(mapBuildings(st.doc, [g.id], (b) => ({ ...b, points: ensureCW(b.points.map(roundV)) })))
          endGesture()
        } else cancelGesture()
        setSnapRes(null)
        break
      case 'bend':
        if (g.moved) {
          liveDoc(mapBuildings(st.doc, [g.id], (b) => ({ ...b, points: ensureCW(b.points.map(roundV).filter((p, k, arr) => dist(p, arr[(k + 1) % arr.length]) > 0.01)) })))
          endGesture()
          if (isFinite(bendR.current)) toast(`ดัดขอบเป็นส่วนโค้ง รัศมี ${fmtStuds(bendR.current)} studs`)
        } else cancelGesture()
        break
      case 'scale': case 'rotate':
        liveDoc(mapBuildings(st.doc, g.ids, (b) => ({ ...b, points: b.points.map(roundV) })))
        endGesture()
        if (g.kind === 'rotate') noteModelRotation(g.ids, rotDeg.current)
        setSnapRes(null)
        break
      case 'box': {
        const b = boxRef.current
        setBoxSel(null)
        if (!b) break
        const minX = Math.min(b.a[0], b.b[0]), maxX = Math.max(b.a[0], b.b[0]), minZ = Math.min(b.a[1], b.b[1]), maxZ = Math.max(b.a[1], b.b[1])
        if ((maxX - minX) * vref.current.s < 3 && (maxZ - minZ) * vref.current.s < 3) break
        const inside = (p: Vec) => p[0] >= minX && p[0] <= maxX && p[1] >= minZ && p[1] <= maxZ
        const found = visible.filter((x) => x.points.some(inside) || inside(cachedCentroid(x.points))).map((x) => x.id)
        const ids = g.add ? Array.from(new Set([...st.ui.selected, ...found])) : found
        setUI({ selected: ids, selVertex: null })
        break
      }
      case 'rect': {
        const r = rectRef.current
        setRectDraft(null)
        if (!r) break
        const w = Math.abs(r.b[0] - r.a[0]), h = Math.abs(r.b[1] - r.a[1])
        if (w < 1 || h < 1) { if (e.type === 'pointerup') toast('ลากเป็นกรอบเพื่อสร้างตึกสี่เหลี่ยม'); break }
        const pts: Vec[] = ensureCW([[r.a[0], r.a[1]], [r.b[0], r.a[1]], [r.b[0], r.b[1]], [r.a[0], r.b[1]]].map((p) => roundV(p as Vec)))
        const { doc: nd, b } = newBuilding(st.doc, pts)
        commit(nd)
        setUI({ selected: [b.id], selVertex: null })
        break
      }
      case 'cut': {
        setCutPath(null)
        const width = st.ui.cutWidth
        const path = simplify(g.pts, Math.max(0.3, width * 0.08))
        if (path.length < 2 || dist(path[0], path[path.length - 1]) + (path.length > 2 ? 1 : 0) < 0.5) { toast('ลากเส้นผ่านตึกที่เลือกเพื่อตัด'); break }
        const targets = st.doc.buildings.filter((b) => st.ui.selected.includes(b.id) && isEditable(b))
        let doc = st.doc, next = doc.nextId
        const newSel: string[] = [], warnModels: string[] = []
        let cutCount = 0, holeWarn = false, gone = 0
        const models = readModels()
        let buildings = [...doc.buildings]
        for (const b of targets) {
          const r = cutByPath(b.points, path, width)
          if (r.hole) holeWarn = true
          if (!r.changed) { newSel.push(b.id); continue }
          cutCount++
          if (models[b.id]) warnModels.push(b.name || b.id)
          const pieces = [...r.pieces].sort((a, c) => polyArea(c) - polyArea(a))
          const idx = buildings.findIndex((x) => x.id === b.id)
          if (!pieces.length) { buildings.splice(idx, 1); gone++; continue }
          const taken = new Set(doc.buildings.map((x) => x.name))
          const repl = pieces.map((pts, i) => ({ ...b, id: i === 0 ? b.id : 'b' + next++, name: i === 0 ? b.name : copyName(b.name, taken), points: ensureCW(pts) }))
          buildings.splice(idx, 1, ...repl)
          newSel.push(...repl.map((x) => x.id))
        }
        if (!cutCount) { toast(holeWarn ? 'รอยตัดต้องลากผ่านขอบตึก (ตัดตรงกลางแล้วเป็นรูไม่ได้)' : 'เส้นไม่ได้ผ่านตึกที่เลือก'); break }
        doc = { ...doc, nextId: next, buildings }
        commit(doc)
        setUI({ selected: newSel, selVertex: null })
        let msg = `✂ ตัด ${cutCount} ตึก → เหลือ ${newSel.length} ชิ้น (กว้าง ${width} studs)`
        if (gone) msg += ` · ตึกที่ถูกตัดหมด ${gone} หลัง`
        if (warnModels.length) msg += ` · ⚠ ${warnModels.join(', ')} มีโมเดล 3D — รูปฐานเปลี่ยนแล้ว`
        if (holeWarn) msg += ' · บางส่วนไม่ถูกตัดเพราะเส้นไม่ผ่านขอบ'
        toast(msg)
        break
      }
      case 'circle': {
        const c = circleRef.current
        setCircleDraft(null)
        if (!c) break
        if (c.rx < 1 || c.rz < 1) { toast('ลากจากจุดกึ่งกลางออกไปเพื่อกำหนดรัศมี'); break }
        const pts = ensureCW(ellipsePts(c.c, c.rx, c.rz, st.ui.circleSides).map(roundV))
        const { doc: nd, b } = newBuilding(st.doc, pts)
        commit(nd)
        setUI({ selected: [b.id], selVertex: null })
        break
      }
    }
  }
  const boxRef = useRef(boxSel)
  boxRef.current = boxSel
  const rectRef = useRef(rectDraft)
  rectRef.current = rectDraft

  const onContextMenu = (e: RMouseEvent) => {
    e.preventDefault()
    const h = (e.target as Element).closest('[data-h]')?.getAttribute('data-h')
    if (h?.startsWith('v:')) deleteVertex(+h.slice(2))
  }
  function deleteVertex(i: number) {
    const st = getState()
    const b = st.doc.buildings.find((x) => x.id === st.ui.selected[0])
    if (!b || !isEditable(b)) return
    if (b.points.length <= 3) { toast('ตึกต้องมีอย่างน้อย 3 จุด'); return }
    commit(mapBuildings(st.doc, [b.id], (x) => ({ ...x, points: x.points.filter((_, k) => k !== i) })))
    setUI({ selVertex: null })
  }

  // ---------- คีย์บอร์ด (ใช้ e.code จึงใช้ได้แม้เปิดภาษาไทย) ----------
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {})
  keyRef.current = (e: KeyboardEvent) => {
    const a = document.activeElement as HTMLInputElement | null
    if (a && (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || (a.tagName === 'INPUT' && /^(text|number|search|)$/.test(a.type)))) {
      if (e.key === 'Escape') a.blur()
      return
    }
    const c = e.code, ctrl = e.ctrlKey || e.metaKey
    const st = getState()
    if (st.ui.showHelp || st.ui.showSettings) { if (c === 'Escape') setUI({ showHelp: false, showSettings: false }); return }
    const drawing = draftRef.current.length > 0 || penRef.current.length > 0
    const popPoint = () => { if (penRef.current.length) setPen(penRef.current.slice(0, -1)); else setDraft(draftRef.current.slice(0, -1)) }
    if (ctrl && c === 'KeyZ') { e.preventDefault(); if (e.shiftKey) redo(); else if (drawing) popPoint(); else undo(); return }
    if (ctrl && c === 'KeyY') { e.preventDefault(); redo(); return }
    if (ctrl && c === 'KeyC') { e.preventDefault(); copySelection(); return }
    if (ctrl && c === 'KeyX') { e.preventDefault(); cutSelection(); return }
    if (ctrl && c === 'KeyV') { e.preventDefault(); cancelDraw(); paste(e.shiftKey ? null : mouseRef.current, e.shiftKey); return }
    if (ctrl && c === 'KeyS') { e.preventDefault(); window.dispatchEvent(new Event(e.shiftKey ? 'nl-export' : 'nl-save')); return }
    if (ctrl && (c === 'Equal' || c === 'NumpadAdd')) { e.preventDefault(); zoomAt(sizeRef.current.w / 2, sizeRef.current.h / 2, 1.25); return }
    if (ctrl && (c === 'Minus' || c === 'NumpadSubtract')) { e.preventDefault(); zoomAt(sizeRef.current.w / 2, sizeRef.current.h / 2, 0.8); return }
    if (ctrl && (c === 'Digit0' || c === 'Numpad0')) { e.preventDefault(); fitView(); return }
    if (ctrl && c === 'BracketRight') { e.preventDefault(); reorder('front'); return }
    if (ctrl && c === 'BracketLeft') { e.preventDefault(); reorder('back'); return }
    if (ctrl && e.shiftKey && c === 'KeyL') { e.preventDefault(); toggleFlag('locked'); return }
    if (ctrl && e.shiftKey && c === 'KeyH') { e.preventDefault(); toggleFlag('hidden'); return }
    if (ctrl && c === 'KeyG') { e.preventDefault(); if (e.shiftKey) ungroupSelection(); else groupSelection(); return }
    if (ctrl && c === 'KeyD') { e.preventDefault(); duplicateSelection(); return }
    if (ctrl && c === 'KeyA') { e.preventDefault(); setUI({ tool: 'select', selected: visible.filter((b) => !b.locked).map((b) => b.id), selVertex: null }); return }
    if (ctrl) return
    if (c === 'Space') { e.preventDefault(); spaceDown.current = true; return }
    if (c === 'ShiftLeft' || c === 'ShiftRight' || c === 'AltLeft' || c === 'AltRight') {
      if (c.startsWith('Alt')) e.preventDefault()
      const lr = lastRaw.current
      if (lr && !gest.current) setSnapRes(previewFor(lr.w, e.shiftKey, e.altKey))
      return
    }
    if (c === 'Escape') {
      if (drawing || rectRef.current || circleRef.current || gest.current?.kind === 'cut') cancelDraw()
      else if (st.ui.selVertex) setUI({ selVertex: null })
      else if (st.ui.groupEdit) setUI({ groupEdit: null, selected: [] })
      else if (st.ui.selected.length) setUI({ selected: [] })
      return
    }
    if (c === 'Enter' || c === 'NumpadEnter') { if (penRef.current.length) finishPen(); else if (draftRef.current.length) closePolygon(); return }
    if (c === 'Backspace' || c === 'Delete') {
      e.preventDefault()
      if (drawing) { popPoint(); return }
      if (st.ui.selVertex) { deleteVertex(st.ui.selVertex.i); return }
      deleteSelection()
      return
    }
    if (e.key === '?' || c === 'F1') { e.preventDefault(); setUI({ showHelp: true }); return }
    // ลูกศร = ขยับ (Shift ×10)
    const arrows: Record<string, Vec> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
    if (arrows[c] && st.ui.selected.length && !drawing) {
      e.preventDefault()
      const base = st.ui.snapOn && st.ui.snap ? st.ui.snap : 1
      const m = base * (e.shiftKey ? 10 : 1)
      nudge(arrows[c][0] * m, arrows[c][1] * m)
      return
    }
    if (c === 'BracketLeft' || c === 'BracketRight') { rotateSelection((c === 'BracketLeft' ? -1 : 1) * (e.shiftKey ? 90 : 15)); return }
    if (c === 'PageUp' || c === 'PageDown') { e.preventDefault(); heightStep((c === 'PageUp' ? 1 : -1) * (e.shiftKey ? 5 : 1)); return }
    if (e.shiftKey && c === 'KeyH') { mirrorSelection('x'); return }
    if (e.shiftKey && c === 'KeyV') { mirrorSelection('z'); return }
    if (e.shiftKey && c === 'Digit1') { fitView(); return }
    if (e.shiftKey && c === 'Digit2') { zoomToSelection(); return }
    if (!ctrl && (c === 'Equal' || c === 'NumpadAdd')) { zoomAt(sizeRef.current.w / 2, sizeRef.current.h / 2, 1.25); return }
    if (!ctrl && (c === 'Minus' || c === 'NumpadSubtract')) { zoomAt(sizeRef.current.w / 2, sizeRef.current.h / 2, 0.8); return }
    if (e.shiftKey || e.altKey) return
    const tools: Record<string, 'select' | 'polygon' | 'rect' | 'circle' | 'pen' | 'cut'> = { KeyV: 'select', KeyP: 'polygon', KeyR: 'rect', KeyC: 'circle', KeyB: 'pen', KeyS: 'cut' }
    if (tools[c]) { cancelDraw(); setUI({ tool: tools[c] }); return }
    if (c === 'KeyN') { const on = !st.ui.snapOn; setUI({ snapOn: on }); toast(on ? 'เปิด snap' : 'ปิด snap ทั้งหมด'); return }
    if (c === 'KeyF') { fitView(); return }
    const later: Record<string, string> = { KeyL: 'ถนน', KeyW: 'น้ำ', KeyT: 'รถไฟ', KeyM: 'วัดระยะ', Digit3: 'พรีวิว 3D' }
    if (later[c]) toast(`${later[c]} จะมาในเฟสถัดไป`)
  }
  useEffect(() => {
    const kd = (e: KeyboardEvent) => keyRef.current(e)
    const ku = (e: KeyboardEvent) => {
      if (e.code === 'Space') spaceDown.current = false
      if (e.code.startsWith('Shift') || e.code.startsWith('Alt')) {
        const lr = lastRaw.current
        if (lr && !gest.current) setSnapRes(previewFor(lr.w, e.shiftKey, e.altKey))
      }
    }
    const blur = () => { spaceDown.current = false }
    window.addEventListener('keydown', kd)
    window.addEventListener('keyup', ku)
    window.addEventListener('blur', blur)
    return () => { window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku); window.removeEventListener('blur', blur) }
  }, [])
  // เปลี่ยนเครื่องมือ → ล้างภาพร่าง
  useEffect(() => { if (ui.tool !== 'polygon') setDraft([]); if (ui.tool !== 'pen') setPen([]); setSnapRes(null) }, [ui.tool])

  // ---------- วาด ----------
  const half = { w: doc.size.w / 2, h: doc.size.h / 2 }
  const grid = useMemo(() => {
    if (!ui.grid || !size.w) return null
    const s = view.s
    const x0 = Math.max(-half.w, -view.x / s), x1 = Math.min(half.w, (size.w - view.x) / s)
    const z0 = Math.max(-half.h, -view.y / s), z1 = Math.min(half.h, (size.h - view.y) / s)
    if (x1 <= x0 || z1 <= z0) return null
    const mk = (step: number) => {
      let d = ''
      for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) { const px = Math.round(view.x + x * s) + 0.5; d += `M${px} ${view.y + z0 * s}V${view.y + z1 * s}` }
      for (let z = Math.ceil(z0 / step) * step; z <= z1; z += step) { const py = Math.round(view.y + z * s) + 0.5; d += `M${view.x + x0 * s} ${py}H${view.x + x1 * s}` }
      return d
    }
    const steps = [1, 5, 10, 25, 50, 100, 250, 500, 1000]
    const minor = steps.find((st) => st * s >= 9) ?? 1000
    const major = steps.find((st) => st >= minor * 5 && st * s >= 45) ?? 1000
    return { minor: mk(minor), major: mk(major), minorStep: minor }
  }, [ui.grid, size.w, size.h, view, half.w, half.h])

  const selB = visible.filter((b) => selSet.has(b.id))
  const single = selB.length === 1 ? selB[0] : null
  const selEditable = selB.length > 0 && selB.every(isEditable)
  const selBox = selB.length && ui.tool === 'select' ? bbox(selB.map((b) => b.points)) : null

  const [models, setModels] = useState(() => readModels())
  useEffect(() => { const on = () => setModels(readModels()); window.addEventListener('nl-models-changed', on); return () => window.removeEventListener('nl-models-changed', on) }, [])
  const labels = useMemo(() => {
    const out: { id: string; p: Vec; t1: string; t2: string; warn?: boolean }[] = []
    const fh = doc.settings.floorHeight
    for (const b of visible) {
      const m = models[b.id]
      const mark = m ? (footprintChanged(m.link?.footprint, b.points) ? '🧊⚠ ' : '🧊 ') : ''
      const bb = bbox([b.points])
      const c = cachedCentroid(b.points)
      const p: Vec = [view.x + c[0] * view.s, view.y + c[1] * view.s]
      const big = view.s >= 0.12 && (bb.maxX - bb.minX) * view.s >= 46 && (bb.maxZ - bb.minZ) * view.s >= 22
      if (!big) { if (m) out.push({ id: b.id, p, t1: '', t2: mark.trim(), warn: mark.includes('⚠') }); continue }
      const h = ui.heightUnit === 'floors' ? `${fmtStuds(b.height / fh)} ชั้น` : `${fmtStuds(b.height)}`
      out.push({ id: b.id, p, t1: b.name || '', t2: `${mark}↑${h}${b.climbable ? '' : ' · ห้ามปีน'}`, warn: mark.includes('⚠') })
    }
    return out
  }, [visible, view, ui.heightUnit, doc.settings.floorHeight, models])

  const cursor = gest.current?.kind === 'pan' ? 'grabbing' : bgState.url && bgState.mode === 'move' && !bgState.locked ? 'move' : bgState.url && bgState.mode === 'calib' ? 'crosshair' : ui.tool === 'select' ? 'default' : ui.tool === 'cut' ? 'cell' : 'crosshair'
  const preview = snapRes?.p
  const drawPts = ui.tool === 'polygon' && draft.length ? (preview ? [...draft, preview] : draft) : []
  const nearFirst = ui.tool === 'polygon' && draft.length >= 3 && preview && Math.hypot(S(draft[0])[0] - S(preview)[0], S(draft[0])[1] - S(preview)[1]) <= SNAP_PX

  // แถบมาตราส่วน
  const scaleBar = useMemo(() => {
    const cands = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000]
    let n = cands[0]
    for (const c of cands) if (c * view.s <= 140) n = c
    return { n, px: n * view.s }
  }, [view.s])

  return (
    <div ref={wrapRef} className="relative flex-1 overflow-hidden bg-neutral-200 select-none">
      <svg
        ref={svgRef}
        className="absolute inset-0 h-full w-full touch-none"
        style={{ cursor }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => { cancelGesture(); gest.current = null; setBoxSel(null); setRectDraft(null); setCircleDraft(null); setCutPath(null) }}
        onPointerLeave={() => { if (!gest.current) { setMouse(null); mouseRef.current = null; setSnapRes(null) } }}
        onContextMenu={onContextMenu}
      >
        {/* พื้นที่แผนที่ */}
        <rect x={view.x - half.w * view.s} y={view.y - half.h * view.s} width={doc.size.w * view.s} height={doc.size.h * view.s} fill="#fafaf8" />
        {grid && (
          <g pointerEvents="none">
            <path d={grid.minor} stroke="#000" strokeOpacity={0.06} />
            <path d={grid.major} stroke="#000" strokeOpacity={0.14} />
            <path d={`M${view.x} ${view.y - half.h * view.s}V${view.y + half.h * view.s}M${view.x - half.w * view.s} ${view.y}H${view.x + half.w * view.s}`} stroke="#e0402a" strokeOpacity={0.35} />
          </g>
        )}
        <rect x={view.x - half.w * view.s} y={view.y - half.h * view.s} width={doc.size.w * view.s} height={doc.size.h * view.s} fill="none" stroke="#555" strokeWidth={1.2} pointerEvents="none" />

        {/* ภาพพื้นหลังลอกลาย */}
        <BgLayer view={view} />

        {/* ตึก (พิกัดโลก) */}
        <g transform={`translate(${view.x} ${view.y}) scale(${view.s})`} opacity={layer.opacity} style={{ pointerEvents: ui.tool === 'select' && !layer.locked ? 'auto' : 'none' }}>
          {visible.map((b) => <BuildingShape key={b.id} b={b} selected={selSet.has(b.id)} />)}
        </g>

        {/* กรอบกลุ่ม (เส้นประรอบกลุ่มที่ถูกเลือก) */}
        <g pointerEvents="none">
          {[...new Set(doc.buildings.filter((b) => b.group && selSet.has(b.id)).map((b) => b.group!))].map((g) => {
            const mem = doc.buildings.filter((b) => b.group === g && !b.hidden)
            if (!mem.length) return null
            const bb = bbox(mem.map((b) => b.points)), a = S([bb.minX, bb.minZ]), z = S([bb.maxX, bb.maxZ])
            const editing = ui.groupEdit === g
            return <rect key={g} x={a[0] - 6} y={a[1] - 6} width={z[0] - a[0] + 12} height={z[1] - a[1] + 12} fill="none" stroke={editing ? '#2f80ed' : '#ff7a1a'} strokeWidth={1.5} strokeDasharray="6 4" rx={4} />
          })}
        </g>

        {/* วัตถุ 3D บนแมพ (แสดงอย่างเดียว — ย้ายได้ที่หน้าแมพ 3D) */}
        <g pointerEvents="none">
          {doc.objects.map((o) => {
            const fp = objFootprint(o)
            if (!fp) return null
            const pts = fp.map((p) => S(p).join(',')).join(' ')
            const c = S([o.pos[0], o.pos[2]])
            return (
              <g key={o.id}>
                <polygon points={pts} fill="#7c3aed" fillOpacity={0.08} stroke="#7c3aed" strokeDasharray="5 3" strokeWidth={1.3} />
                {view.s > 0.15 && <text x={c[0]} y={c[1]} fontSize={10.5} textAnchor="middle" fill="#5b21b6" stroke="#fff" strokeWidth={3} style={{ paintOrder: 'stroke' }}>📦 {o.name}</text>}
              </g>
            )
          })}
        </g>
        {/* ป้ายชื่อ */}
        <g pointerEvents="none" fontSize={11} textAnchor="middle" style={{ paintOrder: 'stroke' }} stroke="#fff" strokeWidth={3} strokeLinejoin="round">
          {labels.map((l) => (
            <g key={l.id}>
              {l.t1 && <text x={l.p[0]} y={l.p[1] - 3} fill="#1f2328" fontWeight={600}>{l.t1}</text>}
              <text x={l.p[0]} y={l.p[1] + (l.t1 ? 10 : 4)} fill={l.warn ? '#b45309' : '#4b5260'} fontWeight={l.warn ? 700 : 400}>{l.t2}{l.warn && <title>รูปฐานในผังถูกแก้หลังทำโมเดล 3D — เปิดใน 3D เพื่อตรวจ</title>}</text>
            </g>
          ))}
        </g>

        {/* ตัวจับแก้ไข */}
        {ui.tool === 'select' && selBox && selEditable && (() => {
          const a = S([selBox.minX, selBox.minZ]), c = S([selBox.maxX, selBox.maxZ])
          const corners: Vec[] = [[a[0], a[1]], [c[0], a[1]], [c[0], c[1]], [a[0], c[1]]]
          const top: Vec = [(a[0] + c[0]) / 2, a[1]]
          return (
            <g>
              <rect x={a[0] - 4} y={a[1] - 4} width={c[0] - a[0] + 8} height={c[1] - a[1] + 8} fill="none" stroke="#2f80ff" strokeDasharray="4 3" pointerEvents="none" />
              <line x1={top[0]} y1={top[1] - 4} x2={top[0]} y2={top[1] - 26} stroke="#2f80ff" pointerEvents="none" />
              <circle data-h="rot" cx={top[0]} cy={top[1] - 30} r={6} fill="#fff" stroke="#2f80ff" strokeWidth={2} style={{ cursor: 'grab' }}><title>หมุน (Shift = ทีละ 15°)</title></circle>
              {corners.map((p, i) => (
                <rect key={i} data-h={'s:' + i} x={p[0] - 4 + (i === 0 || i === 3 ? -4 : 4)} y={p[1] - 4 + (i < 2 ? -4 : 4)} width={8} height={8} fill="#2f80ff" style={{ cursor: i % 2 ? 'nesw-resize' : 'nwse-resize' }}><title>ย่อ/ขยาย (Shift = คงสัดส่วน)</title></rect>
              ))}
            </g>
          )
        })()}
        {ui.tool === 'select' && single && selEditable && single.points.map((p, i) => {
          const q = S(p), r = S(single.points[(i + 1) % single.points.length])
          if (Math.hypot(r[0] - q[0], r[1] - q[1]) < 36) return null
          const mx = (q[0] + r[0]) / 2, my = (q[1] + r[1]) / 2
          return <circle key={'m' + i} data-h={'m:' + i} cx={mx} cy={my} r={4.5} fill="#fff" stroke="#14a3ff" strokeWidth={1.5} style={{ cursor: 'grab' }}><title>ลากเพื่อดัดขอบนี้ให้โค้ง</title></circle>
        })}
        {ui.tool === 'select' && single && selEditable && single.points.map((p, i) => {
          const q = S(p), n = single.points.length
          const pa = S(single.points[(i - 1 + n) % n]), pb = S(single.points[(i + 1) % n])
          const tight = Math.min(Math.hypot(pa[0] - q[0], pa[1] - q[1]), Math.hypot(pb[0] - q[0], pb[1] - q[1])) < 16
          const on = ui.selVertex?.id === single.id && ui.selVertex.i === i
          const hs = tight && !on ? 3 : 5
          return <rect key={i} data-h={'v:' + i} x={q[0] - hs} y={q[1] - hs} width={hs * 2} height={hs * 2} fill={on ? '#ff7a1a' : '#fff'} stroke={on ? '#c24f00' : '#2f80ff'} strokeWidth={hs === 3 ? 1.2 : 2} style={{ cursor: 'move' }}><title>ลากเพื่อย้ายจุด · คลิกขวาเพื่อลบ</title></rect>
        })}

        {/* ภาพร่างรูปหลายเหลี่ยม */}
        {drawPts.length > 0 && (
          <g pointerEvents="none">
            {drawPts.length > 2 && <polygon points={drawPts.map((p) => S(p).join(',')).join(' ')} fill="#ff7a1a" fillOpacity={0.12} stroke="none" />}
            <polyline points={drawPts.map((p) => S(p).join(',')).join(' ')} fill="none" stroke="#ff7a1a" strokeWidth={2} />
            {drawPts.length > 2 && <line x1={S(drawPts[drawPts.length - 1])[0]} y1={S(drawPts[drawPts.length - 1])[1]} x2={S(drawPts[0])[0]} y2={S(drawPts[0])[1]} stroke="#ff7a1a" strokeDasharray="4 4" strokeOpacity={0.6} />}
            {drawPts.slice(1).map((p, i) => {
              const a = drawPts[i], m = S([(a[0] + p[0]) / 2, (a[1] + p[1]) / 2]), L = dist(a, p)
              if (L * view.s < 28) return null
              return <text key={i} x={m[0]} y={m[1] - 6} fontSize={11} textAnchor="middle" fill="#7a3300" stroke="#fff" strokeWidth={3} style={{ paintOrder: 'stroke' }}>{fmtStuds(L)}</text>
            })}
            {draft.map((p, i) => { const q = S(p); return <circle key={i} cx={q[0]} cy={q[1]} r={i === 0 && nearFirst ? 8 : 4} fill={i === 0 ? '#ff7a1a' : '#fff'} stroke="#ff7a1a" strokeWidth={2} /> })}
          </g>
        )}
        {/* ภาพร่างสี่เหลี่ยม */}
        {rectDraft && (() => {
          const a = S(rectDraft.a), b = S(rectDraft.b)
          const w = Math.abs(rectDraft.b[0] - rectDraft.a[0]), h = Math.abs(rectDraft.b[1] - rectDraft.a[1])
          return (
            <g pointerEvents="none">
              <rect x={Math.min(a[0], b[0])} y={Math.min(a[1], b[1])} width={Math.abs(b[0] - a[0])} height={Math.abs(b[1] - a[1])} fill="#ff7a1a" fillOpacity={0.15} stroke="#ff7a1a" strokeWidth={2} />
              <text x={(a[0] + b[0]) / 2} y={Math.min(a[1], b[1]) - 6} fontSize={11} textAnchor="middle" fill="#7a3300" stroke="#fff" strokeWidth={3} style={{ paintOrder: 'stroke' }}>{fmtStuds(w)} × {fmtStuds(h)} studs</text>
            </g>
          )
        })()}

        {/* วงระยะเทียบของไม้บรรทัด (ตอนกด Shift ลาก) */}
        {mouse && lastRaw.current?.shift && !lastRaw.current.alt && (gest.current?.kind === 'move' || gest.current?.kind === 'vertex') && (() => { const q = S(mouse); return <circle cx={q[0]} cy={q[1]} r={ui.rulerReach} fill="#14a3ff" fillOpacity={0.04} stroke="#14a3ff" strokeOpacity={0.35} strokeDasharray="4 6" pointerEvents="none" /> })()}
        {/* เส้นนำ snap */}
        {snapRes?.guide && (() => {
          const gd = snapRes.guide
          const blue = '#14a3ff'
          if (gd.kind === 'vertex') { const q = S(gd.at); return <circle cx={q[0]} cy={q[1]} r={7} fill="none" stroke={blue} strokeWidth={2} pointerEvents="none" /> }
          if (gd.kind === 'edge') { const a = S(gd.a), b = S(gd.b), q = S(gd.at); return <g pointerEvents="none"><line x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={blue} strokeWidth={3} strokeOpacity={0.7} /><rect x={q[0] - 4} y={q[1] - 4} width={8} height={8} fill="none" stroke={blue} strokeWidth={2} transform={`rotate(45 ${q[0]} ${q[1]})`} /></g> }
          if (gd.kind === 'right') {
            const p = S(gd.at), a = S(gd.a), b = S(gd.b)
            const ua = unit([a[0] - p[0], a[1] - p[1]]), ub = unit([b[0] - p[0], b[1] - p[1]]), k = 12
            const m1: Vec = [p[0] + ua[0] * k, p[1] + ua[1] * k], m2: Vec = [p[0] + ua[0] * k + ub[0] * k, p[1] + ua[1] * k + ub[1] * k], m3: Vec = [p[0] + ub[0] * k, p[1] + ub[1] * k]
            return <g pointerEvents="none"><line x1={a[0]} y1={a[1]} x2={p[0]} y2={p[1]} stroke={blue} strokeWidth={2} strokeOpacity={0.6} /><line x1={b[0]} y1={b[1]} x2={p[0]} y2={p[1]} stroke={blue} strokeWidth={2} strokeOpacity={0.6} /><path d={`M${m1[0]} ${m1[1]}L${m2[0]} ${m2[1]}L${m3[0]} ${m3[1]}`} fill="none" stroke={blue} strokeWidth={2} /><text x={p[0] + 10} y={p[1] - 10} fontSize={11} fill={blue} stroke="#fff" strokeWidth={3} style={{ paintOrder: 'stroke' }}>90°</text></g>
          }
          if (gd.kind === 'align') return <g pointerEvents="none">{gd.lines.map(([a, b], i) => { const p = S(a), q = S(b); return <line key={i} x1={p[0]} y1={p[1]} x2={q[0]} y2={q[1]} stroke={blue} strokeDasharray="5 4" /> })}</g>
          const f = S(gd.from), t = S(gd.at), dx = t[0] - f[0], dy = t[1] - f[1], L = Math.hypot(dx, dy) || 1
          return <line x1={f[0] - dx / L * 2000} y1={f[1] - dy / L * 2000} x2={f[0] + dx / L * 2000} y2={f[1] + dy / L * 2000} stroke={blue} strokeDasharray="6 4" strokeOpacity={0.8} pointerEvents="none" />
        })()}
        {pen.length > 0 && (() => {
          const P = (v: Vec) => S(v).join(' ')
          let d = `M${P(pen[0].p)}`
          for (let i = 1; i < pen.length; i++) {
            const a = pen[i - 1], b = pen[i]
            d += a.h || b.h ? ` C${P(a.h ?? a.p)} ${P(handleIn(b) ?? b.p)} ${P(b.p)}` : ` L${P(b.p)}`
          }
          const last = pen[pen.length - 1]
          const dragging = gest.current?.kind === 'pen'
          let pv = ''
          if (preview && !dragging) pv = last.h ? `M${P(last.p)} C${P(last.h)} ${P(preview)} ${P(preview)}` : `M${P(last.p)} L${P(preview)}`
          const first = pen[0]
          const closeD = pen.length >= 2 ? `M${P(last.p)} ${last.h || first.h ? `C${P(last.h ?? last.p)} ${P(handleIn(first) ?? first.p)} ${P(first.p)}` : `L${P(first.p)}`}` : ''
          const nearStart = pen.length >= 2 && preview && dist(preview, first.p) * view.s <= SNAP_PX
          return (
            <g pointerEvents="none">
              {pen.length >= 2 && <path d={d + closeD.replace(/^M[^CL]+/, ' ')} fill="#ff7a1a" fillOpacity={0.12} stroke="none" />}
              <path d={d} fill="none" stroke="#ff7a1a" strokeWidth={2} />
              {closeD && <path d={closeD} fill="none" stroke="#ff7a1a" strokeDasharray="4 4" strokeOpacity={0.55} />}
              {pv && <path d={pv} fill="none" stroke="#ff7a1a" strokeWidth={1.5} strokeDasharray="5 3" />}
              {pen.map((a, i) => {
                const q = S(a.p), hi = handleIn(a)
                return (
                  <g key={i}>
                    {a.h && hi && (() => { const o = S(a.h), n = S(hi); return <><line x1={n[0]} y1={n[1]} x2={o[0]} y2={o[1]} stroke="#14a3ff" /><circle cx={o[0]} cy={o[1]} r={3.5} fill="#14a3ff" /><circle cx={n[0]} cy={n[1]} r={3.5} fill="#fff" stroke="#14a3ff" /></> })()}
                    <rect x={q[0] - 4} y={q[1] - 4} width={8} height={8} fill={i === 0 ? '#ff7a1a' : '#fff'} stroke="#ff7a1a" strokeWidth={2} transform={i === 0 && nearStart ? `rotate(45 ${q[0]} ${q[1]})` : undefined} />
                  </g>
                )
              })}
            </g>
          )
        })()}
        {cutPath && cutPath.length > 1 && (
          <g pointerEvents="none">
            <polyline points={cutPath.map((p) => S(p).join(',')).join(' ')} fill="none" stroke="#ef4444" strokeOpacity={0.45} strokeWidth={Math.max(2, ui.cutWidth * view.s)} strokeLinecap="round" strokeLinejoin="round" />
            <polyline points={cutPath.map((p) => S(p).join(',')).join(' ')} fill="none" stroke="#b91c1c" strokeWidth={1.5} strokeDasharray="5 4" />
          </g>
        )}
        {circleDraft && (() => {
          const pts = ellipsePts(circleDraft.c, circleDraft.rx, circleDraft.rz, ui.circleSides).map(S)
          const c = S(circleDraft.c)
          const round = circleDraft.rx === circleDraft.rz
          const label = round ? `r ${fmtStuds(circleDraft.rx)} · ⌀ ${fmtStuds(circleDraft.rx * 2)} studs (${fmtM(circleDraft.rx * 2)})` : `${fmtStuds(circleDraft.rx * 2)} × ${fmtStuds(circleDraft.rz * 2)} studs`
          return (
            <g pointerEvents="none">
              <polygon points={pts.map((p) => p.join(',')).join(' ')} fill="#ff7a1a" fillOpacity={0.15} stroke="#ff7a1a" strokeWidth={2} />
              {round && <line x1={c[0]} y1={c[1]} x2={c[0] + circleDraft.rx * view.s} y2={c[1]} stroke="#ff7a1a" strokeDasharray="4 3" />}
              <circle cx={c[0]} cy={c[1]} r={3} fill="#ff7a1a" />
              <text x={c[0]} y={c[1] - circleDraft.rz * view.s - 8} fontSize={11} textAnchor="middle" fill="#7a3300" stroke="#fff" strokeWidth={3} style={{ paintOrder: 'stroke' }}>{label}</text>
            </g>
          )
        })()}
        {preview && (ui.tool === 'polygon' || ui.tool === 'rect' || ui.tool === 'circle' || ui.tool === 'pen') && !rectDraft && !circleDraft && (() => {
          const q = S(preview)
          const last = ui.tool === 'pen' ? pen[pen.length - 1]?.p : draft[draft.length - 1]
          let info = ''
          if ((ui.tool === 'polygon' || ui.tool === 'pen') && last && !(gest.current?.kind === 'pen')) {
            const L = dist(last, preview)
            let ang = Math.round(Math.atan2(preview[1] - last[1], preview[0] - last[0]) * 180 / Math.PI)
            if (ang < 0) ang += 360
            info = `${fmtStuds(L)} studs (${fmtM(L)}) · ${ang}°`
          }
          return (
            <g pointerEvents="none">
              <circle cx={q[0]} cy={q[1]} r={3.5} fill="#ff7a1a" />
              {info && <text x={q[0] + 12} y={q[1] - 10} fontSize={11.5} fill="#1f2328" stroke="#fff" strokeWidth={3} style={{ paintOrder: 'stroke' }}>{info}</text>}
            </g>
          )
        })()}
        {ui.tool === 'select' && gest.current?.kind === 'rotate' && mouse && (() => { const q = S(mouse); return <text x={q[0] + 14} y={q[1] - 10} fontSize={12} fill="#1f2328" stroke="#fff" strokeWidth={3} style={{ paintOrder: 'stroke' }} pointerEvents="none">{Math.round(rotDeg.current)}°</text> })()}
        {boxSel && (() => { const a = S(boxSel.a), b = S(boxSel.b); return <rect x={Math.min(a[0], b[0])} y={Math.min(a[1], b[1])} width={Math.abs(b[0] - a[0])} height={Math.abs(b[1] - a[1])} fill="#2f80ff" fillOpacity={0.08} stroke="#2f80ff" strokeDasharray="4 3" pointerEvents="none" /> })()}
      </svg>

      {/* ข้อมูลมุมจอ */}
      <div className="pointer-events-none absolute bottom-2 left-2 rounded-md border border-neutral-300 bg-white/90 px-2 py-1 text-xs tabular-nums">
        {mouse ? <>X {fmtStuds(mouse[0])} · Z {fmtStuds(mouse[1])} studs <span className="text-neutral-500">({fmtM(mouse[0])}, {fmtM(mouse[1])})</span></> : 'X — · Z —'}
        <span className="ml-2 text-neutral-500">ซูม {view.s >= 1 ? view.s.toFixed(1) : view.s.toFixed(2)} px/stud</span>
      </div>
      <div className="pointer-events-none absolute right-2 bottom-2 rounded-md border border-neutral-300 bg-white/90 px-2 pt-1 pb-1.5 text-right text-xs">
        <div>{scaleBar.n} studs ≈ {fmtM(scaleBar.n)}</div>
        <div className="ml-auto mt-0.5 h-1.5 border-x-2 border-b-2 border-neutral-800" style={{ width: scaleBar.px }} />
      </div>
      {ui.groupEdit && <div className="pointer-events-none absolute top-12 left-1/2 -translate-x-1/2 rounded-md border border-blue-400 bg-blue-50 px-3 py-1 text-xs text-blue-700 shadow-sm">✏️ กำลังแก้ไขภายในกลุ่ม · คลิกที่ว่างหรือ Esc เพื่อออก</div>}
      <BgPanel mapW={doc.size.w} mapH={doc.size.h} say={toast} />
      <Hint tool={ui.tool} drafting={draft.length > 0 || pen.length > 0} />
      {ui.tool === 'cut' && (
        <label className="absolute top-12 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-md border border-red-400 bg-white px-2 py-1 text-xs shadow-sm">
          ✂ ความกว้างรอยตัด
          <input type="number" min={0.5} step={1} className="w-16 rounded border border-neutral-300 px-1 outline-none" value={ui.cutWidth} onChange={(e) => { const v = parseFloat(e.target.value); if (v > 0) setUI({ cutWidth: v }) }} />
          studs
          {[4, 8, 12, 20, 30].map((n) => <button key={n} className={`rounded px-1.5 ${ui.cutWidth === n ? 'bg-red-500 text-white' : 'border border-neutral-300'}`} onClick={() => setUI({ cutWidth: n })}>{n}</button>)}
        </label>
      )}
      {ui.tool === 'circle' && (
        <label className="absolute top-12 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-md border border-lumina bg-white px-2 py-1 text-xs shadow-sm" title="มากขึ้น = กลมขึ้น แต่จุดยอดเยอะขึ้น">
          จำนวนด้านของวงกลม
          <select className="rounded border border-neutral-300 px-1 outline-none" value={ui.circleSides} onChange={(e) => setUI({ circleSides: +e.target.value })}>
            {[8, 12, 16, 24, 32, 48, 64].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      )}
    </div>
  )
}

function Hint({ tool, drafting }: { tool: string; drafting: boolean }) {
  const t =
    tool === 'polygon'
      ? drafting
        ? 'คลิกเพิ่มจุด · คลิกจุดแรก/ดับเบิลคลิก/Enter ปิดรูป · Shift ล็อกมุม 15° · Alt ปิด snap · Backspace ลบจุดล่าสุด · Esc ยกเลิก'
        : 'ตึกหลายเหลี่ยม: คลิกวางจุดแรก (snap จุดยอด/ขอบตึกอื่น มีเส้นนำสีฟ้า)'
      : tool === 'rect'
        ? 'ลากเป็นกรอบเพื่อสร้างตึก · Shift = จัตุรัส · หมุนได้ด้วยตัวจับวงกลมหลังเลือก'
        : tool === 'cut'
        ? 'ตัดช่องทาง: เลือกตึกก่อน (V) แล้วลากเส้นผ่านตึก · Shift = เส้นตรง · ตัดเฉพาะตึกที่เลือก · Ctrl+Z ย้อนได้'
        : tool === 'pen'
        ? (drafting ? 'คลิก = มุมแหลม · คลิกค้างแล้วลาก = จุดโค้ง · คลิกจุดแรก/ดับเบิลคลิก/Enter ปิดรูป · Shift ล็อกมุม · Backspace ลบจุดล่าสุด · Esc ยกเลิก' : 'Pen: คลิกวางจุด หรือคลิกค้างแล้วลากเพื่อดึงเส้นโค้ง')
        : tool === 'circle'
        ? 'ลากจากจุดกึ่งกลางออกไป = วงกลม · Shift = วงรี · Alt ปิด snap'
        : 'คลิกเลือก · Shift+คลิกหลายชิ้น · ลากตึก/จุดยอดแล้วกด Shift ค้าง = ไม้บรรทัด · ลากจุดยอด+Ctrl = มุม 90° · ลากกรอบ · ลากวงกลมกลางขอบ = ดัดโค้ง · ดับเบิลคลิกบนขอบ = เพิ่มจุด · คลิกขวาที่จุด = ลบ · Space+ลาก = เลื่อน'
  return <div className="pointer-events-none absolute top-2 left-1/2 max-w-[80%] -translate-x-1/2 rounded-md border border-neutral-300 bg-white/90 px-3 py-1 text-center text-xs text-neutral-600">{t}</div>
}
