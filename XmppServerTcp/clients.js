var Element = require('./element.js')
var crypto = require('crypto')
var socket = require('./socket')
var xmppStanza = require('./stanza')

//Механизмы авторизации
var mechanismsClient = {
	"PLAIN": mechanismPlainAuth
};

const security = require('../Security/security');
const allowAuth = security.rateLimiter(10, 60000);
function mechanismPlainAuth(connection, stanza) {
 const reject = () => connection.sendEnd("<failure xmlns='urn:ietf:params:xml:ns:xmpp-sasl'><not-authorized/></failure>");
 if (connection.isAuthorized || !allowAuth(security.normalizeIp(connection.ip))) return reject();
 const encoded = stanza.getText();
 if (typeof encoded !== 'string' || encoded.length > 4096 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) return reject();
 const fields = Buffer.from(encoded, 'base64').toString('utf8').split('\x00');
 if (fields.length !== 3 || (fields[0] && fields[0] !== fields[1])) return reject();
 const authLogin = fields[1]; const parts = fields[2].split('~');
 if (!/^[A-Za-z0-9_-]{1,64}$/.test(authLogin) || !security.safeKey(authLogin) || parts.length > 2) return reject();
 const authVersion = parts.length === 2 ? parts[0] : undefined;
 const authPassword = parts[parts.length - 1];
 if (!authPassword || (parts.length === 2 && !/^[A-Za-z0-9_.-]{1,64}$/.test(authVersion))) return reject();
 let accountData, isUseToken = false;
 if (security.hasOwn(global.config.localAccounts, authLogin)) accountData = global.config.localAccounts[authLogin];
 else if (security.hasOwn(global.clientTokens, authLogin)) { accountData = global.clientTokens[authLogin]; isUseToken = true; }
 if (!accountData || typeof accountData.password !== 'string' ||
   !(security.equalSecret(accountData.password, authPassword) || security.equalSecret(accountData.password + '{:B:}trunk', authPassword))) return reject();
 if (accountData.allowAuthorizationFromListenersId && !accountData.allowAuthorizationFromListenersId.includes(connection.listenerId)) return reject();
 if (isUseToken && (accountData.expiresAt <= Date.now() || !accountData.ip || security.normalizeIp(connection.ip) !== accountData.ip)) return reject();
 if (isUseToken) { clearTimeout(accountData.timer); delete global.clientTokens[authLogin]; }
 if (accountData.error) return reject();
 connection.username = authLogin; connection.password = authPassword; connection.version = authVersion;
 connection.isAllowBindCustomResource = accountData.allowBindCustomResource === true;
 connection.isAdmin = accountData.admin === true; connection.isAuthorized = true; connection.byActiveToken = false;
 connection.jid = authLogin + '@' + connection.host;
 connection.active_token = crypto.randomBytes(32).toString('hex');
 connection.send("<success xmlns='urn:ietf:params:xml:ns:xmpp-sasl'/>");
}

