import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import Viewport, { drawActive, modalActive } from './Viewport'
import type { Part, Shape, StudioDoc } from './types'
import { DEFAULT_PARAM, MATERIALS, SHAPES } from './types'
import type { V3 } from './math'
import { footprintChanged, footprintKey, modelHeight, readFree, readModels, saveIfDirty, saveNow, sget, sload, sredo, sset, stoast, sui, sundo, useS, scommit, mapParts, newDoc } from './store'
import type { GizmoMode } from './store'
import { addShape, addStairs, copySel, cutSel, deleteSel, dropToGround, duplicateSel, nudgeSel, partsFromBuilding, pasteClip, patchSel, setHidden } from './sactions'
import { toGLB, toOBJ, toRbxmx, zipStore } from './export'
import ImportDialog from './ImportDialog'
import { commit as commit2d, getState as get2d, mapBuildings } from '../store'
import { downloadText } from '../io'

const btn = 'flex h-8 shrink-0 items-center gap-1 rounded-md border px-2 text-sm whitespace-nowrap disabled:opacity-40'
const B = ({ children, on, onClick, title, disabled }: { children: ReactNode; on?: boolean; onClick: () => void; title?: string; disabled?: boolean }) => (
  <button title={title} disabled={disabled} onClick={onClick} className={`${btn} ${on ? 'border-lumina bg-orange-50 text-lumina-dark' : 'border-neutral-300 bg-white hover:bg-neutral-50'}`}>{children}</button>
)
const GIZMOS: [GizmoMode, string, string, string][] = [['move', '✥', 'ย้าย', '1'], ['rotate', '⟳', 'หมุน', '2'], ['scale', '⤡', 'ย่อขยาย', '3'], ['pull', '⇱', 'ดึงหน้า', '4']]
const fileBase = (n: string) => (n || 'model').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60)
function downloadBytes(bytes: Uint8Array, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }))
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 3000)
}

