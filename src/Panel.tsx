import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { Building, Role } from './types'
import { commit, getState, isEditable, mapBuildings, setState, setUI, toast, useStore } from './store'
import { bbox, ensureCW, filletAll, filletVertex, fmtM, fmtStuds, perimeter, roundV, signedArea, STUD_M } from './geometry'
import { ROLES } from './constants'
import { deleteSelection, duplicateSelection, mirrorSelection, patchSelected } from './actions'

const MIXED = Symbol('mixed')
function common<T>(list: Building[], f: (b: Building) => T): T | typeof MIXED {
  const v = f(list[0])
  return list.every((b) => f(b) === v) ? v : MIXED
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="my-1.5 flex items-center gap-2">
      <span className="w-28 shrink-0 text-xs text-neutral-600">{label}</span>
      <div className="flex min-w-0 flex-1 items-center gap-1">{children}</div>
    </label>
  )
}
const inputCls = 'w-full min-w-0 rounded-md border border-neutral-300 bg-white px-2 py-1 text-sm outline-none focus:border-lumina'

/** ช่องข้อความ/ตัวเลขที่บันทึกตอนกด Enter หรือออกจากช่อง (undo ทีละครั้ง ไม่ใช่ทีละตัวอักษร) */
function Field({ value, mixed, type = 'text', step, min, placeholder, onCommit, multiline }: {
  value: string | number; mixed?: boolean; type?: 'text' | 'number'; step?: number; min?: number; placeholder?: string; multiline?: boolean
  onCommit: (v: string) => void
}) {
  const [v, setV] = useState(mixed ? '' : String(value))
  const focused = useRef(false)
  useEffect(() => { if (!focused.current) setV(mixed ? '' : String(value)) }, [value, mixed])
  const done = () => {
    focused.current = false
    if (v === (mixed ? '' : String(value))) return
    if (mixed && v === '') return
    onCommit(v)
  }
  const common = {
    value: v,
    placeholder: mixed ? 'หลายค่า' : placeholder,
    className: inputCls,
    onFocus: () => { focused.current = true },
    onBlur: done,
  }
  if (multiline) return <textarea rows={3} {...common} onChange={(e) => setV(e.target.value)} />
  return (
    <input
      type={type} step={step} min={min} {...common}
      onChange={(e) => setV(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setV(mixed ? '' : String(value)); setTimeout(() => (e.target as HTMLInputElement).blur()) } }}
    />
  )
}