exports.create = function (listenerId, listenerHost, listenerPort, listenerDomain, listenerTlsUse, listenerTlsRequire, listenerTlsKey, listenerTlsCert, listenerSocketSpeedLimit) {
	var listenerType = 0;
	var listenerQueryId = 1;
	var NoResourceId = 1;

	socket.create(listenerDomain, listenerTlsUse, listenerTlsKey, listenerTlsCert, listenerType, listenerId, listenerSocketSpeedLimit, function (server) {

		//Установка параметра starttls если tls включено
		var sTlsText = "";
		if (listenerTlsUse == true) {
			sTlsText = "<starttls xmlns='urn:ietf:params:xml:ns:xmpp-tls'/>";
		}

		//Создание списака потдерживаемых механизмов
		var sMechanismsText = "";

		for (var key in mechanismsClient) {
			sMechanismsText += "<mechanism>" + key + "</mechanism>"
		}

		server.on('connect', function (connection) {

			connection.isPlainStreamStarted = false;
			connection.isTlsStarted = false;
			connection.isTwoStreamStarted = false;
			connection.isAuthProcessStarted = false;

			connection.username = null;

			connection.isAllowBindCustomResource = false;
			connection.isAdmin = false;
			connection.isAuthorized = false;
			connection.isThreeStreamStarted = false;
			connection.isBinded = false;

			console.log("[" + connection.listenerType + "][" + connection.listenerId + "][" + connection.ip + ":" + connection.port + "][" + connection.jid + "][Info]:Connect");

			connection.on('streamStart', function (attrs) {
				//console.log("["+connection.listenerType+"]["+connection.listenerId+"][" + connection.ip +":"+ connection.port+"]["+connection.jid+"][Info]:StreamStart");
				if (attrs["xmlns:stream"] == "http://etherx.jabber.org/streams") {
					if (attrs.to == listenerDomain) {
						if (connection.isPlainStreamStarted == false) {
							connection.isPlainStreamStarted = true;
							connection.send("<?xml version='1.0'?><stream:stream xmlns='jabber:client' xmlns:stream='http://etherx.jabber.org/streams' id='" + listenerQueryId + "' from='" + listenerDomain + "' version='1.0' xml:lang='en'><stream:features>" + sTlsText + "<mechanisms xmlns='urn:ietf:params:xml:ns:xmpp-sasl'>" + sMechanismsText + "</mechanisms></stream:features>");
							listenerQueryId++;
						} else if (connection.isTwoStreamStarted == false && connection.isTlsStarted == true) {
							connection.isTwoStreamStarted = true;
							connection.send("<?xml version='1.0'?><stream:stream xmlns='jabber:client' xmlns:stream='http://etherx.jabber.org/streams' id='" + listenerQueryId + "' from='" + listenerDomain + "' version='1.0' xml:lang='en'><stream:features><mechanisms xmlns='urn:ietf:params:xml:ns:xmpp-sasl'>" + sMechanismsText + "</mechanisms></stream:features>");
							listenerQueryId++;
						} else if (connection.isThreeStreamStarted == false && connection.isAuthorized == true) {
							connection.isThreeStreamStarted = true;
							connection.send("<?xml version='1.0'?><stream:stream xmlns='jabber:client' xmlns:stream='http://etherx.jabber.org/streams' id='" + listenerQueryId + "' from='" + listenerDomain + "' version='1.0' xml:lang='en'><stream:features><bind xmlns='urn:ietf:params:xml:ns:xmpp-bind'/><session xmlns='urn:ietf:params:xml:ns:xmpp-session'/></stream:features>");
							listenerQueryId++;
						} else {
							console.log("[" + connection.listenerType + "][" + connection.listenerId + "][" + connection.ip + ":" + connection.port + "][" + connection.jid + "][Error]:Unknown streamstart state");
							connection.sendEnd("<stream:error><xml-not-well-formed xmlns='urn:ietf:params:xml:ns:xmpp-streams'/></stream:error>");
						}
					} else {
						console.log("[" + connection.listenerType + "][" + connection.listenerId + "][" + connection.ip + ":" + connection.port + "][" + connection.jid + "][Error]:Host '" + attrs.to + "' is unknown");
						connection.sendEnd("<stream:error><host-unknown xmlns='urn:ietf:params:xml:ns:xmpp-streams'/></stream:error>");
					}
				} else {
					console.log("[" + connection.listenerType + "][" + connection.listenerId + "][" + connection.ip + ":" + connection.port + "][" + connection.jid + "][Error]:Invalid namespace");
					connection.sendEnd("<stream:error><invalid-namespace xmlns='urn:ietf:params:xml:ns:xmpp-streams'/></stream:error>");
				}
			});

			connection.on('stanza', function (stanza) {
				//console.log("["+connection.listenerType+"]["+connection.listenerId+"][" + connection.ip +":"+ connection.port+"]["+connection.jid+"][Info]:Stanza");
				//console.log(String(stanza)+"\n");
				if (connection.isPlainStreamStarted == true) {
					if (listenerTlsUse == false || listenerTlsRequire == false || connection.isTlsStarted == true || stanza.name == "starttls") {
						if (connection.isOnline == true) {
							//console.time("clientStanza");
							xmppStanza.module(connection, stanza);
							//console.timeEnd("clientStanza");
						} else if (stanza.name == "iq" && stanza.children[0] != null && stanza.children[0].name == "session" && connection.isBinded == true) {
							connection.isOnline = true;

							if (global.connectionsOnline[connection.jid] != null) {
								var remoteConnection = global.connectionsOnline[connection.jid];
								console.log("[" + remoteConnection.listenerType + "][" + remoteConnection.listenerId + "][" + remoteConnection.ip + ":" + remoteConnection.port + "][" + remoteConnection.jid + "][Error]:Conflict");
								connection.sendEnd("<stream:error><conflict xmlns='urn:ietf:params:xml:ns:xmpp-streams'/></stream:error>");
                                return;
							}

							global.connectionsOnline[connection.jid] = connection;

							var cIqSession = new Element("iq", { type: "result", to: connection.jid, id: stanza.attrs.id, xmlns: "jabber:client" });
							cIqSession.c("session", { xmlns: "urn:ietf:params:xml:ns:xmpp-session" });
							connection.send(String(cIqSession));

							connection.authFullFinish();
						} else if (stanza.name == "iq" && stanza.children[0] != null && stanza.children[0].name == "bind" && connection.isThreeStreamStarted == true && connection.isBinded == false) {
							var resourceToSet = "";

							//Если пользователю разрешён бинд кастомного ресурса то биндим,если нет то GameClient
							if (connection.isAllowBindCustomResource == true) {
								var cResource = stanza.children[0].getChild("resource");
								if (cResource != null) {
									resourceToSet = cResource.getText();
								}
								//Если ресурс null или пустота, то генерируем уникальный ресурс.
								if (resourceToSet == null || resourceToSet == "" || (connection.username == "dedicated" && resourceToSet == "GameClient")) {
									resourceToSet = String(NoResourceId);
									NoResourceId++;
								}
							} else if (connection.byActiveToken == true) {
								resourceToSet = "dedicated";
							} else {
								resourceToSet = "GameClient";
							}

							if (!/^[A-Za-z0-9_.-]{1,128}$/.test(resourceToSet) || !security.safeKey(resourceToSet)) return connection.sendEnd("");
                            connection.jid = connection.username + "@" + connection.host + "/" + resourceToSet;//???

							connection.isBinded = true;

							var cIqBind = new Element("iq", { id: stanza.attrs.id, type: "result" });
							cIqBind.c("bind", { xmlns: "urn:ietf:params:xml:ns:xmpp-bind" }).c("jid").t(connection.jid);
							connection.send(String(cIqBind));

						} else if (stanza.name == "auth" && connection.isAuthProcessStarted == false && (connection.isTlsStarted == false || connection.isTwoStreamStarted == true)) {
							connection.isAuthProcessStarted = true;

							if (stanza.attrs.mechanism != null && security.hasOwn(mechanismsClient, stanza.attrs.mechanism)) {
								mechanismsClient[stanza.attrs.mechanism](connection, stanza);
							} else {
								console.log("[" + connection.listenerType + "][" + connection.listenerId + "][" + connection.ip + ":" + connection.port + "][" + connection.jid + "][Error]:Invalid sasl mechanism");
								connection.sendEnd("<failure xmlns='urn:ietf:params:xml:ns:xmpp-sasl'><invalid-mechanism/></failure>");
							}
						} else if (stanza.name == "starttls") {
							if (listenerTlsUse == true && connection.isTlsStarted == false) {
								connection.send("<proceed xmlns='urn:ietf:params:xml:ns:xmpp-tls'/>", function () {
									connection.StartTls();
									connection.isTlsStarted = true;
								});
							} else {
								console.log("[" + connection.listenerType + "][" + connection.listenerId + "][" + connection.ip + ":" + connection.port + "][" + connection.jid + "][Error]:Tls already started or disabled");
								connection.sendEnd("<failure xmlns='urn:ietf:params:xml:ns:xmpp-tls'/>");
							}
						} else {
							console.log("[" + connection.listenerType + "][" + connection.listenerId + "][" + connection.ip + ":" + connection.port + "][" + connection.jid + "][Error]:Invalid stanza state");
							connection.sendEnd("<stream:error><xml-not-well-formed xmlns='urn:ietf:params:xml:ns:xmpp-streams'/></stream:error>");
						}
					} else {
						console.log("[" + connection.listenerType + "][" + connection.listenerId + "][" + connection.ip + ":" + connection.port + "][" + connection.jid + "][Error]:Require tls");
						connection.sendEnd("<stream:error><policy-violation xmlns='urn:ietf:params:xml:ns:xmpp-streams'/><text xml:lang='en' xmlns='urn:ietf:params:xml:ns:xmpp-streams'>Use of STARTTLS required</text></stream:error>");
					}

				} else {
					console.log("[" + connection.listenerType + "][" + connection.listenerId + "][" + connection.ip + ":" + connection.port + "][" + connection.jid + "][Error]:Plain stream is not started");
					connection.sendEnd("<stream:error><xml-not-well-formed xmlns='urn:ietf:params:xml:ns:xmpp-streams'/></stream:error>");
				}
			});

			connection.on('disconnect', function () {
				console.log("[" + connection.listenerType + "][" + connection.listenerId + "][" + connection.ip + ":" + connection.port + "][" + connection.jid + "][Info]:Disconnect");
				if (global.connectionsOnline[connection.jid] != null && global.connectionsOnline[connection.jid].ip == connection.ip && global.connectionsOnline[connection.jid].port == connection.port) {
					delete global.connectionsOnline[connection.jid];
					//Так-же закрываем второе соединение, если оно есть.
					var activeOnlineConnection = global.connectionsOnline[connection.username + "@" + connection.host + "/dedicated"];
					if (activeOnlineConnection != null) {
						activeOnlineConnection.sendEnd("");
					}

					//Если пользователь отключается то отправлять инфу в k01 если он есть
					if (connection.isOnline == true && connection.username != "masterserver") {
						for (var i = 0; i < global.masterserversArr.length; i++) {

							if (connection.version && connection.version != global.masterserversArr[i].info.version) {
								continue;
							}

							var masterserverJid = global.masterserversArr[i].jid;
							var masterserverConnection = global.connectionsOnline[masterserverJid];

							if (masterserverConnection) {
								masterserverConnection.send("<iq to='" + masterserverJid + "' type='get' from='" + connection.jid + "' xmlns='jabber:client'><query xmlns='urn:cryonline:k01'><user_logout/></query></iq>");
							}
						}
					}
				}
			});
		});

		server.on('error', function (err) {
			console.log("[Listener][" + listenerType + "][" + listenerId + "]:Error");
			throw err;
		});

		server.listen(listenerPort, listenerHost, function () {
			console.log("[Listener][" + listenerType + "][" + listenerId + "][" + listenerHost + ":" + listenerPort + "]:Listen");
		});
	});
}