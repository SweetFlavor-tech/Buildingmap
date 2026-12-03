import { useSyncExternalStore } from 'react'
import type { Building, Doc, LayerState, SnapStep, Tool } from './types'
import { DEFAULT_ACCENT, DEFAULT_HEIGHT, HISTORY_LIMIT } from './constants'
import { nextNumbered } from './naming'

export interface UI {
  tool: Tool
  selected: string[]
  selVertex: { id: string; i: number } | null
  grid: boolean
  snap: SnapStep
  snapOn: boolean
  heightUnit: 'studs' | 'floors'
  circleSides: number
  cutWidth: number
  layers: { buildings: LayerState }
  showSettings: boolean
  showHelp: boolean
  /** กำลังแก้ไขภายในกลุ่มนี้ (ดับเบิลคลิกเข้า) — เลือกทีละตึกได้ */
  groupEdit: string | null
  /** ไม้บรรทัด (Shift): เทียบเฉพาะของที่อยู่ใกล้ในระยะนี้บนจอ (px) */
  rulerReach: number
  /** ไม้บรรทัด: ห่างแนวไม่เกินนี้ (px บนจอ) ถึงจะดูด */
  rulerTol: number
}

export interface State {
  doc: Doc
  ui: UI
  past: Doc[]
  future: Doc[]
  dirty: boolean
  savedAt: number | null
  toast: { msg: string; t: number } | null
}

export const emptyDoc = (): Doc => ({
  size: { w: 2000, h: 2000 },
  settings: { floorHeight: 10, maxJump: 20, climbHeight: 12 },
  buildings: [],
  nextId: 1,
  backgroundOpacity: 0.5,
  objects: [],
  extras: {},
})

const RULER_KEY = 'neolumina.ruler.v1'
function loadRuler(): { rulerReach: number; rulerTol: number } {
  const d = { rulerReach: 220, rulerTol: 10 }
  try { const v = JSON.parse(localStorage.getItem(RULER_KEY) || '{}'); return { rulerReach: +v.rulerReach > 0 ? +v.rulerReach : d.rulerReach, rulerTol: +v.rulerTol > 0 ? +v.rulerTol : d.rulerTol } } catch { return d }
}

let state: State = {
  doc: emptyDoc(),
  ui: {
    tool: 'select',
    selected: [],
    selVertex: null,
    grid: true,
    snap: 5,
    snapOn: true,
    heightUnit: 'studs',
    circleSides: 32,
    cutWidth: 8,
    layers: { buildings: { visible: true, locked: false, opacity: 1 } },
    showSettings: false,
    showHelp: false,
    groupEdit: null,
    ...loadRuler(),
  },
  past: [],
  future: [],
  dirty: false,
  savedAt: null,
  toast: null,
}

const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const subscribe = (l: () => void) => {
  listeners.add(l)
  return () => listeners.delete(l)
}

export const getState = () => state
export function setState(fn: (s: State) => State) {
  state = fn(state)
  emit()
}
/** selector ต้องคืนค่าที่อ้างอิงคงที่ (เช่นชิ้นส่วนของ state) ไม่สร้าง object ใหม่ทุกครั้ง */
export function useStore<T>(sel: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => sel(state))
}

// ---------- UI ----------
export function setUI(patch: Partial<UI>) {
  setState((s) => {
    const ui = { ...s.ui, ...patch }
    if (patch.selected) ui.selected = expandGroups(s.doc, s.ui.selected, patch.selected, ui.groupEdit)
    if (patch.rulerReach != null || patch.rulerTol != null) { try { localStorage.setItem(RULER_KEY, JSON.stringify({ rulerReach: ui.rulerReach, rulerTol: ui.rulerTol })) } catch { /* */ } }
    return { ...s, ui }
  })
}
/** เลือกตึกในกลุ่ม = เลือกทั้งกลุ่ม · เอาออกตึกหนึ่ง = เอาทั้งกลุ่มออก (ยกเว้นกลุ่มที่กำลังแก้ไขข้างใน) */
function expandGroups(doc: Doc, prev: string[], next: string[], groupEdit: string | null): string[] {
  const prevSet = new Set(prev), nextSet = new Set(next)
  const byId = new Map(doc.buildings.map((b) => [b.id, b]))
  const add = new Set<string>(), rem = new Set<string>()
  for (const id of next) if (!prevSet.has(id)) { const g = byId.get(id)?.group; if (g && g !== groupEdit) add.add(g) }
  for (const id of prev) if (!nextSet.has(id)) { const g = byId.get(id)?.group; if (g && g !== groupEdit) rem.add(g) }
  if (!add.size && !rem.size) return next
  const out = new Set(next)
  for (const b of doc.buildings) {
    if (!b.group) continue
    if (rem.has(b.group)) out.delete(b.id)
    else if (add.has(b.group) && !b.hidden) out.add(b.id)
  }
  return [...out]
}
export function toast(msg: string) {
  setState((s) => ({ ...s, toast: { msg, t: Date.now() } }))
}

