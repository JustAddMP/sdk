export default function roleplay(server) {
  const weapons = new Set(['p_mast_a_v1', 'rev_alf_a_v1', 'smg_trench_a_v1', 'sg_barker_a_v1'])
  server.allow('medic', 'medical.treat')
  server.on('playerConnect', player => {
    const profile = server.profile(player.id)
    if (!profile.get('starter')) {
      profile.credit(100)
      profile.give('bandage', 2)
      profile.set('starter', true)
    }
    player.sendMessage('Welcome to the city. Try /help')
  })
  server.command('buy', (player, [item]) => {
    const profile = server.profile(player.id)
    if (item !== 'bandage') return player.sendMessage('Usage: /buy bandage (10)')
    if (!profile.debit(10)) return player.sendMessage('Insufficient funds')
    profile.give('bandage')
    player.sendMessage('Bought one bandage')
  })
  server.command('treat', (player, [id]) => {
    const patient = server.player(Number(id))
    if (!patient || !patient.health || patient.health >= 100) return player.sendMessage('Select an injured player')
    if (!server.profile(player.id).take('bandage')) return player.sendMessage('You need a bandage')
    patient.setHealth(Math.min(100, patient.health + 25))
  }, 'medical.treat')
  if (server.game === 'mafia-de') {
    server.command('equip', (player, [weapon]) => {
      const profile = server.profile(player.id)
      if (!weapons.has(weapon) || !profile.inventory[weapon]) return player.sendMessage('Weapon unavailable')
      player.extension('equipWeapon', weapon)
    })
  }
}
