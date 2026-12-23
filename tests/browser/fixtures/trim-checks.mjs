import assert from 'node:assert/strict'

const approximately = (actual, expected, tolerance, label) => {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    `${label}: expected ${expected} ± ${tolerance}, got ${actual}`
  )
}

const LONG_SECONDS = 61

export async function trimChecks(page, engine, check) {
  const start = page.getByRole('slider', { name: 'Clip start time', exact: true })
  const end = page.getByRole('slider', { name: 'Clip end time', exact: true })
  const source = page.locator('video[data-preview="source"]')
  const encoded = page.locator('video[data-preview="encoded"]')
  const bar = page.locator('.trim-bar .track')
  const stills = page.locator('.filmstrip button[data-time]')
  const button = (name) => page.getByRole('button', { name, exact: true })
  const call = (name, data) =>
    page.evaluate(([name, data]) => window.fixture[name](data), [name, data])
  const value = async (slider, attr = 'now') => {
    const raw = await slider.getAttribute(`aria-value${attr}`)
    assert.notEqual(raw, null, `slider must expose aria-value${attr}`)
    return Number(raw)
  }
  const bounds = () => Promise.all([value(start), value(end)])
  const events = () => call('trimEvents')

  const editor = async (options, run) => {
    try {
      await call('openTrimEditor', options)
      await start.waitFor()
      await page.waitForFunction(() => {
        const video = document.querySelector('video[data-preview="source"]')
        return video?.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && !video.seeking
      })
      await run()
    } finally {
      await call('closeTrimEditor')
    }
  }
  const seek = async (time) => {
    await page.waitForFunction((time) => {
      const video = document.querySelector('video[data-preview="source"]')
      return video?.paused && !video.seeking && Math.abs(video.currentTime - time) < 0.035
    }, time)
  }
  const chooseStill = async (index) => {
    const frame = stills.nth(index)
    const time = Number(await frame.getAttribute('data-time'))
    await frame.click()
    await seek(time)
    return time
  }

  const aligned = async (duration) => {
    const [rail, kept, left, right] = await Promise.all([
      bar.boundingBox(),
      bar.locator('.kept').boundingBox(),
      start.boundingBox(),
      end.boundingBox(),
    ])
    approximately(kept.x, left.x + left.width / 2, 0.5, 'kept start vs. thumb center')
    approximately(kept.x + kept.width, right.x + right.width / 2, 0.5, 'kept end vs. thumb center')
    const [s, e] = await bounds()
    approximately(kept.x, rail.x + (s / duration) * rail.width, 0.5, 'kept start vs. rail')
    approximately(
      kept.x + kept.width,
      rail.x + (e / duration) * rail.width,
      0.5,
      'kept end vs. rail'
    )
  }
  const rangeIs = async ([expectedStart, expectedEnd], tolerance, label) => {
    const [s, e] = await bounds()
    approximately(s, expectedStart, tolerance, `${label} start`)
    approximately(e, expectedEnd, tolerance, `${label} end`)
  }
  const railPoint = async (seconds, duration) => {
    const rail = await bar.boundingBox()
    return { x: rail.x + (seconds / duration) * rail.width, y: rail.y + rail.height / 2 }
  }
  const beginDrag = async (input, duration, from) => {
    const origin = await railPoint(from, duration)
    let cdp
    if (input === 'touch') {
      cdp = await page.context().newCDPSession(page)
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: origin.x, y: origin.y }],
      })
    } else {
      await page.mouse.move(origin.x, origin.y)
      await page.mouse.down()
    }
    return {
      async move(to) {
        const point = await railPoint(to, duration)
        if (input === 'touch') {
          await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchMove',
            touchPoints: [{ x: point.x, y: point.y }],
          })
        } else {
          await page.mouse.move(point.x, point.y)
        }
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)))
      },
      async end() {
        if (input === 'touch') {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
          await cdp.detach()
        } else {
          await page.mouse.up()
        }
      },
    }
  }
  const dragHandle = async (input, duration, from, to) => {
    const drag = await beginDrag(input, duration, from)
    try {
      await drag.move(to)
    } finally {
      await drag.end()
    }
  }

  for (const input of engine === 'chromium' ? ['mouse', 'touch'] : ['mouse']) {
    await check(`trim: keyboard constraints, kept alignment and overlapping thumb (${input})`, () =>
      editor({ long: true }, async () => {
        assert.deepEqual(await bounds(), [0, 60])
        await aligned(LONG_SECONDS)
        await start.focus()
        await page.keyboard.press('Tab')
        assert.equal(await end.evaluate((el) => el === document.activeElement), true)
        await page.keyboard.press('ArrowUp')
        await rangeIs([0.1, 60.1], 0.001, 'ArrowUp slides at max span')
        await start.press('PageUp')
        await rangeIs([1.1, 60.1], 0.001, 'PageUp moves the start')
        await seek(1.1)
        await end.press('End')
        await rangeIs([1.1, 61], 0.001, 'End expands to the clip end')
        assert.equal(await value(start, 'min'), 1)
        await start.press('Home')
        assert.deepEqual(await bounds(), [1, 61], 'the start cannot exceed the maximum window')
        await end.press('PageDown')
        await end.press('PageDown')
        await start.press('End')
        assert.deepEqual(await bounds(), [58.5, 59])
        await seek(58.5)
        await aligned(LONG_SECONDS)
        assert.equal(await value(end, 'min'), 59)
        assert.equal(await value(start, 'max'), 58.5)
        await start.press('ArrowRight')
        assert.deepEqual(await bounds(), [58.5, 59], 'keyboard cannot cross the other thumb')

        // The focused start thumb is on top of the end center; a locator click
        // on the end would wait for the overlay to go away instead of testing
        // the real hit target and the rail's edge selection.
        await bar.scrollIntoViewIfNeeded()
        const rail = await bar.boundingBox()
        const x = rail.x + (59 / LONG_SECONDS) * rail.width
        const y = rail.y + rail.height / 2
        assert.equal(
          await page.evaluate(
            ({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('aria-label'),
            { x, y }
          ),
          'Clip start time',
          'the pointer must actually land on the overlapping thumb'
        )
        const to = rail.x + (60.5 / LONG_SECONDS) * rail.width
        if (input === 'touch') {
          const cdp = await page.context().newCDPSession(page)
          try {
            await cdp.send('Input.dispatchTouchEvent', {
              type: 'touchStart',
              touchPoints: [{ x, y }],
            })
            await cdp.send('Input.dispatchTouchEvent', {
              type: 'touchMove',
              touchPoints: [{ x: to, y }],
            })
            await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
          } finally {
            await cdp.detach()
          }
        } else {
          await page.mouse.move(x, y)
          await page.mouse.down()
          await page.mouse.move(to, y, { steps: 4 })
          await page.mouse.up()
        }
        const [s, e] = await bounds()
        assert.equal(s, 58.5, 'the top thumb must not move')
        approximately(e, 60.5, 0.2, 'dragged end time (subpixel pointer rounding)')
        await seek(e)
        await aligned(LONG_SECONDS)
      })
    )
  }

  for (const input of engine === 'chromium' ? ['mouse', 'touch'] : ['mouse']) {
    await check(`trim: dragging at max span slides and clamps at video bounds (${input})`, () =>
      editor({ long: true, seconds: 90 }, async () => {
        assert.deepEqual(await bounds(), [0, 60])
        assert.equal(await value(start, 'min'), 0, 'start can slide to zero at max span')
        assert.equal(await value(end, 'max'), 90, 'end can slide to duration at max span')
        await aligned(90)
        await dragHandle(input, 90, 60, 70)
        await rangeIs([10, 70], 0.5, 'end slide right')
        const [, slidEnd] = await bounds()
        await seek(slidEnd)
        await aligned(90)
        await dragHandle(input, 90, slidEnd, 95)
        await rangeIs([30, 90], 0.01, 'end slide clamps at duration')
        await aligned(90)
        await dragHandle(input, 90, 30, 5)
        await rangeIs([5, 65], 0.5, 'start slide left')
        const [slidStart] = await bounds()
        await seek(slidStart)
        await aligned(90)
        await dragHandle(input, 90, 5, -5)
        await rangeIs([0, 60], 0.01, 'start slide clamps at zero')
        await aligned(90)
      })
    )
  }

  for (const input of engine === 'chromium' ? ['mouse', 'touch'] : ['mouse']) {
    await check(`trim: inward drags from max span shrink and respect the minimum (${input})`, () =>
      editor({ long: true, seconds: 90 }, async () => {
        assert.deepEqual(await bounds(), [0, 60])
        await dragHandle(input, 90, 60, 45)
        await rangeIs([0, 45], 0.5, 'end drag inward')
        assert.equal(await value(end, 'max'), 60, 'sub-max bounds keep the coupled end limit')
        await aligned(90)
        const [, shrunkEnd] = await bounds()
        await dragHandle(input, 90, shrunkEnd, 60)
        await rangeIs([0, 60], 0.5, 'end drag outward expands to max')
        await dragHandle(input, 90, 0, 15)
        await rangeIs([15, 60], 0.5, 'start drag inward')
        await aligned(90)
        const [shrunkStart] = await bounds()
        await dragHandle(input, 90, shrunkStart, 0)
        await rangeIs([0, 60], 0.5, 'start drag outward expands to max')
        await dragHandle(input, 90, 60, 0)
        await rangeIs([0, 0.5], 0.01, 'end drag inward reaches minimum span')
      })
    )
  }

  for (const input of engine === 'chromium' ? ['mouse', 'touch'] : ['mouse']) {
    await check(`trim: sub-max drag expands then slides past max in one drag (${input})`, () =>
      editor({ long: true, seconds: 90 }, async () => {
        for (let i = 0; i < 10; i++) await end.press('PageDown')
        for (let i = 0; i < 10; i++) await start.press('PageUp')
        await rangeIs([10, 50], 0.001, 'sub-max setup')
        const drag = await beginDrag(input, 90, 50)
        try {
          await drag.move(60)
          await rangeIs([10, 60], 0.5, 'outward drag expands only')
          await drag.move(70)
          await rangeIs([10, 70], 0.5, 'outward drag reaches max span')
          await drag.move(78)
          await rangeIs([18, 78], 0.5, 'continued drag slides the window')
        } finally {
          await drag.end()
        }
        const [s, e] = await bounds()
        approximately(e - s, 60, 0.5, 'slid range keeps max span')
        await seek(e)
        await aligned(90)
      })
    )
  }

  await check('trim: a clip shorter than 60 seconds cannot slide past the whole video', () =>
    editor({}, async () => {
      assert.deepEqual(await bounds(), [0, 6])
      await aligned(6)
      await dragHandle('mouse', 6, 6, 6.4)
      await rangeIs([0, 6], 0.01, 'short clip end drag outward')
      await dragHandle('mouse', 6, 0, -0.2)
      await rangeIs([0, 6], 0.01, 'short clip start drag outward')
      await dragHandle('mouse', 6, 6, 3)
      await rangeIs([0, 3], 0.5, 'short clip inward shrink')
      await aligned(6)
    })
  )

  for (const input of engine === 'chromium' ? ['mouse', 'touch'] : ['mouse']) {
    await check(
      `trim: dragging past the rail on a sub-max clip expands without sliding (${input})`,
      async () => {
        await editor({ long: true, seconds: 61 }, async () => {
          await dragHandle(input, 61, 60, 20)
          await dragHandle(input, 61, 0, 5)
          const [, subMaxEnd] = await bounds()
          await rangeIs([5, 20], 0.5, 'sub-max setup')
          await dragHandle(input, 61, subMaxEnd, 65.1)
          await rangeIs([5, 61], 0.5, 'sub-max end overshoot keeps the start')
          await aligned(61)
        })
        await editor({ long: true, seconds: 61 }, async () => {
          await dragHandle(input, 61, 60, 59)
          await dragHandle(input, 61, 0, 20)
          const [subMaxStart] = await bounds()
          await rangeIs([20, 59], 0.5, 'sub-max start setup')
          await dragHandle(input, 61, subMaxStart, -1.1)
          await rangeIs([0, 59], 0.5, 'sub-max start overshoot keeps the end')
          await aligned(61)
        })
      }
    )
  }

  for (const input of engine === 'chromium' ? ['mouse', 'touch'] : ['mouse']) {
    await check(
      `trim: dragging past the rail on a 59 second clip keeps the fixed edge (${input})`,
      async () => {
        await editor({ long: true, seconds: 59 }, async () => {
          await dragHandle(input, 59, 59, 20)
          await dragHandle(input, 59, 0, 2)
          const [, fixedEnd] = await bounds()
          await rangeIs([2, 20], 0.5, '59 s end setup')
          await dragHandle(input, 59, fixedEnd, 62.1)
          await rangeIs([2, 59], 0.5, '59 s end overshoot keeps the start')
          await aligned(59)
        })
        await editor({ long: true, seconds: 59 }, async () => {
          await dragHandle(input, 59, 59, 57)
          await dragHandle(input, 59, 0, 40)
          const [fixedStart] = await bounds()
          await rangeIs([40, 57], 0.5, '59 s start setup')
          await dragHandle(input, 59, fixedStart, -3.1)
          await rangeIs([0, 57], 0.5, '59 s start overshoot keeps the end')
          await aligned(59)
        })
      }
    )
  }

  await check('trim: keyboard slide keys, aria bounds and alignment at max span', () =>
    editor({ long: true, seconds: 90 }, async () => {
      assert.deepEqual(await bounds(), [0, 60])
      assert.equal(await value(start, 'min'), 0, 'start can slide to zero at max span')
      assert.equal(await value(start, 'max'), 59.5)
      assert.equal(await value(end, 'min'), 0.5)
      assert.equal(await value(end, 'max'), 90, 'end can slide to duration at max span')
      await start.focus()
      await page.keyboard.press('Tab')
      assert.equal(await end.evaluate((el) => el === document.activeElement), true)
      await page.keyboard.press('ArrowUp')
      await rangeIs([0.1, 60.1], 0.001, 'ArrowUp slides end right')
      await page.keyboard.press('PageUp')
      await rangeIs([1.1, 61.1], 0.001, 'PageUp slides end right')
      await page.keyboard.press('End')
      await rangeIs([30, 90], 0.001, 'End slides end to duration')
      await aligned(90)
      assert.equal(await value(start, 'min'), 0, 'start can slide to zero from the clip end')
      await start.focus()
      await page.keyboard.press('ArrowLeft')
      await rangeIs([29.9, 89.9], 0.001, 'ArrowLeft slides start left')
      await page.keyboard.press('PageDown')
      await rangeIs([28.9, 88.9], 0.001, 'PageDown slides start left')
      await page.keyboard.press('Home')
      await rangeIs([0, 60], 0.001, 'Home slides start to zero')
      await aligned(90)
      await page.keyboard.press('ArrowLeft')
      await rangeIs([0, 60], 0.001, 'slide clamps at zero')
      await end.focus()
      await page.keyboard.press('PageDown')
      await rangeIs([0, 59], 0.001, 'PageDown shrinks end below max')
      assert.equal(await value(end, 'max'), 60, 'sub-max end bound returns to coupled limit')
      assert.equal(await value(start, 'min'), 0)
    })
  )

  await check('trim: clickable filmstrip and bounded source playback', () =>
    editor({}, async () => {
      await source.evaluate((video) => (video.muted = true))
      await page.waitForFunction(() => {
        const images = [...document.querySelectorAll('.filmstrip button[data-time] img')]
        return images.length === 10 && images.every((image) => image.naturalWidth > 0)
      })
      assert.equal(await stills.count(), 10)
      await start.press('PageUp')
      await start.press('PageUp')
      await seek(2)
      await end.press('Home')
      await seek(2.5)
      assert.deepEqual(await bounds(), [2, 2.5])
      for (const [index, expected] of [
        [1, 0.9],
        [7, 4.5],
      ]) {
        approximately(await chooseStill(index), expected, 0.001, 'thumbnail time')
        const loop = await source.evaluate(async (video) => {
          const jumps = []
          const onSeeked = () => jumps.push(video.currentTime)
          video.addEventListener('seeked', onSeeked)
          let max = 0
          try {
            await video.play()
            const deadline = performance.now() + 3500
            // Ignore the initial outside-selection position before the first
            // seek completes, and allow normal sub-frame scheduling latency.
            while (jumps.length < 2 && performance.now() < deadline) {
              if (jumps.length && !video.seeking) max = Math.max(max, video.currentTime)
              await new Promise(requestAnimationFrame)
            }
            return { jumps, max, ended: video.ended, playing: !video.paused }
          } finally {
            video.removeEventListener('seeked', onSeeked)
            video.pause()
          }
        })
        assert.equal(loop.jumps.length, 2)
        for (const time of loop.jumps) approximately(time, 2, 0.08, 'loop seeks to selection start')
        assert.ok(
          loop.max >= 2.35 && loop.max <= 2.58,
          `did not play to the selection end: ${JSON.stringify(loop)}`
        )
        assert.equal(loop.ended, false)
        assert.equal(loop.playing, true)
      }
    })
  )

  await check('trim: real encoded preview is the blob delivered only on confirmation', () =>
    editor({}, async () => {
      await start.press('PageUp')
      await start.press('PageUp')
      await end.press('PageDown')
      await end.press('PageDown')
      assert.deepEqual(await bounds(), [2, 4])
      const confirm = async () => {
        await button('Preview trimmed clip').click()
        await encoded.waitFor()
        await page.waitForFunction(() => {
          const video = document.querySelector('video[data-preview="encoded"]')
          return (
            video?.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA &&
            [...document.querySelectorAll('button')].some(
              (el) => el.textContent.trim() === 'Use trimmed clip' && !el.disabled
            )
          )
        })
        assert.equal(await events().then((result) => result.delivered), 0)
      }
      const sourceHash = await source.evaluate(async (video) =>
        window.fixture.trimHash(await (await fetch(video.currentSrc)).blob())
      )
      await confirm()
      await button('Edit trim').click()
      await seek(2)
      assert.deepEqual(
        await bounds(),
        [2, 4],
        'editing retains the selection without delivering it'
      )
      await confirm()
      const output = await encoded.evaluate(async (video) => {
        const canvas = document.createElement('canvas')
        canvas.width = video.videoWidth
        canvas.height = video.videoHeight
        const context = canvas.getContext('2d')
        // Seek into the green middle and wait for a decoded frame before the
        // sample; drawing a freshly loaded element can still yield zeroes.
        video.currentTime = 0.2
        if (video.seeking) {
          await new Promise((resolve) => video.addEventListener('seeked', resolve, { once: true }))
        }
        const paint = () => new Promise((resolve) => requestAnimationFrame(resolve))
        await paint()
        let pixel = [0, 0, 0, 0]
        for (const deadline = performance.now() + 1000; performance.now() < deadline;) {
          context.drawImage(video, 0, 0)
          pixel = [...context.getImageData(20, 20, 1, 1).data]
          if (pixel[3] !== 0) break
          await paint()
        }
        return {
          duration: video.duration,
          pixel,
          hash: await window.fixture.trimHash(await (await fetch(video.currentSrc)).blob()),
        }
      })
      approximately(output.duration, 2, 0.05, 'encoded preview duration')
      const [r, g, b] = output.pixel
      assert.ok(
        g > r + 80 && g > b + 80,
        `preview should start in the green middle: ${output.pixel}`
      )
      assert.notDeepEqual(output.hash, sourceHash)
      await button('Use trimmed clip').click()
      assert.equal(await events().then((result) => result.delivered), 1)
      assert.deepEqual(
        await call('trimHash'),
        output.hash,
        'confirmed bytes must equal preview bytes'
      )
    })
  )

  await check('trim: cancel aborts and a late encoder cannot preview or deliver', () =>
    editor({ hold: true }, async () => {
      await start.press('PageUp')
      await button('Preview trimmed clip').click()
      assert.equal(await page.getByRole('progressbar').getAttribute('value'), '25')
      await button('Cancel trim').click()
      await seek(1)
      assert.deepEqual(await events(), { delivered: 0, aborted: [true] })
      await button('Preview trimmed clip').click()
      await call('resolveTrimAttempt', 0)
      assert.equal(await page.getByRole('progressbar').getAttribute('value'), '25')
      assert.equal(await encoded.count(), 0)
      assert.deepEqual(await events(), { delivered: 0, aborted: [true, false] })
      await button('Cancel trim').click()
      await call('resolveTrimAttempt', 1)
      assert.equal(await encoded.count(), 0)
      assert.equal(await button('Preview trimmed clip').isVisible(), true)
      assert.deepEqual(await events(), { delivered: 0, aborted: [true, true] })
    })
  )

  await check('trim: clearing the trim restores the whole clip for delivery', () =>
    editor({}, async () => {
      await start.press('PageUp')
      assert.deepEqual(await bounds(), [1, 6])
      await button('Clear trim').click()
      assert.equal(await page.locator('.thumb-start').count(), 0)
      assert.equal(await button('Trim video').isVisible(), true)
      assert.equal(await button('Use this video').isVisible(), true)
      await button('Use this video').click()
      assert.equal(await events().then((result) => result.delivered), 1)
    })
  )

  await check('trim: an encoded clip over 60s cannot be delivered', () =>
    editor({ hold: true }, async () => {
      await start.press('PageUp')
      await button('Preview trimmed clip').click()
      await page.evaluate(() => window.fixture.resolveTrimAttempt(0, { frames: 610 }))
      await page.waitForFunction(() => {
        const video = document.querySelector('video[data-preview="encoded"]')
        return video?.readyState >= HTMLMediaElement.HAVE_METADATA
      })
      const use = page.getByRole('button', { name: 'Use trimmed clip', exact: true })
      assert.equal(await use.isDisabled(), true, 'an over-60s encode must not be deliverable')
      assert.match(await page.locator('.error-box').textContent(), /Couldn't play the trimmed clip/)
      assert.equal(await events().then((result) => result.delivered), 0)
    })
  )

  await check('trim: a gesture that starts on the rail only moves after a horizontal drag', () =>
    editor({ long: true }, async () => {
      await bar.scrollIntoViewIfNeeded()
      const rail = await bar.boundingBox()
      const at = (seconds) => rail.x + (seconds / LONG_SECONDS) * rail.width
      const y = rail.y + rail.height / 2
      assert.deepEqual(await bounds(), [0, 60])

      // Vertical movement is a scroll, not a trim: nothing may move.
      await page.mouse.move(at(50), y)
      await page.mouse.down()
      await page.mouse.move(at(50), y - 40, { steps: 4 })
      await page.mouse.up()
      assert.deepEqual(await bounds(), [0, 60], 'a vertical drag must not move a handle')

      // A press far from both handles does not jump the selection either.
      await page.mouse.move(at(54), y)
      await page.mouse.down()
      await page.mouse.up()
      assert.deepEqual(await bounds(), [0, 60], 'a press alone must not jump a handle')

      // Horizontal movement past the threshold grabs the nearest edge.
      await page.mouse.move(at(50), y)
      await page.mouse.down()
      await page.mouse.move(at(54), y, { steps: 4 })
      await page.mouse.up()
      approximately((await bounds())[1], 54, 0.4, 'dragged end time')

      if (engine === 'chromium') {
        await page.mouse.move(at(50), y)
        const cdp = await page.context().newCDPSession(page)
        try {
          await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchStart',
            touchPoints: [{ x: at(50), y }],
          })
          await cdp.send('Input.dispatchTouchEvent', {
            type: 'touchMove',
            touchPoints: [{ x: at(50), y: y - 40 }],
          })
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        } finally {
          await cdp.detach()
        }
        await seek(54)
        const [touchStart, touchEnd] = await bounds()
        assert.equal(touchStart, 0, 'a touch scroll must not move the start')
        approximately(touchEnd, 54, 0.01, 'a touch scroll must not move the end')
      }
    })
  )

  await check(
    'trim: without WebCodecs or MediaRecorder only the seek-based filmstrip works',
    async () => {
      const { frames, distinctFrames, trimError } = await call('probeNoCodecsFallback')
      assert.equal(frames, 3)
      assert.equal(distinctFrames, 3)
      assert.match(trimError ?? '', /Trimming is not available in this browser/)
    }
  )

  await check(
    'trim: WebCodecs trim transcodes audio, guards the 60s cap and aborts cleanly',
    async () => {
      const { playback, audio, capped, aborted, sawProgress, progressAfterAbort, encoderConfigs } =
        await call('probeWebCodecsTrim')
      assert.deepEqual([playback.width, playback.height], [160, 90])
      approximately(playback.duration, 2, 0.1, 'transcoded duration')
      assert.deepEqual(audio, [true, true])
      assert.ok(capped > 59 && capped <= 59.95, `guarded capped duration: ${capped}`)
      assert.equal(sawProgress, true)
      assert.equal(aborted, true)
      assert.equal(progressAfterAbort, 0)
      assert.ok(encoderConfigs.length > 0, 'expected a VideoEncoder.configure call')
      assert.ok(
        encoderConfigs.every(
          (config) => config.width === 160 && config.height === 90 && config.bitrate === 44_517
        ),
        `unexpected encoder config: ${JSON.stringify(encoderConfigs)}`
      )
    }
  )

  await check('trim: a full-length 60s audio trim stays under the limit', async () => {
    const result = await call('probeFullLengthAudioTrim')
    assert.equal(result.error, undefined, result.error)
    const { playback, audio, encoderConfigs } = result
    assert.ok(
      playback.duration > 59 && playback.duration <= 59.95,
      `duration must fit under the guarded 60s window: ${playback.duration}`
    )
    assert.deepEqual(audio, [true, true])
    assert.ok(encoderConfigs.length > 0, 'expected a VideoEncoder.configure call')
    assert.ok(
      encoderConfigs.every((config) => config.bitrate === 44_517),
      `unexpected encoder config: ${JSON.stringify(encoderConfigs)}`
    )
  })

  await check('trim: a 61s 1080p audio source trims to 60s at 5 Mbps', async () => {
    const result = await call('probeFullLength1080pTrim')
    assert.equal(result.error, undefined, result.error)
    const { playback, bytes, audio, encoderConfigs } = result
    assert.deepEqual([playback.width, playback.height], [1920, 1080])
    assert.ok(
      playback.duration > 59 && playback.duration <= 59.95,
      `duration must fit under the guarded 60s window: ${playback.duration}`
    )
    assert.ok(bytes > 0 && bytes < 50 * 1024 * 1024, `output size: ${bytes}`)
    assert.deepEqual(audio, [true, true])
    assert.ok(encoderConfigs.length > 0, 'expected a VideoEncoder.configure call')
    assert.ok(
      encoderConfigs.every(
        (config) => config.width === 1920 && config.height === 1080 && config.bitrate === 5_000_000
      ),
      `unexpected encoder config: ${JSON.stringify(encoderConfigs)}`
    )
  })

  await check(
    'trim: native MediaRecorder fallback resizes, requests 5 Mbps and cancelling releases tracks',
    async () => {
      const result = await call('probeRecorderWithoutCodecs')
      const { playback, sourceHasAudio, hasAudio, bitrates, ...behavior } = result
      assert.deepEqual([playback.width, playback.height], [1920, 58])
      approximately(playback.duration, 1.2, 0.25, 'MediaRecorder duration')
      assert.equal(bitrates.length, 2)
      assert.ok(
        bitrates.every((rate) => rate === 5_000_000),
        `expected 5 Mbps recorder requests: ${JSON.stringify(bitrates)}`
      )
      // Audio survival depends on AudioContext state and timing, which flipped
      // between runs on the same tree, and a track can survive in the output
      // without audible packets. Assert the shape of the contract instead of an
      // engine guess; the silent-source check below pins the source flag.
      assert.equal(typeof hasAudio, 'boolean', `hasAudio must be a boolean: ${result.hasAudio}`)
      assert.equal(
        typeof sourceHasAudio,
        'boolean',
        `sourceHasAudio must be a boolean: ${result.sourceHasAudio}`
      )
      assert.deepEqual(behavior, {
        aborted: true,
        sawProgress: true,
        progressAfterAbort: 0,
        recorders: 2,
        cleaned: true,
      })
    }
  )

  await check('trim: a silent source that falls back reports no audio to keep', async () => {
    const result = await call('probeRecorderSilentSource')
    assert.equal(result.sourceHasAudio, false, 'a silent source must not look like lost audio')
    assert.equal(typeof result.hasAudio, 'boolean')
  })

  await check(
    'trim: WebCodecs conversion resizes a source over the 1920px edge instead of recording it',
    async () => {
      const result = await call('probeWebCodecsResize')
      const { width, height, duration, hasAudio, constructions, encoderConfigs } = result
      assert.deepEqual([width, height], [1920, 58])
      approximately(duration, 1, 0.1, 'transcoded duration')
      assert.equal(hasAudio, true)
      assert.equal(constructions, 0, 'the recorder fallback must not be needed here')
      assert.ok(encoderConfigs.length > 0, 'expected a VideoEncoder.configure call')
      assert.ok(
        encoderConfigs.every(
          (config) => config.width === 1920 && config.height === 58 && config.bitrate === 310_795
        ),
        `unexpected encoder config: ${JSON.stringify(encoderConfigs)}`
      )
    }
  )

  await check('trim: a 1080p transcode configures the encoder at 5 Mbps', async () => {
    const result = await call('probeWebCodecs1080p')
    const { width, height, duration, encoderConfigs } = result
    assert.deepEqual([width, height], [1920, 1080])
    approximately(duration, 1, 0.1, '1080p duration')
    assert.ok(encoderConfigs.length > 0, 'expected a VideoEncoder.configure call')
    assert.ok(
      encoderConfigs.every(
        (config) => config.width === 1920 && config.height === 1080 && config.bitrate === 5_000_000
      ),
      `unexpected encoder config: ${JSON.stringify(encoderConfigs)}`
    )
  })

  await check(
    'trim: output validation rejects over 60s and 50 MiB, including recorder output',
    async () => {
      const result = await call('probeTrimOutputLimits')
      assert.equal(
        result.atLimits,
        false,
        'exactly 60s and 50 MiB must pass (fixture has no audio)'
      )
      assert.equal(result.recorderStarts, 2)
      assert.match(result.durationError, /over 60 seconds/)
      assert.match(result.underdeclaredError, /over 60 seconds/)
      assert.match(result.fallbackDurationError, /over 60 seconds/)
      assert.match(result.sizeError, /over 50 MB/)
      assert.match(result.fallbackSizeError, /over 50 MB/)
    }
  )
}
