const security = require('../Security/security');
const crypto = require('node:crypto');
const allowChat = security.rateLimiter(5, 1000);
const allowTotal = security.rateLimiter(500, 1000, 1);
const Component = require('node-xmpp-component')
const ltx = require('ltx')
var mongoClient = require("mongodb").MongoClient;

global.startupParams = {};
for (argKey in process.argv) {
	var argData = process.argv[argKey].split("=")
	if (argData.length == 2) {
		global.startupParams[argData[0]] = argData[1];
	}
}

var configPath = "./config.json";

if (global.startupParams.config) {
	configPath = global.startupParams.config;
}

const config = require(configPath);
config.component.password = require('../Security/security').secret('IG_CONFERENCE_SECRET');

var chats = Object.create(null);

//Максимальное количество пользователей при котором возможна обмена presence сообщениями (Нужно для работы вкладки "Игроки в сети").Не рекомендуется ставить больше чем 200 т.к клиент не потдерживает больше,и это вызывает перегрузку prosody.
var presence_max_users = 200;

function loadDb() {

	global.db = {};
	console.log("[MongoDb]:Connecting");

	var mongoConnectionAttrs = { useNewUrlParser: true, useUnifiedTopology: true };

	if (require("mongodb/lib/connection_string.js").OPTIONS.reconnectTries) {
		mongoConnectionAttrs.reconnectTries = Number.MAX_VALUE;
	}

	mongoClient.connect(config.mongodb, mongoConnectionAttrs, function (err, dbClient) {

		if (dbClient != null) {

			global.db.warface = {};
			global.db.warface.profiles = dbClient.db("warface").collection("profiles_" + global.startupParams.locale + "_" + global.startupParams.ver);
			global.db.warface.cache = dbClient.db("warface").collection("cache_" + global.startupParams.locale + "_" + global.startupParams.ver);
			global.db.warface.clans = dbClient.db("warface").collection("clans_" + global.startupParams.locale + "_" + global.startupParams.ver);
			global.db.warface.hwban = dbClient.db("warface").collection("hwban");

			console.log("[MongoDb]:Initializing 'profiles'");

			global.db.warface.profiles.createIndexes([{ key: { _id: 1 }, name: "_id_" }, { key: { username: 1 }, name: "_username_", unique: true }, { key: { nick: 1 }, name: "_nick_", unique: true }, { key: { clan_name: 1 }, name: "_clan_name_" }], function (errCreateProfilesIndexes) {

				if (errCreateProfilesIndexes) {
					console.log(errCreateProfilesIndexes);
					throw "";
				}

				console.log("[MongoDb]:Initializing 'clans'");

				global.db.warface.clans.createIndexes([{ key: { _id: 1 }, name: "_id_" }, { key: { name: 1 }, name: "_name_", unique: true }], function (errCreateClansIndexes) {

					if (errCreateClansIndexes) {
						console.log(errCreateClansIndexes);
						throw "";
					}

					console.log("[MongoDb]:Initializing 'cache'");

					global.db.warface.cache.createIndexes([{ key: { _id: 1 }, name: "_id_" }], function (errCreateCacheIndexes) {

						if (errCreateCacheIndexes) {
							console.log(errCreateCacheIndexes);
							throw "";
						}

						console.log("[MongoDb]:Initializing 'hwban'");

						global.db.warface.hwban.createIndexes([{ key: { _id: 1 }, name: "_id_" }], function (errCreateHwbanIndexes) {

							if (errCreateHwbanIndexes) {
								console.log(errCreateHwbanIndexes);
								throw "";
							}

							connect_to_prosody();
						});

					});

				});
			});
		} else {
			console.log("[MongoDb]:Connect error -> " + err.message);
			setTimeout(function () {
				loadDb();
			}, 1000);
		}
	});
}
loadDb();