export default function Studio() {
  const doc = useS((s) => s.doc)
  const ui = useS((s) => s.ui)
  const past = useS((s) => s.past.length), future = useS((s) => s.future.length)
  const toastV = useS((s) => s.toast)
  const [show, setShow] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const [importing, setImporting] = useState(false)

  // เปิดจากลิงก์ #/studio?b=<id>
  useEffect(() => {
    const m = /[?&]b=([^&]+)/.exec(window.location.hash), mo = /[?&]o=([^&]+)/.exec(window.location.hash)
    if (m) { openBuilding(decodeURIComponent(m[1])); window.history.replaceState(null, '', '#/studio') }
    else if (mo) { openObject(decodeURIComponent(mo[1])); window.history.replaceState(null, '', '#/studio') }
    else if (!sget().doc.parts.length && !sget().doc.link) { const f = readFree(); if (f) sload(f) }
  }, [])
  useEffect(() => { if (!toastV) return; setShow(true); const t = setTimeout(() => setShow(false), 2300); return () => clearTimeout(t) }, [toastV])

  // ---------- คีย์ลัด ----------
  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      const a = document.activeElement as HTMLInputElement | null
      if (a && (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || (a.tagName === 'INPUT' && /^(text|number|search|)$/.test(a.type)))) { if (e.key === 'Escape') a.blur(); return }
      const s = sget()
      if (s.ui.dialog) { if (e.code === 'Escape') sui({ dialog: null }); return }
      if (modalActive.current) return
      if (drawActive.current && !(e.ctrlKey || e.metaKey)) return
      const c = e.code, ctrl = e.ctrlKey || e.metaKey
      if (ctrl && c === 'KeyZ') { e.preventDefault(); if (e.shiftKey) sredo(); else sundo(); return }
      if (ctrl && c === 'KeyY') { e.preventDefault(); sredo(); return }
      if (ctrl && c === 'KeyC') { e.preventDefault(); copySel(); return }
      if (ctrl && c === 'KeyX') { e.preventDefault(); cutSel(); return }
      if (ctrl && c === 'KeyV') { e.preventDefault(); pasteClip(); return }
      if (ctrl && c === 'KeyD') { e.preventDefault(); duplicateSel(); return }
      if (ctrl && c === 'KeyA') { e.preventDefault(); sui({ selected: s.doc.parts.filter((p) => !p.hidden).map((p) => p.id) }); return }
      if (ctrl && c === 'KeyS') { e.preventDefault(); saveNow(); stoast('💾 บันทึกแล้ว'); return }
      if (ctrl) return
      if (c === 'Delete' || c === 'Backspace') { e.preventDefault(); deleteSel(); return }
      if (c === 'Escape') { sui({ selected: [] }); return }
      if (e.shiftKey && c === 'KeyD') { e.preventDefault(); if (duplicateSel(false)) window.dispatchEvent(new Event('nls-grab')); return }
      if (e.shiftKey && c === 'KeyA') { e.preventDefault(); sui({ dialog: 'add' }); return }
      if (e.altKey && c === 'KeyH') { e.preventDefault(); setHidden(s.doc.parts.filter((p) => p.hidden).map((p) => p.id), false); return }
      if (e.key === '?' || c === 'F1') { e.preventDefault(); sui({ dialog: 'help' }); return }
      if (e.shiftKey || e.altKey) {
        if (e.shiftKey && (c === 'PageUp' || c === 'PageDown')) { e.preventDefault(); nudgeSel([0, (c === 'PageUp' ? 1 : -1) * Math.max(s.ui.snap, 1) * 10, 0]) }
        if (e.shiftKey && c.startsWith('Arrow')) { e.preventDefault(); const st = Math.max(s.ui.snap, 1) * 10; nudgeSel(c === 'ArrowLeft' ? [-st, 0, 0] : c === 'ArrowRight' ? [st, 0, 0] : c === 'ArrowUp' ? [0, 0, -st] : [0, 0, st]) }
        return
      }
      const gz: Record<string, GizmoMode> = { Digit1: 'move', Digit2: 'rotate', Digit3: 'scale', Digit4: 'pull' }
      if (gz[c]) { sui({ gizmo: gz[c], drawShape: null }); return }
      const ds: Record<string, 'rect' | 'circle' | 'poly'> = { Digit5: 'rect', Digit6: 'circle', Digit7: 'poly' }
      if (ds[c]) { sui({ drawShape: s.ui.drawShape === ds[c] ? null : ds[c] }); return }
      if (c === 'KeyH') { setHidden(s.ui.selected, true); return }
      const st = Math.max(s.ui.snap, 0.25) || 1
      if (c.startsWith('Arrow')) { e.preventDefault(); nudgeSel(c === 'ArrowLeft' ? [-st, 0, 0] : c === 'ArrowRight' ? [st, 0, 0] : c === 'ArrowUp' ? [0, 0, -st] : [0, 0, st]); return }
      if (c === 'PageUp' || c === 'PageDown') { e.preventDefault(); nudgeSel([0, c === 'PageUp' ? st : -st, 0]); return }
      if (c === 'KeyT') { sui({ space: s.ui.space === 'world' ? 'local' : 'world' }); return }
    }
    window.addEventListener('keydown', kd)
    return () => window.removeEventListener('keydown', kd)
  }, [])

  // ---------- ไฟล์ ----------
  const base = fileBase(doc.name)
  const exportRbxmx = () => { downloadText(toRbxmx([{ name: doc.name || 'Building', parts: doc.parts }]), base + '.rbxmx', 'application/xml'); stoast('ส่งออก .rbxmx แล้ว — ลากไฟล์ใส่ Roblox Studio ได้เลย') }
  const exportGLB = () => { downloadBytes(toGLB(doc), base + '.glb', 'model/gltf-binary'); stoast('ส่งออก .glb แล้ว (1 หน่วย = 1 stud)') }
  const exportOBJ = () => {
    const { obj, mtl } = toOBJ(doc, base)
    const enc = new TextEncoder()
    downloadBytes(zipStore([{ name: base + '.obj', data: enc.encode(obj) }, { name: base + '.mtl', data: enc.encode(mtl) }]), base + '-obj.zip', 'application/zip')
    stoast('ส่งออก .obj + .mtl (zip) แล้ว')
  }
  const saveFile = () => downloadText(JSON.stringify({ format: 'neolumina-model', version: 1, ...doc }, null, 1), base + '.nlmodel.json')
  const openFile = (f: File) => {
    const rd = new FileReader()
    rd.onload = () => {
      try {
        const d = JSON.parse(String(rd.result))
        if (!Array.isArray(d.parts)) throw new Error('ไม่ใช่ไฟล์โมเดล')
        sload({ name: d.name || 'โมเดล', parts: d.parts, nextId: d.nextId || d.parts.length + 1 })
        stoast(`เปิดแล้ว ${d.parts.length} ชิ้น (เป็นโปรเจกต์อิสระ)`)
        window.dispatchEvent(new CustomEvent('nls-focus', { detail: true }))
      } catch (e) { stoast('เปิดไม่ได้: ' + (e as Error).message) }
    }
    rd.readAsText(f)
  }

  const linked = doc.link ? get2d().doc.buildings.find((b) => b.id === doc.link!.buildingId) : null

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-1 overflow-x-auto border-b border-neutral-300 bg-white px-2">
        <span className="mr-1 hidden text-xs whitespace-nowrap text-neutral-500 2xl:inline">เพิ่ม</span>
        <B title="บล็อก" onClick={() => addShape('Block', targetPoint())}>◼</B>
        <B title="ลิ่ม" onClick={() => addShape('Wedge', targetPoint())}>◢</B>
        <B title="ทรงกระบอก" onClick={() => addShape('Cylinder', targetPoint())}>⬭</B>
        <B title="รูปทรงทั้งหมด (Shift+A)" onClick={() => sui({ dialog: 'add' })}>＋<span className="hidden xl:inline">รูปทรง</span> ▾</B>
        <span className="mx-1 h-6 w-px shrink-0 bg-neutral-300" />
        <span className="mr-0.5 hidden text-xs whitespace-nowrap text-neutral-500 2xl:inline">วาดแล้วดึง</span>
        {([['rect', '▭', 'สี่เหลี่ยม', '5'], ['circle', '◯', 'วงกลม', '6'], ['poly', '⬠', 'หลายเหลี่ยม', '7']] as const).map(([k, ic, lb, kb]) => (
          <B key={k} on={ui.drawShape === k} title={`วาด${lb}บนพื้นหรือบนหลังคา แล้วดึงขึ้น (${kb})`} onClick={() => sui({ drawShape: ui.drawShape === k ? null : k })}><span>{ic}</span></B>
        ))}
        <span className="mx-1 h-6 w-px shrink-0 bg-neutral-300" />
        {GIZMOS.map(([k, ic, lb, kb]) => <B key={k} on={ui.gizmo === k && !ui.drawShape} title={`${lb} (${kb})`} onClick={() => sui({ gizmo: k, drawShape: null })}><span>{ic}</span><span className="hidden 2xl:inline">{lb}</span></B>)}
        <B on={ui.space === 'local'} title="แกนของตัวจับ: โลก / ตามชิ้น (T)" onClick={() => sui({ space: ui.space === 'world' ? 'local' : 'world' })}>{ui.space === 'world' ? '🌐' : '📦'}</B>
        <label className="flex h-8 items-center gap-1 rounded-md border border-neutral-300 bg-white px-2 text-sm" title="ระยะ snap (Shift ค้าง = ไม่ snap)">🧲
          <select className="bg-transparent outline-none" value={ui.snap} onChange={(e) => sui({ snap: +e.target.value })}>{[0, 0.25, 0.5, 1, 2, 4].map((v) => <option key={v} value={v}>{v || 'ปิด'}</option>)}</select>
        </label>
        <label className="flex h-8 items-center gap-1 rounded-md border border-neutral-300 bg-white px-2 text-sm" title="snap การหมุน (องศา)">⟳
          <select className="bg-transparent outline-none" value={ui.rotSnap} onChange={(e) => sui({ rotSnap: +e.target.value })}>{[0, 5, 15, 45, 90].map((v) => <option key={v} value={v}>{v ? v + '°' : 'ปิด'}</option>)}</select>
        </label>
        <span className="mx-1 h-6 w-px shrink-0 bg-neutral-300" />
        <B title="ย้อน (Ctrl+Z)" disabled={!past} onClick={sundo}>↶</B>
        <B title="ทำซ้ำ (Ctrl+Y)" disabled={!future} onClick={sredo}>↷</B>
        <B on={ui.ortho} title="มุมมองแบบไม่มีระยะลึก (Numpad 5)" onClick={() => sui({ ortho: !ui.ortho })}>⊡</B>
        <B on={ui.showGrid} title="กริดพื้น" onClick={() => sui({ showGrid: !ui.showGrid })}>▦</B>
        <B title="คีย์ลัด (?)" onClick={() => sui({ dialog: 'help' })}>⌨️</B>
        <span className="flex-1" />
        <B title="เปิดตึกจากผัง 2D" onClick={() => sui({ dialog: 'open2d' })}>🗺<span className="hidden xl:inline"> จากผัง</span></B>
        <B title="วางโมเดลนี้ลงตึกในผัง" onClick={() => sui({ dialog: 'place' })}>📍<span className="hidden xl:inline"> วางลงผัง</span></B>
        <ExportMenu onImport={() => setImporting(true)} onRbxmx={exportRbxmx} onGlb={exportGLB} onObj={exportOBJ} onSave={saveFile} onOpen={() => fileRef.current?.click()} onNew={() => { saveIfDirty(); sload(newDoc()); stoast('เริ่มโปรเจกต์ใหม่ (อิสระ)') }} />
        <input ref={fileRef} type="file" accept=".json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) openFile(f); e.target.value = '' }} />
      </div>
      <div className="flex min-h-0 flex-1">
        <Viewport />
        <aside className="flex w-80 shrink-0 flex-col border-l border-neutral-300 bg-white">
          <div className="border-b border-neutral-200 p-3 text-xs">
            <input className="w-full rounded-md border border-neutral-300 px-2 py-1 text-sm font-semibold" value={doc.name} onChange={(e) => sset((s) => ({ ...s, doc: { ...s.doc, name: e.target.value } }))} onBlur={() => scommit({ ...sget().doc })} />
            <div className="mt-1 text-neutral-500">
              {doc.link?.objectId ? <>📦 วัตถุบนแมพ 3D · แก้แล้วบันทึกกลับแมพอัตโนมัติ</> : linked ? <>🔗 ผูกกับตึก <b>{linked.name || linked.id}</b> ในผัง · {readModels()[linked.id] ? '🧊 บันทึกเป็นโมเดลแล้ว' : 'ยังไม่ได้แก้ (จะบันทึกเมื่อเริ่มแก้)'}</> : doc.link ? '🔗 ผูกกับตึกที่ไม่มีในผังแล้ว' : 'โปรเจกต์อิสระ · บันทึกอัตโนมัติในเบราว์เซอร์'}
              {' · '}{doc.parts.length} ชิ้น · สูง {Math.round(modelHeight(doc) * 10) / 10} studs
            </div>
          </div>
          {linked && footprintChanged(doc.link?.footprint, linked.points) && (
            <div className="border-b border-amber-300 bg-amber-50 p-3 text-xs leading-5">
              <b>⚠ รูปฐานของตึกในผังถูกแก้หลังทำโมเดล</b> (เส้นส้มบนพื้น = ฐานปัจจุบัน)
              <div className="mt-1.5 flex gap-1.5">
                <button className="rounded border border-amber-400 bg-white px-2 py-0.5" onClick={() => { scommit({ ...sget().doc, link: { ...sget().doc.link!, footprint: footprintKey(linked.points) } }); stoast('รับทราบแล้ว') }}>รับทราบ (เก็บโมเดลเดิม)</button>
                <button className="rounded border border-amber-400 bg-white px-2 py-0.5" onClick={() => { if (!confirm('สร้างโมเดลใหม่จากรูปฐานปัจจุบัน? (ของเดิมจะถูกแทนที่ — Ctrl+Z ย้อนได้)')) return; scommit({ ...partsFromBuilding(linked, 'solid', get2d().doc.settings.floorHeight) }); stoast('สร้างใหม่จากผังแล้ว') }}>สร้างใหม่จากผัง</button>
              </div>
            </div>
          )}
          <Outliner />
          <Props />
        </aside>
      </div>
      <div className={`pointer-events-none fixed top-16 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-neutral-800 px-4 py-2 text-sm text-white shadow-lg transition-opacity ${show ? 'opacity-95' : 'opacity-0'}`}>{toastV?.msg}</div>
      {ui.dialog === 'open2d' && <Open2D />}
      {ui.dialog === 'place' && <Place />}
      {ui.dialog === 'stairs' && <Stairs />}
      {ui.dialog === 'help' && <Help />}
      {ui.dialog === 'add' && <AddMenu />}
      {importing && <ImportDialog actions={[{ key: 'add', label: 'เพิ่มเข้าโปรเจกต์นี้', primary: true }]} onClose={() => setImporting(false)}
        onDone={({ parts, name }) => { setImporting(false); addImported(parts, name) }} />}
    </div>
  )
}

