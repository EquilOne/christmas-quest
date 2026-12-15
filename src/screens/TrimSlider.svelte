<script lang="ts">
  import { onDestroy } from 'svelte'
  import { clampTrim, MAX_TRIM_SECONDS, MIN_TRIM_SECONDS, type TrimRange } from '../lib/capture'

  type Edge = keyof TrimRange

  let {
    duration,
    range,
    onchange,
  }: {
    duration: number
    range: TrimRange
    onchange: (range: TrimRange, edge: Edge) => void
  } = $props()

  const edges = ['start', 'end'] as const
  const HANDLE_SLOP = 22
  const DRAG_THRESHOLD = 4
  const bounds = $derived({
    start: { min: Math.max(0, range.end - MAX_TRIM_SECONDS), max: range.end - MIN_TRIM_SECONDS },
    end: {
      min: range.start + MIN_TRIM_SECONDS,
      max: Math.min(duration, range.start + MAX_TRIM_SECONDS),
    },
  })
  let rail: HTMLDivElement
  let drag = $state<{ pointer: number; edge: Edge; offset: number } | null>(null)
  // A press that started away from both handles: the selection only moves once
  // the gesture reads as horizontal, so a vertical scroll on the bar is not a
  // trim edit.
  let pending = $state<{ pointer: number; x: number; y: number; edge: Edge } | null>(null)
  let active = $state<Edge>('end')

  function setEdge(edge: Edge, value: number) {
    const { min, max } = bounds[edge]
    const next = Math.min(max, Math.max(min, value))
    const clamped = clampTrim(
      edge === 'start' ? next : range.start,
      edge === 'end' ? next : range.end,
      duration
    )
    if (clamped) onchange(clamped, edge)
  }

  function pointerDown(e: PointerEvent & { currentTarget: HTMLDivElement }) {
    if (drag || pending || e.button !== 0) return
    const { left, width } = rail.getBoundingClientRect()
    if (!width) return
    const x = e.clientX - left
    const start = (range.start / duration) * width
    const end = (range.end / duration) * width
    const edge = x < (start + end) / 2 ? 'start' : x > (start + end) / 2 ? 'end' : active
    const center = edge === 'start' ? start : end
    if (Math.abs(x - center) > HANDLE_SLOP) {
      // Not on a handle: wait for a horizontal drag before jumping the edge.
      pending = { pointer: e.pointerId, x: e.clientX, y: e.clientY, edge }
      window.addEventListener('pointermove', pendingMove)
      window.addEventListener('pointerup', pendingEnd)
      window.addEventListener('pointercancel', pendingEnd)
      return
    }
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    rail.querySelector<HTMLElement>(`.thumb-${edge}`)?.focus({ preventScroll: true })
    drag = { pointer: e.pointerId, edge, offset: x - center }
  }

  function pendingMove(e: PointerEvent) {
    if (!pending || e.pointerId !== pending.pointer) return
    const dx = e.clientX - pending.x
    const dy = e.clientY - pending.y
    if (Math.abs(dy) > DRAG_THRESHOLD && Math.abs(dy) >= Math.abs(dx)) return clearPending()
    if (Math.abs(dx) <= DRAG_THRESHOLD || Math.abs(dx) <= Math.abs(dy)) return
    const { edge } = pending
    clearPending()
    const { left, width } = rail.getBoundingClientRect()
    if (!width) return
    rail.setPointerCapture(e.pointerId)
    rail.querySelector<HTMLElement>(`.thumb-${edge}`)?.focus({ preventScroll: true })
    drag = { pointer: e.pointerId, edge, offset: 0 }
    setEdge(edge, ((e.clientX - left) / width) * duration)
  }

  function clearPending() {
    pending = null
    window.removeEventListener('pointermove', pendingMove)
    window.removeEventListener('pointerup', pendingEnd)
    window.removeEventListener('pointercancel', pendingEnd)
  }

  function pendingEnd(e: PointerEvent) {
    if (e.pointerId === pending?.pointer) clearPending()
  }

  onDestroy(clearPending)

  function pointerMove(e: PointerEvent) {
    if (e.pointerId !== drag?.pointer) return
    const { left, width } = rail.getBoundingClientRect()
    if (width) setEdge(drag.edge, ((e.clientX - left - drag.offset) / width) * duration)
  }

  function pointerEnd(e: PointerEvent) {
    if (e.pointerId === drag?.pointer) drag = null
  }

  function keyDown(e: KeyboardEvent, edge: Edge) {
    const value = range[edge]
    let next: number
    switch (e.key) {
      case 'ArrowLeft':
      case 'ArrowDown':
        next = value - 0.1
        break
      case 'ArrowRight':
      case 'ArrowUp':
        next = value + 0.1
        break
      case 'PageDown':
        next = value - 1
        break
      case 'PageUp':
        next = value + 1
        break
      case 'Home':
        next = bounds[edge].min
        break
      case 'End':
        next = bounds[edge].max
        break
      default:
        return
    }
    e.preventDefault()
    setEdge(edge, next)
  }
</script>

<div
  class="trim-bar"
  role="group"
  aria-label="Trim clip"
  onpointerdown={pointerDown}
  onpointermove={pointerMove}
  onpointerup={pointerEnd}
  onpointercancel={pointerEnd}
  onlostpointercapture={pointerEnd}
>
  <div class="track" bind:this={rail}>
    <div
      class="kept"
      aria-hidden="true"
      style:left="{(range.start / duration) * 100}%"
      style:right="{(1 - range.end / duration) * 100}%"
    ></div>
    {#each edges as edge (edge)}
      <div
        class="thumb thumb-{edge}"
        class:active={active === edge}
        role="slider"
        tabindex="0"
        aria-label="Clip {edge} time"
        aria-valuemin={bounds[edge].min}
        aria-valuemax={bounds[edge].max}
        aria-valuenow={range[edge]}
        aria-valuetext="{range[edge].toFixed(1)} seconds"
        style:left="{(range[edge] / duration) * 100}%"
        onfocus={() => (active = edge)}
        onkeydown={(e) => keyDown(e, edge)}
      ></div>
    {/each}
  </div>
</div>

<style>
  .trim-bar {
    display: grid;
    align-items: center;
    min-height: var(--target-size);
    padding-inline: 22px;
    touch-action: pan-y;
    user-select: none;
    cursor: ew-resize;
  }

  .track {
    position: relative;
    height: 8px;
    border-radius: 999px;
    background: var(--border);
    pointer-events: none;
  }

  .kept {
    position: absolute;
    inset-block: 0;
    background: var(--green);
  }

  .thumb {
    position: absolute;
    top: 50%;
    width: 18px;
    height: 32px;
    transform: translate(-50%, -50%);
    border: 2px solid var(--card);
    border-radius: 6px;
    background: var(--green);
    box-shadow: var(--shadow-md);
    pointer-events: auto;
  }

  .thumb.active {
    z-index: 1;
  }

  .thumb:focus-visible {
    outline: 2px solid var(--text);
    outline-offset: 2px;
  }
</style>
