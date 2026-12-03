import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { Building, Role } from './types'
import { commit, getState, isEditable, mapBuildings, setState, setUI, toast, useStore } from './store'
import { bbox, ensureCW, filletAll, filletVertex, fmtM, fmtStuds, perimeter, roundV, signedArea, STUD_M } from './geometry'
import { ROLES } from './constants'
import { readModels } from './studio/store'
import { align, arrangeGrid, copySelection, cutSelection, arrayDuplicate, deleteSelection, distribute, duplicateSelection, mirrorSelection, patchSelected, reorder, snapSelectionToGrid } from './actions'
import type { AlignMode } from './actions'
import { PATH_OPS, groupSelection, pathfinder, ungroupSelection } from './groups'
import { DEFAULT_PREFIX, planNames } from './naming'
import type { NameMode, NameTarget } from './naming'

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
          {sel.length === 1 && (
            <a href={`#/studio?b=${encodeURIComponent(sel[0].id)}`} className="my-2 flex items-center justify-center gap-1.5 rounded-md border border-lumina bg-orange-50 px-3 py-1.5 text-sm font-semibold text-lumina-dark hover:bg-orange-100">
              🧊 {readModels()[sel[0].id] ? 'แก้โมเดล 3D ของตึกนี้' : 'ออกแบบตึกนี้ใน 3D'}
            </a>
          )}
          {sel.length === 1 && <Geometry b={sel[0]} />}
          {sel.length === 1 && isEditable(sel[0]) && <Rounding b={sel[0]} vi={ui.selVertex?.id === sel[0].id ? ui.selVertex.i : null} />}
          {sel.length > 1 && (() => {
            const bb = bbox(sel.map((b) => b.points))
            return <div className="my-2 rounded-md bg-neutral-100 p-2 text-xs leading-6">ขอบเขตกลุ่ม {fmtStuds(bb.maxX - bb.minX)} × {fmtStuds(bb.maxZ - bb.minZ)} studs</div>
          })()}
          <Arrange count={sel.length} />
          <div className="my-2 rounded-md border border-neutral-200 p-2">
            <div className="mb-1 flex items-baseline text-xs font-semibold text-neutral-600">กลุ่ม & รวมตึก<span className="ml-auto font-normal text-neutral-400">{(() => { const g = new Set(sel.filter((b) => b.group).map((b) => b.group)); return g.size ? `อยู่ใน ${g.size} กลุ่ม` : 'ไม่มีกลุ่ม' })()}</span></div>
            <div className="flex flex-wrap gap-1.5">
              <Btn onClick={groupSelection} title="Ctrl+G — ตึกในกลุ่มจะถูกเลือก/ย้าย/หมุนไปด้วยกัน">🔗 จัดกลุ่ม</Btn>
              <Btn onClick={ungroupSelection} title="Ctrl+Shift+G">⛓ เลิกกลุ่ม</Btn>
            </div>
            <div className="mt-2 mb-1 text-xs text-neutral-500">Pathfinder (เลือก 2 ชิ้นขึ้นไปที่ทับกัน)</div>
            <div className="grid grid-cols-3 gap-1.5">
              {PATH_OPS.map((o) => (
                <button key={o.op} title={o.title} disabled={sel.length < 2} onClick={() => pathfinder(o.op)}
                  className="flex flex-col items-center rounded-md border border-neutral-300 py-1 text-xs hover:border-lumina hover:bg-orange-50 disabled:opacity-40">
                  <span className="text-base leading-5">{o.icon}</span>{o.label}
                </button>
              ))}
            </div>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Btn onClick={() => copySelection()} title="Ctrl+C">คัดลอก</Btn>
            <Btn onClick={cutSelection} title="Ctrl+X">ตัด</Btn>
            <Btn onClick={duplicateSelection} title="Ctrl+D">ทำสำเนา</Btn>
            <Btn onClick={() => mirrorSelection('x')}>สะท้อน ↔</Btn>
            <Btn onClick={() => mirrorSelection('z')}>สะท้อน ↕</Btn>
            <Btn danger onClick={deleteSelection} title="Delete">ลบ</Btn>
          </div>
          <AutoName hasSel />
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

function AlignIcon({ mode }: { mode: AlignMode }) {
  // แท่งสองแท่ง + เส้นอ้างอิง
  const v = mode === 'left' || mode === 'hcenter' || mode === 'right'
  const pos = { left: 2, hcenter: 9, right: 16, top: 2, vcenter: 9, bottom: 16 }[mode]
  const bars = v
    ? [[mode === 'left' ? 2 : mode === 'right' ? 16 - 10 : 9 - 5, 4, 10, 4], [mode === 'left' ? 2 : mode === 'right' ? 16 - 6 : 9 - 3, 11, 6, 4]]
    : [[4, mode === 'top' ? 2 : mode === 'bottom' ? 16 - 10 : 9 - 5, 4, 10], [11, mode === 'top' ? 2 : mode === 'bottom' ? 16 - 6 : 9 - 3, 4, 6]]
  return (
    <svg width="18" height="18" viewBox="0 0 18 18">
      {v ? <line x1={pos} y1={1} x2={pos} y2={17} stroke="#e0600a" strokeWidth={1.5} /> : <line x1={1} y1={pos} x2={17} y2={pos} stroke="#e0600a" strokeWidth={1.5} />}
      {bars.map((b, i) => <rect key={i} x={b[0]} y={b[1]} width={b[2]} height={b[3]} rx={1} fill="#4b5260" />)}
    </svg>
  )
}