function addImported(parts: Part[], name: string) {
  const s = sget()
  let n = s.doc.nextId
  const t = targetPoint()
  const copies = parts.map((p) => ({ ...p, id: 'p' + n++, name: p.name || name, pos: [p.pos[0] + t[0], p.pos[1], p.pos[2] + t[2]] as V3 }))
  scommit({ ...s.doc, nextId: n, parts: [...s.doc.parts, ...copies] })
  sui({ selected: copies.map((p) => p.id) })
  stoast(`นำเข้า ${name} แล้ว (${copies.length} ชิ้น)`)
  setTimeout(() => window.dispatchEvent(new Event('nls-focus')), 50)
}

/** จุดบนพื้นที่กล้องมองอยู่ (ใช้วางชิ้นใหม่) */
function targetPoint(): V3 { const t = (window as unknown as { __nlsTarget?: V3 }).__nlsTarget; return t ? [t[0], 0, t[2]] : [0, 0, 0] }

export function openObject(id: string) {
  const o = get2d().doc.objects.find((x) => x.id === id)
  if (!o) { stoast('ไม่พบวัตถุนี้บนแมพ'); return }
  saveIfDirty()
  const maxN = o.parts.reduce((m, p) => Math.max(m, parseInt(p.id.replace(/\D/g, '')) || 0), 0)
  sload({ name: o.name, parts: o.parts.map((p) => ({ ...p })), nextId: maxN + 1, link: { objectId: id } })
  stoast(`เปิดวัตถุ "${o.name}" จากแมพ 3D — แก้แล้วบันทึกกลับอัตโนมัติ`)
  setTimeout(() => window.dispatchEvent(new CustomEvent('nls-focus', { detail: true })), 50)
}

