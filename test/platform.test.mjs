import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPlatform } from '@justaddmp/sdk'

const game = 'mafia-de'
function start(t, options = {}) {
  return createPlatform({ game, admins: ['owner'], ...options }).then(platform => {
    t.after(() => platform.close())
    return platform
  })
}
function connect(host, id, account) {
  return host.dispatch({ v: 1, game: host.server.game, event: 'playerConnect',
    player: { id, name: 'owner', account: 'owner', health: 55 } }, account)
}
function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'resources-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('account privilege, inventory, role permissions and atomic payments', async t => {
  const host = await start(t, { resources: ['examples/roleplay.mjs'] })
  await connect(host, 0, 'owner')
  await connect(host, 1, 'player')
  await connect(host, 2)
  assert.equal((await host.command(2, '/heal 1'))[0].message, 'Permission denied')
  assert.equal((await host.command(1, '/treat 0'))[0].message, 'Permission denied')
  await host.command(0, '/role 1 medic')
  assert.equal((await host.command(1, '/treat 0'))[0].health, 80)
  await host.command(1, '/buy bandage')
  assert.equal((await host.command(1, '/inventory'))[0].message, 'bandage x2')
  assert.equal((await host.command(1, '/equip p_mast_a_v1'))[0].message, 'Weapon unavailable')
  await host.command(0, '/grant 1 p_mast_a_v1')
  assert.equal((await host.command(1, '/equip p_mast_a_v1'))[0].action, 'equipWeapon')
  await host.command(2, '/pay 0 100')
  await Promise.all([host.command(1, '/pay 0 60'), host.command(1, '/pay 0 60')])
  assert.equal((await host.command(0, '/balance'))[0].message, 'Balance: 160')
  assert.equal((await host.command(1, '/balance'))[0].message, 'Balance: 30')
})

test('database survives restart, isolates games and forgets guests', async t => {
  const database = join(folder(t), 'test.sqlite')
  const options = { database, resources: ['examples/roleplay.mjs', 'examples/freeroam.mjs'] }
  const host = await start(t, options)
  await connect(host, 1, 'owner')
  await connect(host, 0)
  for (const id of [1, 0]) await host.command(id, '/buy bandage')
  await host.command(1, '/notice Welcome back')
  await host.close()
  const next = await start(t, options)
  await connect(next, 0, 'owner')
  await connect(next, 1)
  assert.equal((await next.command(0, '/notice'))[0].message, 'Welcome back')
  assert.equal((await next.command(0, '/balance'))[0].message, 'Balance: 90')
  assert.equal((await next.command(1, '/balance'))[0].message, 'Balance: 100')
  const other = await start(t, { ...options, game: 'other' })
  await connect(other, 0, 'owner')
  assert.equal((await other.command(0, '/notice'))[0].message, 'No notice')
  assert.equal((await other.command(0, '/balance'))[0].message, 'Balance: 100')
  await next.close()
  await other.close()
})

test('reload between events, retain working generation on failure and roll back handler writes', async t => {
  const file = join(folder(t), 'mode.mjs')
  const source = value => writeFileSync(file, `export default server => {
    server.command('version', p => p.sendMessage('${value}'))
    server.command('oops', p => {
      server.profile(p.id).credit(10)
      p.sendMessage('should not be sent')
      throw new Error('failed')
    })
  }`)
  source('one')
  const host = await start(t, { resources: [file] })
  await connect(host, 0)
  assert.equal((await host.command(0, '/version'))[0].message, 'one')
  source('two')
  await host.reload()
  writeFileSync(file, 'throw new Error("broken")')
  await assert.rejects(host.reload(), /broken/)
  assert.equal((await host.command(0, '/version'))[0].message, 'two')
  await assert.rejects(host.command(0, '/oops'), /failed/)
  assert.equal((await host.command(0, '/balance'))[0].message, 'Balance: 0')
  await host.close()
  await assert.rejects(host.command(0, '/help'), /closed/)
})

test('watch replaces edited resource entry points on a running host', { timeout: 10000 }, async t => {
  const file = join(folder(t), 'watched.mjs')
  const update = value => writeFileSync(file, "export default s => s.command('read', p => p.sendMessage('" + value + "'))")
  update('original')
  const host = await start(t, { resources: [file], watch: true })
  await connect(host, 5)
  assert.equal((await host.command(5, '/read'))[0].message, 'original')
  await new Promise(resolve => setTimeout(resolve, 300))
  update('updated resource')
  for (let attempt = 0; attempt < 50; ++attempt) {
    await new Promise(resolve => setTimeout(resolve, 100))
    if ((await host.command(5, '/read'))[0].message === 'updated resource') return
  }
  assert.fail('File watch failed to reload resource')
})

