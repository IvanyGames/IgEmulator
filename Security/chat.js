'use strict';
exports.allowed = (room, resource, profile, jid) => {
  if (!profile || !jid.endsWith('/GameClient')) return false;
  if (room === 'global.' + resource) return true;
  const game = profile.room_object, player = profile.room_player_object;
  if (!game || !player || player.online_id !== jid) return false;
  const base = 'room.' + resource + '.' + game.room_id;
  return room === base || room === base + '.' + player.team_id;
};
