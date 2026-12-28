import type { Plugin } from '@justaddmp/sdk'

// Only load this on a game module that accepts the setOutfit action.
type Actions = { setOutfit: [outfit: string] }

const outfit: Plugin<Actions> = server => {
  server.on('playerConnect', player => {
    if (server.game === 'mafia-de') {
      player.extension('setOutfit', 'tommy_suit')
    }
  })
}

export default outfit
