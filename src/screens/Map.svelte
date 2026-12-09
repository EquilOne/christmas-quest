<script lang="ts">
  import { onMount } from 'svelte'
  import L from 'leaflet'
  import 'leaflet/dist/leaflet.css'
  import type { Supabase } from '../lib/supabase'
  import type { TaskRow } from '../lib/config'
  import { fmtFeedTime } from '../lib/feed'
  import { serializeRefresh } from '../lib/refresh'
  import {
    fetchMapSnapshot,
    buildPins,
    buildTeamPaths,
    subscribeMap,
    categoryStyle,
    type MapSnapshot,
    type TaskPin,
    type TeamPath,
  } from '../lib/map'

  let { supabase, onOpenTask }: { supabase: Supabase; onOpenTask?: (task: TaskRow) => void } =
    $props()

  let snap = $state<MapSnapshot | null>(null)
  let loading = $state(true)
  let loadError = $state(false)
  let connected = $state(false)
  let tilesFailed = $state(false)

  let mapEl: HTMLDivElement | undefined = $state()
  let map: L.Map | null = null
  let tileLayer: L.TileLayer | null = null
  let pinLayer: L.LayerGroup | null = null
  let teamLayer: L.LayerGroup | null = null
  let didFitBounds = false
  let tileErrors = 0
  let tileLoads = 0

  const load = serializeRefresh(async () => {
    loadError = false
    const s = await fetchMapSnapshot(supabase)
    if (!s) {
      loadError = !snap
      loading = false
      return
    }
    snap = s
    loading = false
  })

  $effect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const unsubscribe = subscribeMap(supabase, {
      onResync: () => {
        timer ??= setTimeout(() => {
          timer = undefined
          void load()
        }, 300)
      },
      onConnected: (c) => (connected = c),
    })
    void load()
    return () => {
      clearTimeout(timer)
      unsubscribe()
    }
  })

  const pins = $derived(snap ? buildPins(snap.tasks) : [])
  const teamPaths = $derived(snap ? buildTeamPaths(snap) : [])
  const hasLocations = $derived(pins.length > 0 || teamPaths.some((p) => p.points.length > 0))

  function esc(s: string): string {
    return s
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
  }

  function renderLayers(): void {
    if (!map) return
    pinLayer?.remove()
    teamLayer?.remove()
    pinLayer = L.layerGroup()
    teamLayer = L.layerGroup()

    for (const pin of pins) addPin(pin)
    for (const path of teamPaths) addTeamPath(path)

    pinLayer.addTo(map)
    teamLayer.addTo(map)

    if (!didFitBounds && (pins.length || teamPaths.some((p) => p.points.length))) {
      didFitBounds = true
      const pts: [number, number][] = [
        ...pins.map((p) => [p.lat, p.lng] as [number, number]),
        ...teamPaths.flatMap((p) => p.points),
      ]
      map.fitBounds(L.latLngBounds(pts), { padding: [32, 32] })
    }
  }

  function addPin(pin: TaskPin): void {
    if (!pinLayer) return
    const style = categoryStyle(pin.task.category)
    const icon = L.divIcon({
      className: 'map-pin-icon',
      html: `<div class="map-pin" style="--pin:${style.color}" role="img" aria-label="${esc(
        style.label,
      )} task"><span>${style.icon}</span></div>`,
      iconSize: [32, 32],
      iconAnchor: [16, 32],
      popupAnchor: [0, -30],
    })
    const marker = L.marker([pin.lat, pin.lng], { icon, title: pin.task.title })
    marker.bindPopup(
      `<div class="map-popup">
        <strong>${esc(pin.task.title)}</strong>
        <span class="map-popup-meta">${esc(style.label)} · ${pin.task.points} pts</span>
        ${onOpenTask ? '<button type="button" class="map-popup-btn" data-task-id="' + pin.task.id + '">View task</button>' : ''}
      </div>`,
    )
    if (onOpenTask) {
      marker.on('popupopen', (e) => {
        const btn = e.popup.getElement()?.querySelector<HTMLButtonElement>('[data-task-id]')
        btn?.addEventListener('click', () => onOpenTask(pin.task))
      })
    }
    pinLayer.addLayer(marker)
  }

  function addTeamPath(path: TeamPath): void {
    if (!teamLayer || !path.points.length) return
    if (path.points.length > 1) {
      L.polyline(path.points, { color: path.hex, weight: 3, opacity: 0.75 }).addTo(teamLayer)
      // Small dots for intermediate check-ins so the path has visible stops.
      for (const pt of path.points.slice(0, -1)) {
        L.circleMarker(pt, {
          color: path.hex,
          weight: 1,
          fillColor: path.hex,
          fillOpacity: 0.8,
          radius: 3,
        }).addTo(teamLayer)
      }
    }
    const last = path.last!
    const sub = path.lastSubmission!
    const icon = L.divIcon({
      className: 'map-pin-icon',
      html: `<div class="team-marker" style="--team:${path.hex}">${esc(path.label.charAt(0))}</div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
      popupAnchor: [0, -16],
    })
    const marker = L.marker(last, { icon, title: path.label })
    marker.bindPopup(
      `<div class="map-popup">
        <strong>${esc(path.label)}</strong>
        <span class="map-popup-meta">Last check-in ${sub.created_at ? esc(fmtFeedTime(sub.created_at)) : ''}</span>
      </div>`,
    )
    teamLayer.addLayer(marker)
  }

  onMount(() => {
    if (!mapEl) return
    map = L.map(mapEl, {
      zoomControl: false,
      attributionControl: true,
    })
    L.control.zoom({ position: 'bottomright' }).addTo(map)
    tileLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      // m14: attribution must link to OSM's copyright page, not plain text.
      attribution:
        '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
    })
    tileLayer.on('tileerror', () => {
      tileErrors += 1
      if (tileErrors >= 3 && tileLoads === 0) tilesFailed = true
    })
    tileLayer.on('tileload', () => {
      tileLoads += 1
      if (tilesFailed) tilesFailed = false
    })
    tileLayer.addTo(map)
    renderLayers()
    return () => {
      tileLayer = null
      pinLayer = null
      teamLayer = null
      map?.remove()
      map = null
      didFitBounds = false
      tileErrors = 0
      tileLoads = 0
      tilesFailed = false
    }
  })

  $effect(() => {
    // Rebuild layers whenever the snapshot-derived data changes.
    pins
    teamPaths
    if (map) renderLayers()
  })
</script>

<div class="map-wrap">
  <div class="map-canvas" bind:this={mapEl} aria-label="Christmas Quest map"></div>

  {#if connected === false}
    <div class="map-banner">Reconnecting to live updates…</div>
  {/if}

  {#if tilesFailed}
    <div class="map-banner" role="status">Map tiles unavailable — check your connection. Pins still work.</div>
  {/if}

  {#if loading}
    <div class="map-overlay"><p class="muted">Loading map…</p></div>
  {:else if loadError}
    <div class="map-overlay">
      <p>⚠️ Couldn't load map data.</p>
      <button class="btn btn-secondary" type="button" onclick={() => void load()}>Retry</button>
    </div>
  {:else if !hasLocations}
    <div class="map-overlay" role="status"><p class="muted">No task pins or GPS check-ins yet.</p></div>
  {:else if tilesFailed}
    <!-- m1: fallback view — tiles dead, pins unusable, but the data still is. -->
    <div class="map-overlay fallback">
      <p>⚠️ Map tiles unavailable. Task list instead:</p>
      <ul class="fallback-list">
        {#each pins as p (p.task.id)}
          <li>
            <span>{categoryStyle(p.task.category).icon} {p.task.title}</span>
            <a
              href="https://www.openstreetmap.org/?mlat={p.lat}&mlon={p.lng}#map=17/{p.lat}/{p.lng}"
              target="_blank"
              rel="noopener"
              >{p.lat.toFixed(5)}, {p.lng.toFixed(5)}</a
            >
          </li>
        {/each}
        {#if pins.length === 0}
          <li class="muted">No pinned tasks yet.</li>
        {/if}
      </ul>
    </div>
  {/if}
</div>

<style>
  .map-wrap {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: hidden;
    border-radius: 0;
  }

  .map-canvas {
    position: absolute;
    inset: 0;
    background: light-dark(#e7e5e4, #1a2420);
  }

  /* Leaflet dark-mode dim: subtle invert filter on tiles when the page is dark,
     removed in forced-colors / reduced-motion contexts. */
  @media (prefers-color-scheme: dark) {
    .map-canvas :global(.leaflet-tile-pane) {
      filter: brightness(0.85) saturate(0.8);
    }
  }

  .map-banner {
    position: absolute;
    top: 8px;
    left: 50%;
    transform: translateX(-50%);
    max-width: calc(100% - 24px);
    z-index: 800;
    background: light-dark(rgb(28 25 23 / 0.85), rgb(5 10 8 / 0.9));
    color: #fff;
    font-size: 0.8rem;
    padding: 6px 12px;
    border-radius: 999px;
    pointer-events: none;
  }

  .map-overlay {
    position: absolute;
    inset: 0;
    z-index: 900;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 8px;
    background: var(--bg);
  }

  /* m1: tiles-failed fallback list */
  .map-overlay.fallback {
    justify-content: flex-start;
    padding: 24px 16px;
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .fallback-list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
    width: 100%;
    max-width: 420px;
  }

  .fallback-list li {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 10px;
    padding: 10px 12px;
  }

  .fallback-list a {
    color: light-dark(#0e7490, #67e8f9);
    white-space: nowrap;
    min-height: var(--target-size);
    display: inline-flex;
    align-items: center;
  }

  /* Global styles: Leaflet injects these nodes into the map DOM, outside
     Svelte's scoping, so they must be :global. */
  :global(.map-pin-icon) {
    background: none;
    border: none;
  }

  :global(.map-pin) {
    width: 32px;
    height: 32px;
    border-radius: 50% 50% 50% 0;
    transform: rotate(-45deg);
    background: var(--pin, #374151);
    border: 2px solid #fff;
    box-shadow: 0 1px 4px rgb(0 0 0 / 0.3);
    display: flex;
    align-items: center;
    justify-content: center;
    position: relative;
  }

  /* Extend the 32px pin to a 44px touch target without enlarging the visual. */
  :global(.map-pin::after) {
    content: '';
    position: absolute;
    inset: -6px;
  }

  :global(.map-pin span) {
    transform: rotate(45deg);
    font-size: 15px;
    line-height: 1;
  }

  :global(.team-marker) {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: var(--team, #374151);
    border: 2px solid #fff;
    box-shadow: 0 1px 4px rgb(0 0 0 / 0.3);
    color: #fff;
    font-size: 13px;
    font-weight: 700;
    display: flex;
    align-items: center;
    justify-content: center;
    position: relative;
  }

  :global(.team-marker::after) {
    content: '';
    position: absolute;
    inset: -8px;
  }

  :global(.map-popup) {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 160px;
  }

  :global(.map-popup-meta) {
    font-size: 0.8rem;
    color: var(--muted);
  }

  :global(.map-popup-btn) {
    min-height: var(--target-size);
    border: none;
    border-radius: 10px;
    background: var(--green);
    color: var(--green-ink);
    font-weight: 700;
    padding: 8px 14px;
  }
</style>
