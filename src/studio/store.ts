import { useSyncExternalStore } from 'react'
import type { Part, Shape, StudioDoc } from './types'
import { DEFAULT_PARAM, DEFAULT_SIZE } from './types'
import type { V3 } from './math'
import { getState as get2d, replaceDocSilently } from '../store'

export type GizmoMode = 'move' | 'rotate' | 'scale' | 'pull'

export interface SUI {
  selected: string[]
  gizmo: GizmoMode
  snap: number // studs (0 = ปิด)
  rotSnap: number // องศา (0 = ปิด)
  ortho: boolean
  space: 'world' | 'local'
  showGrid: boolean
  /** เครื่องมือวาดแล้วดึง */
  drawShape: null | 'rect' | 'circle' | 'poly'
  dialog: null | 'open2d' | 'place' | 'help' | 'stairs' | 'add'
}
export interface SState { doc: StudioDoc; ui: SUI; past: StudioDoc[]; future: StudioDoc[]; dirty: boolean; toast: { msg: string; t: number } | null }

const FREE_KEY = 'neolumina.studio.free.v1'
const MODELS_KEY = 'neolumina.models.v1'
export const newDoc = (name = 'ตึกใหม่'): StudioDoc => ({ name, parts: [], nextId: 1 })

let state: SState = {
  doc: newDoc(),
  ui: { selected: [], gizmo: 'move', snap: 1, rotSnap: 15, ortho: false, space: 'world', showGrid: true, drawShape: null, dialog: null },
  past: [], future: [], dirty: false, toast: null,
}
const ls = new Set<() => void>()
export const sget = () => state
export function sset(fn: (s: SState) => SState) { state = fn(state); ls.forEach((l) => l()) }
export function useS<T>(sel: (s: SState) => T): T {
  return useSyncExternalStore((l) => { ls.add(l); return () => ls.delete(l) }, () => sel(state))
}
export const sui = (p: Partial<SUI>) => sset((s) => ({ ...s, ui: { ...s.ui, ...p } }))
export const stoast = (msg: string) => sset((s) => ({ ...s, toast: { msg, t: Date.now() } }))

const clean = (doc: StudioDoc, ui: SUI): SUI => {
  const ids = new Set(doc.parts.map((p) => p.id))
  const sel = ui.selected.filter((i) => ids.has(i))
  return sel.length === ui.selected.length ? ui : { ...ui, selected: sel }
}
export function scommit(doc: StudioDoc) {
  sset((s) => {
    if (doc === s.doc) return s
    const past = [...s.past, s.doc].slice(-200)
    return { ...s, doc, past, future: [], dirty: true, ui: clean(doc, s.ui) }
  })
  scheduleSave()
}
let base: StudioDoc | null = null
export const sbegin = () => { base = state.doc }
export const slive = (doc: StudioDoc) => sset((s) => ({ ...s, doc }))
export function send() {
  const b = base; base = null
  if (!b || b === state.doc) return
  sset((s) => ({ ...s, past: [...s.past, b].slice(-200), future: [], dirty: true }))
  scheduleSave()
}
export function scancel() { if (base) { const b = base; base = null; sset((s) => ({ ...s, doc: b })) } }
export function sundo() {
  sset((s) => {
    if (!s.past.length) return { ...s, toast: { msg: 'ไม่มีอะไรให้ย้อนแล้ว', t: Date.now() } }
    const doc = s.past[s.past.length - 1]
    return { ...s, doc, past: s.past.slice(0, -1), future: [s.doc, ...s.future], ui: clean(doc, s.ui), dirty: true }
  })
  scheduleSave()
}
export function sredo() {
  sset((s) => {
    if (!s.future.length) return { ...s, toast: { msg: 'ไม่มีอะไรให้ทำซ้ำ', t: Date.now() } }
    const [doc, ...future] = s.future
    return { ...s, doc, past: [...s.past, s.doc], future, ui: clean(doc, s.ui), dirty: true }
  })
  scheduleSave()
}
export function sload(doc: StudioDoc) {
  sset((s) => ({ ...s, doc, past: [], future: [], dirty: false, ui: { ...s.ui, selected: [] } }))
}