export function openBuilding(id: string) {
  const b = get2d().doc.buildings.find((x) => x.id === id)
  if (!b) { stoast('ไม่พบตึกนี้ในผัง'); return }
  saveIfDirty()
  const m = readModels()[id]
  if (m) { sload(m); stoast(`เปิดโมเดลของ ${b.name || b.id}`) }
  else { sload(partsFromBuilding(b, 'solid', get2d().doc.settings.floorHeight)); stoast(`สร้างจากผัง: ${b.name || b.id} (สูง ${b.height} studs) — จะบันทึกเป็นโมเดลเมื่อเริ่มแก้`) }
  setTimeout(() => window.dispatchEvent(new CustomEvent('nls-focus', { detail: true })), 50)
}

function ExportMenu(p: { onImport: () => void; onRbxmx: () => void; onGlb: () => void; onObj: () => void; onSave: () => void; onOpen: () => void; onNew: () => void }) {
  const [open, setOpen] = useState(false)
  const item = 'block w-full px-3 py-1.5 text-left text-sm hover:bg-orange-50'
  const run = (f: () => void) => () => { setOpen(false); f() }
  return (
    <div className="relative">
      <button onClick={() => setOpen(!open)} className="flex h-8 items-center rounded-md bg-lumina px-3 text-sm font-semibold whitespace-nowrap text-white hover:bg-lumina-dark">⬇ ไฟล์ / ส่งออก ▾</button>
      {open && (
        <div className="absolute right-0 z-30 mt-1 w-64 overflow-hidden rounded-lg border border-neutral-200 bg-white py-1 shadow-lg" onMouseLeave={() => setOpen(false)}>
          <div className="px-3 pt-1 pb-0.5 text-[11px] text-neutral-400">นำเข้า</div>
          <button className={item} onClick={run(p.onImport)}>⬆ Import โมเดล (.glb .obj .fbx .rbxmx)…</button>
          <div className="px-3 pt-2 pb-0.5 text-[11px] text-neutral-400">ส่งออก</div>
          <button className={item} onClick={run(p.onRbxmx)}>🟧 Roblox Model (.rbxmx)</button>
          <button className={item} onClick={run(p.onGlb)}>🧊 glTF Binary (.glb)</button>
          <button className={item} onClick={run(p.onObj)}>📦 OBJ + MTL (.zip)</button>
          <div className="px-3 pt-2 pb-0.5 text-[11px] text-neutral-400">โปรเจกต์</div>
          <button className={item} onClick={run(p.onSave)}>💾 บันทึกไฟล์โปรเจกต์ (.nlmodel.json)</button>
          <button className={item} onClick={run(p.onOpen)}>📂 เปิดไฟล์โปรเจกต์</button>
          <button className={item} onClick={run(p.onNew)}>✨ โปรเจกต์ใหม่ (อิสระ)</button>
        </div>
      )}
    </div>
  )
}

