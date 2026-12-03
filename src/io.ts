import type { Building, Doc, Role, Vec } from './types'
import { emptyDoc, getState } from './store'
import { ensureCW, roundV } from './geometry'
import { DEFAULT_ACCENT, DEFAULT_HEIGHT, ROLES, STORAGE_KEY } from './constants'

const EXTRA_KEYS = ['shapes', 'roads', 'water', 'bridges', 'rails', 'points', 'routes'] as const

/** สร้าง JSON ตามรูปแบบ neolumina-blockout (ชื่อฟิลด์ตรงตามสเปก) */
export function toExportJSON(doc: Doc) {
  const out: Record<string, unknown> = {
    format: 'neolumina-blockout',
    version: 1,
    units: 'studs',
    size: { w: doc.size.w, h: doc.size.h },
    origin: 'center',
    settings: { ...doc.settings },
    buildings: doc.buildings.map((b) => ({
      id: b.id,
      name: b.name,
      points: ensureCW(b.points).map(roundV),
      height: b.height,
      role: b.role,
      accent: b.accent,
      parapet: b.parapet,
      climbable: b.climbable,
      note: b.note,
    })),
  }
  for (const k of EXTRA_KEYS) out[k] = Array.isArray(doc.extras[k]) ? doc.extras[k] : []
  if (doc.objects.length) out.objects = doc.objects
  out.background = { opacity: doc.backgroundOpacity }
  return out
}

const num = (v: unknown, d: number) => (typeof v === 'number' && isFinite(v) ? v : typeof v === 'string' && isFinite(+v) ? +v : d)
const isVec = (p: unknown): p is Vec => Array.isArray(p) && p.length >= 2 && isFinite(+p[0]) && isFinite(+p[1])

/** อ่าน JSON รูปแบบ neolumina-blockout (หรือไฟล์บันทึกอัตโนมัติ) */
export function fromJSON(data: any): Doc {
  if (!data || typeof data !== 'object') throw new Error('ไม่ใช่ไฟล์ JSON ของแผนที่')
  if (data.format && data.format !== 'neolumina-blockout') throw new Error('format ไม่ใช่ neolumina-blockout')
  const doc = emptyDoc()
  doc.size = { w: Math.max(100, num(data.size?.w, 2000)), h: Math.max(100, num(data.size?.h, 2000)) }
  doc.settings = {
    floorHeight: Math.max(1, num(data.settings?.floorHeight, 10)),
    maxJump: num(data.settings?.maxJump, 20),
    climbHeight: num(data.settings?.climbHeight, 12),
  }
  doc.backgroundOpacity = num(data.background?.opacity, 0.5)
  const roles = new Set(ROLES.map((r) => r.key))
  const used = new Set<string>()
  let maxN = 0
  const list: Building[] = []
  for (const raw of Array.isArray(data.buildings) ? data.buildings : []) {
    if (!raw || !Array.isArray(raw.points)) continue
    const pts = raw.points.filter(isVec).map((p: any) => [+p[0], +p[1]] as Vec)
    if (pts.length < 3) continue
    let id = typeof raw.id === 'string' && raw.id ? raw.id : ''
    if (!id || used.has(id)) id = ''
    const m = /^b(\d+)$/.exec(id)
    if (m) maxN = Math.max(maxN, +m[1])
    list.push({
      id,
      name: String(raw.name ?? ''),
      points: ensureCW(pts),
      height: Math.max(0, num(raw.height, DEFAULT_HEIGHT)),
      role: roles.has(raw.role) ? (raw.role as Role) : 'normal',
      accent: typeof raw.accent === 'string' && /^#[0-9a-f]{6}$/i.test(raw.accent) ? raw.accent : DEFAULT_ACCENT,
      parapet: raw.parapet !== false,
      climbable: raw.climbable !== false,
      note: String(raw.note ?? ''),
      locked: !!raw.locked,
      ...(typeof raw.modelRot === 'number' ? { modelRot: raw.modelRot } : {}),
      ...(typeof raw.group === 'string' && raw.group ? { group: raw.group } : {}),
      hidden: !!raw.hidden,
      layer: 'buildings',
    })
    if (id) used.add(id)
  }
  let next = maxN + 1
  for (const b of list) if (!b.id) { while (used.has('b' + next)) next++; b.id = 'b' + next; used.add(b.id); next++ }
  doc.buildings = list
  doc.nextId = Math.max(next, num(data.nextId, 1))
  const extras: Record<string, unknown> = {}
  const src = data.extras && typeof data.extras === 'object' ? data.extras : data
  for (const k of EXTRA_KEYS) if (Array.isArray(src[k]) && src[k].length) extras[k] = src[k]
  doc.extras = extras
  doc.objects = Array.isArray(data.objects) ? data.objects.filter((o: any) => o && Array.isArray(o.parts) && Array.isArray(o.pos)).map((o: any) => ({ id: String(o.id), name: String(o.name ?? 'วัตถุ'), pos: o.pos.map(Number), rot: +o.rot || 0, scale: +o.scale || 1, parts: o.parts, source: o.source })) : []
  return doc
}

// ---------- บันทึกอัตโนมัติ (เก็บค่าที่ใช้ในตัวแก้ไขด้วย เช่น ล็อก/ซ่อน) ----------
export interface Draft { savedAt: number; doc: Doc; ui?: { grid: boolean; snap: number; heightUnit: string } }

export function saveDraft(): number | null {
  const s = getState()
  const draft: Draft = { savedAt: Date.now(), doc: s.doc, ui: { grid: s.ui.grid, snap: s.ui.snap, heightUnit: s.ui.heightUnit } }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(draft))
    return draft.savedAt
  } catch {
    return null
  }
}
export function readDraft(): Draft | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const d = JSON.parse(raw)
    if (!d?.doc) return null
    return { savedAt: d.savedAt ?? 0, doc: fromJSON(d.doc), ui: d.ui }
  } catch {
    return null
  }
}
export function clearDraft() {
  try { localStorage.removeItem(STORAGE_KEY) } catch { /* ไม่เป็นไร */ }
}

export function downloadText(text: string, name: string, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 3000)
}
