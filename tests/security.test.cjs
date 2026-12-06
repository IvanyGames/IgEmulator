const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const {createRequire} = require('node:module');
const {EventEmitter} = require('node:events');
const http = require('node:http');
const root = path.resolve(__dirname, '..');
const security = require('../Security/security');
const Element = require('../XmppServerTcp/element');
const ltx = require('ltx');
function load(file, globals = {}, stubs = {}) {
  const filename = path.join(root, file), actual = createRequire(filename);
  const context = {Buffer, process, URL, Map, Set, console: {log(){}, error(){}, time(){}, timeEnd(){}},
    setTimeout, clearTimeout, setInterval, clearInterval, exports: {}, global: globals,
    require: name => Object.hasOwn(stubs, name) ? stubs[name] : actual(name)};
  for (const key of ['config', 'db']) Object.defineProperty(context, key, {get: () => globals[key], set: value => globals[key] = value});
  vm.createContext(context); vm.runInContext(fs.readFileSync(filename, 'utf8'), context, {filename});
  return context;
}
function request(name, attrs = {}, from = '42@warface/GameClient') {
  const iq = new ltx.Element('iq', {type: 'get', from, to: 'masterserver@warface/pvp_pro_001', id: 'test', xmlns: 'jabber:client'});
  iq.c('query', {xmlns: 'urn:cryonline:k01'}).c(name, attrs); return iq;
}
function fixture(profile = {}) {
  const errors = [], replies = [], writes = [];
  return {errors, replies, writes, users: {jid: {'42@warface/GameClient': profile}, _id: {42: profile}},
    xmppClient: {responseError: (...a) => errors.push(a), response: (...a) => replies.push(a), request(){}},
    startupParams: {}, config: {masterserver: {domain: 'warface'}, admin_cmd_users: []},
    db: {warface: {profiles: {findOneAndUpdate(...a) {writes.push(a);}, updateOne(...a){writes.push(a);}}}}};
}
function auth(fields, options = {}) {
  const logs = [], g = {config: {localAccounts: {}, authAllowAnyone: false}, clientTokens: Object.create(null), connectionsOnline: Object.create(null), ...options};
  const c = load('XmppServerTcp/clients.js', g, {'./socket': {}, './stanza': {}});
  c.console.log = (...args) => logs.push(args.join(' '));
  const connection = {ip: '127.0.0.1', listenerId: 0, host: 'warface', send(){}, sendEnd(){this.rejected = true;}};
  c.mechanismPlainAuth(connection, {getText: () => Buffer.from(fields).toString('base64')});
  return {connection, g, logs};
}
for (const name of ['__proto__', 'constructor', 'toString', 'valueOf']) test('SASL rejects prototype account ' + name, () => {
  const {connection} = auth('\0' + name + '\0undefined{:B:}trunk');
  assert.notEqual(connection.isAuthorized, true); assert.equal(connection.rejected, true);
});
for (const fields of ['', '\0user', '\0user\0', '\0user\0secret\0extra', '\0user\0a~b~c', 'victim\0user\0secret']) test('SASL rejects malformed ' + JSON.stringify(fields), () => {
  assert.equal(auth(fields).connection.rejected, true);
});
test('SASL supports configured local account without logging its secret', () => {
  const password = 'secret-password-32-characters-long';
  const {connection, logs} = auth(['', 'masterserver', '1.2~' + password].join('\0'), {config: {localAccounts: {masterserver: {password, admin: true, allowAuthorizationFromListenersId: [0]}}}});
  assert.equal(connection.isAuthorized, true); assert.equal(connection.isAdmin, true);
  assert.equal(logs.join('').includes(password), false); assert.match(connection.active_token, /^[a-f0-9]{64}$/);
});
test('debug backdoor and active-token replay stay disabled even in custom config', () => {
  const result = auth('\0user\0anything', {config: {localAccounts: {}, authAllowAnyone: true, authByActiveTokenEnable: true}});
  assert.equal(result.connection.rejected, true);
});
test('one-use token binds to IP and expires, then is consumed on success', () => {
  const token = {password: 'x'.repeat(32), ip: '127.0.0.2', expiresAt: Date.now()+60000};
  assert.equal(auth(['', '42', token.password].join('\0'), {clientTokens: {'42': token}}).connection.rejected, true);
  token.ip = '127.0.0.1'; token.expiresAt = Date.now()-1;
  assert.equal(auth(['', '42', token.password].join('\0'), {clientTokens: {'42': token}}).connection.rejected, true);
  token.expiresAt = Date.now()+60000;
  const result = auth(['', '42', token.password].join('\0'), {clientTokens: {'42': token}});
  assert.equal(result.connection.isAuthorized, true); assert.equal(Object.hasOwn(result.g.clientTokens, '42'), false);
});
test('fixed-window rate limiter is bounded, expires, and cannot evict live budgets', () => {
  let now = 0; const allow = security.rateLimiter(2, 1000, 2, () => now);
  assert.equal(allow('a'), true); assert.equal(allow('a'), true); assert.equal(allow('a'), false);
  assert.equal(allow('b'), true); assert.equal(allow('c'), false);
  now = 1001; assert.equal(allow('c'), true); assert.equal(allow('a'), true);
});
function parse(xml) {
  const Parser = require('../XmppServerTcp/parser'); const parser = new Parser(); const errors = [], stanzas = [];
  parser.onError = e => errors.push(e); parser.onStanza = e => stanzas.push(e);
  parser.onStreamStart = () => {}; parser.onStreamEnd = () => {};
  for (let i=0; i<xml.length; i+=7) parser.write(xml.slice(i, i+7));
  return {errors, stanzas};
}
test('parser accepts shallow XML, preserves opposite quotes, and rejects duplicate attributes', () => {
  const result = parse('<iq id="a\'b"><query/></iq>');
  assert.equal(result.errors.length, 0); assert.equal(result.stanzas[0].attrs.id, "a'b");
  assert.equal(parse('<iq id="x" id="y"/>').errors.length, 1);
});
test('parser latches depth errors and rejects oversized and prototype attributes', () => {
  const deep = parse('<a>'.repeat(100)+'</a>'.repeat(100)+'<iq/>');
  assert.equal(deep.errors.length, 1); assert.equal(deep.stanzas.length, 0);
  assert.equal(parse('<iq __proto__="x"/>').errors.length, 1);
  assert.equal(parse('<iq>'+ 'x'.repeat(70000)+'</iq>').errors.length, 1);
});
test('HTTP API authenticates, rejects duplicates, redacts credentials, and bounds token lifetime', async () => {
  const config = {host: '127.0.0.1', port: 0, secret: 's'.repeat(32)};
  global.config = {api: config}; global.connectionsOnline = {'42@warface/GameClient': {isOnline: true, username: '42', password: 'PRIVATE', active_token: 'PRIVATE_TOKEN'}};
  const api = require('../XmppServerTcp/api'); const server = api.create();
  await new Promise(resolve => server.once('listening', resolve));
  async function get(url, authorized = true) {
    return new Promise((resolve, reject) => {
      const req = http.get({host: '127.0.0.1', port: server.address().port, path: url, headers: authorized ? {Authorization: 'Bearer '+config.secret} : {}}, res => {
        let body = ''; res.on('data', data => body += data); res.on('end', () => resolve({status: res.statusCode, body}));
      }); req.on('error', reject);
    });
  }
  try {
    assert.equal((await get('/getonline', false)).status, 401);
    assert.equal((await get('/getonline?x=1&x=2')).status, 400);
    assert.equal((await get('/getonline?__proto__=x')).status, 400);
    const account = await get('/getaccount?jid=42%40warface%2FGameClient');
    assert.equal(account.status, 200); assert.equal(account.body.includes('PRIVATE'), false);
    const url = '/settoken?id=42&token='+'t'.repeat(32)+'&time=';
    assert.equal(JSON.parse((await get(url+'999999&ip=127.0.0.1')).body).code, 1);
    assert.equal(JSON.parse((await get(url+'1000&ip=127.0.0.1')).body).code, 0);
    assert.equal(global.clientTokens['42'].ip, '127.0.0.1');
  } finally { for(const token of Object.values(global.clientTokens)) clearTimeout(token.timer); await new Promise(resolve => server.close(resolve)); }
});
test('component handshake rejects inherited names and duplicate component identities', () => {
  const server = new EventEmitter(), secret = 'c'.repeat(32);
  server.listen = () => {};
  const g = {config: {componentsInfo: {'conference.warface': secret}}, connectionsOnline: Object.create(null)};
  load('XmppServerTcp/components.js', g, {'./socket': {create(...args){args.at(-1)(server);}}, './stanza': {}}).exports.create(0, '127.0.0.1', 0, 'warface');
  function connect(name) {
    const connection = new EventEmitter(); Object.assign(connection, {send(){}, sendEnd(){this.rejected = true;}, authFullFinish(){}});
    server.emit('connect', connection); connection.emit('streamStart', {'xmlns:stream': 'http://etherx.jabber.org/streams', to: name});
    return connection;
  }
  assert.equal(connect('__proto__').rejected, true);
  const first = connect('conference.warface');
  assert.match(first.streamid, /^[a-f0-9]{48}$/);
  const proof = crypto.createHash('sha1').update(first.streamid + secret).digest('hex');
  first.emit('stanza', new Element('handshake').t(proof)); assert.equal(first.isOnline, true);
  const second = connect('conference.warface');
  second.emit('stanza', new Element('handshake').t(crypto.createHash('sha1').update(second.streamid + secret).digest('hex')));
  assert.equal(second.rejected, true); assert.equal(g.connectionsOnline['conference.warface'], first);
});
test('core catches bad compressed data, bombs, mismatched and deeply nested payloads', () => {
  const errors = [], dispatched = [];
  const g = {xmppClient: {responseError: (...a) => errors.push(a)}};
  const stubs = {};
  for (const match of fs.readFileSync(path.join(root, 'Masterserver/core.js'), 'utf8').matchAll(/require\('(\.\/modules\/[^']+)'\)/g)) stubs[match[1]] = {module: stanza => dispatched.push(stanza)};
  const core = load('Masterserver/core.js', g, stubs).exports;
  const zlib = require('node:zlib');
  for (const text of ['<other/>', '<a>'.repeat(100)+'</a>'.repeat(100), '<items>'+'x'.repeat(2*1024*1024)+'</items>']) {
    core.module(request('data', {query_name: 'items', compressedData: zlib.deflateSync(text).toString('base64')}));
  }
  core.module(request('data', {query_name: 'items', compressedData: 'AAAA'}));
  assert.equal(errors.length, 4); assert.equal(dispatched.length, 0);
  core.module(request('data', {query_name: 'items', compressedData: zlib.deflateSync('<items/>').toString('base64')}));
  assert.equal(dispatched.length, 1);
});
test('routing rejects component user spoofing and client-to-client k01', () => {
  let sent = 0;
  const g = {connectionsOnline: {'43@warface/GameClient': {isOnline: true, listenerType: 0, username: '43', send(){sent++;}}}};
  const routing = load('XmppServerTcp/stanza.js', g, {'./k01.js': {}, './warface.js': {}, './ms.js': {}}).exports;
  let rejected = false;
  const forged = request('items', {}, 'masterserver@warface/channel');
  routing.module({listenerType: 1, username: 'conference.warface', sendEnd(){rejected = true;}}, forged);
  assert.equal(rejected, true);
  const direct = request('items'); direct.attrs.to = '43@warface/GameClient';
  routing.module({listenerType: 0, username: '42', jid: '42@warface/GameClient'}, direct); assert.equal(sent, 0);
});
test('quickplay backends reject unprivileged senders and resource routing requires a registered channel', () => {
  const g = {connectionsOnline: {}}; let forwarded = 0;
  const k01 = load('XmppServerTcp/k01.js', g, {'./stanza': {module(){forwarded++;}}}).exports;
  const connection = {listenerType: 0, username: '42', isAuthorized: true, host: 'warface'};
  k01.module(connection, request('gameroom_quickplay_backend', {username: '43'})); assert.equal(g.quickplayObjectsArr.length, 0);
  k01.module(connection, request('join_channel', {resource: '../../bad'})); assert.equal(forwarded, 0);
  g.masterserversArr.push({info: {resource: 'pvp_pro_001'}});
  k01.module(connection, request('join_channel', {resource: 'pvp_pro_001'})); assert.equal(forwarded, 1);
});
test('chat policy separates global, room and team membership', () => {
  const policy = require('../Security/chat'); const jid = '42@warface/GameClient';
  const profile = {room_object: {room_id: 7}, room_player_object: {team_id: 1, online_id: jid}};
  assert.equal(policy.allowed('global.pvp', 'pvp', profile, jid), true);
  assert.equal(policy.allowed('global.other', 'pvp', profile, jid), false);
  assert.equal(policy.allowed('room.pvp.7.1', 'pvp', profile, jid), true);
  assert.equal(policy.allowed('room.pvp.7.2', 'pvp', profile, jid), false);
  assert.equal(policy.allowed('room.pvp.7', 'pvp', {}, jid), false);
});
test('inventory IDs survive empty/reordered inventories and deleted maxima', () => {
  const profile = {items: []}; assert.equal(security.nextItemId(profile), 1);
  profile.items = [{id: 20}, {id: 2}]; assert.equal(security.nextItemId(profile), 21);
  profile.items = []; assert.equal(security.nextItemId(profile), 22);
});
test('oversized clan description exits before database access', () => {
  const g = fixture({}); g.db.warface.profiles.findOne = () => assert.fail('unexpected DB read');
  load('Masterserver/modules/set_clan_info.js', g).exports.module(request('set_clan_info', {description: Buffer.from('a'.repeat(2001)).toString('base64')}));
  assert.equal(g.errors.length, 1);
});
test('clan creation without a purchase item is rejected', () => {
  const g = fixture({username: '42'});
  g.db.warface.profiles.findOne = (_filter, _opts, cb) => cb(null, {_id: 42, items: [], clan_name: ''});
  load('Masterserver/modules/clan_create.js', g, {'../scripts/clan.js': {}}).exports.module(request('clan_create', {clan_name: 'Valid', description: ''}));
  assert.equal(g.errors.length, 1); assert.equal(g.errors[0][1].custom_code, '10');
});
test('persistent settings reject prototype names and cumulative bloat atomically', () => {
  const profile = {persistent_settings: {chat: {mode: 'ok'}}}, g = fixture(profile);
  const handler = load('Masterserver/modules/persistent_settings_set.js', g).exports;
  const bad = request('persistent_settings_set'); bad.children[0].children[0].c('settings').c('__proto__', {x:'1'});
  handler.module(bad); assert.equal(g.errors.length, 1); assert.equal(profile.persistent_settings.chat.mode, 'ok');
  const good = request('persistent_settings_set'); good.children[0].children[0].c('settings').c('chat', {mode: 'new'});
  handler.module(good); assert.equal(profile.persistent_settings.chat.mode, 'new');
  const large = request('persistent_settings_set'); const settings = large.children[0].children[0].c('settings');
  for(let i=0;i<20;i++) settings.c('s'+i, {value:'a'.repeat(1024)});
  handler.module(large); assert.equal(g.errors.length, 2); assert.equal(profile.persistent_settings.s0, undefined);
});
test('client cannot claim in-game presence without a server-issued session join', () => {
  const g = fixture({username: '42'});
  load('Masterserver/modules/player_status.js', g).exports.module(request('player_status', {new_status: '33'}));
  assert.equal(g.writes.length, 0);
});
test('request IDs are assigned, explicit IDs do not consume the counter', () => {
  const g = {config: {masterserver: {username:'masterserver', domain:'warface'}}, startupParams: {resource:'pvp'}};
  const client = {send(){}}; load('Masterserver/scripts/xmpp.js', g).exports.init(client);
  assert.equal(client.request('target', new ltx.Element('items')), 1);
  assert.equal(client.request('target', new ltx.Element('items'), 'fixed'), 'fixed');
  assert.equal(client.request('target', new ltx.Element('items')), 2);
});
test('PvP readiness honors ready-player and team thresholds', () => {
  const handler = load('Masterserver/scripts/gameroom.js', {startupParams: {channel: 'pvp_pro'}}).exports;
  const room = {core: {players: [], min_ready_players: 2, teams_ready_players_diff: 1}};
  assert.equal(handler.getCanStart(room), 0);
  room.core.players = [{status:1, team_id:1}, {status:1, team_id:2}]; assert.equal(handler.getCanStart(room), 1);
});
test('zero or already exceeded room capacity is rejected', () => {
  for (const max of [0, 1]) {
    const g = fixture({}); g.gamerooms = [{room_id:1, invited:[], kicked:[], session:{status:0}, core:{players:[{},{}]}, custom_params:{max_players:max}}];
    load('Masterserver/modules/gameroom_join.js', g, {'./gameroom_leave.js':{module(){}}}).exports.module(request('gameroom_join', {room_id:'1'}));
    assert.equal(g.errors[0][1].custom_code, '4');
  }
});
test('voting cooldown rejects consecutive votes before allocating a timer', () => {
  const g = fixture({lastVoteAt:Date.now(), room_object:{}});
  load('Masterserver/modules/voting_start.js', g).exports.module(request('voting_start', {target:'Target'}));
  assert.equal(g.errors[0][1].custom_code, '6');
});
for (const file of ['create_profile', 'join_channel']) test(file + ' rejects negative hardware IDs before DB access', () => {
  const g = fixture({});
  g.db.warface.profiles.findOne = () => assert.fail('invalid hardware ID reached DB');
  load('Masterserver/modules/'+file+'.js', g).exports.module(request(file, {hw_id:'-1'}));
  assert.equal(g.errors[0][1].custom_code, '13');
});
test('unknown telemetry class and malformed tuple are rejected without crashing', () => {
  for (const malformed of [true, false]) {
    const g = fixture({}); g.sessions_data = Object.create(null);
    g.gamerooms = [{session:{session_id:1}, dedicatedServerJid:'dedicated@warface/test'}];
    const stanza = request('telemetry_stream', {session_id:'1'}, 'dedicated@warface/test');
    const body = stanza.children[0].children[0];
    body.c('player', {character_class: malformed ? 'Rifleman' : 'constructor'});
    if (malformed) body.t('not-a-tuple');
    load('Masterserver/modules/telemetry_stream.js', g).exports.module(stanza);
    assert.equal(g.errors.length, 1); assert.equal(Object.keys(g.sessions_data).length, 0);
  }
});
test('anticheat reports persist bounded evidence only from the assigned dedicated server', () => {
  const profile = {room_object:{dedicatedServerJid:'dedicated@warface/one'}}, g = fixture(profile);
  const writes = [];
  g.db.warface.profiles.updateOne = (...args) => {writes.push(args); args.at(-1)(null);};
  const handler = load('Masterserver/modules/send_anticheat_report.js', g).exports;
  const stanza = request('send_anticheat_report', {}, 'dedicated@warface/one');
  stanza.children[0].children[0].c('cheat', {profile_id:'42', type:'test', score:'1', calls:'2'});
  handler.module(stanza); assert.equal(writes.length, 1); assert.equal(writes[0][1].$push.anticheat_reports.$slice, -100);
  stanza.attrs.from = 'dedicated@warface/other'; handler.module(stanza); assert.equal(writes.length, 1);
});
test('notification is not deleted when its processing fails', () => {
  const g = fixture({username:'42'}), writes = [];
  const db = g.db.warface.profiles;
  db.findOneAndUpdate = (_filter, update, _opts, cb) => {
    assert.equal(update.$pull, undefined);
    cb(null, {value:{notifications:[{id:7,type:64,params:{username:'43'}}]}});
  };
  db.find = () => ({limit(){return this;},toArray(cb){cb(new Error('DB read failed'));}});
  db.updateOne = (_filter, update, cb) => { writes.push(update); cb(null, {matchedCount:1}); };
  const stanza = request('confirm_notification'); stanza.children[0].children[0].c('notif', {id:'7'}).c('confirmation', {result:'0'});
  load('Masterserver/modules/confirm_notification.js', g).exports.module(stanza);
  assert.equal(writes.some(update => update.$pull), false); assert.equal(g.errors.length, 1);
});
test('notification is deleted only after successful processing', () => {
  const g = fixture({username:'42'}), writes = [];
  g.db.warface.profiles.findOneAndUpdate = (_f, _u, _o, cb) => cb(null, {value:{notifications:[{id:7,type:4}]}});
  g.db.warface.profiles.updateOne = (_f, update, cb) => {writes.push(update);cb(null,{matchedCount:1});};
  const stanza = request('confirm_notification'); stanza.children[0].children[0].c('notif', {id:'7'});
  load('Masterserver/modules/confirm_notification.js', g).exports.module(stanza);
  assert.equal(writes[0].$pull.notifications.id, 7); assert.equal(g.replies.length, 1);
});
test('profile save skips unchanged payloads and retries failed saves', async () => {
  const profile = {username:'42',items:[],last_item_id:0}, g = fixture(profile);
  let writes = 0, fail = false;
  g.db.warface.profiles.findOneAndUpdate = (_f,_u,_o,cb) => {writes++;cb(fail ? new Error('test failure') : null, {lastErrorObject:{updatedExisting:true}});};
  const handler = load('Masterserver/scripts/profile.js', g).exports;
  const save = () => new Promise(resolve => handler.save(profile, error => resolve(error)));
  await save(); await save(); assert.equal(writes, 1);
  profile.items.push({id:1}); fail = true; assert.ok(await save());
  fail = false; await save(); assert.equal(writes, 3); await save(); assert.equal(writes, 3);
});
test('conference authorization answers uncompressed and excludes revoked members', () => {
  const jid = '42@warface/GameClient', g = fixture({}); g.startupParams.resource = 'pvp'; let output;
  g.xmppClient.send = data => output = ltx.parse(data);
  const stanza = request('conference_authorize', {jid, room:'global.pvp'}, 'conference.warface');
  stanza.children[0].children[0].c('member', {jid}).up().c('member', {jid:'43@warface/GameClient'});
  load('Masterserver/modules/conference_authorize.js', g).exports.module(stanza);
  const result = output.getChild('query').getChild('conference_authorize');
  assert.equal(result.attrs.allowed, '1'); assert.equal(result.getChildren('member').length, 1);
});
test('socket parser disconnects a deep stream and stays available for the next client', async () => {
  const net = require('node:net');
  global.config = {connectionsUnauthorizedTimeout:2, pingEnable:false};
  const socketModule = require('../XmppServerTcp/socket');
  let server, received = 0;
  socketModule.create('warface', false, null, null, 0, 0, 65536, value => {
    server = value;
    server.on('connect', connection => { connection.on('streamStart', () => {}); connection.on('stanza', () => received++); });
    server.listen(0, '127.0.0.1');
  });
  await new Promise(resolve => server.once('listening', resolve));
  async function send(xml) {
    await new Promise((resolve, reject) => {
      const client = net.createConnection(server.address().port, '127.0.0.1', () => client.end(xml));
      client.on('data', () => {}); client.on('close', resolve); client.on('error', reject);
    });
  }
  try {
    await send('<a>'.repeat(100)+'</a>'.repeat(100)); assert.equal(received, 0);
    await send('<iq/>'); assert.equal(received, 1); assert.equal(server.listening, true);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
test('conference rejects invalid rooms, anonymous presence hides JIDs, and revoked members stop receiving', async () => {
  let component; const sent = [];
  function Component() {component = new EventEmitter(); component.send = stanza => sent.push(stanza); return component;}
  const g = {};
  const c = load('ComponentConference/index.js', g, {'mongodb': {MongoClient:{connect(){}}}, 'node-xmpp-component': Component, '../Security/security': {...security, secret:()=> 'c'.repeat(32)}});
  c.process = {on(){}};
  g.db.warface = {profiles: {findOne: (filter,_opts,cb) => cb(null,{nick:filter.username})}};
  c.connect_to_prosody();
  const tick = () => new Promise(resolve => setImmediate(resolve));
  component.emit('stanza', new ltx.Element('presence', {from:'42@warface/GameClient', to:'__proto__@conference.warface'}));
  await tick(); assert.equal(sent.length,0);
  async function sendAndAuthorize(stanza, members, allowed=true) {
    component.emit('stanza', stanza); await tick();
    const request = sent.at(-1); assert.equal(request.getChild('query').children[0].name, 'conference_authorize');
    const reply = new ltx.Element('iq', {type:'result', from:'masterserver@warface/pvp', to:'conference.warface', id:request.attrs.id});
    const result = reply.c('query', {xmlns:'urn:cryonline:k01'}).c('conference_authorize', {allowed:allowed?'1':'0'});
    for (const jid of members) result.c('member', {jid});
    component.emit('stanza', reply); await tick();
  }
  const room = 'room.pvp.7@conference.warface', one='42@warface/GameClient', two='43@warface/GameClient';
  await sendAndAuthorize(new ltx.Element('presence',{from:one,to:room}), []);
  await sendAndAuthorize(new ltx.Element('presence',{from:two,to:room}), [one]);
  const presences = sent.filter(stanza=>stanza.name==='presence'); assert.ok(presences.length>0);
  for (const presence of presences) assert.equal(presence.getChild('x').getChild('item').attrs.jid, undefined);
  sent.length=0;
  await sendAndAuthorize(new ltx.Element('message',{from:one,to:room,type:'groupchat'}).c('body').t('test').root(), [one]);
  const messages=sent.filter(stanza=>stanza.name==='message'); assert.equal(messages.length,1); assert.equal(messages[0].attrs.to,one);
});
test('WFC ignores text in place of a query element instead of throwing', () => {
  let component;
  function Component() {component = new EventEmitter(); return component;}
  const g = {};
  const c = load('ComponentWFC/index.js', g, {'mongodb':{MongoClient:{connect(){}}}, 'node-xmpp-component':Component, '../Security/security':{...security,secret:()=> 'w'.repeat(32)}});
  c.process = {on(){}}; c.loadXmppConnection();
  const stanza = new ltx.Element('iq',{type:'get',from:'42@warface/GameClient'}); stanza.c('query').t('text');
  assert.doesNotThrow(()=>component.emit('stanza',stanza));
});
test('hardware ban gate rejects a banned ID and resumes only an approved ID', () => {
  const hardware = require('../Security/hardware'); let resumed=0, denied=0;
  global.db = {warface:{hwban:{findOne(_filter,cb){cb(null,{_id:123});}}}};
  global.xmppClient = {responseError(){denied++;}};
  assert.equal(hardware.check({},123,()=>resumed++),true); assert.equal(denied,1); assert.equal(resumed,0);
  global.db.warface.hwban.findOne=(_filter,cb)=>cb(null,null);
  const stanza={}; hardware.check(stanza,456,()=>resumed++); assert.equal(resumed,1);
  assert.equal(hardware.check(stanza,456,()=>resumed++),false);
});
