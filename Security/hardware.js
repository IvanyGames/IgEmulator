'use strict';
// Returns true while an asynchronous check is pending or when access was denied.
exports.check = (stanza, hardware, resume) => {
  if (stanza.checkedHardware === hardware) return false;
  global.db.warface.hwban.findOne({_id: hardware}, (error, ban) => {
    if (error || ban) {
      global.xmppClient.responseError(stanza, {type: 'continue', code: '8', custom_code: '13'});
      return;
    }
    stanza.checkedHardware = hardware;
    resume(stanza);
  });
  return true;
};
