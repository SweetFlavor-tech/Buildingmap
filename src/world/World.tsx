import { useEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent as RPE, ReactNode } from 'react'
import { Renderer } from '../studio/renderer'
import type { V3 } from '../studio/math'
import { DEG, rayPlane, v3 } from '../studio/math'
import type { Part, StudioDoc } from '../studio/types'
import ImportDialog from '../studio/ImportDialog'
import { readModels, writeModels } from '../studio/store'
import { toGLB, toRbxmx } from '../studio/export'
import { beginGesture, cancelGesture, commit, endGesture, getState, liveDoc, mapBuildings, redo, undo, useStore } from '../store'
import type { Building, Doc, WorldObj } from '../types'
import { bbox, rotatePts, roundV } from '../geometry'
import { noteModelRotation } from '../actions'
import { buildingParts, cityParts, objectParts } from './util'
import { downloadText } from '../io'
import { roleLabel } from '../constants'

type Sel = { kind: 'B' | 'O'; id: string } | null
type Gest =
  | { kind: 'orbit'; x: number; y: number; yaw: number; pitch: number }
  | { kind: 'pan'; x: number; y: number; target: V3 }
  | { kind: 'drag'; sel: NonNullable<Sel>; p0: V3; moved: boolean; sx: number; sy: number }

const snapV = (v: number, s: number) => (s > 0 ? Math.round(v / s) * s : Math.round(v * 100) / 100)
const btn = 'flex h-8 shrink-0 items-center gap-1 rounded-md border px-2 text-sm whitespace-nowrap disabled:opacity-40'
const B = ({ children, on, onClick, title, disabled }: { children: ReactNode; on?: boolean; onClick: () => void; title?: string; disabled?: boolean }) => (
  <button title={title} disabled={disabled} onClick={onClick} className={`${btn} ${on ? 'border-lumina bg-orange-50 text-lumina-dark' : 'border-neutral-300 bg-white hover:bg-neutral-50'}`}>{children}</button>
)
function downloadBytes(bytes: Uint8Array, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type }))
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 3000)
}
const newObjId = (doc: Doc) => { let n = doc.objects.length + 1; while (doc.objects.some((o) => o.id === 'o' + n)) n++; return 'o' + n }

