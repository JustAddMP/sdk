import { AsyncLocalStorage } from 'node:async_hooks'
import { watchFile, unwatchFile } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openProfiles, key, accountKey } from './profiles.mjs'
import { gameId, messageText } from './protocol.mjs'

let revision = 0
const events = ['playerConnect', 'playerUpdate', 'playerDeath', 'playerDisconnect']

export async function platform(createHost, {
  game, resources = [], database = ':memory:', admins = [], watch = false
}) {
  gameId(game)
  const files = resources.map(file => resolve(file))
  const administrators = new Set(admins.map(accountKey))
  const accounts = new Map()
  const context = new AsyncLocalStorage()
  const store = openProfiles(database, game)
  let active, closed = false, pending = Promise.resolve()
  function enqueue(operation) {
    if (closed) return Promise.reject(new Error('Platform closed'))
    const task = pending.then(operation)
    pending = task.catch(() => {})
    return task
  }
  function scope() {
    const ctx = context.getStore()
    if (!ctx?.active) throw new Error('Requires an active event')
    return ctx
  }
  const profile = id => store.profile(id, scope())

  async function load(server) {
    const handlers = new Map(events.map(event => [event, []]))
    const commands = new Map()
    const permissions = new Map()
    let loading = true
    function allowed(id, permission) {
      if (!permission || administrators.has(accounts.get(id))) return true
      if (permission === 'admin') return false
      return permissions.get(profile(id).role)?.has(permission) === true
    }
    function command(name, handler, permission) {
      if (!loading || typeof handler !== 'function' || commands.has(key(name)) ||
          name !== name.toLowerCase()) throw new Error('Invalid or duplicate command ' + name)
      if (permission !== undefined) key(permission)
      commands.set(name, { handler, permission })
    }
    const api = Object.freeze({
      game, get players() { return server.players }, player: server.player,
      command, profile, allowed,
      get world() { return store.world(scope()) },
      on(event, handler) {
        if (!loading || !handlers.has(event) || typeof handler !== 'function') throw new Error('Invalid event registration')
        handlers.get(event).push(handler)
      },
      allow(role, permission) {
        if (!loading || permission === 'admin') throw new Error('Invalid permission')
        if (!permissions.has(key(role))) permissions.set(role, new Set())
        permissions.get(role).add(key(permission))
      }
    })

    command('help', player => {
      const names = [...commands].filter(([, c]) => allowed(player.id, c.permission)).map(([name]) => '/' + name)
      for (let i = 0, line = ''; i < names.length; ++i) {
        if (line.length + names[i].length > 254) {
          player.sendMessage(line)
          line = ''
        }
        line += (line ? ' ' : '') + names[i]
        if (i === names.length - 1) player.sendMessage(line)
      }
    })
    command('balance', p => p.sendMessage('Balance: ' + profile(p.id).balance))
    command('inventory', p => {
      const items = Object.entries(profile(p.id).inventory)
      if (!items.length) p.sendMessage('Inventory empty')
      for (const [name, count] of items.slice(0, 60)) p.sendMessage(name + ' x' + count)
      if (items.length > 60) p.sendMessage('Showing first 60 items')
    })
    command('pay', (player, [id, amount]) => {
      const target = server.player(Number(id))
      const n = Number(amount)
      if (!target || target.id === player.id || !Number.isInteger(n) || n < 1 || n > 2147483647) {
        return player.sendMessage('Usage: /pay ID AMOUNT')
      }
      const from = profile(player.id)
      const to = profile(target.id)
      if (from.persistent !== to.persistent) return player.sendMessage('Both players must be in the same account mode')
      if (!from.debit(n)) return player.sendMessage('Insufficient funds')
      to.credit(n)
      player.sendMessage('Paid ' + n)
      target.sendMessage('Received ' + n)
    })
    command('heal', (p, [id]) => {
      const target = server.player(Number(id))
      if (!target) return p.sendMessage('Usage: /heal ID')
      target.setHealth(100)
    }, 'admin')
    command('role', (p, [id, role]) => {
      const target = server.player(Number(id))
      if (!target || !permissions.has(role) && role !== 'player') return p.sendMessage('Usage: /role ID ROLE')
      profile(target.id).setRole(role)
      p.sendMessage('Role updated')
    }, 'admin')
    command('grant', (p, [id, item, count = '1']) => {
      const target = server.player(Number(id))
      if (!target || !item || !Number.isInteger(Number(count)) || Number(count) <= 0 || Number(count) > 2147483647) {
        return p.sendMessage('Usage: /grant ID ITEM COUNT')
      }
      profile(target.id).give(item, Number(count))
      p.sendMessage('Item granted')
    }, 'admin')
    try {
      for (const file of files) {
        const url = pathToFileURL(file)
        url.searchParams.set('generation', String(++revision))
        const module = await import(url.href)
        await module.default(api)
      }
    } finally { loading = false }
    return {
      handlers,
      async execute(player, text) {
        const [name, ...args] = messageText(text).trim().split(/\s+/u)
        const entry = name.startsWith('/') && commands.get(name.slice(1).toLowerCase())
        if (!entry) return player.sendMessage('Unknown command. Try /help')
        if (!allowed(player.id, entry.permission)) return player.sendMessage('Permission denied')
        await entry.handler(player, args)
      }
    }
  }

  async function handle(event, player, text) {
    const ctx = scope()
    if (event === 'playerConnect') {
      store.join(player, ctx.account)
      accounts.set(player.id, ctx.account)
    }
    if (event === 'playerCommand') await active.execute(player, text)
    else for (const handler of active.handlers.get(event)) await handler(player)
  }
  let host
  try {
    host = await createHost(server => {
      for (const event of [...events, 'playerCommand']) server.on(event, (p, text) => handle(event, p, text))
    }, game)
    active = await load(host.server)
  } catch (error) {
    store.close()
    throw error
  }
  function dispatch(input, account) {
    return enqueue(async () => {
      if (account !== undefined) accountKey(account)
      const ctx = { active: true, account }
      try {
        const commands = await context.run(ctx, () => host.dispatch(input))
        store.finish(true)
        return commands
      } catch (error) {
        store.finish(false)
        throw error
      } finally {
        ctx.active = false
        if (input?.event === 'playerDisconnect' && !host.server.player(input.player?.id)) {
          accounts.delete(input.player?.id)
          store.leave(input.player?.id)
        }
      }
    })
  }
  const reload = () => enqueue(async () => { active = await load(host.server) })
  const changed = () => reload().catch(error => console.error('Resource reload failed:', error.message))
  if (watch) for (const file of files) watchFile(file, { interval: 250, persistent: false }, changed)
  return Object.freeze({
    server: host.server, dispatch, reload,
    command(id, text) { return dispatch({ v: 1, game, event: 'playerCommand', player: { id }, text }) },
    close() {
      if (!closed) {
        closed = true
        if (watch) for (const file of files) unwatchFile(file, changed)
        pending = pending.then(() => store.close())
      }
      return pending
    }
  })
}
