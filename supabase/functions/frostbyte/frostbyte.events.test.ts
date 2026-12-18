// P-1608: the event-driven half of Frostbyte — deterministic reminders (no
// LLM, no API key), the halfway beat (LLM state-of-game commentary) and
// lead-change narration (LLM, debounced). The tick cadence itself is covered by
// frostbyte.integration.test.ts.
import { deepEqual, equal, match, ok } from 'node:assert/strict'

const TEAM_A = 'aaaa0000-0000-4000-8000-000000000001'
const TEAM_B = 'bbbb0000-0000-4000-8000-000000000002'
const TASK_RACE = 'cccc0000-0000-4000-8000-000000000001'
const TASK_BAKE = 'cccc0000-0000-4000-8000-000000000002'
const TASK_SELFIE = 'cccc0000-0000-4000-8000-000000000003'
const TASK_FINALE = 'cccc0000-0000-4000-8000-000000000004'

interface NarratorPost {
  id: string
  tick: number
  kind: string
  event_key: string | null
  game_start: string
  body: string
  created_at: string
  clock_minute: number | null
}

interface Harness {
  atMinute: (minute: number) => void
  end: (minute: number, voting?: boolean) => void
  finalise: () => void
  post: (tick?: unknown) => Promise<{ status: number; body: Record<string, unknown> }>
  posts: NarratorPost[]
  prompts: string[]
  submissions: Record<string, unknown>[]
  addSubmission: (teamId: string, taskId: string, minute: number) => void
  setInterval: (minutes: number) => void
  setLimits: (soft: number, hard: number) => void
  restore: () => void
}

