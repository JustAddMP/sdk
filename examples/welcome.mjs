export default function welcome(server) {
  server.on('playerConnect', player => {
    player.sendMessage('Welcome to JustAddMP!')
    player.setHealth(100)
  })

  server.on('playerDeath', player => {
    player.respawn()
  })
}
