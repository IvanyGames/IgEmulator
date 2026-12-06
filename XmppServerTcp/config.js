const security = require('../Security/security');
module.exports = {
	"listenersClient": [{
		"host": "127.0.0.1",
		"port": 5224,
		"domain": "warface",
		"tlsUse": false,
		"tlsRequire": false,
		"tlsKey": null,
		"tlsCert": null,
		"socketSpeedLimit": 262144
	},
	{
		"host": "0.0.0.0",
		"port": 5222,
		"domain": "warface",
		"tlsUse": true,
		"tlsRequire": true,
		"tlsKey": process.env.IG_TLS_KEY,
		"tlsCert": process.env.IG_TLS_CERT,
		"socketSpeedLimit": 262144
	}
	],
	"listenersComponent": [{
		"host": "127.0.0.1",
		"port": 5347,
		"domain": "warface"
	}
	],

	"connectionsUnauthorizedTimeout": 30,

	"pingEnable": true,
	"pingInterval": 30,
	"pingAnonceToMasterservers": true,

	"authAllowAnyone": false,

	"authByActiveTokenEnable": false,

	"localAccounts": {
		"masterserver": { "password": security.secret('IG_MASTER_PASSWORD'), "allowBindCustomResource": true, "admin": true, "allowAuthorizationFromListenersId": [0] },
		"dedicated": { "password": security.secret('IG_DEDICATED_PASSWORD'), "allowBindCustomResource": true, "admin": false, "allowAuthorizationFromListenersId": [0] }
	},
	"componentsInfo": {
		"wfc.warface": security.secret('IG_WFC_SECRET'),
		"conference.warface": security.secret('IG_CONFERENCE_SECRET'),
	},
	"api": {
		"host": "127.0.0.1",
		"port": 8081,
        "secret": security.secret("IG_API_SECRET")
	}
};
module.exports.localAccounts = Object.assign(Object.create(null), module.exports.localAccounts);
module.exports.componentsInfo = Object.assign(Object.create(null), module.exports.componentsInfo);