function harness(options: { apiKey: boolean }): Harness {
  const originalEnv = [
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'OPENROUTER_API_KEY',
    'OPENROUTER_BASE_URL',
  ].map((key) => [key, Deno.env.get(key)] as const)
  const originalFetch = globalThis.fetch
  const originalNow = Date.now
  const originalServe = Deno.serve

  let now = Date.parse('2026-12-23T18:00:00Z')
  const iso = () => new Date(now).toISOString()
  const game = {
    game_start: iso(),
    ended_at: null as string | null,
    results_finalised_at: null as string | null,
    soft_limit_minutes: 60,
    hard_limit_minutes: 90,
    max_penalty: 50,
    test_mode: false,
    frostbyte_interval_minutes: 60,
  }
  const teams = [
    { id: TEAM_A, name: 'Reindeer', color: null, join_code: 'A' },
    { id: TEAM_B, name: 'Elves', color: null, join_code: 'B' },
  ]
  const tasks = [
    {
      id: TASK_RACE,
      title: 'Snowball race',
      category: 'quest',
      difficulty: 'easy',
      points: 100,
      first_team: false,
      is_return: false,
    },
    {
      id: TASK_BAKE,
      title: 'Cookie bake',
      category: 'quest',
      difficulty: 'easy',
      points: 200,
      first_team: false,
      is_return: false,
    },
    {
      id: TASK_SELFIE,
      title: 'Team selfie',
      category: 'quest',
      difficulty: 'easy',
      points: 50,
      first_team: false,
      is_return: true,
    },
    {
      id: TASK_FINALE,
      title: 'Grand finale',
      category: 'quest',
      difficulty: 'easy',
      points: 500,
      first_team: false,
      is_return: false,
    },
  ]
  const submissions: Record<string, unknown>[] = []
  const posts: NarratorPost[] = []
  const prompts: string[] = []
  let handler: (req: Request) => Response | Promise<Response>

  const atMinute = (minute: number) => {
    now = Date.parse(game.game_start) + minute * 60_000
  }
  const addSubmission = (teamId: string, taskId: string, minute: number) => {
    submissions.push({
      id: crypto.randomUUID(),
      team_id: teamId,
      task_id: taskId,
      person_id: null,
      status: 'approved',
      created_at: new Date(Date.parse(game.game_start) + minute * 60_000).toISOString(),
    })
  }

  const IGNORED = new Set(['select', 'order', 'or', 'limit', 'offset'])
  function matchesFilters(row: Record<string, unknown>, url: URL): boolean {
    for (const [key, value] of url.searchParams) {
      if (IGNORED.has(key)) continue
      const field = String(row[key])
      if (value.startsWith('eq.')) {
        if (field !== value.slice(3)) return false
      } else if (value.startsWith('neq.')) {
        if (field === value.slice(4)) return false
      } else if (value.startsWith('in.(')) {
        if (!value.slice(4, -1).split(',').includes(field)) return false
      } else {
        throw new Error(`Unexpected filter: ${key}=${value}`)
      }
    }
    return true
  }

  async function stubFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const req = new Request(input, init)
    const url = new URL(req.url)
    if (req.url === 'https://router.test/v1/chat/completions') {
      const { messages } = await req.json()
      prompts.push(messages[1].content)
      return Response.json({
        choices: [
          {
            finish_reason: 'stop',
            message: { content: `Narration ${prompts.length}: the race is on.` },
          },
        ],
      })
    }
    equal(url.origin, 'https://quest.test')
    const table = url.pathname.replace('/rest/v1/', '')
    const single = req.headers.get('accept')?.includes('vnd.pgrst.object')
    const minute = Math.floor((now - Date.parse(game.game_start)) / 60_000)
    const covered = posts.find((p) => p.clock_minute === minute)
    if (table === 'rpc/post_frostbyte_reminder') {
      const { started_at, event_tick, event_kind, post_body } = await req.json()
      equal(started_at, game.game_start)
      if (!posts.some((p) => p.event_key === event_kind)) {
        posts.push({
          id: crypto.randomUUID(),
          tick: event_tick,
          kind: event_kind,
          event_key: event_kind,
          game_start: started_at,
          body: covered ? '' : post_body,
          created_at: iso(),
          clock_minute: covered ? null : minute,
        })
        if (covered) covered.body = `${post_body}\n\n${covered.body}`
      }
      return new Response(null, { status: 204 })
    }
    if (table === 'rpc/publish_frostbyte_claim') {
      const args = await req.json()
      const claim = posts.find((p) => p.id === args.claim_id && !p.body)
      if (!claim || args.minute !== minute) return Response.json(false)
      if (covered) return Response.json({ code: '23505' }, { status: 409 })
      claim.body = args.post_body
      claim.clock_minute = minute
      return Response.json(true)
    }
    if (table === 'game_state') return Response.json(single ? game : [game])
    if (table === 'tasks') {
      const rows = tasks.filter((task) => matchesFilters(task, url))
      const limit = Number(url.searchParams.get('limit') ?? rows.length)
      return Response.json(rows.slice(0, limit))
    }
    if (table === 'teams') return Response.json(teams)
    if (table === 'submissions') return Response.json(submissions)
    if (table === 'bonuses' || table === 'bonus_awards') return Response.json([])
    equal(table, 'narrator_posts')
    if (req.method === 'POST') {
      const { tick, kind, event_key, game_start, body } = await req.json()
      equal(game_start, game.game_start)
      equal(typeof body, 'string')
      const clash = posts.some((p) => {
        if (p.game_start !== game_start) return false
        return event_key == null
          ? p.event_key == null && p.tick === tick
          : p.event_key === event_key && p.kind === kind
      })
      if (clash) {
        return Response.json({ code: '23505', message: 'duplicate narrator post' }, { status: 409 })
      }
      const row = {
        id: crypto.randomUUID(),
        tick,
        kind,
        event_key: event_key ?? null,
        game_start,
        body,
        created_at: iso(),
        clock_minute: null,
      }
      posts.push(row)
      return Response.json({ id: row.id }, { status: 201 })
    }

    const matches = posts.filter((row) => matchesFilters({ ...row }, url))
    if (req.method === 'DELETE') {
      for (const row of matches) posts.splice(posts.indexOf(row), 1)
      return Response.json(matches)
    }
    const offset = Number(url.searchParams.get('offset') ?? '0')
    const limit = Number(url.searchParams.get('limit') ?? matches.length)
    const page = matches.slice(offset, offset + limit)
    return Response.json(single ? (page[0] ?? null) : page)
  }

  for (const [key, value] of Object.entries({
    SUPABASE_URL: 'https://quest.test',
    SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-role',
    OPENROUTER_BASE_URL: 'https://router.test/v1',
  })) {
    Deno.env.set(key, value)
  }
  if (options.apiKey) Deno.env.set('OPENROUTER_API_KEY', 'fixture-openrouter-key')
  else Deno.env.delete('OPENROUTER_API_KEY')
  Date.now = () => now
  Deno.serve = ((serveHandler: typeof handler) => {
    handler = serveHandler
  }) as typeof Deno.serve
  globalThis.fetch = stubFetch

  return {
    atMinute,
    end: (minute: number, voting = false) => {
      atMinute(minute)
      game.ended_at = iso()
      if (!voting) game.results_finalised_at = game.ended_at
    },
    finalise: () => {
      game.results_finalised_at = iso()
    },
    post: async (tick: unknown = 'watch') => {
      const response = await handler(
        new Request('https://edge.test/frostbyte', {
          method: 'POST',
          body: JSON.stringify({ tick }),
        })
      )
      return { status: response.status, body: await response.json() }
    },
    posts,
    prompts,
    submissions,
    addSubmission,
    setInterval: (minutes: number) => {
      game.frostbyte_interval_minutes = minutes
    },
    setLimits: (soft, hard) => {
      game.soft_limit_minutes = soft
      game.hard_limit_minutes = hard
    },
    // Restore the module-global stubs the caller replaced.
    restore: () => {
      Deno.serve = originalServe
      Date.now = originalNow
      globalThis.fetch = originalFetch
      for (const [key, value] of originalEnv) {
        if (value === undefined) Deno.env.delete(key)
        else Deno.env.set(key, value)
      }
    },
  }
}