//Функция подключения к Prosody
function connect_to_prosody() {
	//Настройки k01
	const options_component = config.component;

	var component = new Component(options_component)

    const pending = new Map();
    function authorize(stanza, room) {
        const members = Object.keys(chats[room] || {});
        if (room.startsWith('clan.')) {
            return new Promise(resolve => {
                const timer = setTimeout(() => resolve(null), 3000);
                const ids = [...new Set(members.concat(stanza.attrs.from))];
                const usernames = ids.map(jid => jid.split('@')[0]);
                global.db.warface.profiles.find({username: {$in: usernames}}, {projection: {username: 1, clan_name: 1}}).limit(201).toArray((error, profiles) => {
                    clearTimeout(timer);
                    if (error || !profiles) return resolve(null);
                    const permitted = new Set(profiles.filter(p => p.clan_name && room === 'clan.' + Buffer.from(p.clan_name, 'utf8').toString('hex')).map(p => p.username));
                    resolve({allowed: permitted.has(stanza.attrs.from.split('@')[0]), members: members.filter(jid => permitted.has(jid.split('@')[0]))});
                });
            });
        }
        const resource = room.split('.')[1];
        const domain = config.component.jid.replace(/^conference\./, '');
        const backend = 'masterserver@' + domain + '/' + resource;
        if (pending.size >= 2048) return Promise.resolve(null);
        return new Promise(resolve => {
            const id = 'chat-' + crypto.randomBytes(16).toString('hex');
            const timer = setTimeout(() => { pending.delete(id); resolve(null); }, 3000);
            pending.set(id, {backend, resolve, timer});
            const iq = new ltx.Element('iq', {type: 'get', from: config.component.jid, to: backend, id, xmlns: 'jabber:client'});
            const query = iq.c('query', {xmlns: 'urn:cryonline:k01'}).c('conference_authorize', {room, jid: stanza.attrs.from});
            for (const jid of members) query.c('member', {jid});
            component.send(iq);
        });
    }
    component.on('stanza', stanza => { handle(stanza).catch(error => console.error('[Conference] rejected:', error.name)); });
    async function handle(stanza) {
        security.assertTree(stanza);
        const waiting = pending.get(stanza.attrs.id);
        if (stanza.name === 'iq' && stanza.attrs.type === 'result' && waiting && stanza.attrs.from === waiting.backend) {
            const query = stanza.getChild('query');
            const result = query && query.getChild('conference_authorize');
            clearTimeout(waiting.timer); pending.delete(stanza.attrs.id);
            waiting.resolve(result ? {allowed: result.attrs.allowed === '1', members: result.getChildren('member').map(m => m.attrs.jid)} : null);
            return;
        }
        if (stanza.name === 'iq' && stanza.getChild('ping') && stanza.attrs.type === 'get') {
            component.send(new ltx.Element('iq', {from: config.component.jid, to: stanza.attrs.from, type: 'result', id: stanza.attrs.id})); return;
        }
        const from = stanza.attrs.from, to = stanza.attrs.to;
        const domain = config.component.jid.replace(/^conference\./, '');
        if (typeof from !== 'string' || !new RegExp('^[A-Za-z0-9_-]+@' + domain.replace(/\./g, '\\.') + '/GameClient$').test(from) || typeof to !== 'string' || to.split('@')[1]?.split('/')[0] !== config.component.jid) return;
        const room = to.split('@')[0];
        if (!/^(?:global\.[A-Za-z0-9_-]{1,64}|room\.[A-Za-z0-9_-]{1,64}\.[0-9]+(?:\.[0-9]+)?|clan\.[a-f0-9]{2,128})$/.test(room) || !allowChat(from) || !allowTotal('total')) return;
        const permission = await authorize(stanza, room);
        if (!permission) return;
        if (chats[room]) for (const jid of Object.keys(chats[room])) if (!permission.members.includes(jid)) delete chats[room][jid];
        if (stanza.name === 'presence' && stanza.attrs.type === 'unavailable') {
            if (chats[room]) {
                const nick = chats[room][from]; delete chats[room][from];
                if (nick) for (const jid of Object.keys(chats[room])) component.send(new ltx.Element('presence', {to: jid, from: room + '@' + config.component.jid + '/' + nick, type: 'unavailable'}));
                if (!Object.keys(chats[room]).length) delete chats[room];
            }
            return;
        }
        if (!permission.allowed) { if (chats[room]) delete chats[room][from]; return; }
        if (stanza.name === 'presence' && !stanza.attrs.type) {
            if (!chats[room] && Object.keys(chats).length >= 1000) return;
            if (chats[room] && (chats[room][from] || Object.keys(chats[room]).length >= 200)) return;
            const profile = await new Promise(resolve => global.db.warface.profiles.findOne({username: from.split('@')[0]}, {projection: {nick: 1}}, (err, doc) => resolve(err ? null : doc)));
            if (!profile) return;
            // Recheck the cap after the asynchronous database operation.
            if (!chats[room]) { if (Object.keys(chats).length >= 1000) return; chats[room] = Object.create(null); }
            if (chats[room][from] || Object.keys(chats[room]).length >= 200) return;
            chats[room][from] = profile.nick;
            for (const [jid, nick] of Object.entries(chats[room])) {
                const presence = new ltx.Element('presence', {to: jid, from: room + '@' + config.component.jid + '/' + profile.nick});
                presence.c('x', {xmlns: 'http://jabber.org/protocol/muc#user'}).c('item', {affiliation: 'member', role: 'participant'}); component.send(presence);
                if (jid !== from) {
                    const other = new ltx.Element('presence', {to: from, from: room + '@' + config.component.jid + '/' + nick});
                    other.c('x', {xmlns: 'http://jabber.org/protocol/muc#user'}).c('item', {affiliation: 'member', role: 'participant'}); component.send(other);
                }
            }
        } else if (stanza.name === 'message' && stanza.attrs.type === 'groupchat' && chats[room]?.[from]) {
            const body = stanza.getChild('body'); const text = body && body.getText();
            if (!text || Buffer.byteLength(text) > 2048) return;
            for (const jid of Object.keys(chats[room])) {
                const message = new ltx.Element('message', {to: jid, from: room + '@' + config.component.jid + '/' + chats[room][from], type: 'groupchat'});
                message.c('body').t(text); component.send(message);
            }
        }
        if (chats[room] && Object.keys(chats[room]).length === 0) delete chats[room];
    }

	component.on('online', function () {
		console.log('[' + options_component.jid + ']:Online')
	})

	component.on('offline', function () {
		//console.log('['+options_component.jid+']:Offline')
	})

	component.on('connect', function () {
		console.log('[' + options_component.jid + ']:Connected')
	})

	component.on('reconnect', function () {
		//console.log('['+options_component.jid+']:Reconnect...')
	})

	component.on('disconnect', function (e) {
		console.log('[' + options_component.jid + ']:Disconnect:', e)
	})

	component.on('error', function (e) {
		console.error(e)
		process.exit(1)
	})

	process.on('exit', function () {
		component.end()
	})
}
