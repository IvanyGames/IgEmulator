const Element = require('ltx').Element;
exports.module = function (stanza) {
    if (!/^dedicated@[^/]+\//.test(stanza.attrs.from || '')) return;
    const reports = stanza.children[0].children[0].getChildren('cheat');
    if (reports.length > 100) return global.xmppClient.responseError(stanza, {type: 'continue', code: '8', custom_code: '1'});
    let index = 0;
    function next() {
        if (index >= reports.length) return global.xmppClient.response(stanza, new Element('send_anticheat_report'));
        const attrs = reports[index++].attrs, id = Number(attrs.profile_id);
        const profile = global.users._id[id];
        if (!Number.isSafeInteger(id) || !profile || profile.room_object?.dedicatedServerJid !== stanza.attrs.from || typeof attrs.type !== 'string' || attrs.type.length > 64 || !Number.isFinite(Number(attrs.score)) || !Number.isSafeInteger(Number(attrs.calls)) || Number(attrs.calls) < 0) return next();
        const report = {type: attrs.type, score: Number(attrs.score), calls: Number(attrs.calls), time: Math.floor(Date.now() / 1000), source: stanza.attrs.from};
        global.db.warface.profiles.updateOne({_id: id}, {$push: {anticheat_reports: {$each: [report], $slice: -100}}}, error => {
            if (error) return global.xmppClient.responseError(stanza, {type: 'continue', code: '8', custom_code: '1'});
            next();
        });
    }
    next();
};
