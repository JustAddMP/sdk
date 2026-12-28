import test from 'node:test'
import assert from 'node:assert/strict'
import { createHost, definePlugin } from '@justaddmp/sdk'
import welcome from '../examples/welcome.mjs'

const player = { id: 0, name: 'Adam', health: 73 }
const record = (event = 'playerConnect', state = player) => ({ v: 1, game: 'test', event, player: state })

test('ordered commands follow server events and never mutate authoritative health', async () => {
  const host = await createHost(welcome, 'test')
  assert.deepEqual(await host.dispatch(record()), [
    { v: 1, command: 'sendMessage', id: 0, message: 'Welcome to JustAddMP!' },
    { v: 1, command: 'setHealth', id: 0, health: 100 }
  ])
  assert.equal(host.server.player(0).health, 73)
  await host.dispatch(record('playerUpdate', { id: 0, health: 100 }))
  assert.equal(host.server.player(0).health, 100)
  assert.deepEqual(await host.dispatch(record('playerDeath', { id: 0 })), [
    { v: 1, command: 'respawn', id: 0 }
  ])
  assert.equal(host.server.player(0).health, 0)
  await host.dispatch(record('playerDisconnect', { id: 0 }))
  assert.equal(host.server.players.length, 0)
})

test('extensions are scoped to one game and session', async () => {
  let first
  const host = await createHost(definePlugin(server => {
    server.on('playerConnect', async p => {
      await Promise.resolve()
      if (first) assert.throws(() => first.respawn(), /no longer/)
      first = p
      p.extension('setOutfit', 'suit', 2, true)
    })
  }), 'test')
  for (let session = 0; session < 2; session++) {
    assert.deepEqual(await host.dispatch(record()), [
      { v: 1, command: 'extension', id: 0, game: 'test', action: 'setOutfit', args: ['suit', 2, true] }
    ])
    assert.throws(() => first.respawn(), /active event/)
    await assert.rejects(host.dispatch(record()), /Duplicate/)
    await host.dispatch(record('playerDisconnect', { id: 0 }))
  }
})

test('a listener failure discards commands and retains the updated roster', async () => {
  const host = await createHost(server => {
    server.on('playerConnect', p => p.setHealth(90))
    server.on('playerConnect', () => { throw new Error('failed') })
  }, 'test')
  await assert.rejects(host.dispatch(record()), /failed/)
  assert.equal(host.server.player(0).health, 73)
  assert.deepEqual(await host.dispatch(record('playerUpdate')), [])
})

test('reject malformed input, unknown events, invalid commands and concurrent dispatch', async () => {
  const host = await createHost(server => {
    server.on('playerConnect', p => {
      for (const hp of [-1, 1.1, NaN, Infinity, 101]) assert.throws(() => p.setHealth(hp))
      for (const msg of ['', 'a\nb', 'é'.repeat(129), '\uD800']) assert.throws(() => p.sendMessage(msg))
      assert.throws(() => p.extension('bad action'))
      assert.throws(() => p.extension('jump', {}))
      assert.throws(() => p.extension('jump', Infinity))
      assert.throws(() => p.extension('jump', ...Array(17).fill(1)))
      assert.throws(() => { p.health = 20 })
    })
  }, 'test')
  for (const bad of [
    null, {}, { ...record(), game: 'other' }, { ...record(), v: 2 }, record('unknown'),
    record('playerDeath'), record('playerConnect', { id: -1 }), record('playerConnect', { ...player, id: 2 ** 32 }),
    record('playerConnect', { ...player, name: '' }), record('playerConnect', { ...player, health: 101 })
  ]) await assert.rejects(host.dispatch(bad))
  assert.equal(host.server.players.length, 0)
  const first = host.dispatch(record())
  await assert.rejects(host.dispatch(record()), /Await dispatch/)
  assert.deepEqual(await first, [])
})

test('limit each event to 64 commands', async () => {
  const host = await createHost(server => {
    server.on('playerConnect', p => {
      for (let i = 0; i < 65; i++) p.sendMessage('hello')
    })
  }, 'test')
  await assert.rejects(host.dispatch(record()), /limit/)
})

test('partial updates preserve immutable game metadata and seating', async () => {
  const host = await createHost(() => {}, 'test')
  await host.dispatch(record('playerConnect', {
    ...player, position: [1, 2, 3], entity: 42, seat: 1, outfit: 'suit'
  }))
  await host.dispatch(record('playerUpdate', { id: 0, health: 65 }))
  const current = host.server.player(0)
  assert.deepEqual(current.position, [1, 2, 3])
  assert.equal(current.entity, 42)
  assert.equal(current.seat, 1)
  assert.deepEqual(current.metadata, { outfit: 'suit' })
  assert.throws(() => { current.metadata.outfit = 'changed' })
  assert.throws(() => { current.position[0] = 10 })
  await assert.rejects(host.dispatch(record('playerUpdate', { id: 0, position: [1, NaN, 3] })))
})
