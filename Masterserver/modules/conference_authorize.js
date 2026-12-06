'use strict';
const Element = require('ltx').Element;
const policy = require('../../Security/chat');
exports.module = stanza => {
  if (stanza.attrs.from !== 'conference.' + global.config.masterserver.domain) return;
  const query = stanza.children[0].children[0];
  const allowed = jid => policy.allowed(query.attrs.room, global.startupParams.resource, global.users.jid[jid], jid);
  const reply = new Element('conference_authorize', {allowed: allowed(query.attrs.jid) ? '1' : '0'});
  for (const member of query.getChildren('member').slice(0, 200)) {
    if (typeof member.attrs.jid === 'string' && allowed(member.attrs.jid)) reply.c('member', {jid: member.attrs.jid});
  }
  // Keep the internal authorization reply uncompressed for the component protocol.
  const iq = new Element('iq', {type: 'result', from: 'masterserver@' + global.config.masterserver.domain + '/' + global.startupParams.resource, to: stanza.attrs.from, id: stanza.attrs.id, xmlns: 'jabber:client'});
  iq.c('query', {xmlns: 'urn:cryonline:k01'}).cnode(reply);
  global.xmppClient.send(String(iq));
};