Deno.test('Frostbyte deterministic reminders need no LLM and post once each', async (t) => {
  const h = harness({ apiKey: false })
  try {
    await import('./index.ts?deterministic')
    const notConfigured = { status: 200, body: { ok: false, error: 'not configured' } }

    await t.step('nothing fires before halfway', async () => {
      h.atMinute(29.9)
      deepEqual(await h.post(), notConfigured)
      equal(h.posts.length, 0)
      equal(h.prompts.length, 0)
    })

    await t.step('the halfway beat posts nothing without an API key', async () => {
      h.atMinute(30)
      deepEqual(await h.post(), notConfigured)
      equal(h.posts.length, 0)
      equal(h.prompts.length, 0)
      h.atMinute(31)
      deepEqual(await h.post(), notConfigured)
      equal(h.posts.length, 0)
    })

    await t.step('the soft warning explains the decay window and the penalty cap', async () => {
      h.atMinute(49)
      await h.post()
      equal(h.posts.length, 0)
      h.atMinute(50)
      deepEqual(await h.post(), notConfigured)
      equal(h.posts.length, 1)
      const warning = h.posts[0]
      equal(warning.kind, 'soft-warning')
      equal(warning.tick, -102)
      match(warning.body, /10 minutes until the soft deadline at minute 60/)
      match(warning.body, /full points at 60/)
      match(warning.body, /nothing at the 90-minute hard stop/)
      match(warning.body, /stops growing at 50 points/)
      h.atMinute(55)
      await h.post()
      equal(h.posts.length, 1)
    })

    await t.step('the hard warning explains rejection and the capped penalty', async () => {
      h.atMinute(80)
      deepEqual(await h.post(), notConfigured)
      equal(h.posts.length, 2)
      const warning = h.posts[1]
      equal(warning.kind, 'hard-warning')
      equal(warning.tick, -103)
      match(warning.body, /10 minutes until the hard stop at minute 90/)
      match(warning.body, /submissions after that are rejected/)
      match(warning.body, /50-point cap/)
      h.atMinute(89)
      await h.post()
      equal(h.posts.length, 2)
    })

    await t.step('the submissions-closed notice posts once before voting ends', async () => {
      h.end(95, true)
      equal((await h.post()).body.reason, 'voting in progress')
      equal(h.posts.length, 3)
      const closing = h.posts[2]
      equal(closing.kind, 'game-end')
      equal(closing.tick, -104)
      match(closing.body, /stopped at minute 95/)
      match(closing.body, /No further submissions count/)
      equal((await h.post()).body.reason, 'voting in progress')
      equal((await h.post('over')).status, 409)
      h.atMinute(100)
      h.finalise()
      deepEqual(await h.post(), notConfigured)
      deepEqual(await h.post('over'), notConfigured)
      equal(h.posts.length, 3)
    })

    await t.step('every reminder is a complete post and no LLM was called', () => {
      equal(h.prompts.length, 0)
      ok(h.posts.every((post) => post.body.length > 0))
      const keys = new Set(h.posts.map((post) => `${post.kind}:${post.event_key}`))
      equal(keys.size, 3)
      equal(
        h.posts.some((post) => post.kind === 'halfway'),
        false
      )
    })
  } finally {
    h.restore()
  }
})

