import { createHost, definePlugin } from '@justaddmp/sdk'
import { connect } from '@justaddmp/sdk/client'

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
