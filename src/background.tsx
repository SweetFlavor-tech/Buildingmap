// ภาพพื้นหลังสำหรับลอกลาย: นำเข้ารูป ปรับความโปร่ง ย้าย/หมุน/ย่อขยาย ตั้งสเกล 2 จุด ล็อก
// เก็บรูปใน IndexedDB + ค่าตั้งใน localStorage (ไม่อยู่ในไฟล์ JSON ส่งออก)
import { useRef, useState, useSyncExternalStore } from 'react'
import type { Vec } from './types'

export type BgMode = 'none' | 'move' | 'calib'
export interface Bg {
  url: string | null
  name: string
  w: number
  h: number
  /** จุดกึ่งกลางรูปในพิกัดโลก (studs) */
  x: number
  z: number
  /** studs ต่อ 1 พิกเซลของรูป */
  scale: number
  /** องศา (ตามเข็มนาฬิกาเมื่อมองจากบน) */
  rot: number
  opacity: number
  visible: boolean
  locked: boolean
  mode: BgMode
  calib: Vec[]
  panel: boolean
}

const META_KEY = 'neolumina.bg.meta.v1'
const DB = 'nl-bg', STORE = 'img', KEY = 'bg'

let bg: Bg = { url: null, name: '', w: 0, h: 0, x: 0, z: 0, scale: 1, rot: 0, opacity: 0.5, visible: true, locked: false, mode: 'none', calib: [], panel: false }
const ls = new Set<() => void>()
const sub = (l: () => void) => { ls.add(l); return () => { ls.delete(l) } }
export const getBg = () => bg
export function setBg(patch: Partial<Bg>, persist = true) {
  bg = { ...bg, ...patch }
  ls.forEach((l) => l())
  if (persist) saveMeta()
}
export const useBg = () => useSyncExternalStore(sub, () => bg)

function saveMeta() {
  try {
    const { x, z, scale, rot, opacity, visible, locked, w, h, name } = bg
    localStorage.setItem(META_KEY, JSON.stringify({ x, z, scale, rot, opacity, visible, locked, w, h, name }))
  } catch { /* เต็มหรือถูกปิด */ }
}

function openDB(): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const rq = indexedDB.open(DB, 1)
    rq.onupgradeneeded = () => rq.result.createObjectStore(STORE)
    rq.onsuccess = () => res(rq.result)
    rq.onerror = () => rej(rq.error)
  })
}
async function idb(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest): Promise<any> {
  const db = await openDB()
  return new Promise((res, rej) => { const r = fn(db.transaction(STORE, mode).objectStore(STORE)); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error) })
}

/** โหลดรูปที่บันทึกไว้ (เรียกครั้งเดียวตอนเปิดหน้า) */
export async function loadBg() {
  try {
    const blob: Blob | undefined = await idb('readonly', (s) => s.get(KEY))
    if (!blob) return
    const meta = JSON.parse(localStorage.getItem(META_KEY) || '{}')
    setBg({ ...meta, url: URL.createObjectURL(blob), mode: 'none', calib: [] }, false)
  } catch { /* ไม่มี IndexedDB */ }
}

/** นำเข้ารูปใหม่ แล้วย่อให้พอดีแผนที่ */
export function importBg(file: File, mapW: number, mapH: number): Promise<void> {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(file)
    const img = new Image()
    img.onload = () => {
      if (bg.url) URL.revokeObjectURL(bg.url)
      const scale = Math.min(mapW / img.naturalWidth, mapH / img.naturalHeight) * 0.9
      setBg({ url, name: file.name, w: img.naturalWidth, h: img.naturalHeight, x: 0, z: 0, scale, rot: 0, visible: true, locked: false, mode: 'move', calib: [], panel: true })
      idb('readwrite', (s) => s.put(file, KEY)).catch(() => {})
      res()
    }
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('เปิดรูปไม่ได้')) }
    img.src = url
  })
}

export function removeBg() {
  if (bg.url) URL.revokeObjectURL(bg.url)
  setBg({ url: null, name: '', mode: 'none', calib: [] })
  idb('readwrite', (s) => s.delete(KEY)).catch(() => {})
  try { localStorage.removeItem(META_KEY) } catch { /* */ }
}

/** ตั้งสเกลจาก 2 จุดที่คลิก: ระยะจริง L studs (จุดแรกอยู่กับที่) */
export function applyCalib(L: number) {
  const [a, b] = bg.calib
  if (!a || !b || !(L > 0)) return
  const d = Math.hypot(b[0] - a[0], b[1] - a[1])
  if (d < 1e-6) return
  const k = L / d
  setBg({ scale: bg.scale * k, x: a[0] + (bg.x - a[0]) * k, z: a[1] + (bg.z - a[1]) * k, calib: [], mode: 'none' })
}