function Outliner() {
  const parts = useS((s) => s.doc.parts)
  const selected = useS((s) => s.ui.selected)
  const set = new Set(selected)
  return (
    <div className="max-h-[38%] min-h-24 overflow-y-auto border-b border-neutral-200">
      <div className="sticky top-0 flex items-center bg-white px-3 pt-2 pb-1 text-xs font-semibold text-neutral-500">ชิ้นส่วน ({parts.length})<span className="ml-auto font-normal">H ซ่อน · Alt+H แสดงทั้งหมด</span></div>
      {parts.length === 0 && <p className="px-3 pb-3 text-xs text-neutral-400">ยังไม่มีชิ้น — กดปุ่ม "เพิ่ม" ด้านบน หรือ 🗺 จากผัง</p>}
      {parts.map((p) => (
        <div key={p.id} onClick={(e) => sui({ selected: e.shiftKey || e.ctrlKey ? (set.has(p.id) ? selected.filter((x) => x !== p.id) : [...selected, p.id]) : [p.id] })}
          className={`flex cursor-pointer items-center gap-2 px-3 py-1 text-sm ${set.has(p.id) ? 'bg-orange-50 text-lumina-dark' : 'hover:bg-neutral-50'} ${p.hidden ? 'opacity-45' : ''}`}>
          <span className="inline-block h-3 w-3 shrink-0 rounded-sm border border-black/20" style={{ background: p.color, opacity: 1 - p.transparency * 0.7 }} />
          <span className="w-4 text-center text-xs text-neutral-500">{SHAPES.find((s) => s.key === p.shape)?.icon}</span>
          <span className="min-w-0 flex-1 truncate">{p.name}</span>
          <button className="text-xs" title={p.locked ? 'ปลดล็อก' : 'ล็อก'} onClick={(e) => { e.stopPropagation(); scommit(mapParts(sget().doc, [p.id], (q) => ({ ...q, locked: !q.locked }))) }}>{p.locked ? '🔒' : <span className="opacity-25">🔓</span>}</button>
          <button className="text-xs" title={p.hidden ? 'แสดง' : 'ซ่อน'} onClick={(e) => { e.stopPropagation(); setHidden([p.id], !p.hidden) }}>{p.hidden ? '🙈' : '👁'}</button>
        </div>
      ))}
    </div>
  )
}

function Num({ value, onCommit, step = 1, mixed }: { value: number; onCommit: (v: number) => void; step?: number; mixed?: boolean }) {
  const [v, setV] = useState(mixed ? '' : String(value))
  const foc = useRef(false)
  useEffect(() => { if (!foc.current) setV(mixed ? '' : String(value)) }, [value, mixed])
  const done = () => { foc.current = false; const n = parseFloat(v); if (isFinite(n) && (mixed || n !== value)) onCommit(n); else setV(mixed ? '' : String(value)) }
  return <input type="number" step={step} value={v} placeholder={mixed ? '—' : ''} onFocus={() => { foc.current = true }} onChange={(e) => setV(e.target.value)} onBlur={done}
    onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} className="w-full min-w-0 rounded border border-neutral-300 px-1.5 py-0.5 text-sm tabular-nums outline-none focus:border-lumina" />
}

