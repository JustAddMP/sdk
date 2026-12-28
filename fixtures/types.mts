import { createHost, definePlugin } from '@justaddmp/sdk'
import { connect } from '@justaddmp/sdk/client'
import { createPlatform, type Resource } from '@justaddmp/sdk'

const plugin = definePlugin<{ outfit: [string] }>(server => {
  server.on('playerUpdate', player => {
    player.extension('outfit', 'suit')
    // @ts-expect-error Unknown extension
    player.extension('respawn')
    // @ts-expect-error Wrong extension argument
    player.extension('outfit', 1)
    // @ts-expect-error Health belongs to the authority
    player.health = 100
  })
  // @ts-expect-error Unrecognized player event
  server.on('inventedEvent', () => {})
})

const host = await createHost(plugin, 'test')
await host.dispatch({ v: 1, game: 'test', event: 'playerDisconnect', player: { id: 3 } })
// @ts-expect-error A connection must include name and health
await host.dispatch({ v: 1, game: 'test', event: 'playerConnect', player: { id: 3 } })

const adapter = await connect({ game: 'test', port: 3000, name: 'Adam' })
adapter.on('snapshot', state => state.players[0]?.health)
adapter.move([1, 2, 3])
// @ts-expect-error Positions must contain all three coordinates
adapter.move([1, 2])
// @ts-expect-error The client cannot assign its own health
adapter.setHealth(100)
adapter.command('/help')
const example: Resource = server => {
  server.allow('medic', 'medical.treat')
  server.command('treat', (player, args) => {
    const profile = server.profile(player.id)
    profile.set('last', args[0])
    if (profile.take('bandage')) player.setHealth(100)
    server.world.set('treated', true)
    // @ts-expect-error Balance mutations require a validated debit or credit
    profile.balance = -1
  }, 'medical.treat')
}
const platform = await createPlatform({ game: 'demo', resources: ['roleplay.mjs'] })
await platform.reload()
await platform.command(1, '/balance')
await platform.close()

import { createPluginHost, defineResource, type FilePlugin } from '@justaddmp/sdk'
const gates = defineResource<{ setOutfit: [string] }>(server => {
  server.onDispose(async () => {})
  server.command('outfit', p => {
    p.extension('setOutfit', 'tommy_suit')
    // @ts-expect-error This action needs an outfit alias
    p.extension('setOutfit')
  }, 'wardrobe.change')
})
const filePlugin: FilePlugin = server => {
  server.onDispose(() => {})
  server.on('playerCommand', (p, text) => p.sendMessage(text))
}
const watched = await createPluginHost({ game: 'mafia-de', plugin: './example.mjs', watch: true })
await watched.reload()
await watched.close()
