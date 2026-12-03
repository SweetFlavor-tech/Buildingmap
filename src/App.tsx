import { useEffect, useRef, useState } from 'react'
import type { MouseEvent as RMouseEvent, ReactNode } from 'react'
import Canvas from './Canvas'
import Studio from './studio/Studio'
import World from './world/World'
import { loadAssets } from './studio/assets'
import { readModels, saveIfDirty as saveStudio } from './studio/store'
import { buildingParts, objectParts } from './world/util'
import { toRbxmx } from './studio/export'
import { canLinkGame, writeToGame } from './gamelink'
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
  { key: 'pen', label: 'Pen', icon: '✒', kbd: 'B' },
  { key: 'cut', label: 'ตัดช่องทาง', icon: '✂', kbd: 'S' },
]

function TB({ children, onClick, on, title, disabled }: { children: ReactNode; onClick: (e: RMouseEvent) => void; on?: boolean; title?: string; disabled?: boolean }) {
  return (
    <button title={title} disabled={disabled} onClick={onClick}
      className={`flex h-8 items-center gap-1 rounded-md border px-2.5 text-sm whitespace-nowrap disabled:opacity-40 ${on ? 'border-lumina bg-orange-50 text-lumina-dark' : 'border-neutral-300 bg-white hover:bg-neutral-50'}`}>
      {children}
    </button>
  )
}

type Route = 'map' | 'studio' | 'world'
const routeOf = (h: string): Route => (h.startsWith('#/studio') ? 'studio' : h.startsWith('#/world') ? 'world' : 'map')
function TopNav({ route }: { route: Route }) {
  const tab = (r: Route, label: string) => (
    <a href={r === 'map' ? '#/' : '#/' + r} onClick={() => { if (route === 'studio') saveStudio() }}
      className={`flex h-full items-center border-b-2 px-3 text-sm ${route === r ? 'border-lumina font-semibold text-neutral-900' : 'border-transparent text-neutral-500 hover:text-neutral-800'}`}>{label}</a>
  )
  return (
    <nav className="flex h-9 shrink-0 items-stretch gap-1 border-b border-neutral-300 bg-neutral-50 px-3">
      <div className="mr-3 flex items-center gap-1.5 text-sm font-bold tracking-wide whitespace-nowrap"><span className="inline-block h-3.5 w-3.5 rotate-45 bg-lumina" />NEO LUMINA</div>
      {tab('map', '🗺 ผังเมือง')}
      {tab('world', '🌆 แมพ 3D')}
      {tab('studio', '🧊 ออกแบบตึก 3D')}
    </nav>
  )
}