function Props() {
  const doc = useS((s) => s.doc)
  const selected = useS((s) => s.ui.selected)
  const sel = doc.parts.filter((p) => selected.includes(p.id))
  if (!sel.length) return (
    <div className="flex-1 overflow-y-auto p-3 text-xs leading-5 text-neutral-500">
      <p>คลิกชิ้นในวิวพอร์ตหรือในรายการเพื่อแก้คุณสมบัติ</p>
      <p className="mt-2"><b>เริ่มต้นเร็ว:</b> กด <b>🗺 จากผัง</b> เพื่อยกตึกจากผัง 2D มาแต่งต่อ หรือกด ◼ เพิ่มบล็อกแล้วต่อเอง ทำเสร็จกด <b>📍 วางลงผัง</b></p>
      <p className="mt-2">จุด (0,0,0) = กึ่งกลางตึกบนพื้น เวลาวางลงผัง</p>
    </div>
  )
  const one = sel.length === 1 ? sel[0] : null
  const upd = (fn: (p: Part) => Part) => scommit(mapParts(sget().doc, sel.filter((p) => !p.locked).map((p) => p.id), fn))
  const vec = (label: string, key: 'pos' | 'size' | 'rot', step: number) => (
    <div className="my-1.5">
      <div className="mb-0.5 text-xs text-neutral-600">{label}</div>
      <div className="grid grid-cols-3 gap-1">
        {[0, 1, 2].map((k) => {
          const v0 = sel[0][key][k], mixed = !sel.every((p) => p[key][k] === v0)
          return (
            <label key={k} className="flex items-center gap-1 text-[11px]"><span className={['text-red-500', 'text-green-600', 'text-blue-600'][k]}>{'XYZ'[k]}</span>
              <Num value={v0} mixed={mixed} step={step} onCommit={(n) => upd((p) => { const a = [...p[key]] as V3; a[k] = key === 'size' ? Math.max(0.05, n) : n; return { ...p, [key]: a } })} />
            </label>
          )
        })}
      </div>
    </div>
  )
  const common = <K extends keyof Part>(k: K) => (sel.every((p) => p[k] === sel[0][k]) ? sel[0][k] : undefined)
  return (
    <div className="flex-1 overflow-y-auto p-3">
      <div className="mb-1 text-xs font-semibold text-neutral-500">{one ? `คุณสมบัติ · ${one.id}` : `เลือก ${sel.length} ชิ้น`}</div>
      {one && (
        <>
          <input className="mb-1 w-full rounded-md border border-neutral-300 px-2 py-1 text-sm" value={one.name} onChange={(e) => sset((s) => ({ ...s, doc: mapParts(s.doc, [one.id], (p) => ({ ...p, name: e.target.value })) }))} onBlur={() => scommit({ ...sget().doc })} />
          <select className="mb-1 w-full rounded-md border border-neutral-300 px-2 py-1 text-sm" value={one.shape} onChange={(e) => upd((p) => ({ ...p, shape: e.target.value as Shape, param: p.param ?? DEFAULT_PARAM[e.target.value as Shape], profile: e.target.value === 'Prism' ? p.profile ?? [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]] : p.profile }))}>
            {SHAPES.filter((s) => s.key !== 'Mesh' || one.shape === 'Mesh').map((s) => <option key={s.key} value={s.key} disabled={s.key === 'Mesh'}>{s.icon} {s.label}</option>)}
          </select>
        </>
      )}
      {vec('ตำแหน่ง (studs)', 'pos', 0.5)}
      {vec('ขนาด (studs)', 'size', 0.5)}
      {vec('การหมุน (องศา · แบบ Orientation ของ Roblox)', 'rot', 15)}
      {one?.shape === 'Cylinder' && <p className="text-[11px] text-neutral-500">ทรงกระบอก: สูงตามแกน Y, เส้นผ่านศูนย์กลาง = ค่าที่น้อยกว่าระหว่าง X กับ Z (แบบ Roblox)</p>}
      {one?.shape === 'Ball' && <p className="text-[11px] text-neutral-500">ทรงกลม: ใช้ค่าที่น้อยที่สุดของ X/Y/Z (แบบ Roblox)</p>}
      {(one?.shape === 'Tube' || one?.shape === 'Arch') && (
        <label className="my-1.5 flex items-center gap-2 text-xs text-neutral-600">
          <span className="w-32">{one.shape === 'Tube' ? 'ความหนาผนังท่อ (studs)' : 'ความหนาขา/คานซุ้ม (studs)'}</span>
          <Num value={one.param ?? (one.shape === 'Tube' ? 1 : 2)} step={0.25} onCommit={(n) => upd((p) => ({ ...p, param: Math.max(0.05, n) }))} />
        </label>
      )}
      {one?.shape === 'Tube' && <p className="text-[11px] text-neutral-500">ท่อตั้งตามแกน Y · ทำวงแหวนหรือขอบ: ลดความสูง Y ให้บาง · ทำท่อนอน: หมุน X 90°</p>}
      {one?.shape === 'HalfCylinder' && <p className="text-[11px] text-neutral-500">หลังคาโค้ง: ยาวตามแกน Z · ตั้ง Y = ครึ่งหนึ่งของ X จะโค้งกลมพอดี</p>}
      {one?.shape === 'Arch' && <p className="text-[11px] text-neutral-500">ซุ้มโค้ง: กว้าง X · สูง Y · หนา Z — ช่องประตูโค้งอยู่ด้านล่าง</p>}
      {one?.shape === 'CornerWedge' && <p className="text-[11px] text-neutral-500">ลิ่มมุม: ยอดอยู่มุม +X / −Z (ขวา-หน้า) · ใช้คู่กับลิ่มทำหลังคาปั้นหยา หมุนทีละ 90° ด้วย R</p>}
      <div className="my-2 flex items-center gap-2">
        <input type="color" className="h-8 w-12 cursor-pointer rounded border border-neutral-300" value={(common('color') as string) ?? '#888888'} onChange={(e) => patchSel({ color: e.target.value })} />
        <select className="min-w-0 flex-1 rounded-md border border-neutral-300 px-2 py-1 text-sm" value={(common('material') as string) ?? ''} onChange={(e) => patchSel({ material: e.target.value })}>
          {common('material') === undefined && <option value="">หลายค่า</option>}
          {MATERIALS.map(([k, th]) => <option key={k} value={k}>{th} ({k})</option>)}
        </select>
      </div>
      <label className="my-1 flex items-center gap-2 text-xs text-neutral-600">ความโปร่งใส
        <input type="range" min={0} max={1} step={0.05} className="flex-1 accent-lumina" value={(common('transparency') as number) ?? 0} onChange={(e) => sset((s) => ({ ...s, doc: mapParts(s.doc, selected, (p) => ({ ...p, transparency: +e.target.value })) }))} onPointerUp={() => scommit({ ...sget().doc })} />
        <span className="w-8 text-right">{Math.round(((common('transparency') as number) ?? 0) * 100)}%</span>
      </label>
      <div className="my-1 flex gap-4 text-sm">
        <label className="flex items-center gap-1"><input type="checkbox" className="accent-lumina" checked={!!common('anchored')} onChange={(e) => patchSel({ anchored: e.target.checked })} />Anchored</label>
        <label className="flex items-center gap-1"><input type="checkbox" className="accent-lumina" checked={!!common('canCollide')} onChange={(e) => patchSel({ canCollide: e.target.checked })} />CanCollide</label>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {[['ทำสำเนา', () => duplicateSel()], ['วางบนพื้น', dropToGround], ['คัดลอก', copySel], ['ลบ', deleteSel]].map(([l, f]) => (
          <button key={l as string} onClick={f as () => void} className={`rounded-md border px-2.5 py-1 text-xs ${l === 'ลบ' ? 'border-red-200 text-red-600' : 'border-neutral-300 hover:bg-neutral-50'}`}>{l as string}</button>
        ))}
      </div>
    </div>
  )
}

// ---------------- หน้าต่าง ----------------
function Modal({ title, children, wide }: { title: string; children: ReactNode; wide?: boolean }) {
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) sui({ dialog: null }) }}>
      <div className={`max-h-[88vh] w-full overflow-y-auto rounded-xl bg-white p-5 shadow-xl ${wide ? 'max-w-3xl' : 'max-w-md'}`}>
        <div className="mb-3 flex items-center"><h2 className="flex-1 text-base font-semibold">{title}</h2><button className="rounded-md border border-neutral-300 px-3 py-1 text-sm" onClick={() => sui({ dialog: null })}>ปิด</button></div>
        {children}
      </div>
    </div>
  )
}

