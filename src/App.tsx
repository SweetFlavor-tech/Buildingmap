import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import Canvas from './Canvas'
import Panel from './Panel'
import { commit, getState, loadDoc, redo, setState, setUI, undo, useStore } from './store'
import type { SnapStep, Tool } from './types'
import { clearDraft, downloadText, fromJSON, readDraft, saveDraft, toExportJSON } from './io'
import type { Draft } from './io'
import { AUTOSAVE_MS } from './constants'

const TOOLS: { key: Tool; label: string; icon: string; kbd: string }[] = [
  { key: 'select', label: 'เลือก', icon: '↖', kbd: 'V' },
  { key: 'polygon', label: 'หลายเหลี่ยม', icon: '⬠', kbd: 'P' },
  { key: 'rect', label: 'สี่เหลี่ยม', icon: '▭', kbd: 'R' },
  { key: 'circle', label: 'วงกลม', icon: '○', kbd: 'C' },
]

function TB({ children, onClick, on, title, disabled }: { children: ReactNode; onClick: () => void; on?: boolean; title?: string; disabled?: boolean }) {
  return (
    <button title={title} disabled={disabled} onClick={onClick}
      className={`flex h-8 items-center gap-1 rounded-md border px-2.5 text-sm whitespace-nowrap disabled:opacity-40 ${on ? 'border-lumina bg-orange-50 text-lumina-dark' : 'border-neutral-300 bg-white hover:bg-neutral-50'}`}>
      {children}
    </button>
  )
}