export default function World() {
  const doc = useStore((s) => s.doc)
  const past = useStore((s) => s.past.length), future = useStore((s) => s.future.length)
  const wrap = useRef<HTMLDivElement>(null), cv = useRef<HTMLCanvasElement>(null)
  const R = useRef<Renderer | null>(null)
  const [models, setModels] = useState<Record<string, StudioDoc>>(() => readModels())
  const [sel, setSel] = useState<Sel>(null)
  const selRef = useRef(sel); selRef.current = sel
  const [snap, setSnap] = useState(1)
  const snapRef = useRef(snap); snapRef.current = snap
  const [err, setErr] = useState('')
  const [hud, setHud] = useState('')
  const [toastMsg, setToast] = useState<{ m: string; t: number } | null>(null)
  const [importing, setImporting] = useState(false)
  const [linkPick, setLinkPick] = useState<string | null>(null) // object id ที่จะใช้แทนตึก
  const [assetsV, setAssetsV] = useState(0)
  const gest = useRef<Gest | null>(null)
  const space = useRef(false)
  const raf = useRef(0)
  const toast = (m: string) => setToast({ m, t: Date.now() })
  useEffect(() => { if (!toastMsg) return; const t = setTimeout(() => setToast(null), 2600); return () => clearTimeout(t) }, [toastMsg])

  const city = useMemo(() => cityParts(doc, models), [doc, models, assetsV])
  const cityRef = useRef(city); cityRef.current = city

  // ---------- เริ่มต้น ----------
  useEffect(() => {
    try { R.current = new Renderer(cv.current!) } catch (e) { setErr((e as Error).message); return }
    const r = R.current
    const d = getState().doc
    r.cam.target = [0, 0, 0]; r.cam.dist = Math.max(d.size.w, d.size.h) * 0.9; r.cam.pitch = 0.75; r.cam.yaw = -0.6
    const ro = new ResizeObserver(() => { const b = wrap.current!.getBoundingClientRect(); r.resize(b.width, b.height, Math.min(2, window.devicePixelRatio || 1)); draw() })
    ro.observe(wrap.current!)
    const onModels = () => setModels(readModels())
    const onAssets = () => setAssetsV((v) => v + 1)
    window.addEventListener('nl-models-changed', onModels)
    window.addEventListener('nl-assets-changed', onAssets)
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      const rr = R.current!; const b = cv.current!.getBoundingClientRect()
      const sx = e.clientX - b.left, sy = e.clientY - b.top
      const f = Math.exp(e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0012))
      const { ro: o, rd } = rr.ray(sx, sy)
      const p = rr.pick(sx, sy, cityRef.current.parts)?.point ?? rayPlane(o, rd, [0, 0, 0], [0, 1, 0])
      const nd = Math.max(2, Math.min(50000, rr.cam.dist * f))
      if (p) rr.cam.target = v3.add(p, v3.mul(v3.sub(rr.cam.target, p), nd / rr.cam.dist))
      rr.cam.dist = nd
      draw()
    }
    cv.current!.addEventListener('wheel', onWheel, { passive: false })
    return () => { ro.disconnect(); window.removeEventListener('nl-models-changed', onModels); window.removeEventListener('nl-assets-changed', onAssets) }
  }, [])
  useEffect(() => { draw() }, [city, sel])

  const selectedIds = () => {
    const s = selRef.current
    if (!s) return new Set<string>()
    const key = s.kind + ':' + s.id
    return new Set(cityRef.current.parts.filter((p) => cityRef.current.owner.get(p.id) === key).map((p) => p.id))
  }
  function draw() {
    cancelAnimationFrame(raf.current)
    raf.current = requestAnimationFrame(() => {
      const r = R.current; if (!r) return
      const d = getState().doc, hw = d.size.w / 2, hh = d.size.h / 2
      const c = [0.35, 0.37, 0.4, 0.9]
      const lines = [-hw, 0.05, -hh, ...c, hw, 0.05, -hh, ...c, hw, 0.05, -hh, ...c, hw, 0.05, hh, ...c, hw, 0.05, hh, ...c, -hw, 0.05, hh, ...c, -hw, 0.05, hh, ...c, -hw, 0.05, -hh, ...c]
      r.render({ parts: cityRef.current.parts, selected: selectedIds(), lines, gizmo: null, grid: true, gridStep: snapRef.current })
    })
  }

  // ---------- ย้าย / หมุน ----------
  const moveBy = (base: Doc, s: NonNullable<Sel>, dx: number, dz: number): Doc => {
    if (s.kind === 'B') return mapBuildings(base, [s.id], (b) => ({ ...b, points: b.points.map((p) => roundV([p[0] + dx, p[1] + dz])) }))
    return { ...base, objects: base.objects.map((o) => (o.id === s.id ? { ...o, pos: [Math.round((o.pos[0] + dx) * 100) / 100, o.pos[1], Math.round((o.pos[2] + dz) * 100) / 100] as V3 } : o)) }
  }
  const rotate = (deg: number) => {
    const s = selRef.current; if (!s) return
    const d = getState().doc
    if (s.kind === 'O') { commit({ ...d, objects: d.objects.map((o) => (o.id === s.id ? { ...o, rot: Math.round(((o.rot + deg) % 360) * 1000) / 1000 } : o)) }); return }
    const b = d.buildings.find((x) => x.id === s.id); if (!b) return
    if (b.locked) { toast('ตึกนี้ถูกล็อก'); return }
    const bb = bbox([b.points]), c: [number, number] = [(bb.minX + bb.maxX) / 2, (bb.minZ + bb.maxZ) / 2]
    // Roblox Y +deg = มุม 2D −deg
    commit(mapBuildings(d, [b.id], (x) => ({ ...x, points: rotatePts(x.points, c, (-deg * Math.PI) / 180).map(roundV) })))
    noteModelRotation([b.id], -deg)
  }

  const pos = (e: { clientX: number; clientY: number }): [number, number] => { const b = cv.current!.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top] }
  const ground = (sx: number, sy: number, y = 0): V3 | null => { const { ro, rd } = R.current!.ray(sx, sy); return rayPlane(ro, rd, [0, y, 0], [0, 1, 0]) }
  const onDown = (e: RPE) => {
    const r = R.current; if (!r) return
    const [sx, sy] = pos(e)
    cv.current!.setPointerCapture(e.pointerId)
    if (e.button === 2 || (e.button === 0 && e.altKey)) { gest.current = { kind: 'orbit', x: sx, y: sy, yaw: r.cam.yaw, pitch: r.cam.pitch }; return }
    if (e.button === 1 || (e.button === 0 && space.current)) { gest.current = { kind: 'pan', x: sx, y: sy, target: [...r.cam.target] as V3 }; return }
    if (e.button !== 0) return
    const hit = r.pick(sx, sy, cityRef.current.parts)
    if (!hit) { setSel(null); return }
    const [kind, id] = (cityRef.current.owner.get(hit.part.id) ?? '').split(':') as ['B' | 'O', string]
    const s = { kind, id }
    setSel(s); selRef.current = s
    const locked = kind === 'B' && getState().doc.buildings.find((b) => b.id === id)?.locked
    if (locked) { toast('ตึกนี้ถูกล็อก — ปลดล็อกในหน้าผังเมือง'); return }
    const p0 = ground(sx, sy, 0)
    if (!p0) return
    beginGesture()
    gest.current = { kind: 'drag', sel: s, p0, moved: false, sx, sy }
  }
  const onMove = (e: RPE) => {
    const g = gest.current, r = R.current; if (!g || !r) return
    const [sx, sy] = pos(e)
    if (g.kind === 'orbit') { r.cam.yaw = g.yaw - (sx - g.x) * 0.008; r.cam.pitch = g.pitch + (sy - g.y) * 0.008; draw(); return }
    if (g.kind === 'pan') {
      const k = r.worldPerPx(r.cam.target)
      const fwd = v3.norm(v3.sub(r.cam.target, r.eye)), right = v3.norm(v3.cross(fwd, [0, 1, 0])), up = v3.cross(right, fwd)
      r.cam.target = v3.add(g.target, v3.add(v3.mul(right, -(sx - g.x) * k), v3.mul(up, (sy - g.y) * k)))
      draw(); return
    }
    if (!g.moved && Math.hypot(sx - g.sx, sy - g.sy) < 4) return
    g.moved = true
    const p = ground(sx, sy, 0); if (!p) return
    const s = e.shiftKey ? 0 : snapRef.current
    const dx = snapV(p[0] - g.p0[0], s), dz = snapV(p[2] - g.p0[2], s)
    cancelGesture(); beginGesture() // เริ่มจากฐานเดิมทุกครั้ง
    liveDoc(moveBy(getState().doc, g.sel, dx, dz))
    setHud(`ย้าย ΔX ${dx} · ΔZ ${dz} studs${s ? '' : ' (ไม่ snap)'}`)
  }
  const onUp = () => {
    const g = gest.current; gest.current = null
    if (g?.kind === 'drag') { if (g.moved) endGesture(); else cancelGesture(); setHud('') }
  }

  // ---------- คีย์ลัด ----------
  useEffect(() => {
    const kd = (e: KeyboardEvent) => {
      const a = document.activeElement as HTMLInputElement | null
      if (a && (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || (a.tagName === 'INPUT' && /^(text|number|search|)$/.test(a.type)))) return
      const c = e.code, ctrl = e.ctrlKey || e.metaKey
      if (c === 'Space') { space.current = true; e.preventDefault(); return }
      if (ctrl && c === 'KeyZ') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return }
      if (ctrl && c === 'KeyY') { e.preventDefault(); redo(); return }
      if (ctrl && c === 'KeyD') { e.preventDefault(); duplicateObj(); return }
      if (c === 'BracketLeft' || c === 'BracketRight' || c === 'KeyQ' || c === 'KeyE') { rotate(((c === 'BracketLeft' || c === 'KeyQ') ? 1 : -1) * (e.shiftKey ? 90 : 15)); return }
      if (c === 'Delete' || c === 'Backspace') { e.preventDefault(); removeSel(); return }
      if (c === 'Escape') { setSel(null); return }
      if (c === 'KeyF') { focusSel(); return }
      if (c.startsWith('Arrow') && selRef.current) {
        e.preventDefault()
        const st = (snapRef.current || 1) * (e.shiftKey ? 10 : 1)
        const [dx, dz] = c === 'ArrowLeft' ? [-st, 0] : c === 'ArrowRight' ? [st, 0] : c === 'ArrowUp' ? [0, -st] : [0, st]
        commit(moveBy(getState().doc, selRef.current, dx, dz))
      }
    }
    const ku = (e: KeyboardEvent) => { if (e.code === 'Space') space.current = false }
    window.addEventListener('keydown', kd); window.addEventListener('keyup', ku)
    return () => { window.removeEventListener('keydown', kd); window.removeEventListener('keyup', ku) }
  }, [])

  const focusSel = () => {
    const r = R.current; if (!r) return
    const s = selRef.current
    const parts = s ? cityRef.current.parts.filter((p) => cityRef.current.owner.get(p.id) === s.kind + ':' + s.id) : cityRef.current.parts
    if (!parts.length) return
    let mn: V3 = [Infinity, Infinity, Infinity], mx: V3 = [-Infinity, -Infinity, -Infinity]
    for (const p of parts) { const e = v3.len(p.size) / 2; for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], p.pos[k] - e); mx[k] = Math.max(mx[k], p.pos[k] + e) } }
    r.cam.target = v3.mul(v3.add(mn, mx), 0.5); r.cam.dist = Math.max(10, v3.len(v3.sub(mx, mn)) * 1.1); draw()
  }
  const removeSel = () => {
    const s = selRef.current; if (!s) return
    const d = getState().doc
    if (s.kind === 'O') commit({ ...d, objects: d.objects.filter((o) => o.id !== s.id) })
    else { const b = d.buildings.find((x) => x.id === s.id); if (b?.locked) { toast('ตึกนี้ถูกล็อก'); return } commit({ ...d, buildings: d.buildings.filter((x) => x.id !== s.id) }) }
    setSel(null); toast('ลบแล้ว (Ctrl+Z ย้อนได้)')
  }
  const duplicateObj = () => {
    const s = selRef.current; if (!s || s.kind !== 'O') return
    const d = getState().doc, o = d.objects.find((x) => x.id === s.id); if (!o) return
    const n: WorldObj = { ...o, id: newObjId(d), name: o.name + ' (สำเนา)', pos: [o.pos[0] + 10, o.pos[1], o.pos[2] + 10] }
    commit({ ...d, objects: [...d.objects, n] }); setSel({ kind: 'O', id: n.id })
  }
  const placeImported = (name: string, parts: Part[], source: string) => {
    const d = getState().doc, t = R.current?.cam.target ?? [0, 0, 0]
    const o: WorldObj = { id: newObjId(d), name, pos: [snapV(t[0], snap || 1), 0, snapV(t[2], snap || 1)], rot: 0, scale: 1, parts, source }
    commit({ ...d, objects: [...d.objects, o] })
    setSel({ kind: 'O', id: o.id })
    return o
  }
  /** ใช้วัตถุ (หรือโมเดลที่ import) แทนตึก */
  const useAsBuilding = (parts: Part[], name: string, buildingId: string, removeObjId?: string) => {
    const d = getState().doc, b = d.buildings.find((x) => x.id === buildingId); if (!b) return
    const all = readModels()
    if (all[b.id] && !confirm(`ตึก ${b.name || b.id} มีโมเดลอยู่แล้ว — แทนที่ไหม?`)) return
    const n = parts.length
    all[b.id] = { name: name || b.name || b.id, parts: parts.map((p, i) => ({ ...p, id: 'p' + (i + 1) })), nextId: n + 1, link: { buildingId: b.id, footprint: undefined } }
    writeModels(all)
    const h = parts.reduce((m, p) => Math.max(m, p.pos[1] + p.size[1] / 2), 0)
    let nd = mapBuildings(d, [b.id], (x) => ({ ...x, height: Math.round(h * 100) / 100 || x.height, modelRot: 0 }))
    if (removeObjId) nd = { ...nd, objects: nd.objects.filter((o) => o.id !== removeObjId) }
    commit(nd)
    setSel({ kind: 'B', id: b.id }); setLinkPick(null)
    toast(`ใช้ "${name}" เป็นโมเดลของตึก ${b.name || b.id} แล้ว 🧊`)
  }

  // ---------- ส่งออก ----------
  const exportGLB = () => {
    const parts = cityRef.current.parts
    downloadBytes(toGLB({ name: 'NEO LUMINA City', parts, nextId: 0 }), `neolumina-city-${new Date().toISOString().slice(0, 10)}.glb`, 'model/gltf-binary')
    toast(`ส่งออกทั้งเมือง .glb (${parts.length} ชิ้น)`)
  }
  const exportRbx = () => {
    const d = getState().doc
    const list = d.buildings.filter((b) => !b.hidden).map((b) => ({ name: b.name || b.id, parts: buildingParts(b, models, d.settings.floorHeight) }))
    for (const o of d.objects) list.push({ name: o.name, parts: objectParts(o) })
    downloadText(toRbxmx(list, 'NEO LUMINA City'), `neolumina-city-${new Date().toISOString().slice(0, 10)}.rbxmx`, 'application/xml')
    toast('ส่งออกทั้งเมือง .rbxmx แล้ว')
  }

  const selB: Building | undefined = sel?.kind === 'B' ? doc.buildings.find((b) => b.id === sel.id) : undefined
  const selO: WorldObj | undefined = sel?.kind === 'O' ? doc.objects.find((o) => o.id === sel.id) : undefined
  const updObj = (patch: Partial<WorldObj>) => { if (!selO) return; const d = getState().doc; commit({ ...d, objects: d.objects.map((o) => (o.id === selO.id ? { ...o, ...patch } : o)) }) }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center gap-1 overflow-x-auto border-b border-neutral-300 bg-white px-2">
        <B title="Import โมเดล (.glb .gltf .obj .fbx .rbxmx)" onClick={() => setImporting(true)}>⬆ Import โมเดล</B>
        <span className="mx-1 h-6 w-px shrink-0 bg-neutral-300" />
        <B title="หมุนซ้าย 15° (Q หรือ [ · Shift = 90°)" disabled={!sel} onClick={() => rotate(15)}>⟲</B>
        <B title="หมุนขวา 15° (E หรือ ] · Shift = 90°)" disabled={!sel} onClick={() => rotate(-15)}>⟳</B>
        <label className="flex h-8 items-center gap-1 rounded-md border border-neutral-300 bg-white px-2 text-sm" title="ระยะ snap ตอนลาก (Shift ค้าง = ไม่ snap)">🧲
          <select className="bg-transparent outline-none" value={snap} onChange={(e) => setSnap(+e.target.value)}>{[0, 1, 5, 10, 20].map((v) => <option key={v} value={v}>{v || 'ปิด'}</option>)}</select>
        </label>
        <B title="ย้อน (Ctrl+Z) — ใช้ร่วมกับหน้าผังเมือง" disabled={!past} onClick={undo}>↶</B>
        <B title="ทำซ้ำ (Ctrl+Y)" disabled={!future} onClick={redo}>↷</B>
        <B title="โฟกัส (F)" onClick={focusSel}>⌖</B>
        <span className="flex-1" />
        <B title="ส่งออกทั้งเมืองเป็นไฟล์ Roblox" onClick={exportRbx}>🟧 .rbxmx</B>
        <button onClick={exportGLB} className="flex h-8 shrink-0 items-center rounded-md bg-lumina px-3 text-sm font-semibold whitespace-nowrap text-white hover:bg-lumina-dark" title="ส่งออกทั้งเมืองเป็น .glb (เปิดใน Blender / นำเข้า Roblox เป็น Mesh)">⬇ ทั้งเมือง .glb</button>
      </div>
      <div className="flex min-h-0 flex-1">
        <div ref={wrap} className="relative min-w-0 flex-1 overflow-hidden bg-neutral-300">
          <canvas ref={cv} className="absolute inset-0 h-full w-full touch-none" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => { gest.current = null; cancelGesture() }} onContextMenu={(e) => e.preventDefault()} />
          {err && <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm">เปิดมุมมอง 3D ไม่ได้: {err}</div>}
          {hud && <div className="pointer-events-none absolute top-2 left-1/2 -translate-x-1/2 rounded-md bg-neutral-900/85 px-3 py-1 text-xs text-white">{hud}</div>}
          <div className="pointer-events-none absolute bottom-2 left-2 rounded-md bg-white/85 px-2 py-1 text-[11px] leading-4 text-neutral-600">
            คลิกลากตึก/วัตถุ = ย้าย (ผัง 2D ย้ายตาม) · Q/E หรือ [ ] = หมุน (Shift 90°) · ลูกศร = ขยับ · คลิกขวาลาก = หมุนมุมมอง · คลิกกลาง/Space+ลาก = เลื่อน · ล้อ = ซูม
          </div>
          <div className={`pointer-events-none fixed top-24 left-1/2 z-50 -translate-x-1/2 rounded-lg bg-neutral-800 px-4 py-2 text-sm text-white shadow-lg transition-opacity ${toastMsg ? 'opacity-95' : 'opacity-0'}`}>{toastMsg?.m}</div>
        </div>
        <aside className="flex w-80 shrink-0 flex-col overflow-y-auto border-l border-neutral-300 bg-white p-3 text-sm">
          {!sel && (
            <div className="text-xs leading-5 text-neutral-500">
              <p><b>แมพ 3D</b> ของทั้งเมือง — ข้อมูลเดียวกับหน้าผังเมือง</p>
              <p className="mt-1">ตึก {doc.buildings.length} หลัง ({Object.keys(models).filter((k) => doc.buildings.some((b) => b.id === k)).length} หลังมีโมเดล 3D) · วัตถุ {doc.objects.length} ชิ้น</p>
              <p className="mt-2">คลิกตึกหรือวัตถุเพื่อเลือก แล้วลากเพื่อย้าย · กด <b>⬆ Import โมเดล</b> เพื่อนำโมเดลจากที่อื่นมาวาง</p>
            </div>
          )}
          {selB && (
            <>
              <h3 className="text-xs font-semibold text-neutral-500">ตึก · {selB.id} {models[selB.id] ? '🧊' : ''}</h3>
              <p className="mt-1 text-base font-semibold">{selB.name || <span className="text-neutral-400">(ไม่มีชื่อ)</span>}</p>
              <p className="text-xs text-neutral-500">{roleLabel(selB.role)} · สูง {selB.height} studs{selB.locked ? ' · 🔒 ล็อก' : ''}</p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                <a href={`#/studio?b=${encodeURIComponent(selB.id)}`} className="rounded-md border border-lumina bg-orange-50 px-3 py-1 text-sm font-semibold text-lumina-dark">🧊 {models[selB.id] ? 'แก้โมเดล 3D' : 'ออกแบบใน 3D'}</a>
                <button className="rounded-md border border-red-200 px-3 py-1 text-sm text-red-600" onClick={removeSel}>ลบ</button>
              </div>
              <p className="mt-3 text-xs text-neutral-500">แก้ชื่อ ความสูง ประเภท และรูปฐาน ได้ที่หน้าผังเมือง</p>
            </>
          )}
          {selO && (
            <>
              <h3 className="text-xs font-semibold text-neutral-500">วัตถุ · {selO.id}{selO.source ? ` · จาก ${selO.source}` : ''}</h3>
              <input className="mt-1 w-full rounded-md border border-neutral-300 px-2 py-1 font-semibold" defaultValue={selO.name} key={selO.id + selO.name} onBlur={(e) => { if (e.target.value !== selO.name) updObj({ name: e.target.value }) }} />
              <div className="mt-2 grid grid-cols-3 gap-1 text-xs">
                {(['X', 'Y', 'Z'] as const).map((ax, k) => (
                  <label key={ax} className="flex items-center gap-1"><span className={['text-red-500', 'text-green-600', 'text-blue-600'][k]}>{ax}</span>
                    <input type="number" step={1} className="w-full min-w-0 rounded border border-neutral-300 px-1 py-0.5" defaultValue={selO.pos[k]} key={selO.id + ax + selO.pos[k]} onBlur={(e) => { const v = parseFloat(e.target.value); if (isFinite(v) && v !== selO.pos[k]) { const p = [...selO.pos] as V3; p[k] = v; updObj({ pos: p }) } }} /></label>
                ))}
              </div>
              <label className="mt-2 flex items-center gap-2 text-xs">หมุน (องศา)<input type="number" step={15} className="w-20 rounded border border-neutral-300 px-1 py-0.5" defaultValue={selO.rot} key={selO.id + 'r' + selO.rot} onBlur={(e) => { const v = parseFloat(e.target.value); if (isFinite(v)) updObj({ rot: v }) }} /></label>
              <label className="mt-2 flex items-center gap-2 text-xs">ขนาด ×<input type="number" step={0.1} min={0.01} className="w-20 rounded border border-neutral-300 px-1 py-0.5" defaultValue={selO.scale} key={selO.id + 's' + selO.scale} onBlur={(e) => { const v = parseFloat(e.target.value); if (v > 0) updObj({ scale: v }) }} /></label>
              <p className="mt-1 text-xs text-neutral-500">{selO.parts.length} ชิ้น{selO.parts.some((p) => p.shape === 'Mesh') ? ' · โมเดล mesh' : ''}</p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                <a href={`#/studio?o=${encodeURIComponent(selO.id)}`} className="rounded-md border border-lumina bg-orange-50 px-3 py-1 text-sm font-semibold text-lumina-dark">🧊 เปิดในหน้าออกแบบ 3D</a>
                <button className="rounded-md border border-neutral-300 px-3 py-1 text-sm" onClick={() => setLinkPick(selO.id)}>🏢 ใช้แทนตึก…</button>
                <button className="rounded-md border border-neutral-300 px-3 py-1 text-sm" onClick={duplicateObj}>ทำสำเนา</button>
                <button className="rounded-md border border-red-200 px-3 py-1 text-sm text-red-600" onClick={removeSel}>ลบ</button>
              </div>
            </>
          )}
          <h3 className="mt-5 text-xs font-semibold text-neutral-500">วัตถุบนแมพ ({doc.objects.length})</h3>
          {doc.objects.length === 0 && <p className="text-xs text-neutral-400">ยังไม่มี — กด ⬆ Import โมเดล</p>}
          {doc.objects.map((o) => (
            <button key={o.id} onClick={() => { setSel({ kind: 'O', id: o.id }); selRef.current = { kind: 'O', id: o.id }; focusSel() }} className={`mt-0.5 flex w-full items-center gap-2 rounded px-2 py-1 text-left text-sm ${sel?.kind === 'O' && sel.id === o.id ? 'bg-orange-50 text-lumina-dark' : 'hover:bg-neutral-50'}`}>📦 <span className="truncate">{o.name}</span></button>
          ))}
        </aside>
      </div>
      {importing && (
        <ImportDialog
          actions={[{ key: 'place', label: '📍 วางบนแมพ', primary: true }, { key: 'building', label: '🏢 ใช้แทนตึก…' }, { key: 'studio', label: '🧊 เปิดในหน้าออกแบบ 3D' }]}
          onClose={() => setImporting(false)}
          onDone={({ name, parts, action }) => {
            setImporting(false)
            const o = placeImported(name, parts, name)
            if (action === 'building') setLinkPick(o.id)
            else if (action === 'studio') window.location.hash = '#/studio?o=' + encodeURIComponent(o.id)
            else toast(`วาง "${name}" บนแมพแล้ว — ลากเพื่อย้าย`)
          }}
        />
      )}
      {linkPick && <PickBuilding onClose={() => setLinkPick(null)} onPick={(bid) => { const o = getState().doc.objects.find((x) => x.id === linkPick); if (o) useAsBuilding(o.parts.map((p) => ({ ...p, pos: v3.mul(p.pos, o.scale), size: v3.mul(p.size, o.scale) })), o.name, bid, o.id) }} />}
    </div>
  )
}