function Check({ label, value, onChange }: { label: string; value: boolean | typeof MIXED; onChange: (v: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { if (ref.current) ref.current.indeterminate = value === MIXED }, [value])
  return (
    <label className="flex items-center gap-1.5 text-sm">
      <input ref={ref} type="checkbox" className="accent-lumina" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  )
}

const Btn = ({ children, onClick, danger, title }: { children: ReactNode; onClick: () => void; danger?: boolean; title?: string }) => (
  <button title={title} onClick={onClick} className={`rounded-md border px-2.5 py-1 text-xs ${danger ? 'border-red-200 text-red-600 hover:bg-red-50' : 'border-neutral-300 hover:bg-neutral-50'}`}>{children}</button>
)
const H = ({ children }: { children: ReactNode }) => <h3 className="mt-4 mb-1 text-xs font-semibold tracking-wide text-neutral-500 uppercase first:mt-0">{children}</h3>

export default function Panel() {
  const doc = useStore((s) => s.doc)
  const ui = useStore((s) => s.ui)
  const sel = doc.buildings.filter((b) => ui.selected.includes(b.id))
  const fh = doc.settings.floorHeight
  const floors = ui.heightUnit === 'floors'

  return (
    <aside className="flex w-80 shrink-0 flex-col overflow-y-auto border-l border-neutral-300 bg-white p-3">
      {sel.length === 0 ? <NoSelection /> : (
        <>
          <H>{sel.length === 1 ? `ตึก · ${sel[0].id}` : `เลือก ${sel.length} ตึก`}</H>
          {sel.length > 1 && <p className="mb-1 text-xs text-neutral-500">ค่าที่แก้จะใช้กับทุกตึกที่เลือก</p>}
          <Row label="ชื่อ">
            <Field value={common(sel, (b) => b.name) as string} mixed={common(sel, (b) => b.name) === MIXED} placeholder="เช่น หอนาฬิกา" onCommit={(v) => patchSelected({ name: v })} />
          </Row>
          <Row label="ความสูง">
            {(() => {
              const h = common(sel, (b) => b.height)
              const shown = h === MIXED ? '' : floors ? +(h / fh).toFixed(2) : h
              return <Field type="number" min={0} step={floors ? 1 : 1} value={shown} mixed={h === MIXED}
                onCommit={(v) => { const n = parseFloat(v); if (isFinite(n) && n >= 0) patchSelected({ height: Math.round((floors ? n * fh : n) * 100) / 100 }) }} />
            })()}
            <div className="flex shrink-0 overflow-hidden rounded-md border border-neutral-300 text-xs">
              <button className={`px-2 py-1 ${!floors ? 'bg-lumina text-white' : ''}`} onClick={() => setUI({ heightUnit: 'studs' })}>studs</button>
              <button className={`px-2 py-1 ${floors ? 'bg-lumina text-white' : ''}`} onClick={() => setUI({ heightUnit: 'floors' })}>ชั้น</button>
            </div>
          </Row>
          {(() => { const h = common(sel, (b) => b.height); return h !== MIXED && <p className="-mt-1 mb-1 ml-30 text-xs text-neutral-500">≈ {fmtM(h)} · {fmtStuds(h / fh)} ชั้น (ชั้นละ {fh} studs)</p> })()}
          <Row label="ประเภท">
            {(() => {
              const r = common(sel, (b) => b.role)
              return (
                <select className={inputCls} value={r === MIXED ? '' : r} onChange={(e) => patchSelected({ role: e.target.value as Role })}>
                  {r === MIXED && <option value="">หลายค่า</option>}
                  {ROLES.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                </select>
              )
            })()}
          </Row>
          <Row label="สีเน้น">
            {(() => {
              const a = common(sel, (b) => b.accent)
              return <>
                <input type="color" className="h-8 w-12 cursor-pointer rounded border border-neutral-300 bg-white" value={a === MIXED ? '#888888' : a} onChange={(e) => patchSelected({ accent: e.target.value })} />
                <span className="text-xs text-neutral-500">{a === MIXED ? 'หลายค่า' : a}</span>
              </>
            })()}
          </Row>
          <div className="my-2 grid grid-cols-2 gap-1.5">
            <Check label="กำแพงขอบดาดฟ้า" value={common(sel, (b) => b.parapet)} onChange={(v) => patchSelected({ parapet: v })} />
            <Check label="ปีนได้" value={common(sel, (b) => b.climbable)} onChange={(v) => patchSelected({ climbable: v })} />
            <Check label="🔒 ล็อก" value={common(sel, (b) => b.locked)} onChange={(v) => patchSelected({ locked: v })} />
            <Check label="ซ่อน" value={common(sel, (b) => b.hidden)} onChange={(v) => patchSelected({ hidden: v })} />
          </div>
          <Row label="เลเยอร์"><span className="text-sm">ตึก</span></Row>
          <Row label="โน้ต">
            <Field multiline value={common(sel, (b) => b.note) as string} mixed={common(sel, (b) => b.note) === MIXED} onCommit={(v) => patchSelected({ note: v })} />
          </Row>
          {sel.length === 1 && <Geometry b={sel[0]} />}
          {sel.length === 1 && isEditable(sel[0]) && <Rounding b={sel[0]} vi={ui.selVertex?.id === sel[0].id ? ui.selVertex.i : null} />}
          {sel.length > 1 && (() => {
            const bb = bbox(sel.map((b) => b.points))
            return <div className="my-2 rounded-md bg-neutral-100 p-2 text-xs leading-6">ขอบเขตกลุ่ม {fmtStuds(bb.maxX - bb.minX)} × {fmtStuds(bb.maxZ - bb.minZ)} studs</div>
          })()}
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Btn onClick={duplicateSelection} title="Ctrl+D">ทำสำเนา</Btn>
            <Btn onClick={() => mirrorSelection('x')}>สะท้อน ↔</Btn>
            <Btn onClick={() => mirrorSelection('z')}>สะท้อน ↕</Btn>
            <Btn danger onClick={deleteSelection} title="Delete">ลบ</Btn>
          </div>
          <p className="mt-3 text-xs leading-5 text-neutral-500">ลากจุดสี่เหลี่ยมเพื่อแก้รูป · ดับเบิลคลิกบนขอบเพื่อเพิ่มจุด · คลิกขวาที่จุด (หรือเลือกจุดแล้วกด Delete) เพื่อลบ · วงกลมด้านบน = หมุน · มุมกรอบ = ย่อ/ขยาย</p>
        </>
      )}
      <Layers />
    </aside>
  )
}

function Geometry({ b }: { b: Building }) {
  const A = Math.abs(signedArea(b.points)), P = perimeter(b.points), bb = bbox([b.points])
  return (
    <div className="my-2 rounded-md bg-neutral-100 p-2 text-xs leading-6">
      จุดยอด {b.points.length} · กว้าง×ลึก {fmtStuds(bb.maxX - bb.minX)} × {fmtStuds(bb.maxZ - bb.minZ)} studs<br />
      พื้นที่ {Math.round(A).toLocaleString()} studs² (≈ {Math.round(A * STUD_M * STUD_M).toLocaleString()} ตร.ม.)<br />
      เส้นรอบรูป {fmtStuds(P)} studs (≈ {fmtM(P)})
    </div>
  )
}

function Rounding({ b, vi }: { b: Building; vi: number | null }) {
  const [r, setR] = useState('20')
  const apply = (all: boolean) => {
    const rad = parseFloat(r)
    if (!(rad > 0)) { toast('ใส่รัศมีมากกว่า 0'); return }
    const doc = getState().doc
    let pts: Building['points']
    let used = rad
    if (all) pts = filletAll(b.points, rad)
    else {
      if (vi == null) return
      const res = filletVertex(b.points, vi, rad)
      if (!res) { toast('มุมนี้ทำโค้งไม่ได้ (ขอบอยู่แนวเดียวกัน)'); return }
      pts = res.pts
      used = res.r
    }
    pts = ensureCW(pts.map(roundV))
    if (pts.length > 400) { toast('จุดเยอะเกินไป ลองลดรัศมีหรือจำนวนมุม'); return }
    commit(mapBuildings(doc, [b.id], (x) => ({ ...x, points: pts })))
    setUI({ selVertex: null })
    toast(all ? `ทำมุมโค้งทุกมุม รัศมี ${fmtStuds(rad)} studs` : `ทำมุมโค้งรัศมี ${fmtStuds(used)} studs${used < rad - 0.01 ? ' (ลดลงให้พอดีกับความยาวขอบ)' : ''}`)
  }
  return (
    <div className="my-2 rounded-md border border-neutral-200 p-2">
      <div className="mb-1 text-xs font-semibold text-neutral-600">เส้นโค้ง</div>
      <Row label="รัศมีมุมโค้ง">
        <input type="number" min={1} step={1} className={inputCls} value={r} onChange={(e) => setR(e.target.value)} />
        <span className="text-xs">studs</span>
      </Row>
      <div className="flex flex-wrap gap-1.5">
        <Btn onClick={() => apply(false)} title={vi == null ? 'คลิกเลือกจุดยอดบนแคนวาสก่อน' : ''}>{vi == null ? 'มุมที่เลือก (คลิกจุดก่อน)' : `ทำมุม #${vi + 1} ให้โค้ง`}</Btn>
        <Btn onClick={() => apply(true)}>ทุกมุม</Btn>
      </div>
      <p className="mt-1.5 text-[11px] leading-4 text-neutral-500">ดัดขอบ: ลากวงกลมเล็กสีฟ้ากลางขอบ แล้วจะได้ส่วนโค้งผ่านจุดที่ปล่อย</p>
    </div>
  )
}

function NoSelection() {
  const doc = useStore((s) => s.doc)
  const setSettings = (k: keyof typeof doc.settings, v: string) => {
    const n = parseFloat(v)
    if (!isFinite(n) || n < (k === 'floorHeight' ? 1 : 0)) return
    commit({ ...getState().doc, settings: { ...getState().doc.settings, [k]: n } })
  }
  return (
    <>
      <H>ผังเมือง</H>
      <p className="text-xs leading-5 text-neutral-500">ยังไม่ได้เลือกตึก — กด <b>P</b> วาดตึกหลายเหลี่ยม, <b>R</b> ตึกสี่เหลี่ยม, <b>C</b> ตึกวงกลม, <b>V</b> เลือก</p>
      <div className="my-2 rounded-md bg-neutral-100 p-2 text-xs leading-6">
        ขนาดแผนที่ {doc.size.w} × {doc.size.h} studs (≈ {fmtM(doc.size.w)} × {fmtM(doc.size.h)})<br />
        ตึกทั้งหมด {doc.buildings.length} หลัง
      </div>
      <H>ค่าตั้งต้น (ส่งออกใน settings)</H>
      <Row label="ความสูงต่อชั้น"><Field type="number" min={1} value={doc.settings.floorHeight} onCommit={(v) => setSettings('floorHeight', v)} /><span className="text-xs">studs</span></Row>
      <Row label="ระยะกระโดดสุด"><Field type="number" min={0} value={doc.settings.maxJump} onCommit={(v) => setSettings('maxJump', v)} /><span className="text-xs">studs</span></Row>
      <Row label="ความสูงปีนได้"><Field type="number" min={0} value={doc.settings.climbHeight} onCommit={(v) => setSettings('climbHeight', v)} /><span className="text-xs">studs</span></Row>
      <p className="text-xs text-neutral-500">ขนาดแผนที่ปรับได้ที่ปุ่ม ⚙️ ตั้งค่า</p>
    </>
  )
}

function Layers() {
  const ui = useStore((s) => s.ui)
  const doc = useStore((s) => s.doc)
  const L = ui.layers.buildings
  const hidden = doc.buildings.filter((b) => b.hidden).length
  const set = (patch: Partial<typeof L>) => setState((s) => ({ ...s, ui: { ...s.ui, layers: { ...s.ui.layers, buildings: { ...s.ui.layers.buildings, ...patch } } } }))
  return (
    <div className="mt-auto border-t border-neutral-200 pt-3">
      <H>เลเยอร์</H>
      <div className="flex items-center gap-3 text-sm">
        <span className="flex-1">ตึก</span>
        <Check label="แสดง" value={L.visible} onChange={(v) => set({ visible: v })} />
        <Check label="ล็อก" value={L.locked} onChange={(v) => set({ locked: v })} />
      </div>
      <Row label="ความโปร่งใส">
        <input type="range" min={0.1} max={1} step={0.05} value={L.opacity} className="flex-1 accent-lumina" onChange={(e) => set({ opacity: +e.target.value })} />
        <span className="w-9 text-right text-xs">{Math.round(L.opacity * 100)}%</span>
      </Row>
      {hidden > 0 && (
        <button className="mt-1 text-xs text-lumina-dark underline" onClick={() => commit({ ...doc, buildings: doc.buildings.map((b) => (b.hidden ? { ...b, hidden: false } : b)) })}>
          มีตึกที่ซ่อนอยู่ {hidden} หลัง — แสดงทั้งหมด
        </button>
      )}
      <p className="mt-2 text-[11px] leading-4 text-neutral-400">เลเยอร์ น้ำ / ถนน / รถไฟ / จุด / โน้ต / ภาพพื้นหลัง จะมาในเฟส 2–4</p>
    </div>
  )
}