// ---------- สร้าง/แก้ชิ้น ----------
const DEF_COLOR: Record<Shape, string> = { Block: '#a3a8b3', Wedge: '#b8a48c', CornerWedge: '#b8a48c', Cylinder: '#8fa9c4', Ball: '#c49a8f', Prism: '#a3a8b3', Pyramid: '#c4b28f', Cone: '#c4b28f', HalfCylinder: '#9fb4a3', Arch: '#b5a9c4', Tube: '#8fa9c4', Mesh: '#ffffff' }
export function makePart(doc: StudioDoc, shape: Shape, pos: V3, size?: V3, extra?: Partial<Part>): { doc: StudioDoc; part: Part } {
  const part: Part = {
    id: 'p' + doc.nextId, name: `${shape}${doc.nextId}`, shape, pos, rot: [0, 0, 0],
    size: size ?? [...DEFAULT_SIZE[shape]],
    ...(DEFAULT_PARAM[shape] != null ? { param: DEFAULT_PARAM[shape] } : {}),
    color: DEF_COLOR[shape], material: 'SmoothPlastic', transparency: 0, anchored: true, canCollide: true,
    ...(shape === 'Prism' ? { profile: [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [0, 0.5], [-0.5, 0]] } : {}),
    ...extra,
  }
  return { doc: { ...doc, nextId: doc.nextId + 1, parts: [...doc.parts, part] }, part }
}
export function mapParts(doc: StudioDoc, ids: Iterable<string>, fn: (p: Part) => Part): StudioDoc {
  const set = new Set(ids)
  let ch = false
  const parts = doc.parts.map((p) => { if (!set.has(p.id)) return p; const n = fn(p); if (n !== p) ch = true; return n })
  return ch ? { ...doc, parts } : doc
}

// ---------- บันทึก: โปรเจกต์อิสระ หรือ โมเดลที่ผูกกับตึก ----------
let saveT: ReturnType<typeof setTimeout> | null = null
export function scheduleSave() { if (saveT) clearTimeout(saveT); saveT = setTimeout(saveNow, 800) }
export function saveNow() {
  if (saveT) { clearTimeout(saveT); saveT = null }
  const d = state.doc
  try {
    if (d.link?.objectId) {
      // วัตถุบนแมพ: เขียนกลับเข้าเอกสารผัง (ไม่เพิ่มประวัติของผัง)
      const g = get2d().doc
      if (g.objects.some((o) => o.id === d.link!.objectId)) replaceDocSilently({ ...g, objects: g.objects.map((o) => (o.id === d.link!.objectId ? { ...o, parts: d.parts, name: d.name || o.name } : o)) })
    } else if (d.link?.buildingId) { const all = readModels(); all[d.link.buildingId] = d; localStorage.setItem(MODELS_KEY, JSON.stringify(all)) }
    else localStorage.setItem(FREE_KEY, JSON.stringify(d))
    sset((s) => ({ ...s, dirty: false }))
    window.dispatchEvent(new Event('nl-models-changed'))
  } catch { stoast('บันทึกไม่สำเร็จ (พื้นที่เบราว์เซอร์เต็ม?)') }
}
export function readModels(): Record<string, StudioDoc> {
  try { return JSON.parse(localStorage.getItem(MODELS_KEY) || '{}') } catch { return {} }
}
export function writeModels(m: Record<string, StudioDoc>) {
  try { localStorage.setItem(MODELS_KEY, JSON.stringify(m)); window.dispatchEvent(new Event('nl-models-changed')) } catch { /* เต็ม */ }
}
export function readFree(): StudioDoc | null {
  try { const d = JSON.parse(localStorage.getItem(FREE_KEY) || 'null'); return d && Array.isArray(d.parts) ? d : null } catch { return null }
}
/** ลายนิ้วมือรูปฐานตึก (ใช้ตรวจว่าฐานในผังเปลี่ยนหลังทำโมเดลหรือไม่) */
export const footprintKey = (pts: [number, number][]) => {
  // เทียบเฉพาะรูปทรง (ไม่สนตำแหน่ง) — ย้ายตึกแล้วไม่ถือว่าฐานเปลี่ยน
  let mnx = Infinity, mnz = Infinity, mxx = -Infinity, mxz = -Infinity
  for (const [x, z] of pts) { mnx = Math.min(mnx, x); mxx = Math.max(mxx, x); mnz = Math.min(mnz, z); mxz = Math.max(mxz, z) }
  const cx = (mnx + mxx) / 2, cz = (mnz + mxz) / 2
  return pts.map(([x, z]) => (x - cx).toFixed(1) + ',' + (z - cz).toFixed(1)).join(';')
}
/** ฐานเปลี่ยนจากตอนทำโมเดลหรือไม่ (ข้อมูลรุ่นเก่าที่เก็บแบบพิกัดจริง ถือว่าไม่เปลี่ยน) */
export const footprintChanged = (stored: string | undefined, pts: [number, number][]) => !!stored && !/\.\d\d(,|;|$)/.test(stored) && stored !== footprintKey(pts)
/** บันทึกเฉพาะเมื่อมีการแก้ (ไม่สร้างโมเดลว่าง ๆ ทิ้งไว้) */
export function saveIfDirty() { if (state.dirty) saveNow() }
export const modelHeight = (d: StudioDoc) => d.parts.filter((p) => !p.hidden).reduce((m, p) => Math.max(m, p.pos[1] + p.size[1] / 2), 0)