function cleanSelection(doc: Doc, ui: UI): UI {
  const ids = new Set(doc.buildings.filter((b) => !b.hidden).map((b) => b.id))
  const selected = ui.selected.filter((id) => ids.has(id))
  const selVertex = ui.selVertex && ids.has(ui.selVertex.id) ? ui.selVertex : null
  if (selected.length === ui.selected.length && selVertex === ui.selVertex) return ui
  return { ...ui, selected, selVertex }
}

// ---------- ประวัติ ----------
/** บันทึกการเปลี่ยนแปลงพร้อมประวัติ (undo ได้) */
export function commit(doc: Doc) {
  setState((s) => {
    if (doc === s.doc) return s
    const past = [...s.past, s.doc]
    if (past.length > HISTORY_LIMIT) past.shift()
    return { ...s, doc, past, future: [], dirty: true, ui: cleanSelection(doc, s.ui) }
  })
}

let gestureBase: Doc | null = null
/** เริ่มการลาก: เปลี่ยนแบบสด ๆ แล้วค่อยบันทึกประวัติครั้งเดียวตอนปล่อย */
export function beginGesture() {
  gestureBase = state.doc
}
export function liveDoc(doc: Doc) {
  setState((s) => ({ ...s, doc }))
}
export function endGesture() {
  const base = gestureBase
  gestureBase = null
  if (!base || base === state.doc) return
  setState((s) => {
    const past = [...s.past, base]
    if (past.length > HISTORY_LIMIT) past.shift()
    return { ...s, past, future: [], dirty: true }
  })
}
export function cancelGesture() {
  if (gestureBase) {
    const base = gestureBase
    gestureBase = null
    setState((s) => ({ ...s, doc: base }))
  }
}

export function undo() {
  setState((s) => {
    if (!s.past.length) return { ...s, toast: { msg: 'ไม่มีอะไรให้ย้อนแล้ว', t: Date.now() } }
    const past = s.past.slice(0, -1)
    const doc = s.past[s.past.length - 1]
    return { ...s, doc, past, future: [s.doc, ...s.future], dirty: true, ui: cleanSelection(doc, s.ui), toast: { msg: `↶ ย้อนกลับ · เหลือ ${past.length} ขั้น`, t: Date.now() } }
  })
}
export function redo() {
  setState((s) => {
    if (!s.future.length) return { ...s, toast: { msg: 'ไม่มีอะไรให้ทำซ้ำ', t: Date.now() } }
    const [doc, ...future] = s.future
    return { ...s, doc, past: [...s.past, s.doc], future, dirty: true, ui: cleanSelection(doc, s.ui), toast: { msg: `↷ ทำซ้ำ · เหลือ ${future.length} ขั้น`, t: Date.now() } }
  })
}

/** โหลดเอกสารใหม่ทั้งชุด (ล้างประวัติ) */
export function loadDoc(doc: Doc) {
  setState((s) => ({ ...s, doc, past: [], future: [], dirty: false, ui: { ...s.ui, selected: [], selVertex: null, groupEdit: null } }))
}

// ---------- ตัวช่วยแก้ตึก ----------
export function newBuilding(doc: Doc, points: Building['points']): { doc: Doc; b: Building } {
  const b: Building = {
    id: 'b' + doc.nextId,
    name: nextNumbered(doc.buildings.map((x) => x.name)),
    points,
    height: DEFAULT_HEIGHT,
    role: 'normal',
    accent: DEFAULT_ACCENT,
    parapet: true,
    climbable: true,
    note: '',
    locked: false,
    hidden: false,
    layer: 'buildings',
  }
  return { doc: { ...doc, nextId: doc.nextId + 1, buildings: [...doc.buildings, b] }, b }
}

export function mapBuildings(doc: Doc, ids: Set<string> | string[], fn: (b: Building) => Building): Doc {
  const set = ids instanceof Set ? ids : new Set(ids)
  let changed = false
  const buildings = doc.buildings.map((b) => {
    if (!set.has(b.id)) return b
    const nb = fn(b)
    if (nb !== b) changed = true
    return nb
  })
  return changed ? { ...doc, buildings } : doc
}

/** แทนเอกสารโดยไม่เพิ่มประวัติ (ใช้ตอนหน้า 3D บันทึกวัตถุกลับ) */
export function replaceDocSilently(doc: Doc) { setState((s) => ({ ...s, doc, dirty: true })) }

export const isEditable = (b: Building) => !b.locked && !b.hidden && !state.ui.layers.buildings.locked