export default function App() {
  const ui = useStore((s) => s.ui)
  const past = useStore((s) => s.past.length)
  const future = useStore((s) => s.future.length)
  const savedAt = useStore((s) => s.savedAt)
  const dirty = useStore((s) => s.dirty)
  const toastV = useStore((s) => s.toast)
  const [pending, setPending] = useState<Draft | null>(() => {
    const d = readDraft()
    return d && d.doc.buildings.length ? d : null
  })
  const pendingRef = useRef(pending)
  pendingRef.current = pending
  const fileRef = useRef<HTMLInputElement>(null)
  const [showToast, setShowToast] = useState(false)

  // บันทึกอัตโนมัติทุก 10 วินาที (ถ้ามีการแก้) + ตอนปิดหน้า
  useEffect(() => {
    const save = () => {
      if (pendingRef.current || !getState().dirty) return
      const t = saveDraft()
      setState((s) => (t ? { ...s, dirty: false, savedAt: t } : s))
    }
    const id = setInterval(save, AUTOSAVE_MS)
    window.addEventListener('beforeunload', save)
    return () => { clearInterval(id); window.removeEventListener('beforeunload', save) }
  }, [])
  useEffect(() => {
    if (!toastV) return
    setShowToast(true)
    const t = setTimeout(() => setShowToast(false), 2200)
    return () => clearTimeout(t)
  }, [toastV])

  const restore = () => {
    if (!pending) return
    loadDoc(pending.doc)
    if (pending.ui) setUI({ grid: pending.ui.grid !== false, snap: ([0, 1, 5, 10].includes(pending.ui.snap) ? pending.ui.snap : 5) as SnapStep, heightUnit: pending.ui.heightUnit === 'floors' ? 'floors' : 'studs' })
    setState((s) => ({ ...s, savedAt: pending.savedAt }))
    setPending(null)
    window.dispatchEvent(new Event('nl-fit'))
  }
  const discard = () => { clearDraft(); setPending(null) }

  const exportText = () => JSON.stringify(toExportJSON(getState().doc), null, 2)
  const say = (msg: string) => setState((s) => ({ ...s, toast: { msg, t: Date.now() } }))
  const onExport = () => { downloadText(exportText(), `neolumina-blockout-${new Date().toISOString().slice(0, 10)}.json`); say('ส่งออก JSON แล้ว') }
  const onCopy = async () => {
    try { await navigator.clipboard.writeText(exportText()); say('คัดลอก JSON ไปคลิปบอร์ดแล้ว') }
    catch { say('คัดลอกไม่ได้ (เบราว์เซอร์ไม่อนุญาต) — ใช้ปุ่มส่งออกแทน') }
  }
  const onImport = (f: File) => {
    const rd = new FileReader()
    rd.onload = () => {
      try {
        const doc = fromJSON(JSON.parse(String(rd.result)))
        loadDoc(doc)
        setPending(null)
        setState((s) => ({ ...s, dirty: true }))
        window.dispatchEvent(new Event('nl-fit'))
        say(`นำเข้าแล้ว ${doc.buildings.length} ตึก`)
      } catch (e) {
        say('นำเข้าไม่สำเร็จ: ' + (e as Error).message)
      }
    }
    rd.readAsText(f)
  }
  const fmtTime = (t: number) => new Date(t).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' })

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-12 shrink-0 items-center gap-1.5 overflow-x-auto border-b border-neutral-300 bg-white px-3">
        <div className="mr-2 flex items-center gap-1.5 font-bold tracking-wide whitespace-nowrap">
          <span className="inline-block h-4 w-4 rotate-45 bg-lumina" />NEO LUMINA <span className="hidden font-normal text-neutral-500 2xl:inline">Block Editor</span>
        </div>
        {TOOLS.map((t) => (
          <TB key={t.key} on={ui.tool === t.key} title={`${t.key === 'select' ? t.label : 'ตึก' + t.label} (${t.kbd})`} onClick={() => setUI({ tool: t.key })}>
            <span className="text-base leading-none">{t.icon}</span>{t.label}<kbd className="ml-0.5 text-[10px] text-neutral-400">{t.kbd}</kbd>
          </TB>
        ))}
        <span className="mx-0.5 h-6 w-px shrink-0 bg-neutral-300" />
        <TB title="ย้อนกลับ (Ctrl+Z)" disabled={!past} onClick={undo}>↶<span className="hidden 2xl:inline"> ย้อน</span></TB>
        <TB title="ทำซ้ำ (Ctrl+Y)" disabled={!future} onClick={redo}>↷<span className="hidden 2xl:inline"> ทำซ้ำ</span></TB>
        <span className="mx-0.5 h-6 w-px shrink-0 bg-neutral-300" />
        <TB on={ui.grid} title="เปิด/ปิดตาราง" onClick={() => setUI({ grid: !ui.grid })}>▦ กริด</TB>
        <div className={`flex h-8 items-center overflow-hidden rounded-md border text-sm whitespace-nowrap ${ui.snapOn ? 'border-lumina bg-orange-50' : 'border-neutral-300 bg-white'}`}>
          <button className={`h-full px-2 ${ui.snapOn ? 'text-lumina-dark' : 'text-neutral-400 line-through'}`} title="เปิด/ปิด snap ทั้งหมด (N) — กด Alt ค้างเพื่อปิดชั่วคราว" onClick={() => setUI({ snapOn: !ui.snapOn })}>
            🧲<span className="hidden 2xl:inline"> snap</span>{!ui.snapOn && <span className="ml-0.5 no-underline">ปิด</span>}
          </button>
          {ui.snapOn && (
            <select className="h-full border-l border-orange-200 bg-transparent px-1 outline-none" title="ระยะยึดกริด (studs)" value={ui.snap} onChange={(e) => setUI({ snap: +e.target.value as SnapStep })}>
              <option value={0}>กริดปิด</option><option value={1}>1</option><option value={5}>5</option><option value={10}>10</option>
            </select>
          )}
        </div>
        <TB title="ดูทั้งแผนที่ (F)" onClick={() => window.dispatchEvent(new Event('nl-fit'))}>⤢</TB>
        <TB title="ตั้งค่า" onClick={() => setUI({ showSettings: true })}>⚙️</TB>
        <span className="flex-1" />
        <span className="mr-1 hidden text-xs whitespace-nowrap text-neutral-500 2xl:inline">{savedAt ? `บันทึก ${fmtTime(savedAt)}${dirty ? ' •' : ''}` : dirty ? 'ยังไม่ได้บันทึก' : ''}</span>
        <TB title="นำเข้าไฟล์ JSON" onClick={() => fileRef.current?.click()}>⬆ นำเข้า</TB>
        <TB title="คัดลอก JSON ไปคลิปบอร์ด" onClick={onCopy}>📋 คัดลอก</TB>
        <button onClick={onExport} className="flex h-8 items-center rounded-md bg-lumina px-3 text-sm font-semibold whitespace-nowrap text-white hover:bg-lumina-dark">⬇ ส่งออก JSON</button>
        <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) onImport(f); e.target.value = '' }} />
      </header>

      {pending && (
        <div className="flex items-center gap-3 border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm">
          <span>พบงานที่ค้างไว้ ({pending.doc.buildings.length} ตึก · บันทึกเมื่อ {new Date(pending.savedAt).toLocaleString('th-TH')}) — กู้คืนไหม?</span>
          <button onClick={restore} className="rounded-md bg-lumina px-3 py-1 font-semibold text-white">กู้คืนงาน</button>
          <button onClick={discard} className="rounded-md border border-neutral-300 bg-white px-3 py-1">ทิ้ง เริ่มใหม่</button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <Canvas />
        <Panel />
      </div>

      <div className={`pointer-events-none fixed top-16 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-neutral-800 px-4 py-2 text-sm text-white shadow-lg transition-opacity ${showToast ? 'opacity-95' : 'opacity-0'}`}>{toastV?.msg}</div>
      {ui.showSettings && <SettingsModal />}
    </div>
  )
}