Deno.test('Frostbyte halfway is LLM state-of-game commentary', async (t) => {
  const h = harness({ apiKey: true })
  try {
    await import('./index.ts?halfway')

    await t.step('nothing before halfway to the soft limit', async () => {
      h.atMinute(29.9)
      equal((await h.post()).body.reason, 'no due tick')
      equal(h.posts.length, 0)
      equal(h.prompts.length, 0)
    })

    await t.step('halfway posts once, from the real standings', async () => {
      h.addSubmission(TEAM_A, TASK_RACE, 5)
      h.addSubmission(TEAM_B, TASK_BAKE, 6)
      h.atMinute(30)
      deepEqual(await h.post(), { status: 200, body: { ok: true, tick: -101, posted: true } })
      equal(h.posts.length, 1)
      const [halfway] = h.posts
      equal(halfway.kind, 'halfway')
      equal(halfway.event_key, 'halfway')
      equal(halfway.tick, -101)
      equal(halfway.body, 'Narration 1: the race is on.')
      equal(h.prompts.length, 1)
      match(h.prompts[0], /minute 30, the halfway mark to the soft deadline at minute 60/)
      match(h.prompts[0], /Elves: 200 pts/)
      match(h.prompts[0], /Reindeer: 100 pts/)
    })

    await t.step('later polls never repeat the beat', async () => {
      for (const minute of [31, 45, 60]) {
        h.atMinute(minute)
        await h.post()
      }
      equal(h.posts.filter((post) => post.kind === 'halfway').length, 1)
      equal(h.prompts.filter((prompt) => prompt.includes('the halfway mark')).length, 1)
    })
  } finally {
    h.restore()
  }

  await t.step('no API key leaves the halfway beat silent', async () => {
    const silent = harness({ apiKey: false })
    try {
      await import('./index.ts?halfway-no-key')
      silent.addSubmission(TEAM_A, TASK_RACE, 5)
      silent.atMinute(30)
      deepEqual(await silent.post(), { status: 200, body: { ok: false, error: 'not configured' } })
      equal(silent.posts.length, 0)
      equal(silent.prompts.length, 0)
    } finally {
      silent.restore()
    }
  })
})

Deno.test('Frostbyte halfway owns minute 3 and the interval resumes at minute 6', async () => {
  const h = harness({ apiKey: true })
  try {
    await import('./index.ts?halfway-collision')
    h.setLimits(6, 18)
    h.setInterval(3)
    h.atMinute(3)
    await Promise.all([h.post(), h.post(3)])
    h.atMinute(3.5)
    equal((await h.post()).body.reason, 'clock minute covered')
    deepEqual(
      h.posts.map((p) => [p.kind, p.clock_minute]),
      [['halfway', 3]]
    )
    h.atMinute(4)
    equal((await h.post(3)).body.reason, 'clock minute passed')
    equal((await h.post()).body.reason, 'no due tick')
    h.atMinute(6)
    equal((await h.post()).body.posted, true)
    deepEqual(
      h.posts.map((p) => [p.tick, p.clock_minute]),
      [
        [-101, 3],
        [6, 6],
      ]
    )
    equal(h.prompts.length, 2)
  } finally {
    h.restore()
  }
})

Deno.test(
  'Frostbyte warns instead of posting an interval; the next minute is available',
  async () => {
    const h = harness({ apiKey: true })
    try {
      await import('./index.ts?warning-collision')
      h.setLimits(13, 40)
      h.setInterval(1)
      h.atMinute(2)
      equal((await h.post()).body.posted, true)
      h.atMinute(3)
      await h.post()
      await h.post(3)
      h.atMinute(4)
      equal((await h.post()).body.posted, true)
      deepEqual(
        h.posts.map((p) => [p.kind, p.clock_minute]),
        [
          ['interval', 2],
          ['soft-warning', 3],
          ['interval', 4],
        ]
      )
      match(h.posts[1].body, /10 minutes until the soft deadline at minute 13/)
      equal(h.prompts.length, 2)

      h.end(4.25)
      await h.post()
      await h.post('over')
      const visible = h.posts.filter((p) => p.body)
      equal(visible.length, 3)
      match(visible[2].body, /The clock stopped at minute 4/)
      match(visible[2].body, /Narration 2/)
      equal(visible[2].body.match(/The clock stopped/g)?.length, 1)
      h.atMinute(5)
      equal((await h.post()).body.tick, 0)
      equal(h.posts.filter((p) => p.body).length, 4)
    } finally {
      h.restore()
    }
  }
)

