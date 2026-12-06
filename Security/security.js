'use strict';
const crypto = require('node:crypto');
const blocked = new Set(Object.getOwnPropertyNames(Object.prototype));
exports.hasOwn = (object, key) => object != null && Object.prototype.hasOwnProperty.call(object, key);
exports.safeKey = key => typeof key === 'string' && key.length > 0 && key.length <= 128 && !blocked.has(key) && !/[\x00-\x1f$]/.test(key);
exports.equalSecret = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  return crypto.timingSafeEqual(crypto.createHash('sha256').update(a).digest(), crypto.createHash('sha256').update(b).digest());
};
exports.secret = name => {
  const value = process.env[name];
  if (!value || Buffer.byteLength(value) < 32) throw new Error(name + ' must contain at least 32 bytes');
  return value;
};
exports.normalizeIp = ip => String(ip || '').replace(/^::ffff:/, '');
// Bounded fixed-window table: never evict a live budget to admit a new key.
exports.rateLimiter = (limit, windowMs, capacity = 10000, now = Date.now) => {
  const entries = new Map();
  return key => {
    const time = now();
    let entry = entries.get(key);
    if (!entry || entry.until <= time) {
      if (!entry && entries.size >= capacity) {
        for (const [id, value] of entries) if (value.until <= time) entries.delete(id);
        if (entries.size >= capacity) return false;
      }
      entry = {until: time + windowMs, count: 0}; entries.set(key, entry);
    }
    return ++entry.count <= limit;
  };
};
exports.assertTree = (root, maxDepth = 64, maxNodes = 10000) => {
  const pending = [[root, 1]]; let nodes = 0;
  while (pending.length) {
    const [node, depth] = pending.pop();
    if (++nodes > maxNodes || depth > maxDepth) throw new Error('XML limit exceeded');
    if (typeof node === 'string') continue;
    if (!node || !exports.safeKey(node.name)) throw new Error('Invalid XML element');
    for (const [key, value] of Object.entries(node.attrs || {})) {
      if (!exports.safeKey(key) || (typeof value === 'string' && blocked.has(value))) throw new Error('Unsafe XML attribute');
    }
    for (const child of node.children || []) pending.push([child, depth + 1]);
  }
};
exports.nextItemId = profile => {
  let max = Number.isSafeInteger(profile.last_item_id) ? profile.last_item_id : 0;
  for (const item of profile.items) if (Number.isSafeInteger(Number(item.id))) max = Math.max(max, Number(item.id));
  if (max >= Number.MAX_SAFE_INTEGER) throw new Error('Item ID exhausted');
  return profile.last_item_id = max + 1;
};
