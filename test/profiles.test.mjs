import { test } from 'node:test'
import assert from 'node:assert/strict'
import { openProfiles } from '../src/profiles.mjs'

test('scoped profile and world state share a transaction and reject stale references', () => {
  const db = openProfiles(':memory:', 'demo')
  const ctx = { active: true }
  const guest = { id: 1, name: 'A' }
  db.join(guest)
  const profile = db.profile(1, ctx)
  const world = db.world(ctx)
  assert.equal(profile.persistent, false)
  profile.credit(50)
  profile.give('bread', 3)
  profile.set('job', 'baker')
  world.set('weather', 'rain')
  assert.equal(profile.debit(51), false)
  assert.equal(profile.take('bread', 4), false)
  assert.throws(() => profile.credit(-1))
  assert.throws(() => profile.take('bread', 0))
  db.finish(true)
  profile.debit(40)
  profile.take('bread', 2)
  world.set('weather', null)
  db.finish(false)
  assert.equal(profile.balance, 50)
  assert.equal(profile.inventory.bread, 3)
  assert.equal(profile.get('job'), 'baker')
  assert.equal(world.get('weather'), 'rain')
  db.finish(true)
  db.leave(1)
  db.join(guest)
  assert.throws(() => profile.credit(1), /Expired/)
  assert.equal(db.profile(1, ctx).balance, 0)
  db.finish(true)
  ctx.active = false
  assert.throws(() => world.set('x', 1))
  db.close()
})