Deno.test('Frostbyte defers halfway when it becomes due after an interval posted', async () => {
  const h = harness({ apiKey: true })
  try {
    await import('./index.ts?late-halfway')
    h.setLimits(7, 18)
    h.setInterval(1)
    h.atMinute(3)
    equal((await h.post()).body.tick, 3)
    h.atMinute(3.5)
    equal((await h.post()).body.reason, 'clock minute covered')
    h.atMinute(4)
    equal((await h.post()).body.tick, -101)
    deepEqual(
      h.posts.map((p) => p.clock_minute),
      [3, 4]
    )
  } finally {
    h.restore()
  }
})

Deno.test('Frostbyte keeps both warnings when their windows coincide', async () => {
  const h = harness({ apiKey: false })
  try {
    await import('./index.ts?overlapping-warnings')
    h.setLimits(13, 14)
    h.atMinute(4)
    await h.post()
    await h.post()
    const visible = h.posts.filter((p) => p.body)
    equal(visible.length, 1)
    match(visible[0].body, /9 minutes until the soft deadline/)
    match(visible[0].body, /10 minutes until the hard stop/)
  } finally {
    h.restore()
  }
})

Deno.test('Frostbyte lead changes narrate once per change and debounce', async (t) => {
  const h = harness({ apiKey: true })
  try {
    await import('./index.ts?lead-change')

    await t.step('no leader posts nothing', async () => {
      h.atMinute(4)
      equal((await h.post()).body.reason, 'no due tick')
      equal(h.posts.length, 0)
      equal(h.prompts.length, 0)
    })

    await t.step('the first leader is announced instead of the interval', async () => {
      h.setInterval(5)
      h.addSubmission(TEAM_A, TASK_RACE, 5)
      h.atMinute(5)
      deepEqual(await h.post(), { status: 200, body: { ok: true, tick: -110, posted: true } })
      equal(h.posts.length, 1)
      equal(h.posts[0].kind, 'lead-change')
      equal(h.posts[0].event_key, 'lead:aaaa0000-0000-4000-8000-000000000001:5')
      match(h.prompts[0], /Reindeer has just taken first place/)
      match(h.prompts[0], /Current standings/)
      equal((await h.post()).body.reason, 'clock minute covered')
      h.setInterval(60)
    })

    await t.step('a second poll does not repeat the same change', async () => {
      h.atMinute(6)
      equal((await h.post()).body.reason, 'no due tick')
      equal(h.posts.length, 1)
      equal(h.prompts.length, 1)
    })

    await t.step('a change inside the five-minute window is debounced', async () => {
      h.addSubmission(TEAM_B, TASK_BAKE, 7)
      h.atMinute(7)
      equal((await h.post()).body.reason, 'no due tick')
      equal(h.posts.length, 1)
      equal(h.prompts.length, 1)
    })

    await t.step('the pending change posts once the window closes', async () => {
      h.atMinute(11)
      deepEqual(await h.post(), { status: 200, body: { ok: true, tick: -110, posted: true } })
      equal(h.posts.length, 2)
      equal(h.posts[1].event_key, 'lead:bbbb0000-0000-4000-8000-000000000002:11')
      match(h.prompts[1], /Elves has just taken first place from Reindeer/)
      h.atMinute(12)
      equal((await h.post()).body.reason, 'no due tick')
      equal(h.posts.length, 2)
    })

    await t.step('a team that takes the lead back gets a fresh key', async () => {
      h.addSubmission(TEAM_A, TASK_FINALE, 12)
      h.atMinute(13)
      equal((await h.post()).body.reason, 'no due tick')
      equal(h.posts.length, 2)
      h.atMinute(17)
      deepEqual(await h.post(), { status: 200, body: { ok: true, tick: -110, posted: true } })
      equal(h.posts.length, 3)
      equal(h.posts[2].event_key, 'lead:aaaa0000-0000-4000-8000-000000000001:17')
      match(h.prompts[2], /Reindeer has just taken first place from Elves/)
      equal(new Set(h.posts.map((post) => post.event_key)).size, 3)
    })
  } finally {
    h.restore()
  }
})
