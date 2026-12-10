<script lang="ts">
  import { onMount } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import L from 'leaflet'
  import 'leaflet/dist/leaflet.css'
  import type { Supabase } from '../lib/supabase'
  import { fmtFeedTime } from '../lib/feed'
  import { serializeRefresh } from '../lib/refresh'
  import WarningDarkIcon from '../lib/icons/WarningDarkIcon.svelte'
  import WarningLightIcon from '../lib/icons/WarningLightIcon.svelte'
  import {
    fetchMapSnapshot,
    buildTeamPaths,
    subscribeMap,
    type MapSnapshot,
    type TeamPath,
  } from '../lib/map'

  let { supabase }: { supabase: Supabase } = $props()

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const WarningIcon = $derived(darkScheme.current ? WarningDarkIcon : WarningLightIcon)

  let snap = $state<MapSnapshot | null>(null)
  let loading = $state(true)
  let loadError = $state(false)
  let connected = $state(false)
  let tilesFailed = $state(false)

  // The viewer's own position — display-only, never used to validate anything
  // and never persisted. Requested while the map screen is open.
  let userPos = $state<[number, number] | null>(null)
  let userAccuracy = $state<number | null>(null)
  let geoDenied = $state(false)

  let mapEl: HTMLDivElement | undefined = $state()
  let map: L.Map | null = null
  let tileLayer: L.TileLayer | null = null
  let teamLayer: L.LayerGroup | null = null
  let startLayer: L.LayerGroup | null = null
  let userLayer: L.LayerGroup | null = null
  let geoWatchId: number | null = null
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

  const teamPaths = $derived(snap ? buildTeamPaths(snap) : [])
  const startMarker = $derived(snap?.startMarker ?? null)
  const hasCheckIns = $derived(teamPaths.some((p) => p.points.length > 0))
  const lastCheckIns = $derived(teamPaths.filter((p) => p.last))

  function esc(s: string): string {
    return s
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
  }

  function fitOnce(): void {
    if (!map || didFitBounds) return
    const pts: [number, number][] = teamPaths.flatMap((p) => p.points)
    if (startMarker) pts.push([startMarker.lat, startMarker.lng])
    if (pts.length) {
      didFitBounds = true
      if (userPos) pts.push(userPos)
      map.fitBounds(L.latLngBounds(pts), { padding: [32, 32] })
    } else if (userPos) {
      didFitBounds = true
      map.setView(userPos, 16)
    }
  }

  function renderLayers(): void {
    if (!map) return
    teamLayer?.remove()
    teamLayer = L.layerGroup()

    for (const path of teamPaths) addTeamPath(path)

    teamLayer.addTo(map)
    renderStartMarker()
    fitOnce()
  }

  // P-1527 start marker (additive): the host phone's clock-start position.
  // A star, not a team path — it is the return-task anchor and the finish
  // line, and it never participates in check-in geometry.
  function renderStartMarker(): void {
    if (!map) return
    startLayer?.remove()
    startLayer = null
    if (!startMarker) return
    startLayer = L.layerGroup()
    const pos: [number, number] = [startMarker.lat, startMarker.lng]
    const icon = L.divIcon({
      className: 'map-pin-icon',
      html: '<div class="start-marker" role="img" aria-label="Start">★</div>',
      iconSize: [30, 30],
      iconAnchor: [15, 15],
      popupAnchor: [0, -16],
    })
    L.marker(pos, { icon, title: 'Start' })
      .bindPopup(
        `<div class="map-popup">
          <strong>Start / finish</strong>
          <span class="map-popup-meta">Return here to stop the late penalty.</span>
        </div>`,
      )
      .addTo(startLayer)
    startLayer.addTo(map)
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

  function renderUserMarker(): void {
    if (!map) return
    userLayer?.remove()
    if (!userPos) {
      userLayer = null
      return
    }
    userLayer = L.layerGroup()
    if (userAccuracy !== null) {
      // Accuracy halo, clamped so a wild GPS fix can't flood the screen.
      L.circle(userPos, {
        radius: Math.min(Math.max(userAccuracy, 10), 500),
        color: '#2563eb',
        weight: 1,
        opacity: 0.35,
        fillColor: '#2563eb',
        fillOpacity: 0.08,
      }).addTo(userLayer)
    }
    L.circleMarker(userPos, {
      radius: 7,
      weight: 3,
      color: '#ffffff',
      fillColor: '#2563eb',
      fillOpacity: 1,
    })
      .bindPopup('<div class="map-popup"><strong>You are here</strong></div>')
      .addTo(userLayer)
    userLayer.addTo(map)
  }

  function startGeolocation(): void {
    if (!('geolocation' in navigator)) return
    geoWatchId = navigator.geolocation.watchPosition(
      (pos) => {
        geoDenied = false
        userPos = [pos.coords.latitude, pos.coords.longitude]
        userAccuracy = Number.isFinite(pos.coords.accuracy) ? pos.coords.accuracy : null
        renderUserMarker()
        fitOnce()
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          geoDenied = true
          userPos = null
          userAccuracy = null
          renderUserMarker()
        }
        // POSITION_UNAVAILABLE / TIMEOUT: stay quiet, keep any earlier fix.
      },
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 },
    )
  }

  function stopGeolocation(): void {
    if (geoWatchId !== null) {
      navigator.geolocation.clearWatch(geoWatchId)
      geoWatchId = null
    }
  }

  onMount(() => {
    if (!mapEl) return
    map = L.map(mapEl, {
      zoomControl: false,
      attributionControl: true,
    })
    const resize = new ResizeObserver(() => map?.invalidateSize())
    resize.observe(mapEl)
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
    startGeolocation()
    return () => {
      resize.disconnect()
      stopGeolocation()
      tileLayer = null
      userLayer = null
      teamLayer = null
      startLayer = null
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
    teamPaths
    startMarker
    if (map) renderLayers()
  })
</script>

<div class="map-wrap">
  <div class="map-canvas" bind:this={mapEl} aria-label="Christmas Quest map"></div>
</div>

<div class="map-status">
  <div class="map-banners">
    {#if connected === false}
      <div class="map-banner">Reconnecting to live updates…</div>
    {/if}

    {#if tilesFailed}
      <div class="map-banner" role="status">Map tiles unavailable — check your connection.</div>
    {/if}

    {#if geoDenied}
      <div class="map-banner" role="status">Location off — your position isn't shown. Check-ins still appear.</div>
    {/if}
  </div>

  {#if loading}
    <p class="map-note muted" role="status">Loading map…</p>
  {:else if loadError}
    <div class="map-overlay">
      <p><WarningIcon /> Couldn't load map data.</p>
      <button class="btn btn-secondary" type="button" onclick={() => void load()}>Retry</button>
    </div>
  {:else if tilesFailed}
    <!-- m1: fallback view — tiles dead, but the check-in data still is. -->
    <div class="map-overlay fallback">
      <p><WarningIcon /> Map tiles unavailable. Last check-ins:</p>
      <ul class="fallback-list">
        {#each lastCheckIns as p (p.team.id)}
          <li>
            <span><i class="team-dot" style="--c:{p.hex}"></i>{p.label}</span>
            <a
              href="https://www.openstreetmap.org/?mlat={p.last![0]}&mlon={p.last![1]}#map=17/{p.last![0]}/{p.last![1]}"
              target="_blank"
              rel="noopener"
              >{p.last![0].toFixed(5)}, {p.last![1].toFixed(5)}</a
            >
          </li>
        {/each}
        {#if lastCheckIns.length === 0}
          <li class="muted">No check-ins yet.</li>
        {/if}
      </ul>
    </div>
  {:else if !hasCheckIns}
    <p class="map-note muted" role="status">No check-ins yet — they appear as teams submit tasks.</p>
  {/if}
</div>

<style>
  .map-wrap {
    position: relative;
    flex: 1;
    min-height: min(12rem, 50dvh);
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

  .map-banners {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 6px;
  }

  .map-banners:has(.map-banner) {
    padding: 6px 12px;
  }

  .map-banner {
    background: light-dark(rgb(28 25 23 / 0.85), rgb(5 10 8 / 0.9));
    color: #fff;
    font-size: 0.8rem;
    padding: 6px 12px;
    border-radius: 999px;
  }

  .map-note {
    margin: 0;
    font-size: 0.8rem;
    padding: 6px 12px;
    text-align: center;
  }

  .map-overlay {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
    padding: 12px 16px;
  }

  .map-overlay p {
    margin: 0;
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

  .team-dot {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: var(--c, #374151);
    margin-right: 6px;
  }

  .fallback-list a {
    color: light-dark(#0e7490, #67e8f9);
    overflow-wrap: anywhere;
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

  :global(.start-marker) {
    width: 30px;
    height: 30px;
    border-radius: 50%;
    background: var(--card, #fff);
    border: 2px solid var(--text, #111);
    box-shadow: 0 1px 4px rgb(0 0 0 / 0.35);
    color: var(--text, #111);
    font-size: 18px;
    line-height: 1;
    display: flex;
    align-items: center;
    justify-content: center;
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
</style>