/** ชั้นรูปใน SVG (อยู่ใต้ตึก) */
export function BgLayer({ view }: { view: { s: number; x: number; y: number } }) {
  const b = useBg()
  if (!b.url || !b.visible) return null
  const S = (p: Vec) => [view.x + p[0] * view.s, view.y + p[1] * view.s]
  return (
    <g pointerEvents="none">
      <g transform={`translate(${view.x} ${view.y}) scale(${view.s})`}>
        <image href={b.url} width={b.w} height={b.h} opacity={b.opacity} preserveAspectRatio="none"
          transform={`translate(${b.x} ${b.z}) rotate(${b.rot}) scale(${b.scale}) translate(${-b.w / 2} ${-b.h / 2})`} />
        {b.mode === 'move' && (
          <rect width={b.w} height={b.h} fill="none" stroke="#2f80ed" strokeWidth={2 / (view.s * b.scale)} strokeDasharray={`${8 / (view.s * b.scale)} ${6 / (view.s * b.scale)}`}
            transform={`translate(${b.x} ${b.z}) rotate(${b.rot}) scale(${b.scale}) translate(${-b.w / 2} ${-b.h / 2})`} />
        )}
      </g>
      {b.mode === 'calib' && b.calib.length > 0 && (() => {
        const pts = b.calib.map(S)
        return <>
          {pts.length === 2 && <line x1={pts[0][0]} y1={pts[0][1]} x2={pts[1][0]} y2={pts[1][1]} stroke="#e0402a" strokeWidth={2} />}
          {pts.map((p, i) => <circle key={i} cx={p[0]} cy={p[1]} r={5} fill="#fff" stroke="#e0402a" strokeWidth={2} />)}
        </>
      })()}
    </g>
  )
}

/** จัดการคลิก/ลากบนแคนวาสตอนอยู่โหมดปรับรูป · คืน true ถ้าจัดการแล้ว */
export function bgPointerDown(w: Vec): { kind: 'bgmove'; sx: number; sz: number; ox: number; oz: number } | 'handled' | null {
  if (!bg.url) return null
  if (bg.mode === 'calib') {
    const c = bg.calib.length >= 2 ? [w] : [...bg.calib, w]
    setBg({ calib: c }, false)
    return 'handled'
  }
  if (bg.mode === 'move' && !bg.locked) return { kind: 'bgmove', sx: w[0], sz: w[1], ox: bg.x, oz: bg.z }
  return null
}

const inp = 'w-20 rounded border border-neutral-300 px-1 py-0.5 text-right outline-none focus:border-lumina'
const btn = (on?: boolean) => `rounded-md border px-2 py-1 ${on ? 'border-lumina bg-orange-50 text-lumina-dark' : 'border-neutral-300 bg-white hover:bg-neutral-50'}`