function SettingsModal() {
  const doc = useStore((s) => s.doc)
  const [w, setW] = useState(String(doc.size.w))
  const [h, setH] = useState(String(doc.size.h))
  const apply = () => {
    const nw = parseFloat(w), nh = parseFloat(h)
    if (!(nw >= 100 && nh >= 100 && nw <= 50000 && nh <= 50000)) return
    if (nw !== doc.size.w || nh !== doc.size.h) commit({ ...getState().doc, size: { w: nw, h: nh } })
    setUI({ showSettings: false })
    window.dispatchEvent(new Event('nl-fit'))
  }
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) setUI({ showSettings: false }) }}>
      <div className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl">
        <h2 className="mb-3 text-base font-semibold">ตั้งค่าแผนที่</h2>
        <div className="grid grid-cols-2 gap-3">
          <label className="text-xs text-neutral-600">กว้าง (studs, แกน X)<input type="number" min={100} className="mt-1 w-full rounded-md border border-neutral-300 px-2 py-1 text-sm" value={w} onChange={(e) => setW(e.target.value)} /></label>
          <label className="text-xs text-neutral-600">ยาว (studs, แกน Z)<input type="number" min={100} className="mt-1 w-full rounded-md border border-neutral-300 px-2 py-1 text-sm" value={h} onChange={(e) => setH(e.target.value)} /></label>
        </div>
        <p className="mt-2 text-xs leading-5 text-neutral-500">(0,0) อยู่กลางแผนที่ · +X = ตะวันออก · +Z = ใต้ · 1 stud = 0.28 ม.<br />ค่าความสูงต่อชั้น / ระยะกระโดด / ความสูงปีน แก้ได้ในแผงขวาตอนไม่ได้เลือกตึก</p>
        <div className="mt-4 flex justify-end gap-2">
          <button className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm" onClick={() => setUI({ showSettings: false })}>ยกเลิก</button>
          <button className="rounded-md bg-lumina px-3 py-1.5 text-sm font-semibold text-white" onClick={apply}>ตกลง</button>
        </div>
      </div>
    </div>
  )
}
