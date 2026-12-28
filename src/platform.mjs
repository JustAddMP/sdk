import { AsyncLocalStorage } from 'node:async_hooks'
import { runtime, setupEntries } from './runtime.mjs'
import { resolve } from 'node:path'
import { openProfiles, key, accountKey } from './profiles.mjs'
import { gameId, messageText } from './protocol.mjs'

const events = ['playerConnect', 'playerUpdate', 'playerDeath', 'playerDisconnect']

export async function platform(createHost, {
  game, resources = [], database = ':memory:', admins = [], grants = [], watch = false
}) {
  gameId(game)
  const files = resources.map(file => resolve(file))
  const administrators = new Set(admins.map(accountKey))
  const delegated = new Map()
  for (const { account, permission } of grants) {
    accountKey(account)
    if (key(permission) === 'admin') throw new Error('Use the admin list for administrator access')
    if (!delegated.has(account)) delegated.set(account, new Set())
    delegated.get(account).add(permission)
  }
  const accounts = new Map()
  const context = new AsyncLocalStorage()
  const store = openProfiles(database, game)
  let scripts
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
      if (!accounts.has(id)) return false
      const account = accounts.get(id)
      if (permission === undefined || administrators.has(account)) return true
      if (permission === 'admin') return false
      return delegated.get(account)?.has(permission) === true || permissions.get(profile(id).role)?.has(permission) === true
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
        if (!loading || permission === 'admin' || role === 'admin') throw new Error('Invalid permission')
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
    function targetOf(id) {
      return /^(0|[1-9][0-9]{0,9})$/.test(id) ? server.player(Number(id)) : undefined
    }
    const amountOf = s => /^[1-9][0-9]{0,9}$/.test(s) && Number(s) <= 2147483647 ? Number(s) : 0
    command('whoami', p => {
      const user = profile(p.id)
      p.sendMessage('ID ' + p.id + ' / ' + user.role + (allowed(p.id, 'admin') ? ' / admin' : '') +
        (user.persistent ? ' / verified' : ' / guest'))
    })
    command('inspect', (p, [id, extra]) => {
      const target = targetOf(id)
      if (!target || extra) return p.sendMessage('Usage: /inspect ID')
      const user = profile(target.id)
      p.sendMessage('ID ' + target.id + ' / ' + user.role + ' / HP ' + target.health +
        ' / balance ' + user.balance + (user.persistent ? ' / verified' : ' / guest'))
    }, 'players.inspect')
    command('balance', p => p.sendMessage('Balance: ' + profile(p.id).balance))
    command('inventory', p => {
      const items = Object.entries(profile(p.id).inventory)
      if (!items.length) p.sendMessage('Inventory empty')
      for (const [name, count] of items.slice(0, 60)) p.sendMessage(name + ' x' + count)
      if (items.length > 60) p.sendMessage('Showing first 60 items')
    })
    command('pay', (player, [id, amount, extra]) => {
      const target = targetOf(id)
      const n = amountOf(amount)
      if (!target || target.id === player.id || !n || extra) {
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
    command('heal', (p, [id, extra]) => {
      const target = targetOf(id)
      if (!target || extra) return p.sendMessage('Usage: /heal ID')
      target.setHealth(100)
    }, 'players.heal')
    command('role', (p, [id, role, extra]) => {
      const target = targetOf(id)
      if (!target || extra || !permissions.has(role) && role !== 'player') return p.sendMessage('Usage: /role ID ROLE')
      profile(target.id).setRole(role)
      p.sendMessage('Role updated')
    }, 'admin')
    for (const name of ['grant', 'revoke']) {
      command(name, (p, [id, item, count = '1', extra]) => {
        const target = targetOf(id)
        const n = amountOf(count)
        let valid = true
        try { key(item) } catch { valid = false }
        if (!target || !valid || !n || extra) return p.sendMessage('Usage: /' + name + ' ID ITEM COUNT')
        const user = profile(target.id)
        if (name === 'revoke') {
          return p.sendMessage(user.take(item, n) ? 'Item revoked' : 'Insufficient items')
        }
        user.give(item, n)
        p.sendMessage('Item granted')
      }, 'admin')
    }
    let dispose
    try { dispose = await setupEntries(files, api) }
    finally { loading = false }
    return {
      dispose,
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
    if (event === 'playerCommand') await scripts.active.execute(player, text)
    else for (const handler of scripts.active.handlers.get(event)) await handler(player)
  }
  let host
  try {
    host = await createHost(server => {
      for (const event of [...events, 'playerCommand']) server.on(event, (p, text) => handle(event, p, text))
    }, game)
    scripts = await runtime({ files, watch, load: () => load(host.server), dispatch, finish: () => store.close() })
  } catch (error) {
    store.close()
    throw error
  }
  async function dispatch(input, account) {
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
  }
  return Object.freeze({
    server: host.server, dispatch: scripts.dispatch, reload: scripts.reload, close: scripts.close,
    command(id, text) { return scripts.dispatch({ v: 1, game, event: 'playerCommand', player: { id }, text }) }
  })
}
