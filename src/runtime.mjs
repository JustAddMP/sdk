import { watchFile, unwatchFile } from 'node:fs'
import { pathToFileURL } from 'node:url'

let revision = 0

// One generation owns its registrations and cleanup stack. Never tear down
// the live generation until every new entry has finished setting up.
export async function setupEntries(files, api) {
  const cleanup = []
  let loading = true
  const scoped = Object.freeze(Object.create(Object.prototype, {
    ...Object.getOwnPropertyDescriptors(api),
    onDispose: { value: fn => {
      if (!loading || typeof fn !== 'function') throw new TypeError('Invalid cleanup registration')
      cleanup.push(fn)
    } }
  }))
  async function dispose() {
    while (cleanup.length) {
      try { await cleanup.pop()() }
      catch (error) { console.error('Script cleanup failed:', error?.message) }
    }
  }
  try {
    for (const file of files) {
      const url = pathToFileURL(file)
      url.searchParams.set('generation', String(++revision))
      const entry = await import(url.href)
      if (typeof entry.default !== 'function') throw new TypeError('Expected a default setup function')
      await entry.default(scoped)
    }
    return dispose
  } catch (error) {
    loading = false
    await dispose()
    throw error
  } finally { loading = false }
}

export async function runtime({ files, watch, load, dispatch, finish }) {
  let active = await load()
  let closed = false
  let pending = Promise.resolve()
  function enqueue(operation) {
    if (closed) return Promise.reject(new Error('Script host closed'))
    const task = pending.then(operation)
    pending = task.catch(() => {})
    return task
  }
  const reload = () => enqueue(async () => {
    const next = await load()
    const old = active
    active = next
    await old.dispose()
  })
  const changed = () => reload().catch(error => console.error('Script reload failed:', error?.message))
  function close() {
    if (!closed) {
      closed = true
      if (watch) for (const file of files) unwatchFile(file, changed)
      pending = pending.then(() => active.dispose()).finally(finish)
    }
    return pending
  }
  if (watch) for (const file of files) watchFile(file, { interval: 250, persistent: false }, changed)
  return {
    get active() { return active },
    dispatch: (...args) => enqueue(() => dispatch(...args)),
    reload, close
  }
}
