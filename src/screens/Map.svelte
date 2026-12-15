<script lang="ts">
  import { mount, onMount, tick, unmount } from 'svelte'
  import { MediaQuery } from 'svelte/reactivity'
  import L from 'leaflet'
  import 'leaflet/dist/leaflet.css'
  import type { Supabase } from '../lib/supabase'
  import { categoryLabel } from '../lib/bonuses'
  import { categoryIcon } from '../lib/category-icons'
  import { teamInk } from '../lib/config'
  import { fmtFeedTime } from '../lib/feed'
  import { serializeRefresh } from '../lib/refresh'
  import CloseDarkIcon from '../lib/icons/CloseDarkIcon.svelte'
  import CloseLightIcon from '../lib/icons/CloseLightIcon.svelte'
  import FlaggedIcon from '../lib/icons/FlaggedIcon.svelte'
  import WarningDarkIcon from '../lib/icons/WarningDarkIcon.svelte'
  import WarningLightIcon from '../lib/icons/WarningLightIcon.svelte'
  import {
    buildCheckIns,
    buildTeamPaths,
    fetchMapSnapshot,
    pillMarkup,
    subscribeMap,
    type CheckIn,
    type MapSnapshot,
    type TeamPath,
  } from '../lib/map'

  let { supabase, teamId = null }: { supabase: Supabase; teamId?: string | null } = $props()

  const BUBBLE_ID = 'map-bubble'
  const BUBBLE_TITLE_ID = 'map-bubble-title'
  const BUBBLE_INSET = 8
  const SELECTED_Z_OFFSET = 1000

  type Pill = {
    marker: L.Marker
    sig: string
    category: string
    icon: Record<string, unknown> | null
  }

  const darkScheme = new MediaQuery('prefers-color-scheme: dark')
  const WarningIcon = $derived(darkScheme.current ? WarningDarkIcon : WarningLightIcon)
  const CloseIcon = $derived(darkScheme.current ? CloseDarkIcon : CloseLightIcon)

  let snap = $state<MapSnapshot | null>(null)
  let loading = $state(true)
  let loadError = $state(false)
  let connected = $state(false)
  let tilesFailed = $state(false)
  let selectedId = $state<string | null>(null)
  let now = $state(Date.now())
  let bubbleEl = $state<HTMLElement | null>(null)
  let listHeadingEl = $state<HTMLElement | null>(null)

  // The viewer's own position — display-only, never used to validate anything
  // and never persisted. Requested while the map screen is open.
  let userPos = $state<[number, number] | null>(null)
  let userAccuracy = $state<number | null>(null)
  let geoDenied = $state(false)

  let mapEl: HTMLDivElement | undefined = $state()
  let map: L.Map | null = null
  let tileLayer: L.TileLayer | null = null
  let pathLayer: L.LayerGroup | null = null
  let pillLayer: L.LayerGroup | null = null
  let startLayer: L.LayerGroup | null = null
  const pills = new Map<string, Pill>()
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
    const focusedId = focusedCheckInId()
    const next = buildCheckIns(s, teamId)
    snap = s
    loading = false
    if (selectedId !== null && !next.some((c) => c.id === selectedId)) selectedId = null
    if (focusedId !== null && !next.some((c) => c.id === focusedId)) {
      await tick()
      const fallback = listHeadingEl ?? mapEl
      fallback?.focus({ preventScroll: true })
    }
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

  $effect(() => {
    const t = setInterval(() => (now = Date.now()), 30000)
    return () => clearInterval(t)
  })

  const teamPaths = $derived(snap ? buildTeamPaths(snap) : [])
  const startMarker = $derived(snap?.startMarker ?? null)
  const checkIns = $derived(snap ? buildCheckIns(snap, teamId) : [])
  const hasCheckIns = $derived(checkIns.length > 0)
  const newestFirst = $derived([...checkIns].reverse())
  const selected = $derived(checkIns.find((c) => c.id === selectedId) ?? null)
  const lastCheckIns = $derived(teamPaths.filter((p) => p.last))

  function focusedCheckInId(): string | null {
    const el = document.activeElement
    if (!(el instanceof HTMLElement)) return null
    return el.closest<HTMLElement>('[data-check-in]')?.dataset.checkIn ?? null
  }

  function fitOnce(): void {
    if (!map || didFitBounds || (snap === null && !loadError)) return
    map.invalidateSize({ animate: false })
    const pts: [number, number][] = checkIns.map((c) => [c.lat, c.lng])
    // The start marker is part of the frame: it is the return-task anchor.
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

  function syncPaths(): void {
    if (!map || !pathLayer) return
    pathLayer.clearLayers()
    for (const path of teamPaths) addTeamPath(path)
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
          <span class="map-popup-meta">Return here to complete the return task.</span>
        </div>`
      )
      .addTo(startLayer)
    startLayer.addTo(map)
  }

  function addTeamPath(path: TeamPath): void {
    if (!pathLayer || path.points.length < 2) return
    L.polyline(path.points, { color: path.hex, weight: 3, opacity: 0.75 }).addTo(pathLayer)
    // Small dots for intermediate check-ins so the path has visible stops.
    for (const pt of path.points.slice(0, -1)) {
      L.circleMarker(pt, {
        color: path.hex,
        weight: 1,
        fillColor: path.hex,
        fillOpacity: 0.8,
        radius: 3,
      }).addTo(pathLayer)
    }
  }

  function pillSignature(c: CheckIn, dark: boolean): string {
    return [c.category, c.teamName, c.teamHex, c.teamInitial, c.taskTitle, c.flagged, dark].join(
      '\u0000'
    )
  }

  function pillIcon(c: CheckIn): L.DivIcon {
    return L.divIcon({
      className: 'map-pin-icon',
      html: pillMarkup(c),
      iconSize: [0, 0],
      iconAnchor: [0, 0],
    })
  }

  function syncPills(): void {
    if (!map || !pillLayer) return
    const dark = darkScheme.current
    const live = new Set<string>()
    for (const c of checkIns) {
      live.add(c.id)
      const sig = pillSignature(c, dark)
      const pill = pills.get(c.id)
      if (!pill) {
        addPill(c, sig)
        continue
      }
      pill.marker.setLatLng([c.lat, c.lng])
      if (pill.sig !== sig) replacePill(c, sig)
    }
    for (const [id, pill] of pills) {
      if (live.has(id)) continue
      pillLayer.removeLayer(pill.marker)
      pills.delete(id)
    }
    for (const [id, pill] of pills) syncPillState(id, pill)
    fitOnce()
  }

  function addPill(c: CheckIn, sig: string): void {
    if (!pillLayer) return
    const id = c.id
    const marker = L.marker([c.lat, c.lng], { icon: pillIcon(c), keyboard: false })
    pills.set(id, { marker, sig, category: c.category, icon: null })
    marker.on('add', () => attachPill(id))
    marker.on('remove', () => detachPill(id))
    marker.on('click', () => void openCheckIn(id))
    pillLayer.addLayer(marker)
  }

  function attachPill(id: string): void {
    const pill = pills.get(id)
    if (!pill) return
    unmountPillIcon(pill)
    const slot = pill.marker.getElement()?.querySelector<HTMLElement>('[data-pill-icon]')
    if (slot) pill.icon = mount(categoryIcon(pill.category, darkScheme.current), { target: slot })
    syncPillState(id, pill)
  }

  function detachPill(id: string): void {
    const pill = pills.get(id)
    if (pill) unmountPillIcon(pill)
  }

  function replacePill(c: CheckIn, sig: string): void {
    const pill = pills.get(c.id)
    if (!pill) return
    const hadFocus = pill.marker.getElement()?.contains(document.activeElement) ?? false
    unmountPillIcon(pill)
    pill.sig = sig
    pill.category = c.category
    pill.marker.setIcon(pillIcon(c))
    attachPill(c.id)
    if (hadFocus) pillButton(c.id)?.focus({ preventScroll: true })
  }

  function unmountPillIcon(pill: Pill): void {
    if (!pill.icon) return
    void unmount(pill.icon)
    pill.icon = null
  }

  function syncPillState(id: string, pill: Pill): void {
    const open = id === selectedId
    pill.marker.setZIndexOffset(open ? SELECTED_Z_OFFSET : 0)
    const btn = pill.marker.getElement()?.querySelector<HTMLButtonElement>('.map-pill')
    if (!btn) return
    btn.setAttribute('aria-expanded', String(open))
    if (open) btn.setAttribute('aria-controls', BUBBLE_ID)
    else btn.removeAttribute('aria-controls')
  }

  function pillButton(id: string): HTMLButtonElement | null {
    return (
      mapEl?.querySelector<HTMLButtonElement>(`.map-pill[data-check-in="${CSS.escape(id)}"]`) ??
      null
    )
  }

  async function openCheckIn(id: string): Promise<void> {
    selectedId = id
    await tick()
    if (selectedId !== id) return
    const c = checkIns.find((x) => x.id === id)
    if (c) revealCheckIn(c)
    bubbleEl?.focus({ preventScroll: true })
  }

  function revealCheckIn(c: CheckIn): void {
    if (!map) return
    const inset = bubbleEl ? bubbleEl.offsetHeight + BUBBLE_INSET : 0
    map.panTo(map.unproject(map.project([c.lat, c.lng]).subtract([0, inset / 2])))
  }

  function closeCheckIn(): void {
    const id = selectedId
    selectedId = null
    if (id !== null) pillButton(id)?.focus({ preventScroll: true })
  }

  function onWindowKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape' && selectedId !== null) closeCheckIn()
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
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 }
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
    pathLayer = L.layerGroup().addTo(map)
    pillLayer = L.layerGroup().addTo(map)
    renderStartMarker()
    syncPaths()
    syncPills()
    startGeolocation()
    return () => {
      resize.disconnect()
      stopGeolocation()
      for (const pill of pills.values()) unmountPillIcon(pill)
      pills.clear()
      tileLayer = null
      userLayer = null
      pathLayer = null
      pillLayer = null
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
    teamPaths
    if (map) syncPaths()
  })

  $effect(() => {
    startMarker
    if (map) renderStartMarker()
  })

  $effect(() => {
    checkIns
    selectedId
    darkScheme.current
    if (map) syncPills()
  })
</script>

<svelte:window onkeydown={onWindowKeydown} />

<div class="map-wrap">
  <div class="map-canvas" bind:this={mapEl} aria-label="Christmas Quest map"></div>
  {#if selected}
    {@const Icon = categoryIcon(selected.category, darkScheme.current)}
    <div
      class="map-bubble"
      id={BUBBLE_ID}
      role="dialog"
      aria-labelledby={BUBBLE_TITLE_ID}
      tabindex="-1"
      data-check-in={selected.id}
      bind:this={bubbleEl}
    >
      <div class="map-bubble-head">
        <h3 id={BUBBLE_TITLE_ID}><Icon /> {selected.taskTitle}</h3>
        <button
          class="map-bubble-close"
          type="button"
          aria-label="Close details"
          onclick={closeCheckIn}
        >
          <CloseIcon />
        </button>
      </div>
      <dl class="map-bubble-facts">
        <div>
          <dt>Team</dt>
          <dd>
            <i class="team-dot" style="--c:{selected.teamHex}"></i>{selected.teamName}
            {#if selected.isOwn}<span class="own-team-tag">Your team</span>{/if}
          </dd>
        </div>
        <div>
          <dt>Category</dt>
          <dd>{categoryLabel(selected.category) || 'Uncategorized'}</dd>
        </div>
        <div>
          <dt>Checked in</dt>
          <dd><time datetime={selected.createdAt}>{fmtFeedTime(selected.createdAt, now)}</time></dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>
            {#if selected.flagged}<FlaggedIcon /> Flagged for review{:else}Approved{/if}
          </dd>
        </div>
      </dl>
    </div>
  {/if}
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
      <div class="map-banner" role="status">
        Location off — your position isn't shown. Check-ins still appear.
      </div>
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
            <span>
              <i class="team-dot" style="--c:{p.hex}"></i>{p.label}
              {#if teamId !== null && p.team.id === teamId}
                <span class="own-team-tag">Your team</span>
              {/if}
            </span>
            <a
              href="https://www.openstreetmap.org/?mlat={p.last![0]}&mlon={p.last![1]}#map=17/{p
                .last![0]}/{p.last![1]}"
              target="_blank"
              rel="noopener"
            >
              {p.last![0].toFixed(5)}, {p.last![1].toFixed(5)}
            </a>
          </li>
        {/each}
        {#if lastCheckIns.length === 0}
          <li class="muted">No check-ins yet.</li>
        {/if}
      </ul>
    </div>
  {:else if !hasCheckIns}
    <p class="map-note muted" role="status">No check-ins yet.</p>
  {/if}
</div>

{#if hasCheckIns && !loading && !loadError}
  <section class="check-ins" aria-labelledby="check-ins-heading">
    <h2 id="check-ins-heading" tabindex="-1" bind:this={listHeadingEl}>Check-ins</h2>
    <ul class="check-in-list">
      {#each newestFirst as c (c.id)}
        {@const Icon = categoryIcon(c.category, darkScheme.current)}
        <li>
          <button
            class="check-in-item"
            type="button"
            data-check-in={c.id}
            aria-current={c.id === selectedId ? 'true' : undefined}
            onclick={() => openCheckIn(c.id)}
          >
            <span
              class="ci-team"
              style="--c:{c.teamHex};--team-ink:{teamInk(c.teamHex)}"
              aria-hidden="true"
            >
              {c.teamInitial}
            </span>
            <span class="ci-body">
              <span class="ci-task"><Icon /> {c.taskTitle}</span>
              <span class="ci-meta">
                {c.teamName}
                {#if c.isOwn}<span class="own-team-tag">Your team</span>{/if}
                | {c.personName} |
                <time datetime={c.createdAt}>{fmtFeedTime(c.createdAt, now)}</time>
              </span>
            </span>
            {#if c.flagged}<span class="badge badge-medium">flagged</span>{/if}
          </button>
        </li>
      {/each}
    </ul>
  </section>
{/if}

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

  .own-team-tag {
    display: inline-block;
    margin-inline-start: 6px;
    padding: 1px 8px;
    border: 1px solid var(--border-strong);
    border-radius: 999px;
    background: var(--card-soft);
    color: var(--text);
    font-size: 0.75rem;
    font-weight: 700;
    white-space: nowrap;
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

  :global(.map-pill) {
    position: absolute;
    top: 0;
    left: 0;
    transform: translate(-50%, -50%);
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: var(--target-size);
    min-height: var(--target-size);
    margin: 0;
    padding: 0 8px 0 4px;
    background: var(--card);
    color: var(--text);
    border: 2px solid var(--team, #374151);
    border-radius: 999px;
    box-shadow: 0 1px 4px rgb(0 0 0 / 0.3);
    line-height: 1;
    white-space: nowrap;
  }

  :global(.map-pill.is-flagged) {
    border-style: dashed;
  }

  :global(.map-pill[aria-expanded='true']) {
    box-shadow:
      0 0 0 3px var(--gold),
      0 1px 4px rgb(0 0 0 / 0.3);
  }

  :global(.map-pill-icon) {
    display: inline-flex;
    font-size: 1.1rem;
  }

  :global(.map-pill-team) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: var(--team, #374151);
    color: var(--team-ink, #fff);
    border: 2px solid #fff;
    font-size: 0.85rem;
    font-weight: 800;
  }

  :global(.map-pill-own) {
    display: inline-flex;
    align-items: center;
    font-size: 0.75rem;
    font-weight: 800;
    color: var(--text);
    padding-inline-end: 4px;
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

  .map-bubble {
    position: absolute;
    top: 8px;
    left: 8px;
    right: 8px;
    z-index: 1100;
    display: flex;
    flex-direction: column;
    gap: 6px;
    max-height: 55%;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 10px 12px;
    background: var(--card);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    box-shadow: var(--shadow-md);
  }

  .map-bubble-head {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    min-width: 0;
  }

  .map-bubble-head h3 {
    display: flex;
    align-items: center;
    gap: 6px;
    flex: 1 1 auto;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .map-bubble-close {
    flex: 0 0 auto;
    display: grid;
    place-items: center;
    min-width: var(--target-size);
    min-height: var(--target-size);
    margin: -8px -8px -8px 0;
    padding: 0;
    background: var(--card-soft);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 999px;
  }

  .map-bubble-facts {
    display: flex;
    flex-wrap: wrap;
    gap: 4px 14px;
    margin: 0;
    font-size: 0.875rem;
  }

  .map-bubble-facts > div {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0 6px;
    min-width: 0;
  }

  .map-bubble-facts dt {
    color: var(--muted);
  }

  .map-bubble-facts dd {
    display: inline-flex;
    align-items: center;
    min-width: 0;
    margin: 0;
    overflow-wrap: anywhere;
  }

  .check-ins {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 8px 12px 16px;
    /* Shrink inside the fixed map screen; the list keeps its own scroll. */
    flex: 0 1 auto;
    min-height: 0;
  }

  .check-ins h2 {
    font-size: 1rem;
  }

  .check-in-list {
    list-style: none;
    margin: 0;
    padding: 0;
    /* Clear the floating countdown pill at the end of the list's own scroll. */
    padding-block-end: calc(var(--countdown-pill-height, 0px) + 12px);
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: min(40dvh, 22rem);
    overflow-y: auto;
    overscroll-behavior: contain;
  }

  .check-in-item {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    min-height: var(--target-size);
    padding: 8px 10px;
    background: var(--card);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: 10px;
    text-align: start;
  }

  .check-in-item[aria-current='true'] {
    border-color: var(--gold);
    box-shadow: 0 0 0 2px var(--gold-soft);
  }

  .ci-team {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: 28px;
    height: 28px;
    border-radius: 50%;
    background: var(--c, #374151);
    color: var(--team-ink, #fff);
    font-size: 0.85rem;
    font-weight: 800;
  }

  .ci-body {
    display: flex;
    flex-direction: column;
    gap: 2px;
    flex: 1 1 auto;
    min-width: 0;
  }

  .ci-task {
    display: flex;
    align-items: center;
    gap: 6px;
    font-weight: 700;
    overflow-wrap: anywhere;
  }

  .ci-meta {
    color: var(--muted);
    font-size: 0.85rem;
    overflow-wrap: anywhere;
  }
</style>
