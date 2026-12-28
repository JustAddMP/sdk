import { resolve } from 'node:path'
import { runtime, setupEntries } from './runtime.mjs'
import { AsyncLocalStorage } from 'node:async_hooks'
import { checkEvent, gameId, messageText, healthValue, checkAction, integer, metadata, point } from './protocol.mjs'

// Keep SQLite optional for ordinary plugins and client-only applications.
export async function createPlatform(options) {
  const { platform } = await import('./platform.mjs')
  return platform(createHost, options)
}

export function definePlugin(plugin) {
  if (typeof plugin !== 'function') throw new TypeError('Expected a plugin function')
  return plugin
}

// Each game session gets its own registry, roster and command context.
export async function createHost(plugin, game) {
  const id = gameId(game)
  const players = new Map()
  const handlers = new Map(['playerConnect', 'playerDisconnect', 'playerDeath', 'playerUpdate', 'playerCommand']
    .map(name => [name, []]))
  const current = new AsyncLocalStorage()
  let ready = false
  let busy = false

  function playerView(state) {
    const send = (command, fields = {}) => {
      const batch = current.getStore()
      if (!batch?.active) throw new Error('Commands require an active event handler')
      if (!players.has(state.id) || players.get(state.id).session !== state.session) {
        throw new Error('Player is no longer connected')
      }
      if (batch.commands.length >= 64) throw new RangeError('Command limit exceeded')
      batch.commands.push({ v: 1, command, id: state.id, ...fields })
    }
    return Object.freeze({
      id: state.id,
      name: state.name,
      health: state.health,
      position: state.position,
      seq: state.seq,
      entity: state.entity,
      seat: state.seat,
      metadata: state.metadata,
      sendMessage: message => send('sendMessage', { message: messageText(message) }),
      setHealth: health => send('setHealth', { health: healthValue(health) }),
      respawn: () => send('respawn'),
      extension(action, ...args) {
        checkAction(action, args)
        send('extension', { game: id, action, args })
      }
    })
  }

  const server = Object.freeze({
    game: id,
    on(event, handler) {
      if (ready) throw new Error('Register handlers during plugin setup')
      if (!handlers.has(event) || typeof handler !== 'function') throw new TypeError('Invalid event handler')
      handlers.get(event).push(handler)
    },
    get players() {
      return Object.freeze(Array.from(players.values(), playerView))
    },
    player(playerId) {
      const state = players.get(playerId)
      return state && playerView(state)
    }
  })
  await definePlugin(plugin)(server)
  ready = true

  async function dispatch(input) {
    if (busy) throw new Error('Await dispatch before submitting another event')
    const { event, player } = checkEvent(input, id)
    const previous = players.get(player.id)
    if (event === 'playerConnect' && previous) throw new Error('Duplicate player connection')
    if (event !== 'playerConnect' && !previous) throw new Error('Unknown player')
    const text = event === 'playerCommand' ? messageText(input.text) : undefined
    const state = event === 'playerCommand' ? previous : {
      session: previous?.session ?? Symbol(),
      id: player.id,
      name: player.name ?? previous.name,
      health: event === 'playerDeath' ? 0 : player.health ?? previous.health,
      position: player.position === undefined ? previous?.position : point(player.position),
      seq: integer(player.seq ?? previous?.seq ?? 0, 0, 0xffffffff),
      entity: integer(player.entity ?? previous?.entity ?? 0, 0),
      seat: integer(player.seat ?? previous?.seat ?? 0, 0, 7),
      metadata: metadata(player, previous?.metadata)
    }
    if (event === 'playerDisconnect') players.delete(state.id)
    else players.set(state.id, state)

    // Events reflect facts that have already occurred. Handler failures discard
    // outgoing commands while the authoritative roster remains current.
    const batch = { active: true, commands: [] }
    busy = true
    try {
      return await current.run(batch, async () => {
        const view = playerView(state)
        for (const handler of handlers.get(event)) await handler(view, text)
        return batch.commands
      })
    } finally {
      batch.active = false
      busy = false
    }
  }

  return Object.freeze({ server, dispatch })
}


// File-backed plugins keep the same roster and connection identities across
// reloads. Unlike a resource platform this path does not open a database.
export async function createPluginHost({ game, plugin, watch = false }) {
  const files = [resolve(plugin)]
  const events = ['playerConnect', 'playerDisconnect', 'playerDeath', 'playerUpdate', 'playerCommand']
  let scripts
  const host = await createHost(server => {
    for (const name of events) server.on(name, async (...args) => {
      for (const fn of scripts.active.handlers.get(name)) await fn(...args)
    })
  }, game)
  async function load() {
    const handlers = new Map(events.map(name => [name, []]))
    let loading = true
    const api = Object.freeze({
      game, get players() { return host.server.players }, player: host.server.player,
      on(name, fn) {
        if (!loading || !handlers.has(name) || typeof fn !== 'function') throw new Error('Invalid event registration')
        handlers.get(name).push(fn)
      }
    })
    try { return { handlers, dispose: await setupEntries(files, api) } }
    finally { loading = false }
  }
  scripts = await runtime({ files, watch, load, dispatch: host.dispatch })
  return Object.freeze({ server: host.server, dispatch: scripts.dispatch, reload: scripts.reload, close: scripts.close })
}

export function defineResource(setup) {
  if (typeof setup !== 'function') throw new TypeError('Expected a resource function')
  return setup
}