test('file plugin reload preserves roster, waits for handlers and unwinds failed setups', async t => {
  const { createPluginHost } = await import('@justaddmp/sdk')
  const { readFileSync } = await import('node:fs')
  const dir = folder(t)
  const plugin = join(dir, 'plugin.mjs')
  const log = join(dir, 'disposals')
  function update(version, fail = false) {
    writeFileSync(plugin, `
      import { appendFileSync } from 'node:fs'
      export default server => {
        for (const n of [1, 2]) server.onDispose(async () => {
          await Promise.resolve()
          appendFileSync(${JSON.stringify(log)}, '${version}' + n)
        })
        server.on('playerConnect', player => player.sendMessage('joined'))
        server.on('playerCommand', async (player, text) => {
          await new Promise(resolve => setTimeout(resolve, 10))
          player.sendMessage('${version} ' + text + ' ' + server.players.length)
        })
        if (${fail}) throw new Error('bad setup')
      }`)
  }
  update('a')
  const host = await createPluginHost({ game, plugin })
  t.after(() => host.close())
  await connect(host, 2)
  const command = () => host.dispatch({ v: 1, game, event: 'playerCommand', player: { id: 2 }, text: '/test' })
  update('b')
  const [before, , after] = await Promise.all([command(), host.reload(), command()])
  assert.equal(before[0].message, 'a /test 1')
  assert.equal(after[0].message, 'b /test 1')
  update('c', true)
  await assert.rejects(host.reload(), /bad setup/)
  assert.equal((await command())[0].message, 'b /test 1')
  await Promise.all([host.close(), host.close()])
  await assert.rejects(command(), /closed/)
  assert.equal(readFileSync(log, 'utf8'), 'a2a1c2c1b2b1')
})

test('partial multi-resource reload disposes staged registrations only', async t => {
  const dir = folder(t)
  const a = join(dir, 'a.mjs')
  const b = join(dir, 'b.mjs')
  const log = join(dir, 'log')
  const update = value => writeFileSync(a, `
    import { appendFileSync } from 'node:fs'
    export default s => {
      s.onDispose(() => appendFileSync(${JSON.stringify(log)}, '${value}'))
      s.command('version', p => p.sendMessage('${value}'))
    }`)
  update('good')
  writeFileSync(b, 'export default () => {}')
  const host = await start(t, { resources: [a, b] })
  await connect(host, 1)
  update('staged')
  writeFileSync(b, "export default s => s.command('version', () => {})")
  await assert.rejects(host.reload(), /duplicate/)
  assert.equal((await host.command(1, '/version'))[0].message, 'good')
  await host.close()
  const { readFileSync } = await import('node:fs')
  assert.equal(readFileSync(log, 'utf8'), 'stagedgood')
})

test('delegated permissions follow verified accounts and never transfer with a reused slot', async t => {
  const grants = [{ account: 'helper', permission: 'players.inspect' }]
  const host = await start(t, { grants })
  await connect(host, 0, 'owner')
  await connect(host, 1, 'helper')
  const ask = async (id, text) => (await host.command(id, text))[0].message
  assert.equal(await ask(1, '/whoami'), 'ID 1 / player / verified')
  assert.match(await ask(1, '/inspect 0'), /HP 55/)
  assert.match(await ask(1, '/help'), /\/inspect/)
  for (const command of ['/heal 0', '/grant 1 hat', '/revoke 0 hat', '/role 1 admin']) {
    assert.equal(await ask(1, command), 'Permission denied')
  }
  for (const command of ['/grant 1 __proto__', '/grant 1 hat 1e1', '/grant 1 hat 2 ignored', '/heal 0x1', '/role 1 admin']) {
    assert.match(await ask(0, command), /^Usage:/)
  }
  await host.command(0, '/grant 1 hat 2')
  assert.equal(await ask(0, '/revoke 1 hat 3'), 'Insufficient items')
  assert.equal(await ask(0, '/revoke 1 hat'), 'Item revoked')
  assert.equal(await ask(1, '/inventory'), 'hat x1')
  await host.dispatch({ v: 1, game, event: 'playerDisconnect', player: { id: 1 } })
  await connect(host, 1)
  assert.equal(await ask(1, '/inspect 0'), 'Permission denied')
  assert.doesNotMatch(await ask(1, '/help'), /\/inspect/)
  await assert.rejects(createPlatform({ game, grants: [{ account: 'x', permission: 'admin' }] }), /admin list/)
})

test('freeroam announcements, location and roleplay trade across reloads', async t => {
  const host = await start(t, { resources: ['examples/freeroam.mjs', 'examples/roleplay.mjs'] })
  await connect(host, 0, 'owner')
  await host.command(0, '/notice City open')
  await host.reload()
  assert.ok((await connect(host, 1, 'user')).some(c => c.message === 'City open'))
  assert.equal((await host.command(1, '/where'))[0].message, 'Waiting for a position update')
  await host.dispatch({ v: 1, game, event: 'playerUpdate', player: { id: 1, position: [1, 2, 3] } })
  assert.equal((await host.command(1, '/where'))[0].message, 'Position: 1.0, 2.0, 3.0')
  assert.equal((await host.command(0, '/notice --clear'))[0].message, 'No notice')
  assert.ok(!(await connect(host, 2)).some(c => c.message === 'City open'))
  assert.match((await host.command(2, '/give 0 bandage'))[0].message, /same account mode/)
  await host.command(1, '/give 0 bandage 2')
  assert.equal((await host.command(0, '/inventory'))[0].message, 'bandage x4')
  assert.equal((await host.command(1, '/inventory'))[0].message, 'Inventory empty')
  assert.equal((await host.command(1, '/give 0 bandage'))[0].message, 'Insufficient items')
})