/** ปุ่ม + แผงควบคุมภาพพื้นหลัง (มุมซ้ายบนของแคนวาส) */
export function BgPanel({ mapW, mapH, say }: { mapW: number; mapH: number; say: (m: string) => void }) {
  const b = useBg()
  const [len, setLen] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)
  const pick = () => fileRef.current?.click()
  const fileInput = <input ref={fileRef} type="file" accept="image/*" hidden onChange={(e) => {
    const f = e.target.files?.[0]; e.target.value = ''
    if (f) importBg(f, mapW, mapH).then(() => say('นำเข้าภาพพื้นหลังแล้ว — ลากรูปเพื่อย้าย แล้วตั้งสเกลด้วย 📏')).catch((er) => say((er as Error).message))
  }} />

  if (!b.panel) return (
    <div className="absolute top-2 left-2 flex gap-1 text-xs">
      <button className={btn(!!b.url)} title="ภาพพื้นหลังสำหรับลอกลาย" onClick={() => (b.url ? setBg({ panel: true }, false) : pick())}>🖼 ภาพพื้นหลัง</button>
      {b.url && <button className={btn()} title="ซ่อน/แสดงภาพพื้นหลัง" onClick={() => setBg({ visible: !b.visible })}>{b.visible ? '👁' : '🚫'}</button>}
      {fileInput}
    </div>
  )

  const calibDist = b.calib.length === 2 ? Math.hypot(b.calib[1][0] - b.calib[0][0], b.calib[1][1] - b.calib[0][1]) : 0
  return (
    <div className="absolute top-2 left-2 w-72 rounded-lg border border-neutral-300 bg-white/95 p-2.5 text-xs shadow-md" onKeyDown={(e) => e.stopPropagation()}>
      <div className="mb-2 flex items-center gap-2">
        <b className="flex-1">🖼 ภาพพื้นหลัง (ลอกลาย)</b>
        <button className="text-neutral-500 hover:text-black" onClick={() => setBg({ panel: false, mode: b.mode === 'calib' ? 'none' : b.mode, calib: [] }, false)}>✕</button>
      </div>
      {!b.url ? (
        <button className={btn() + ' w-full'} onClick={pick}>⬆ เลือกรูป…</button>
      ) : (
        <div className="space-y-2">
          <div className="truncate text-neutral-500" title={b.name}>{b.name} · {b.w}×{b.h}px</div>
          <label className="flex items-center gap-2">ความโปร่ง
            <input type="range" min={0.05} max={1} step={0.05} value={b.opacity} onChange={(e) => setBg({ opacity: +e.target.value })} className="flex-1 accent-orange-500" />
            <span className="w-8 text-right">{Math.round(b.opacity * 100)}%</span>
          </label>
          <div className="flex flex-wrap gap-1">
            <button className={btn(b.visible)} onClick={() => setBg({ visible: !b.visible })}>{b.visible ? '👁 แสดง' : '🚫 ซ่อน'}</button>
            <button className={btn(b.locked)} onClick={() => setBg({ locked: !b.locked, mode: !b.locked ? 'none' : b.mode })}>{b.locked ? '🔒 ล็อกแล้ว' : '🔓 ล็อก'}</button>
            <button className={btn(b.mode === 'move')} disabled={b.locked} onClick={() => setBg({ mode: b.mode === 'move' ? 'none' : 'move', calib: [] }, false)} title="ลากรูปบนแคนวาสเพื่อย้าย">✋ ย้ายรูป</button>
            <button className={btn(b.mode === 'calib')} disabled={b.locked} onClick={() => setBg({ mode: b.mode === 'calib' ? 'none' : 'calib', calib: [] }, false)} title="คลิก 2 จุดบนรูป แล้วใส่ระยะจริง">📏 ตั้งสเกล</button>
          </div>
          {b.mode === 'calib' && (
            <div className="rounded-md bg-red-50 p-2">
              {b.calib.length < 2 ? <>คลิกจุดที่ {b.calib.length + 1} จาก 2 บนรูป (เช่นหัว-ท้ายของตึกหรือถนนที่รู้ความยาว)</> : (
                <div className="flex items-center gap-1">ยาวจริง
                  <input autoFocus className={inp} value={len} placeholder={calibDist.toFixed(0)} onChange={(e) => setLen(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { applyCalib(parseFloat(len)); setLen(''); say('ตั้งสเกลแล้ว') } }} />
                  studs <button className={btn(true)} onClick={() => { applyCalib(parseFloat(len)); setLen(''); say('ตั้งสเกลแล้ว') }}>ตกลง</button>
                </div>
              )}
            </div>
          )}
          <div className="grid grid-cols-2 gap-x-2 gap-y-1">
            <label className="flex items-center justify-between">X <input type="number" className={inp} disabled={b.locked} value={Math.round(b.x * 10) / 10} onChange={(e) => setBg({ x: +e.target.value })} /></label>
            <label className="flex items-center justify-between">Z <input type="number" className={inp} disabled={b.locked} value={Math.round(b.z * 10) / 10} onChange={(e) => setBg({ z: +e.target.value })} /></label>
            <label className="flex items-center justify-between" title="หมุน (องศา)">หมุน° <input type="number" step={0.5} className={inp} disabled={b.locked} value={Math.round(b.rot * 10) / 10} onChange={(e) => setBg({ rot: +e.target.value })} /></label>
            <label className="flex items-center justify-between" title="ความกว้างของรูปบนแผนที่ (studs)">กว้าง <input type="number" className={inp} disabled={b.locked} value={Math.round(b.w * b.scale)} onChange={(e) => { const v = +e.target.value; if (v > 0) setBg({ scale: v / b.w }) }} /></label>
          </div>
          <div className="flex flex-wrap gap-1">
            <button className={btn()} disabled={b.locked} onClick={() => setBg({ x: 0, z: 0, rot: 0, scale: Math.min(mapW / b.w, mapH / b.h) * 0.9 })}>⤢ พอดีแผนที่</button>
            <button className={btn()} disabled={b.locked} onClick={() => setBg({ scale: 1 })} title="1 พิกเซล = 1 stud">1px = 1 stud</button>
            <button className={btn()} onClick={pick}>🔄 เปลี่ยนรูป</button>
            <button className={btn() + ' text-red-600'} onClick={() => { if (confirm('ลบภาพพื้นหลัง?')) removeBg() }}>🗑 ลบ</button>
          </div>
          <p className="text-neutral-500">ภาพพื้นหลังไม่ถูกส่งออกไปใน JSON / .rbxmx · ล็อกรูปก่อนวาดตึกทับ</p>
        </div>
      )}
      {fileInput}
    </div>
  )
}
