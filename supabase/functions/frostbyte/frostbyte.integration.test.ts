import { deepEqual, equal, fail, match } from 'node:assert/strict'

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

Deno.test('Frostbyte Edge Function: staged game clock and narrator claims', async (t) => {
  const env = {
    SUPABASE_URL: 'https://quest.test',
    SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-role',
    OPENROUTER_BASE_URL: 'https://router.test/v1',
    OPENROUTER_API_KEY: 'fixture-openrouter-key',
  }
  const originalEnv = Object.keys(env).map((key) => [key, Deno.env.get(key)] as const)
  const originalFetch = globalThis.fetch
  const originalNow = Date.now
  const originalServe = Deno.serve
  let handler: (req: Request) => Response | Promise<Response>
  let now = Date.parse('2026-12-23T18:00:00Z')
  const iso = () => new Date(now).toISOString()
  const game = {
    game_start: iso(),
    ended_at: null as string | null,
    results_finalised_at: null as string | null,
    // A realistic 60/90 game. The halfway beat at minute 30 is an LLM post and
    // is asserted explicitly below; the deterministic reminders (soft warning
    // from 50, hard warning from 80) stay out of the interval-cadence steps.
    soft_limit_minutes: 60,
    hard_limit_minutes: 90,
    max_penalty: 50,
    test_mode: true,
    frostbyte_interval_minutes: 10 as number | null,
  }
  const atMinute = (minute: number) => {
    now = Date.parse(game.game_start) + minute * 60_000
  }
  const posts: NarratorPost[] = []
  const prompts: string[] = []
  const voteTeam = { id: 'team-reindeer', name: 'Reindeer', join_code: 'DEER' }
  const voteBonus = {
    id: 'vote-bonus',
    name: 'Best entry',
    rule_type: 'vote',
    points: 15,
    active: true,
  }
  let voteAwardedAt: string | null = null
  const completePost = 'The hunt is underway. The race is still wide open!'
  const completeChoice = { finish_reason: 'stop', message: { content: completePost } }
  const completeResponse = { choices: [completeChoice] }
  let routerResponse: unknown = completeResponse
  let generationGate: (() => Promise<void>) | undefined
  const seedPost = (
    tick: number,
    body: string,
    kind = 'interval',
    eventKey: string | null = null
  ): NarratorPost => {
    const post = {
      id: crypto.randomUUID(),
      tick,
      kind,
      event_key: eventKey,
      game_start: game.game_start,
      body,
      created_at: iso(),
      clock_minute: null,
    }
    posts.push(post)
    return post
  }

  async function post(tick: unknown = 'watch') {
    const response = await handler(
      new Request('https://edge.test/frostbyte', { method: 'POST', body: JSON.stringify({ tick }) })
    )
    return { status: response.status, body: await response.json() }
  }

  async function expectPosted(tick: number) {
    deepEqual(await post(), { status: 200, body: { ok: true, tick, posted: true } })
    const rows = posts.filter((p) => p.tick === tick && p.game_start === game.game_start)
    equal(rows.length, 1)
    equal(rows[0].body, completePost)
  }

  try {
    for (const [key, value] of Object.entries(env)) Deno.env.set(key, value)
    Date.now = () => now
    Deno.serve = ((serveHandler: typeof handler) => {
      handler = serveHandler
    }) as typeof Deno.serve
    globalThis.fetch = async (input, init) => {
      const req = new Request(input, init)
      const url = new URL(req.url)
      if (req.url === `${env.OPENROUTER_BASE_URL}/chat/completions`) {
        const { max_tokens, reasoning, temperature, messages } = await req.json()
        equal(max_tokens, 1024)
        deepEqual(reasoning, { effort: 'low' })
        equal(temperature, 0.9)
        prompts.push(messages[1].content)
        await generationGate?.()
        return Response.json(routerResponse)
      }
      equal(url.origin, env.SUPABASE_URL)
      const table = url.pathname.replace('/rest/v1/', '')
      const single = req.headers.get('accept')?.includes('vnd.pgrst.object')
      const minute = Math.floor((now - Date.parse(game.game_start)) / 60_000)
      const covered = posts.find(
        (p) => p.game_start === game.game_start && p.clock_minute === minute
      )
      if (table === 'rpc/post_frostbyte_reminder') {
        const { started_at, event_tick, event_kind, post_body } = await req.json()
        equal(started_at, game.game_start)
        if (!posts.some((p) => p.game_start === started_at && p.event_key === event_kind)) {
          const reminder = seedPost(event_tick, covered ? '' : post_body, event_kind, event_kind)
          if (covered) covered.body = `${post_body}\n\n${covered.body}`
          else reminder.clock_minute = minute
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
      if (voteAwardedAt && !url.searchParams.has('or')) {
        if (table === 'teams') return Response.json([voteTeam])
        if (table === 'bonuses') return Response.json([voteBonus])
        if (table === 'bonus_awards') {
          return Response.json([
            {
              id: 'vote-award',
              team_id: voteTeam.id,
              bonus_id: voteBonus.id,
              is_vote: true,
              awarded_at: voteAwardedAt,
            },
          ])
        }
      }
      if (['teams', 'tasks', 'submissions', 'bonuses', 'bonus_awards'].includes(table)) {
        return Response.json([])
      }
      equal(table, 'narrator_posts')
      if (req.method === 'POST') {
        const { tick, kind, event_key, game_start, body } = await req.json()
        equal(game_start, game.game_start)
        equal(typeof body, 'string')
        // The two unique indexes: (tick, game_start) for tick-keyed rows,
        // (game_start, kind, event_key) for event rows.
        const clash = posts.some((p) => {
          if (p.game_start !== game_start) return false
          return event_key == null
            ? p.event_key == null && p.tick === tick
            : p.event_key === event_key && p.kind === kind
        })
        if (clash) {
          return Response.json(
            { code: '23505', message: 'duplicate narrator post' },
            { status: 409 }
          )
        }
        return Response.json({ id: seedPost(tick, body, kind, event_key).id }, { status: 201 })
      }

      const matches = posts.filter((p) => {
        return [...url.searchParams].every(([key, value]) => {
          if (key === 'select' || key === 'limit') return true
          const field = String(p[key as keyof NarratorPost])
          if (value.startsWith('eq.')) return field === value.slice(3)
          if (value.startsWith('neq.')) return field !== value.slice(4)
          if (value.startsWith('in.(')) return value.slice(4, -1).split(',').includes(field)
          return fail(`Unexpected filter: ${key}=${value}`)
        })
      })
      if (req.method === 'DELETE') {
        for (const row of matches) posts.splice(posts.indexOf(row), 1)
      } else {
        equal(req.method, 'GET')
      }
      const limit = Number(url.searchParams.get('limit') ?? matches.length)
      return Response.json(single ? (matches[0] ?? null) : matches.slice(0, limit))
    }
    await import('./index.ts')

    await t.step(
      'nothing before minute 10; direct ticks must be positive safe multiples',
      async () => {
        atMinute(9.999)
        equal((await post()).body.reason, 'no due tick')
        equal((await post(10)).status, 409)
        equal((await post('over')).status, 409)
        for (const tick of [0, -10, 15, 75, 10.5, '10', 9_007_199_254_741_000]) {
          const result = await post(tick)
          equal(result.status, 400)
          match(result.body.error, /positive safe integer multiple of 10/)
        }
        equal(posts.length, 0)
        equal(prompts.length, 0)
      }
    )

    await t.step(
      'minute 10: a racing watch poll cannot duplicate a claim or generation',
      async () => {
        atMinute(10)
        const entered = Promise.withResolvers<void>()
        const release = Promise.withResolvers<void>()
        generationGate = () => {
          entered.resolve()
          return release.promise
        }
        const first = expectPosted(10)
        try {
          await Promise.race([entered.promise, first.then(() => fail('Generation not reached'))])
          equal(posts.length, 1)
          equal(posts[0].body, '')
          equal((await post()).body.reason, 'in flight')
        } finally {
          generationGate = undefined
          release.resolve()
          await first
        }
        equal((await post()).body.reason, 'clock minute covered')
        equal((await post(10)).body.reason, 'already posted')
        equal(prompts.length, 1)
        match(prompts[0], /Game clock: minute 10/)
      }
    )

    await t.step(
      'minute 20 posts; old rows are preserved and a stale tick is recycled',
      async () => {
        atMinute(15)
        const old15 = seedPost(15, 'Old cadence')
        equal((await post()).body.reason, 'no due tick')
        atMinute(19.999)
        equal((await post()).body.reason, 'no due tick')
        atMinute(20)
        await expectPosted(20)
        atMinute(30)
        deepEqual(await post(), { status: 200, body: { ok: true, tick: -101, posted: true } })
        equal(posts.filter((p) => p.kind === 'halfway').length, 1)
        equal((await post()).body.reason, 'clock minute covered')
        atMinute(34)
        const stale = seedPost(40, '')
        atMinute(40)
        await expectPosted(40)
        equal(posts.includes(stale), false)
        equal(old15.body, 'Old cadence')
      }
    )

    await t.step('test mode tops out at tick 120; the wrap-up waits for vote awards', async () => {
      atMinute(120)
      await expectPosted(120)
      atMinute(24 * 60)
      equal((await post()).body.reason, 'no due tick')
      game.ended_at = iso()
      equal((await post()).body.reason, 'voting in progress')
      const notices = posts.filter((p) => p.kind === 'game-end')
      equal(notices.length, 1)
      match(notices[0].body, /No further submissions count/)
      equal((await post('over')).status, 409)
      atMinute(1480)
      equal((await post()).body.reason, 'voting in progress')
      equal(prompts.length, 5)
      voteAwardedAt = game.results_finalised_at = iso()
      await expectPosted(0)
      voteAwardedAt = null
      match(prompts.at(-1)!, /ran 1440 minutes total/)
      match(prompts.at(-1)!, /Reindeer: 15 pts/)
      equal(posts.filter((p) => p.kind === 'game-end').length, 1)
      equal((await post()).body.reason, 'already posted')
      equal((await post('over')).body.reason, 'already posted')
      equal((await post(130)).status, 409)
      equal(prompts.length, 6)
    })

    await t.step(
      'timed games exclude the hard-limit tick and do not catch up earlier ticks',
      async () => {
        game.game_start = iso()
        game.ended_at = null
        game.results_finalised_at = null
        game.soft_limit_minutes = 6
        game.hard_limit_minutes = 10
        game.test_mode = false
        atMinute(3)
        deepEqual(await post(), { status: 200, body: { ok: true, tick: -101, posted: true } })
        atMinute(10)
        equal((await post()).body.reason, 'no due tick')
        equal((await post(10)).body.reason, 'no due tick')
        equal(
          posts.some((p) => p.game_start === game.game_start && p.kind === 'interval'),
          false
        )
      }
    )

    await t.step('a configured 5-minute cadence drives ticking and its wrap-up', async () => {
      game.game_start = iso()
      game.ended_at = null
      game.results_finalised_at = null
      game.soft_limit_minutes = 60
      game.hard_limit_minutes = 90
      game.test_mode = false
      game.frostbyte_interval_minutes = 5
      atMinute(4)
      equal((await post()).body.reason, 'no due tick')
      for (const tick of [4, 7, 10.5]) {
        const bad = await post(tick)
        equal(bad.status, 400)
        match(bad.body.error, /multiple of 5/)
      }
      equal((await post(5)).status, 409)
      atMinute(5)
      await expectPosted(5)
      equal((await post(5)).body.reason, 'already posted')
      atMinute(12)
      equal((await post()).body.reason, 'no due tick')
      equal((await post(10)).body.reason, 'clock minute passed')
      equal((await post(15)).status, 409)
      atMinute(15)
      await expectPosted(15)
      game.ended_at = iso()
      game.results_finalised_at = iso()
      equal((await post()).body.reason, 'clock minute covered')
      atMinute(16)
      await expectPosted(0)
      equal((await post()).body.reason, 'already posted')
    })

    await t.step(
      'a 15-minute cadence stops at a non-dividing bound without duplicates',
      async () => {
        game.game_start = iso()
        game.ended_at = null
        game.results_finalised_at = null
        game.soft_limit_minutes = 38
        game.hard_limit_minutes = 40
        game.test_mode = false
        game.frostbyte_interval_minutes = 15
        atMinute(14.9)
        equal((await post()).body.reason, 'no due tick')
        const bad = await post(40)
        equal(bad.status, 400)
        match(bad.body.error, /multiple of 15/)
        atMinute(15)
        await expectPosted(15)
        atMinute(44)
        deepEqual(await post(), { status: 200, body: { ok: true, tick: -101, posted: true } })
        equal((await post()).body.reason, 'clock minute covered')
        // 45 is at/above the 40-minute hard limit: the watcher stops there.
        atMinute(45)
        equal((await post()).body.reason, 'no due tick')
        equal((await post(45)).body.reason, 'no due tick')

        // Test mode schedules in 15-minute steps up to the 120-minute cap.
        game.test_mode = true
        atMinute(75)
        await expectPosted(75)
        atMinute(120)
        await expectPosted(120)
        atMinute(135)
        equal((await post()).body.reason, 'no due tick')

        game.ended_at = iso()
        game.results_finalised_at = iso()
        equal((await post()).body.reason, 'clock minute covered')
        atMinute(136)
        await expectPosted(0)
        equal((await post()).body.reason, 'already posted')
      }
    )

    await t.step('an unusable interval falls back to 10', async () => {
      for (const value of [null, 0, 61, 7.5] as (number | null)[]) {
        game.frostbyte_interval_minutes = value
        game.game_start = iso()
        game.ended_at = null
        game.results_finalised_at = null
        game.test_mode = true
        atMinute(15)
        const bad = await post(15)
        equal(bad.status, 400)
        match(bad.body.error, /multiple of 10/)
      }
      game.frostbyte_interval_minutes = 10
    })

    await t.step('invalid OpenRouter responses leave the same tick open for retry', async (t) => {
      game.soft_limit_minutes = 60
      game.hard_limit_minutes = 90
      const partialChoice = { ...completeChoice, message: { content: 'Elf clings to' } }
      const error = { code: 502, message: 'Provider error' }
      const invalidResponses = {
        'token limit with partial content': {
          choices: [{ ...partialChoice, finish_reason: 'length' }],
        },
        'choice error with partial content': { choices: [{ ...partialChoice, error }] },
        'top-level error with content': { ...completeResponse, error },
        'empty content': { choices: [{ ...completeChoice, message: { content: '' } }] },
        'non-string content': { choices: [{ ...completeChoice, message: { content: null } }] },
        'content over 600 characters': {
          choices: [{ ...completeChoice, message: { content: 'x'.repeat(601) } }],
        },
      }
      for (const [name, response] of Object.entries(invalidResponses)) {
        await t.step(name, async () => {
          game.game_start = iso()
          atMinute(20)
          routerResponse = response
          const callsBefore = prompts.length
          try {
            deepEqual(await post(), {
              status: 502,
              body: { ok: false, error: 'Narrator generation failed — tick left unclaimed' },
            })
            equal(prompts.length, callsBefore + 1)
            equal(
              posts.some((p) => p.game_start === game.game_start),
              false
            )
          } finally {
            routerResponse = completeResponse
            now += 10_000
          }
        })
      }
      await t.step('a complete response posts on retry', () => expectPosted(20))
    })

    await t.step('generation cannot spill a periodic post into the following minute', async () => {
      game.game_start = iso()
      atMinute(10.95)
      generationGate = () => {
        atMinute(11)
        return Promise.resolve()
      }
      try {
        equal((await post()).body.reason, 'claim expired or clock minute passed')
        equal(
          posts.some((p) => p.game_start === game.game_start),
          false
        )
      } finally {
        generationGate = undefined
      }
      equal((await post()).body.reason, 'no due tick')
      atMinute(20)
      await expectPosted(20)
    })

    await t.step('a missing key returns the silent sentinel without taking a claim', async () => {
      Deno.env.delete('OPENROUTER_API_KEY')
      await import('./index.ts?no-key')
      game.game_start = iso()
      atMinute(10)
      const before = posts.length
      const callsBefore = prompts.length
      deepEqual(await post(), { status: 200, body: { ok: false, error: 'not configured' } })
      equal(posts.length, before)
      equal(prompts.length, callsBefore)
    })
  } finally {
    Deno.serve = originalServe
    Date.now = originalNow
    globalThis.fetch = originalFetch
    for (const [key, value] of originalEnv) {
      if (value === undefined) Deno.env.delete(key)
      else Deno.env.set(key, value)
    }
  }
})
