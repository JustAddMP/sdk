export default function freeroam(server) {
  server.on('playerConnect', player => {
    player.sendMessage('Free roam. Use /players to see who is online')
  })
  server.on('playerDeath', player => player.respawn())
  server.command('players', player => {
    for (const other of server.players) player.sendMessage(other.id + ' ' + other.name)
  })
  server.command('outfit', (player, [alias]) => {
    if (server.game !== 'mafia-de' || !['tommy_suit', 'paulie_suit'].includes(alias)) {
      return player.sendMessage('Select tommy_suit or paulie_suit in Mafia DE')
    }
    player.extension('setOutfit', alias)
  })
  server.command('notice', (player, words) => {
    if (words.length) server.world.set('notice', words.join(' '))
    for (const other of server.players) other.sendMessage(server.world.get('notice') ?? 'No notice')
  }, 'admin')
}
