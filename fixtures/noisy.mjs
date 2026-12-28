console.log('loaded')
export default server => {
  server.on('playerConnect', player => {
    console.log('handler')
    player.extension('setOutfit', 'suit')
  })
}