export default function App() {
  const [route, setRoute] = useState<Route>(() => routeOf(window.location.hash))
  useEffect(() => { loadAssets() }, [])
  useEffect(() => {
    const on = () => setRoute(routeOf(window.location.hash))
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  const ui = useStore((s) => s.ui)
  const past = useStore((s) => s.past.length)
  const future = useStore((s) => s.future.length)
  const savedAt = useStore((s) => s.savedAt)
  const dirty = useStore((s) => s.dirty)
  const toastV = useStore((s) => s.toast)
  const [pending, setPending] = useState<Draft | null>(() => {
    const d = readDraft()
    return d && (d.doc.buildings.length || d.doc.objects.length) ? d : null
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
    const saveNow = () => {
      if (pendingRef.current) { setState((s) => ({ ...s, toast: { msg: 'กู้คืนหรือทิ้งงานค้างก่อน (แถบสีเหลือง)', t: Date.now() } })); return }
      const t = saveDraft()
      setState((s) => (t ? { ...s, dirty: false, savedAt: t, toast: { msg: '💾 บันทึกแล้ว', t: Date.now() } } : { ...s, toast: { msg: 'บันทึกไม่สำเร็จ', t: Date.now() } }))
    }
    const exp = () => exportRef.current()
    window.addEventListener('beforeunload', save)
    window.addEventListener('nl-save', saveNow)
    window.addEventListener('nl-export', exp)
    return () => { clearInterval(id); window.removeEventListener('beforeunload', save); window.removeEventListener('nl-save', saveNow); window.removeEventListener('nl-export', exp) }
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
  const exportRef = useRef(() => {})
  const onExport = () => { downloadText(exportText(), `neolumina-blockout-${new Date().toISOString().slice(0, 10)}.json`); say('ส่งออก JSON แล้ว') }
  exportRef.current = onExport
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

  const buildCity = () => {
    const d = getState().doc
    const models = readModels()
    const vis = d.buildings.filter((b) => !b.hidden)
    const list = vis.map((b) => ({ name: (b.name || b.id) + (models[b.id] ? '' : ' (blockout)'), parts: buildingParts(b, models, d.settings.floorHeight) }))
    for (const o of d.objects) list.push({ name: o.name, parts: objectParts(o) })
    if (!list.length) { say('ผังยังไม่มีตึก'); return null }
    const nm = vis.filter((b) => models[b.id]).length
    const info = `${vis.length} ตึก (ใช้โมเดล 3D ${nm} ตึก)${d.objects.length ? ` + วัตถุ ${d.objects.length} ชิ้น` : ''}`
    return { text: toRbxmx(list, 'NEO LUMINA City'), info }
  }
  const exportCity = () => {
    const c = buildCity(); if (!c) return
    downloadText(c.text, `neolumina-city-${new Date().toISOString().slice(0, 10)}.rbxmx`, 'application/xml')
    say(`ส่งออกทั้งเมือง ${c.info} — ลากไฟล์ใส่ Roblox Studio ได้เลย`)
  }
  const sendToGame = async (repick: boolean) => {
    const c = buildCity(); if (!c) return
    try {
      const name = await writeToGame(c.text, repick)
      if (name) say(`ส่งเข้าเกมแล้ว → ${name} · ${c.info} (ถ้า rojo serve เปิดอยู่ Studio จะอัปเดตเอง)`)
    } catch (e) { say('ส่งเข้าเกมไม่สำเร็จ: ' + (e as Error).message) }
  }

  const pendingBanner = (
    <>
      {pending && (
        <div className="flex items-center gap-3 border-b border-amber-300 bg-amber-50 px-4 py-2 text-sm">
          <span>พบงานที่ค้างไว้ ({pending.doc.buildings.length} ตึก{pending.doc.objects.length ? ` · วัตถุ 3D ${pending.doc.objects.length} ชิ้น` : ''} · บันทึกเมื่อ {new Date(pending.savedAt).toLocaleString('th-TH')}) — กู้คืนไหม?</span>
          <button onClick={restore} className="rounded-md bg-lumina px-3 py-1 font-semibold text-white">กู้คืนงาน</button>
          <button onClick={discard} className="rounded-md border border-neutral-300 bg-white px-3 py-1">ทิ้ง เริ่มใหม่</button>
        </div>
      )}
    </>
  )

  if (route === 'studio' || route === 'world') return (
    <div className="flex h-full flex-col">
      <TopNav route={route} />
      {pendingBanner}
      {route === 'studio' ? <Studio /> : <World />}
    </div>
  )

  return (
    <div className="flex h-full flex-col">
      <TopNav route={route} />
      <header className="flex h-12 shrink-0 items-center gap-1.5 overflow-x-auto border-b border-neutral-300 bg-white px-3">
        {TOOLS.map((t) => (
          <TB key={t.key} on={ui.tool === t.key} title={`${t.key === 'select' || t.key === 'pen' || t.key === 'cut' ? t.label : 'ตึก' + t.label} (${t.kbd})`} onClick={() => setUI({ tool: t.key })}>
            <span className="text-base leading-none">{t.icon}</span><span className="hidden 2xl:inline">{t.label}</span><kbd className="ml-0.5 text-[10px] text-neutral-400">{t.kbd}</kbd>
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
        <TB title="คีย์ลัดทั้งหมด (?)" onClick={() => setUI({ showHelp: true })}>⌨️</TB>
        <span className="flex-1" />
        <span className="mr-1 hidden text-xs whitespace-nowrap text-neutral-500 2xl:inline">{savedAt ? `บันทึก ${fmtTime(savedAt)}${dirty ? ' •' : ''}` : dirty ? 'ยังไม่ได้บันทึก' : ''}</span>
        <TB title="นำเข้าไฟล์ JSON" onClick={() => fileRef.current?.click()}>⬆ นำเข้า</TB>
        <TB title="คัดลอก JSON ไปคลิปบอร์ด" onClick={onCopy}>📋 คัดลอก</TB>
        {canLinkGame() && <TB title="ส่งเมืองเข้าโปรเจกต์เกม (neolumina/src/map/City.rbxmx) — ครั้งแรกให้เลือกไฟล์ ครั้งต่อไปเขียนทับทันที · Shift+คลิก = เลือกไฟล์ใหม่" onClick={(e) => sendToGame(e.shiftKey)}>🔗 ส่งเข้าเกม</TB>}
        <TB title="ส่งออกทั้งเมืองเป็นไฟล์ Roblox (.rbxmx) — ตึกที่มีโมเดล 3D จะใช้โมเดล ที่เหลือเป็นก้อน blockout" onClick={exportCity}>🟧 .rbxmx</TB>
        <button onClick={onExport} className="flex h-8 items-center rounded-md bg-lumina px-3 text-sm font-semibold whitespace-nowrap text-white hover:bg-lumina-dark">⬇ ส่งออก JSON</button>
        <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) onImport(f); e.target.value = '' }} />
      </header>

      {pendingBanner}

      <div className="flex min-h-0 flex-1">
        <Canvas />
        <Panel />
      </div>

      <div className={`pointer-events-none fixed top-16 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-neutral-800 px-4 py-2 text-sm text-white shadow-lg transition-opacity ${showToast ? 'opacity-95' : 'opacity-0'}`}>{toastV?.msg}</div>
      {ui.showSettings && <SettingsModal />}
      {ui.showHelp && <HelpModal />}
    </div>
  )
}

function RulerSettings() {
  const reach = useStore((s) => s.ui.rulerReach)
  const tol = useStore((s) => s.ui.rulerTol)
  return (
    <div className="mt-4 rounded-md border border-neutral-200 p-3">
      <div className="mb-2 text-xs font-semibold text-neutral-700">📏 ไม้บรรทัด (กด Shift ค้างตอนลาก)</div>
      <label className="flex items-center gap-2 text-xs text-neutral-600" title="เทียบเฉพาะตึก/จุดที่อยู่ใกล้ในระยะนี้บนจอ">ระยะเทียบ
        <input type="range" min={40} max={1000} step={20} value={reach} className="flex-1 accent-orange-500" onChange={(e) => setUI({ rulerReach: +e.target.value })} />
        <span className="w-16 text-right">{reach >= 1000 ? 'ทั้งจอ' : `${reach} px`}</span>
      </label>
      <label className="mt-1.5 flex items-center gap-2 text-xs text-neutral-600" title="ห่างแนวไม่เกินเท่านี้ถึงจะดูด">แรงดูด
        <input type="range" min={3} max={30} step={1} value={tol} className="flex-1 accent-orange-500" onChange={(e) => setUI({ rulerTol: +e.target.value })} />
        <span className="w-16 text-right">{tol} px</span>
      </label>
      <div className="mt-1.5 flex items-center gap-1.5 text-xs">
        <span className="text-neutral-500">ค่าสำเร็จรูป</span>
        {([['ใกล้', 120, 8], ['ปกติ', 220, 10], ['ไกล', 500, 14]] as const).map(([l, r, t]) => (
          <button key={l} className={`rounded border px-2 py-0.5 ${reach === r && tol === t ? 'border-lumina bg-orange-50' : 'border-neutral-300'}`} onClick={() => setUI({ rulerReach: r, rulerTol: t })}>{l}</button>
        ))}
      </div>
      <p className="mt-1.5 text-[11px] leading-4 text-neutral-500">คิดเป็นพิกเซลบนจอ — ซูมออกจะเทียบได้ไกลขึ้นตามไปด้วย · ปรับแล้วมีผลทันที</p>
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
        <RulerSettings />
        <p className="mt-2 text-xs leading-5 text-neutral-500">(0,0) อยู่กลางแผนที่ · +X = ตะวันออก · +Z = ใต้ · 1 stud = 0.28 ม.<br />ค่าความสูงต่อชั้น / ระยะกระโดด / ความสูงปีน แก้ได้ในแผงขวาตอนไม่ได้เลือกตึก</p>
        <div className="mt-4 flex justify-end gap-2">
          <button className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm" onClick={() => setUI({ showSettings: false })}>ยกเลิก</button>
          <button className="rounded-md bg-lumina px-3 py-1.5 text-sm font-semibold text-white" onClick={apply}>ตกลง</button>
        </div>
      </div>
    </div>
  )
}

const KEYS: [string, [string, string][]][] = [
  ['เครื่องมือ', [['V', 'เลือก'], ['P', 'ตึกหลายเหลี่ยม'], ['R', 'ตึกสี่เหลี่ยม'], ['C', 'ตึกวงกลม (Shift = วงรี)'], ['B', 'Pen — คลิก = มุม, คลิกค้างลาก = โค้ง'], ['S', 'ตัดช่องทาง — เลือกตึกก่อน แล้วลากเส้นผ่าน (Shift = เส้นตรง)'], ['N', 'เปิด/ปิด snap ทั้งหมด'], ['Alt (ค้าง)', 'ปิด snap ชั่วคราว'], ['Shift (ค้าง)', 'ล็อกมุมทีละ 15° · ตอนลากย้ายตึก/ลากจุดยอด = ไม้บรรทัด เรียงแนวกับตึกอื่น'], ['Ctrl (ค้าง) ตอนลากจุดยอด', 'บังคับมุมนั้นเป็น 90°']]],
  ['แก้ไข', [['Ctrl+C / X / V', 'คัดลอก / ตัด / วาง (วางที่ตำแหน่งเมาส์)'], ['Ctrl+Shift+V', 'วางที่ตำแหน่งเดิม'], ['Ctrl+D', 'ทำสำเนา'], ['Ctrl+G / Ctrl+Shift+G', 'จัดกลุ่ม / เลิกกลุ่ม (ดับเบิลคลิก = แก้ทีละตึกในกลุ่ม)'], ['Ctrl+A', 'เลือกทั้งหมด'], ['Delete', 'ลบ (หรือลบจุดยอดที่เลือก)'], ['Ctrl+Z', 'ย้อนกลับ (ระหว่างวาด = ลบจุดล่าสุด)'], ['Ctrl+Y / Ctrl+Shift+Z', 'ทำซ้ำ'], ['Esc', 'ยกเลิกการวาด / ยกเลิกการเลือก']]],
  ['จัดการชิ้นที่เลือก', [['ลูกศร', 'ขยับตามระยะ snap (Shift = ×10)'], ['[ / ]', 'หมุน −15° / +15° (Shift = 90°)'], ['Shift+H / Shift+V', 'สะท้อน ซ้าย↔ขวา / บน↕ล่าง'], ['PageUp / PageDown', 'สูงขึ้น/ลดลง 1 ชั้น (Shift = 5 ชั้น)'], ['Ctrl+] / Ctrl+[', 'ขึ้นบนสุด / ลงล่างสุด'], ['Ctrl+Shift+L', 'ล็อก / ปลดล็อก'], ['Ctrl+Shift+H', 'ซ่อน / แสดง']]],
  ['มุมมองและไฟล์', [['ล้อเมาส์ · + / −', 'ซูม'], ['Space+ลาก · คลิกกลาง/ขวาลาก', 'เลื่อนแผนที่'], ['F · Shift+1 · Ctrl+0', 'ดูทั้งแผนที่'], ['Shift+2', 'ซูมไปที่ชิ้นที่เลือก'], ['Ctrl+S', 'บันทึกทันที'], ['Ctrl+Shift+S', 'ส่งออก JSON'], ['? · F1', 'หน้านี้']]],
]

function HelpModal() {
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/30 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) setUI({ showHelp: false }) }}>
      <div className="max-h-[88vh] w-full max-w-3xl overflow-y-auto rounded-xl bg-white p-5 shadow-xl">
        <div className="mb-3 flex items-center"><h2 className="flex-1 text-base font-semibold">คีย์ลัด</h2><button className="rounded-md border border-neutral-300 px-3 py-1 text-sm" onClick={() => setUI({ showHelp: false })}>ปิด</button></div>
        <div className="grid gap-x-6 gap-y-4 md:grid-cols-2">
          {KEYS.map(([title, rows]) => (
            <div key={title}>
              <h3 className="mb-1 text-xs font-semibold text-neutral-500">{title}</h3>
              <table className="w-full text-sm"><tbody>
                {rows.map(([k, d]) => (
                  <tr key={k} className="border-b border-neutral-100"><td className="py-1 pr-2 whitespace-nowrap"><kbd className="rounded border border-neutral-300 bg-neutral-50 px-1.5 text-xs">{k}</kbd></td><td className="py-1 text-neutral-700">{d}</td></tr>
                ))}
              </tbody></table>
            </div>
          ))}
        </div>
        <p className="mt-3 text-xs text-neutral-500">คีย์ลัดใช้ได้แม้คีย์บอร์ดเป็นภาษาไทย · Mac ใช้ ⌘ แทน Ctrl</p>
      </div>
    </div>
  )
}
