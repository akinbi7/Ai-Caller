import { useEffect, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import type { SnipCapture } from '../shared/ipc'

interface Sel {
  x: number
  y: number
  w: number
  h: number
}

/**
 * Region snip overlay: shows the frozen capture, lets the candidate drag a box
 * around the question, and answers that crop. Mouse-only (the window is
 * non-focusable, so nothing steals focus): drag = select, right-click or ✕ =
 * cancel. "Full screen" captures everything in one click.
 */
export default function SnipApp() {
  const [cap, setCap] = useState<SnipCapture | null>(null)
  const [err, setErr] = useState('')
  const [sel, setSel] = useState<Sel | null>(null)
  const dragRef = useRef<{ x: number; y: number } | null>(null)

  useEffect(() => {
    void window.api
      .snipGetCapture()
      .then(setCap)
      .catch((e: unknown) => setErr(e instanceof Error ? e.message : String(e)))
    const onCtx = (e: MouseEvent) => {
      e.preventDefault()
      void window.api.snipCancel()
    }
    window.addEventListener('contextmenu', onCtx, true)
    return () => window.removeEventListener('contextmenu', onCtx, true)
  }, [])

  if (err) {
    return (
      <div className="snip-root">
        <div className="snip-status is-err">{err}</div>
      </div>
    )
  }
  if (!cap) {
    return (
      <div className="snip-root">
        <div className="snip-status">Capturing…</div>
      </div>
    )
  }

  const onDown = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    dragRef.current = { x: e.clientX, y: e.clientY }
    setSel({ x: e.clientX, y: e.clientY, w: 0, h: 0 })
  }
  const onMove = (e: ReactMouseEvent<HTMLDivElement>) => {
    const s = dragRef.current
    if (!s) return
    setSel({
      x: Math.min(s.x, e.clientX),
      y: Math.min(s.y, e.clientY),
      w: Math.abs(e.clientX - s.x),
      h: Math.abs(e.clientY - s.y),
    })
  }
  const onUp = (e: ReactMouseEvent<HTMLDivElement>) => {
    const s = dragRef.current
    dragRef.current = null
    if (!s) return
    const rect = {
      x: Math.min(s.x, e.clientX),
      y: Math.min(s.y, e.clientY),
      width: Math.abs(e.clientX - s.x),
      height: Math.abs(e.clientY - s.y),
    }
    if (rect.width < 8 || rect.height < 8) {
      setSel(null)
      return
    }
    void window.api.snipSelect(rect)
  }
  const fullScreen = () => void window.api.snipSelect({ x: 0, y: 0, width: cap.width, height: cap.height })

  return (
    <div className="snip-root" onMouseDown={onDown} onMouseMove={onMove} onMouseUp={onUp}>
      <img className="snip-img" src={cap.dataUrl} alt="" draggable={false} />
      {!sel && <div className="snip-dim" />}
      {sel && sel.w > 2 && sel.h > 2 && (
        <div className="snip-rect" style={{ left: sel.x, top: sel.y, width: sel.w, height: sel.h }}>
          <span className="snip-size">
            {Math.round(sel.w)}×{Math.round(sel.h)}
          </span>
        </div>
      )}
      <div className="snip-ui" onMouseDown={(e) => e.stopPropagation()}>
        <button type="button" className="snip-chip" onClick={fullScreen}>
          Full screen
        </button>
        <button type="button" className="snip-chip" onClick={() => void window.api.snipCancel()}>
          ✕ Cancel
        </button>
      </div>
      <div className="snip-hint">Drag around the question · right-click or ✕ to cancel</div>
    </div>
  )
}