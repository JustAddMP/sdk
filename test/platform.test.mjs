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
