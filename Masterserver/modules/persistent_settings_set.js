const security = require('../../Security/security');
var ltxElement = require('ltx').Element

exports.module = function (stanza) {

	var profileObject = global.users.jid[stanza.attrs.from];

	if (!profileObject) {
		//console.log("["+stanza.attrs.from+"][PersistentSettingsSet]:Profile not found");
		global.xmppClient.responseError(stanza, { type: 'continue', code: "8", custom_code: "2" });
		return;
	}

	var elementSettings = stanza.children[0].children[0].getChild("settings");

	if (!elementSettings) {
		//console.log("["+stanza.attrs.from+"][PersistentSettingsSet]:Incorrect packet");
		global.xmppClient.responseError(stanza, { type: 'continue', code: "8", custom_code: "1" });
		return;
	}

	var elementSettingAll = elementSettings.getChildElements();

    const next = Object.assign(Object.create(null), profileObject.persistent_settings || {});
    try {
        if (elementSettingAll.length > 64) throw new Error('Too many settings');
        for (const element of elementSettingAll) {
            if (!security.safeKey(element.name) || element.name.includes('.') || element.getChildElements().length) throw new Error('Invalid setting');
            const attrs = Object.create(null);
            for (const [key, value] of Object.entries(element.attrs)) {
                if (!security.safeKey(key) || key.includes('*') || typeof value !== 'string' || value.length > 1024) throw new Error('Invalid setting value');
                attrs[key.replace(/\./g, '*')] = value;
            }
            next[element.name] = attrs;
        }
        if (Object.keys(next).length > 64 || Buffer.byteLength(JSON.stringify(next)) > 16384) throw new Error('Settings limit');
    } catch (_) { global.xmppClient.responseError(stanza, {type: 'continue', code: '8', custom_code: '1'}); return; }
    profileObject.persistent_settings = next;

	global.xmppClient.response(stanza, new ltxElement("persistent_settings_set"));
}