const ALIGNS: [AlignMode, string][] = [['left', 'ชิดซ้าย'], ['hcenter', 'กึ่งกลางแนวนอน'], ['right', 'ชิดขวา'], ['top', 'ชิดบน (เหนือ)'], ['vcenter', 'กึ่งกลางแนวตั้ง'], ['bottom', 'ชิดล่าง (ใต้)']]

function Arrange({ count }: { count: number }) {
  const [gap, setGap] = useState('')
  const [cols, setCols] = useState('3')
  const [gridGap, setGridGap] = useState('20')
  const [nx, setNx] = useState('3')
  const [nz, setNz] = useState('1')
  const [arrGap, setArrGap] = useState('20')
  const num = (v: string, d: number) => { const n = parseFloat(v); return isFinite(n) ? n : d }
  const small = 'w-14 rounded-md border border-neutral-300 px-1.5 py-0.5 text-sm'
  return (
    <div className="my-2 rounded-md border border-neutral-200 p-2">
      <div className="mb-1 flex items-baseline text-xs font-semibold text-neutral-600">จัดตำแหน่ง<span className="ml-auto font-normal text-neutral-400">{count > 1 ? 'เทียบกับกลุ่ม' : 'เทียบกับแผนที่'}</span></div>
      <div className="grid grid-cols-6 gap-1">
        {ALIGNS.map(([m, label]) => (
          <button key={m} title={label} onClick={() => align(m)} className="flex h-8 items-center justify-center rounded-md border border-neutral-300 hover:border-lumina hover:bg-orange-50"><AlignIcon mode={m} /></button>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
        <span className="text-neutral-600">กระจายระยะ</span>
        <Btn onClick={() => distribute('x', gap === '' ? undefined : num(gap, 0))} title="ระยะห่างแนวนอนเท่ากัน">↔ แนวนอน</Btn>
        <Btn onClick={() => distribute('z', gap === '' ? undefined : num(gap, 0))} title="ระยะห่างแนวตั้งเท่ากัน">↕ แนวตั้ง</Btn>
        <label className="flex items-center gap-1">ห่าง<input className="w-20 rounded-md border border-neutral-300 px-1.5 py-0.5 text-sm" type="number" placeholder="อัตโนมัติ" value={gap} onChange={(e) => setGap(e.target.value)} />studs</label>
      </div>
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer text-neutral-600 select-none">จัดเป็นตาราง · สำเนาเป็นชุด · ปัดเข้ากริด</summary>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <label className="flex items-center gap-1">คอลัมน์<input className={small} type="number" min={1} value={cols} onChange={(e) => setCols(e.target.value)} /></label>
          <label className="flex items-center gap-1">ห่าง<input className={small} type="number" min={0} value={gridGap} onChange={(e) => setGridGap(e.target.value)} /></label>
          <Btn onClick={() => arrangeGrid(num(cols, 3), num(gridGap, 20))}>จัดเป็นตาราง</Btn>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <label className="flex items-center gap-1">สำเนา<input className={small} type="number" min={1} value={nx} onChange={(e) => setNx(e.target.value)} /></label>
          ×<input className={small} type="number" min={1} value={nz} onChange={(e) => setNz(e.target.value)} />
          <label className="flex items-center gap-1">ห่าง<input className={small} type="number" min={0} value={arrGap} onChange={(e) => setArrGap(e.target.value)} /></label>
          <Btn onClick={() => arrayDuplicate(num(nx, 3), num(nz, 1), num(arrGap, 20))} title="ทำซ้ำสิ่งที่เลือกเป็นแถว/ตาราง (แนวนอน × แนวตั้ง)">สร้างชุด</Btn>
        </div>
        <div className="mt-2 flex flex-wrap gap-1.5">
          <Btn onClick={snapSelectionToGrid}>ปัดจุดยอดเข้ากริด</Btn>
          <Btn onClick={() => reorder('front')} title="Ctrl+]">ขึ้นบนสุด</Btn>
          <Btn onClick={() => reorder('back')} title="Ctrl+[">ลงล่างสุด</Btn>
        </div>
      </details>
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
      <p className="text-xs leading-5 text-neutral-500">ยังไม่ได้เลือกตึก — กด <b>P</b> ตึกหลายเหลี่ยม, <b>R</b> สี่เหลี่ยม, <b>C</b> วงกลม, <b>B</b> Pen, <b>V</b> เลือก · กด <b>?</b> ดูคีย์ลัดทั้งหมด</p>
      <div className="my-2 rounded-md bg-neutral-100 p-2 text-xs leading-6">
        ขนาดแผนที่ {doc.size.w} × {doc.size.h} studs (≈ {fmtM(doc.size.w)} × {fmtM(doc.size.h)})<br />
        ตึกทั้งหมด {doc.buildings.length} หลัง
      </div>
      <H>ค่าตั้งต้น (ส่งออกใน settings)</H>
      <Row label="ความสูงต่อชั้น"><Field type="number" min={1} value={doc.settings.floorHeight} onCommit={(v) => setSettings('floorHeight', v)} /><span className="text-xs">studs</span></Row>
      <Row label="ระยะกระโดดสุด"><Field type="number" min={0} value={doc.settings.maxJump} onCommit={(v) => setSettings('maxJump', v)} /><span className="text-xs">studs</span></Row>
      <Row label="ความสูงปีนได้"><Field type="number" min={0} value={doc.settings.climbHeight} onCommit={(v) => setSettings('climbHeight', v)} /><span className="text-xs">studs</span></Row>
      <p className="text-xs text-neutral-500">ขนาดแผนที่ปรับได้ที่ปุ่ม ⚙️ ตั้งค่า</p>
      {doc.buildings.length > 0 && <AutoName hasSel={false} />}
    </>
  )
}

function AutoName({ hasSel }: { hasSel: boolean }) {
  const [mode, setMode] = useState<NameMode>('number')
  const [target, setTarget] = useState<NameTarget>(hasSel ? 'selected' : 'unnamed')
  const [prefix, setPrefix] = useState(DEFAULT_PREFIX)
  const [cell, setCell] = useState('250')
  const run = () => {
    const s = getState()
    const sel = new Set(s.ui.selected)
    const t = target === 'selected' ? (hasSel ? sel : new Set<string>()) : null
    const list = s.doc.buildings.filter((b) => !b.hidden && isEditable(b) && (t ? t.has(b.id) : target === 'unnamed' ? !b.name.trim() : true))
    if (!list.length) { toast(target === 'unnamed' ? 'ทุกตึกมีชื่อแล้ว' : 'ไม่มีตึกให้ตั้งชื่อ (ตึกที่ล็อก/ซ่อนจะถูกข้าม)'); return }
    const names = planNames(s.doc, list, mode, prefix, parseFloat(cell) || 250)
    commit(mapBuildings(s.doc, [...names.keys()], (b) => ({ ...b, name: names.get(b.id)! })))
    toast(`ตั้งชื่อแล้ว ${names.size} ตึก`)
  }
  const sm = 'rounded-md border border-neutral-300 px-1.5 py-0.5 text-sm outline-none focus:border-lumina'
  return (
    <div className="my-2 rounded-md border border-neutral-200 p-2">
      <div className="mb-1.5 text-xs font-semibold text-neutral-600">🏷 ตั้งชื่ออัตโนมัติ</div>
      <div className="mb-1.5 grid grid-cols-3 gap-1 text-xs">
        {([['number', 'ลำดับ', 'ตึก 1, ตึก 2 …'], ['zone', 'โซน', 'ตามช่องตาราง เช่น B3-01'], ['role', 'ประเภท', 'ร้านค้า 1, บ้านซื้อได้ 2 …']] as const).map(([k, l, t]) => (
          <button key={k} title={t} onClick={() => setMode(k)} className={`rounded-md border py-1 ${mode === k ? 'border-lumina bg-orange-50 text-lumina-dark' : 'border-neutral-300'}`}>{l}</button>
        ))}
      </div>
      {mode === 'number' && <Row label="คำนำหน้า"><input className={sm + ' w-full'} value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder={DEFAULT_PREFIX} /></Row>}
      {mode === 'zone' && <Row label="ขนาดโซน"><input type="number" min={10} className={sm + ' w-20'} value={cell} onChange={(e) => setCell(e.target.value)} /><span className="text-xs">studs (คอลัมน์ A, B… · แถว 1, 2…)</span></Row>}
      <div className="flex items-center gap-1.5">
        <select className={sm + ' flex-1'} value={target} onChange={(e) => setTarget(e.target.value as NameTarget)}>
          {hasSel && <option value="selected">ตึกที่เลือก</option>}
          <option value="unnamed">เฉพาะที่ยังไม่มีชื่อ</option>
          <option value="all">ทุกตึก</option>
        </select>
        <Btn onClick={run}>ตั้งชื่อ</Btn>
      </div>
      <p className="mt-1.5 text-[11px] leading-4 text-neutral-500">เรียงจากซ้ายบน → ขวาล่าง · ตึกใหม่ได้ชื่อ "ตึก N" เอง · สำเนา/ชิ้นที่แตกออกได้ "-2, -3"</p>
    </div>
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