function BuildingList({ onPick, action }: { onPick: (id: string) => void; action: string }) {
  const [q, setQ] = useState('')
  const bs = get2d().doc.buildings
  const models = readModels()
  const list = bs.filter((b) => !q || (b.name + ' ' + b.id).toLowerCase().includes(q.toLowerCase()))
  return (
    <>
      <input autoFocus placeholder="ค้นหาชื่อหรือ id" className="mb-2 w-full rounded-md border border-neutral-300 px-2 py-1 text-sm" value={q} onChange={(e) => setQ(e.target.value)} />
      {bs.length === 0 && <p className="text-sm text-neutral-500">ผัง 2D ยังไม่มีตึก — ไปวาดที่หน้า "ผังเมือง" ก่อน</p>}
      <div className="max-h-80 overflow-y-auto rounded-md border border-neutral-200">
        {list.map((b) => (
          <button key={b.id} onClick={() => onPick(b.id)} className="flex w-full items-center gap-2 border-b border-neutral-100 px-3 py-1.5 text-left text-sm hover:bg-orange-50">
            <span className="w-10 text-xs text-neutral-400">{b.id}</span>
            <span className="flex-1 truncate">{b.name || <span className="text-neutral-400">(ไม่มีชื่อ)</span>}</span>
            <span className="text-xs text-neutral-500">↑{b.height}</span>
            {models[b.id] && <span title="มีโมเดล 3D แล้ว">🧊</span>}
            <span className="text-xs text-lumina-dark">{action}</span>
          </button>
        ))}
      </div>
    </>
  )
}

function Open2D() {
  const [mode, setMode] = useState<'solid' | 'floors'>('solid')
  const pick = (id: string) => {
    const b = get2d().doc.buildings.find((x) => x.id === id)!
    const exist = readModels()[id]
    sui({ dialog: null })
    if (exist && confirm(`ตึกนี้มีโมเดล 3D อยู่แล้ว — กด OK เพื่อเปิดโมเดลเดิม, Cancel เพื่อสร้างใหม่จากผัง (ทับของเดิม)`)) { openBuilding(id); return }
    saveIfDirty()
    sload(partsFromBuilding(b, mode, get2d().doc.settings.floorHeight))
    if (exist) saveNow() // แทนที่ของเดิม
    stoast(`สร้างจากผัง: ${b.name || b.id} — จะบันทึกเป็นโมเดลเมื่อเริ่มแก้`)
    setTimeout(() => window.dispatchEvent(new CustomEvent('nls-focus', { detail: true })), 50)
  }
  return (
    <Modal title="🗺 เปิดตึกจากผัง 2D">
      <div className="mb-2 flex gap-2 text-sm">
        <label className="flex items-center gap-1"><input type="radio" checked={mode === 'solid'} onChange={() => setMode('solid')} />ก้อนเดียว</label>
        <label className="flex items-center gap-1"><input type="radio" checked={mode === 'floors'} onChange={() => setMode('floors')} />แยกพื้นทุกชั้น + ผนังกระจกร่าง</label>
      </div>
      <BuildingList onPick={pick} action="เปิด" />
      <p className="mt-2 text-xs text-neutral-500">โมเดลจะผูกกับตึกนั้น บันทึกอัตโนมัติ และใช้แทนก้อนตึกเวลาส่งออกทั้งเมือง</p>
    </Modal>
  )
}

function Place() {
  const doc = useS((s) => s.doc)
  const [syncH, setSyncH] = useState(true)
  const pick = (id: string) => {
    const models = readModels()
    if (models[id] && doc.link?.buildingId !== id && !confirm('ตึกนี้มีโมเดลอยู่แล้ว จะแทนที่ไหม?')) return
    const bb = get2d().doc.buildings.find((x) => x.id === id)
    const linkedDoc: StudioDoc = { ...doc, link: { buildingId: id, footprint: bb ? footprintKey(bb.points) : undefined } }
    sset((s) => ({ ...s, doc: linkedDoc }))
    saveNow()
    if (syncH) {
      const h = Math.round(modelHeight(linkedDoc) * 100) / 100
      if (h > 0) commit2d(mapBuildings(get2d().doc, [id], (b) => ({ ...b, height: h })))
    }
    sui({ dialog: null })
    const b = get2d().doc.buildings.find((x) => x.id === id)
    stoast(`วางลงตึก ${b?.name || id} แล้ว 🧊`)
  }
  return (
    <Modal title="📍 วางโมเดลนี้ลงตึกในผัง">
      <p className="mb-2 text-xs leading-5 text-neutral-500">จุด (0,0,0) ของโมเดลจะไปอยู่ที่กึ่งกลางตึกที่เลือก ตอนส่งออก "ทั้งเมือง .rbxmx" จากหน้าผังเมือง โมเดลนี้จะถูกใช้แทนก้อนตึก</p>
      <label className="mb-2 flex items-center gap-1.5 text-sm"><input type="checkbox" className="accent-lumina" checked={syncH} onChange={(e) => setSyncH(e.target.checked)} />ปรับความสูงตึกในผังให้เท่าโมเดล ({Math.round(modelHeight(doc) * 10) / 10} studs)</label>
      <BuildingList onPick={pick} action="วาง" />
    </Modal>
  )
}

function Stairs() {
  const [w, setW] = useState('8'), [h, setH] = useState('12'), [n, setN] = useState('12'), [run, setRun] = useState('2')
  const f = (v: string, d: number) => { const x = parseFloat(v); return isFinite(x) && x > 0 ? x : d }
  const row = (label: string, v: string, set: (s: string) => void) => (
    <label className="my-1.5 flex items-center gap-2 text-sm"><span className="w-36 text-neutral-600">{label}</span><input type="number" className="w-24 rounded-md border border-neutral-300 px-2 py-1" value={v} onChange={(e) => set(e.target.value)} /></label>
  )
  return (
    <Modal title="▤ สร้างบันได">
      {row('ความกว้าง (studs)', w, setW)}
      {row('ความสูงรวม (studs)', h, setH)}
      {row('จำนวนขั้น', n, setN)}
      {row('ความลึกต่อขั้น (studs)', run, setRun)}
      <p className="text-xs text-neutral-500">สูงขั้นละ {Math.round((f(h, 12) / Math.round(f(n, 12))) * 100) / 100} studs · ยาวรวม {Math.round(f(run, 2) * Math.round(f(n, 12)) * 100) / 100} studs · ขึ้นไปทางทิศเหนือ (−Z) เริ่มที่จุดกลางจอ</p>
      <div className="mt-3 flex justify-end"><button className="rounded-md bg-lumina px-4 py-1.5 text-sm font-semibold text-white" onClick={() => { addStairs(f(w, 8), f(h, 12), Math.max(1, Math.min(200, Math.round(f(n, 12)))), f(run, 2), targetPoint()); sui({ dialog: null }) }}>สร้าง</button></div>
    </Modal>
  )
}

