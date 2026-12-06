export function serializeRefresh(fetch: () => Promise<void>): () => Promise<void> {
  let running: Promise<void> | null = null
  let queued = false
  return () => {
    queued = true
    running ??= Promise.resolve().then(async () => {
      try {
        while (queued) {
          queued = false
          await fetch()
        }
      } finally {
        running = null
      }
    })
    return running
  }
}
