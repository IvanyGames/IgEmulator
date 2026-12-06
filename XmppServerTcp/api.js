const http = require('node:http');
const net = require('node:net');
const security = require('../Security/security');
global.clientTokens = Object.create(null);
const allowRequest = security.rateLimiter(120, 60000);
exports.create = function () {
 const config = global.config.api;
 if (!['127.0.0.1', '::1'].includes(config.host)) throw new Error('API must bind to loopback');
 if (typeof config.secret !== 'string' || Buffer.byteLength(config.secret) < 32) throw new Error('API secret required');
 const server = http.createServer({maxHeaderSize: 8192, requestTimeout: 5000, headersTimeout: 5000}, (req, res) => {
  const request = {response: res};
  if (!allowRequest(req.socket.remoteAddress)) return sendResponse(request, 429, {code: 429});
  if (!security.equalSecret(req.headers.authorization, 'Bearer ' + config.secret)) return sendResponse(request, 401, {code: 401});
  if (req.url.length > 4096) return sendResponse(request, 400, {code: 400});
  try {
   const url = new URL(req.url, 'http://localhost');
   const attrs = Object.create(null);
   for (const [key, value] of url.searchParams) {
    if (!security.safeKey(key) || security.hasOwn(attrs, key) || value.length > 2048) return sendResponse(request, 400, {code: 400});
    attrs[key] = value;
   }
   onRequest(Object.assign(request, {type: req.method, url: url.pathname, attrs}));
  } catch (error) { if (!res.headersSent) sendResponse(request, 400, {code: 400}); else res.destroy(); }
 });
 server.maxConnections = 128; server.keepAliveTimeout = 1000;
 server.on('clientError', (_error, socket) => socket.destroy());
 server.listen(config.port, config.host);
 return server;
};
function sendResponse(request, code, data) {
 const body = typeof data === 'string' ? data : JSON.stringify(data);
 request.response.writeHead(code, {'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Connection': 'close', 'Content-Length': Buffer.byteLength(body)});
 request.response.end(body);
}
function onRequest(request) {
	//console.log(request.attrs);
	switch (request.type) {
		case "GET":
			switch (request.url) {
				case "/settoken":
					handlerSetToken(request);
					break;
				case "/getaccount":
					handlerGetAccount(request);
					break;
				case "/getonline":
					handlerGetOnline(request);
					break;
				case "/kick":
					handlerKick(request);
					break;
				default:
					sendResponse(request, 404, "Not Found");
			}
			break;
		default:
			sendResponse(request, 405, "Method Not Allowed");
	}
}

function handlerSetToken(request) {
	var requestId = Number(request.attrs.id);
	var requestToken = request.attrs.token;
	var requestTime = Number(request.attrs.time);
	const ip = security.normalizeIp(request.attrs.ip);
    if (Number.isSafeInteger(requestId) && requestId > 0 && typeof requestToken === 'string' && requestToken.length >= 32 && requestToken.length <= 256 && Number.isSafeInteger(requestTime) && requestTime > 0 && requestTime <= 120000 && net.isIP(ip) && (global.clientTokens[requestId] || Object.keys(global.clientTokens).length < 10000)) {

		//Добавление error если есть аргументы для него
		var requestErrorCode = Number(request.attrs.error_code);
		var requestErrorMessage = request.attrs.error_message;
		var requestErrorUnbantime = Number(request.attrs.error_unbantime);
		var jsonError = null;
		if (isNaN(requestErrorCode) == false && requestErrorMessage != null && isNaN(requestErrorUnbantime) == false) {
			jsonError = { code: requestErrorCode, message: Buffer.from(requestErrorMessage.split("*").join("=").split("|").join("/"), "base64").toString("utf8"), unbantime: requestErrorUnbantime };
		}

		//Очистка таймера если токен уже есть
		if (global.clientTokens[requestId] != null) {
			console.log("[ClientTokensSystem][" + requestId + "]:Token timeout cleared");
			clearTimeout(global.clientTokens[requestId].timer);
		}

		global.clientTokens[requestId] = { password: requestToken, ip: ip, expiresAt: Date.now() + requestTime, error: jsonError, timer: setTimeout(timerTokenExpiration, requestTime, requestId) };

		console.log("[ClientTokensSystem][" + requestId + "]:Token updated");

		sendResponse(request, 200, { code: 0 });
	} else {
		sendResponse(request, 200, { code: 1 });
	}
}

function handlerGetAccount(request) {
	var requestJid = request.attrs.jid;
	if (requestJid != null) {
		var connectionInfo = global.connectionsOnline[requestJid];
		if (connectionInfo != null && connectionInfo.isOnline == true) {
			sendResponse(request, 200, { code: 0, username: connectionInfo.username });
		} else {
			sendResponse(request, 200, { code: 1 });
		}
	} else {
		sendResponse(request, 200, { code: 2 });
	}
}

function handlerGetOnline(request) {
	var resultOnline = 0;
	for (var connectionJid in global.connectionsOnline) {
		var connection = global.connectionsOnline[connectionJid];
		if (connection.listenerType == 0 && connection.isOnline == true && connectionJid.split("/")[1] == "GameClient") {
			resultOnline++;
		}
	}
	sendResponse(request, 200, { code: 0, online: resultOnline });
}

function timerTokenExpiration(id) {
	if (global.clientTokens[id] != null) {
		console.log("[ClientTokensSystem][" + id + "]:Token expired");
		delete global.clientTokens[id];
	}
}

function handlerKick(request) {

	for (var jid in global.connectionsOnline) {
		var connection = global.connectionsOnline[jid];
		if (connection.isOnline == true && connection.isAuthorized == true && connection.username == request.attrs.username) {
			connection.sendEnd("");
		}
	}

	sendResponse(request, 200, { code: 0 });
}