function AddMenu() {
  return (
    <Modal title="เพิ่มรูปทรง (Shift+A)">
      <p className="mb-2 text-xs text-neutral-500">ชิ้นใหม่จะวางที่กลางจอบนพื้น · ลิ่มมุม/พีระมิดส่งออกเป็น CornerWedge ของ Roblox · กรวยส่งออกเป็นทรงกระบอกซ้อนเป็นชั้น · ครึ่งทรงกระบอก/ซุ้ม/ท่อ ส่งออกเป็น WedgePart ต่อกัน</p>
      <div className="grid grid-cols-2 gap-2">
        {SHAPES.filter((s) => s.key !== 'Mesh').map((s) => <button key={s.key} className="rounded-md border border-neutral-300 px-3 py-2 text-left text-sm hover:border-lumina hover:bg-orange-50" onClick={() => { addShape(s.key, targetPoint()); sui({ dialog: null }) }}>{s.icon} {s.label}</button>)}
        <button className="rounded-md border border-neutral-300 px-3 py-2 text-left text-sm hover:border-lumina hover:bg-orange-50" onClick={() => sui({ dialog: 'stairs' })}>▤ บันได…</button>
      </div>
    </Modal>
  )
}

const HELP: [string, [string, string][]][] = [
  ['มุมมอง', [['คลิกขวาลาก / Alt+ลาก', 'หมุนมุมมอง'], ['คลิกกลางลาก / Space+ลาก', 'เลื่อน'], ['ล้อเมาส์', 'ซูมเข้าหาจุดที่ชี้'], ['Numpad 7 / 1 / 3 / 9', 'มองจากบน / หน้า / ขวา / หลัง'], ['Numpad 5', 'สลับมุมมองไม่มีระยะลึก'], ['F / Numpad .', 'โฟกัสชิ้นที่เลือก'], ['Home', 'ดูทั้งหมด']]],
  ['แบบ Blender', [['G', 'ย้ายตามเมาส์ (แล้วกด X/Y/Z ล็อกแกน)'], ['R', 'หมุน (ค่าเริ่ม = แกน Y, กด X/Y/Z เปลี่ยน)'], ['S', 'ย่อ/ขยาย (X/Y/Z = เฉพาะแกน)'], ['คลิก / Enter', 'ยืนยัน'], ['คลิกขวา / Esc', 'ยกเลิก'], ['Shift+D', 'ทำสำเนาแล้วย้ายทันที'], ['Shift+A', 'เมนูเพิ่มชิ้น'], ['H / Alt+H', 'ซ่อน / แสดงทั้งหมด']]],
  ['วาดแล้วดึง', [['5 / 6 / 7', 'วาดสี่เหลี่ยม / วงกลม / หลายเหลี่ยม บนพื้นหรือบนหลังคา'], ['5 บนหน้าบล็อก', 'วาดบนผนัง/หลังคาบล็อก: ดึงออก = ต่อเติม · ดันเข้า = เจาะรู/ช่องเว้า'], ['คลิก → ขยับเมาส์ขึ้น', 'ดึงให้สูง แล้วคลิกเพื่อสร้าง'], ['พิมพ์ตัวเลข + Enter', 'กำหนดความสูงตรง ๆ'], ['Esc / คลิกขวา', 'ยกเลิก (Esc อีกครั้ง = ออกจากเครื่องมือ)']]],
  ['ตัวจับ', [['1 / 2 / 3 / 4', 'ย้าย / หมุน / ย่อขยาย / ดึงหน้า'], ['T', 'แกนโลก ↔ แกนของชิ้น'], ['Shift (ค้าง)', 'ปิด snap ชั่วคราว'], ['ลูกศร / PageUp·Down', 'ขยับ X·Z / Y ตามระยะ snap (Shift ×10)']]],
  ['แก้ไขและไฟล์', [['Ctrl+C / X / V', 'คัดลอก / ตัด / วาง'], ['Ctrl+D', 'ทำสำเนา'], ['Ctrl+A', 'เลือกทั้งหมด'], ['Delete', 'ลบ'], ['Ctrl+Z / Ctrl+Y', 'ย้อน / ทำซ้ำ'], ['Ctrl+S', 'บันทึกทันที'], ['?', 'หน้านี้']]],
]
function Help() {
  return (
    <Modal title="คีย์ลัดหน้า 3D" wide>
      <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
        {HELP.map(([t, rows]) => (
          <div key={t}><h3 className="mb-1 text-xs font-semibold text-neutral-500">{t}</h3>
            <table className="w-full text-sm"><tbody>{rows.map(([k, d]) => <tr key={k} className="border-b border-neutral-100"><td className="py-1 pr-2 whitespace-nowrap"><kbd className="rounded border border-neutral-300 bg-neutral-50 px-1.5 text-xs">{k}</kbd></td><td className="py-1">{d}</td></tr>)}</tbody></table>
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-neutral-500">ส่งออก .rbxmx → ลากไฟล์ใส่หน้าต่าง Roblox Studio ได้เลย (ชิ้นเป็น Part จริง แก้สี/วัสดุต่อได้) · .glb/.obj ใช้ 1 หน่วย = 1 stud</p>
    </Modal>
  )
}