function PickBuilding({ onPick, onClose }: { onPick: (id: string) => void; onClose: () => void }) {
  const [q, setQ] = useState('')
  const bs = getState().doc.buildings.filter((b) => !q || (b.name + ' ' + b.id).toLowerCase().includes(q.toLowerCase()))
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="w-full max-w-md rounded-xl bg-white p-5 shadow-xl">
        <div className="mb-2 flex items-center"><h2 className="flex-1 text-base font-semibold">🏢 ใช้แทนตึกไหน?</h2><button className="rounded-md border border-neutral-300 px-3 py-1 text-sm" onClick={onClose}>ปิด</button></div>
        <p className="mb-2 text-xs text-neutral-500">โมเดลจะวางที่กึ่งกลางตึก ฐานติดพื้น ความสูงตึกในผังจะปรับตามโมเดล วัตถุบนแมพชิ้นนี้จะถูกย้ายไปเป็นโมเดลของตึก</p>
        <input autoFocus placeholder="ค้นหา" className="mb-2 w-full rounded-md border border-neutral-300 px-2 py-1 text-sm" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="max-h-72 overflow-y-auto rounded-md border border-neutral-200">
          {bs.map((b) => <button key={b.id} onClick={() => onPick(b.id)} className="flex w-full gap-2 border-b border-neutral-100 px-3 py-1.5 text-left text-sm hover:bg-orange-50"><span className="w-10 text-xs text-neutral-400">{b.id}</span><span className="flex-1 truncate">{b.name || '(ไม่มีชื่อ)'}</span><span className="text-xs">↑{b.height}</span></button>)}
          {!bs.length && <p className="p-3 text-xs text-neutral-400">ไม่มีตึกในผัง</p>}
        </div>
      </div>
    </div>
  )
}
export { DEG }
