> **Происхождение и статус.** Ниже приведён исходный отчёт, предоставленный инициатором PR. Это описание заявленных находок, а не утверждение о независимой проверке каждого сценария. Формулировки и статусы исходного отчёта сохранены; актуальные изменения, локальные проверки и незакрытые ограничения перечислены в [SECURITY_REMEDIATION.md](SECURITY_REMEDIATION.md). Названия repro-скриптов в исходном отчёте не означают, что эти скрипты существуют в репозитории.

# Security Report — IgEmulator (Warface server emulator)

**Дата:** 2026-12-06
**Scope:** авторизованный локальный/изолированный тестовый стенд
**Цель:** консолидация найденных уязвимостей,影响的组件, векторов воспроизведения и рекомендаций по устранению.
**Примечание:** полные автоматизированные эксплойт-скрипты в этот отчёт не включены; для верификации используются одиночные repro-запросы и статическая проверка патчей.

---

## 1. Executive Summary

В ходе анализа кодовой базы обнаружены уязвимости нескольких классов:

- **Authentication/Authorization:** обход SASL через прототипное наследование, неаутентифицированный HTTP API, дефолтные секреты компонентов/служебных аккаунтов, config-бэкдоры.
- **Denial of Service:** необработанные исключения в `inflateSync`/`ltx.parse`, рекурсивная сериализация глубоко вложенного XML, отсутствие rate-limit и caps.
- **Prototype Pollution:** клиентские ключи (`__proto__`, `constructor`, `toString`) используются как индексы обычных объектов в auth, cache, missions, command handlers, chat rooms.
- **Chat/Conference:** отсутствие авторизации комнат, prototype pollution через room id, утечка реальных JID, O(n²) presence-амплификация.
- **Logic/Economy:** обход HW-бана, фейковый player_status, спам голосований, бесплатные кланы, просроченные бустеры, невалидируемые persistent settings.
- **Transport/Config:** self-signed cert + приватный ключ в репо, plaintext internal listener, отсутствие brute-force защиты, логирование секретов.

Ниже — полный реестр находок с приоритетами и фиксами.

---

## 2. Severity Table

| ID | Title | Severity | Component | Status |
|----|-------|----------|-----------|--------|
| AUTH-01 | SASL bypass via prototype lookup (`__proto__`/`constructor`/`toString`) | Critical | XmppServerTcp/clients.js | Reported / fix verified in test |
| AUTH-02 | Unauthenticated HTTP API (`/settoken`, `/getaccount`, `/kick`, `/punish`) | Critical | XmppServerTcp/api.js | Open |
| AUTH-03 | Component handshake default secrets + arbitrary `from` spoofing | Critical (if port reachable/local) | XmppServerTcp/components.js | Open |
| AUTH-04 | Static service credentials in repo (`masterserver`/`dedicated`) | High | XmppServerTcp/config.js | Rotated in test |
| AUTH-05 | `authAllowAnyone` debug backdoor | Critical if enabled | XmppServerTcp/config.js | Closed in test |
| AUTH-06 | Active-token impersonation/replay + secret logging | High | XmppServerTcp/clients.js | Open |
| AUTH-07 | No SASL rate-limit/lockout; unlimited auth attempts | High | XmppServerTcp | Open |
| AUTH-08 | Session conflict kick / resource bind hijack | Medium | XmppServerTcp/clients.js | Open |
| AUTH-09 | SASL parsing edge cases (empty password, extra NUL, multiple `~`) | Medium | XmppServerTcp/clients.js | Open |
| DOS-01 | `queryDecompress`: `inflateSync`/`ltx.parse` без try/catch + zip bomb | Critical | Masterserver/core.js | Open |
| DOS-02 | Deep XML nesting → stack overflow on serialization | Critical | XmppServerTcp/parser.js, stanza.js | Open |
| DOS-03 | Prototype-key crash in cache maps (`offer_id`, `mission`, `command`) | High | Masterserver modules | Open |
| DOS-04 | Telemetry malformed format / `character_class` pollution | High (dedicated) | Masterserver/telemetry_stream.js | Open |
| DOS-05 | `giveGameItem` empty inventory / id collision | Medium (conditional) | Masterserver/scripts/profile.js | Needs delete_item.js verification |
| DOS-06 | Connection flood / no per-IP limit / `socketSpeedLimit:-1` | High | XmppServerTcp/socket.js | Open |
| DOS-07 | Room browser cache rebuild O(N) every second | Medium | Masterserver/scripts/timers.js | Open |
| POLL-01 | Conference `chats[room_id]` prototype pollution | High | ComponentConference/index.js | Open |
| POLL-02 | `persistent_settings_set` no validation → bloat/pollution | Medium | Masterserver/modules | Open |
| POLL-03 | `componentsInfo` prototype lookup | Medium | XmppServerTcp/components.js | Open |
| CHAT-01 | No room authorization; join any room/eavesdrop | High | ComponentConference | Open |
| CHAT-02 | Real JID leak via `muc#user` item | Medium | ComponentConference | Open |
| CHAT-03 | Presence flood O(n²); `presence_max_users=1000` | Medium | ComponentConference | Open |
| CHAT-04 | WFC PM spam; no rate-limit/DND | Medium | ComponentWFC | Open |
| K01-01 | `quickplay_backend`/`cancel_backend` no sender verification | High | XmppServerTcp/k01.js | Open |
| K01-02 | Client-controlled `resource` in create_profile/join_channel/switch_channel | Medium | XmppServerTcp/k01.js | Open |
| K01-03 | Direct client→client k01 stanza forwarding | Medium | XmppServerTcp/stanza.js | Open |
| LOGIC-01 | HW ban bypass (`hw_id=-1` → 0) | High | Masterserver | Open |
| LOGIC-02 | Fake `player_status` in-game → voting abuse | Medium | Masterserver | Open |
| LOGIC-03 | `voting_start` no cooldown | Medium | Masterserver | Open |
| LOGIC-04 | `set_clan_info` description >2000 no return | Low | Masterserver | Open |
| LOGIC-05 | `clan_create` item check commented → free clans | Medium | Masterserver | Open |
| LOGIC-06 | `setcharacter` arbitrary slots/config/height | Low | Masterserver | Open |
| LOGIC-07 | Expired boosters applied (`seconds_left != 0`) | Low | Masterserver/set_rewards_info.js | Open |
| LOGIC-08 | `switch_channel` always "already logged in" | Bug | Masterserver/core.js | Open |
| LOGIC-09 | `getCanStart` always 1 | Low | Masterserver/gameroom.js | Open |
| LOGIC-10 | `gameroom_update_pvp` reduce slots without kick | Medium | Masterserver/core.js | Open |
| LOGIC-11 | `max_players=0` edge → unlimited join | Medium (config-dependent) | Masterserver | Open |
| LOGIC-12 | Anticheat reports ignored | Medium | Masterserver/send_anticheat_report.js | Open |
| LOGIC-13 | `scripts/xmpp.js` request id bug | Bug | Masterserver/scripts/xmpp.js | Open |
| LOGIC-14 | `create_profile` head validation commented | Low | Masterserver | Open |
| LOGIC-15 | `clan_leave` master → random successor | Low | Masterserver | Open |
| LOGIC-16 | `confirm_notification` deletes before processing | Low | Masterserver | Open |
| LOGIC-17 | `admin_cmd us` isForAll → unlock all sponsors | Low | Masterserver/admin_cmd.js | Open |
| RES-01 | Unbounded notifications/invites/authorization_events | Medium | Masterserver | Open |
| RES-02 | `quickplayObjectsArr` unbounded growth | Medium | XmppServerTcp/k01.js | Open |
| RES-03 | `console.time` client-named timers leak | Low | Masterserver | Open |
| RES-04 | `saveProfiles` write amplification every 60s | Low | Masterserver/timers.js | Open |
| TRANS-01 | Self-signed cert + private key in repo; MITM risk | High | XmppServerTcp/config | Open |
| TRANS-02 | Plaintext internal listener 5224 | Medium (if exposed) | XmppServerTcp/config | Local-only in test |
| TRANS-03 | Token not bound to IP/HW; reusable until consumed/expired | Medium | XmppServerTcp/api.js | Open |
| TRANS-04 | Secrets logged in console | High | XmppServerTcp/clients.js | Open |

---

## 3. Detailed Findings

### AUTH-01 — SASL bypass via prototype lookup
**Component:** `XmppServerTcp/clients.js`
**Description:** `localAccounts[authLogin]` и `clientTokens[authLogin]` используют обычный object lookup. Унаследованные ключи (`__proto__`, `constructor`, `toString`, `valueOf`, ...) возвращают truthy-значения прототипа. `accountData.password === undefined`, но сравнение `accountData.password + "{:B:}trunk" == authPassword` превращает `undefined` в строку `"undefined{:B:}trunk"`, что позволяет пройти SASL без токена.
**Impact:** неограниченная регистрация/вход без легитимных кредов; доступ ко всем any-player векторам.
**Fix:**
```js
const hasOwn = (o, k) => o != null && Object.prototype.hasOwnProperty.call(o, k);
if (hasOwn(global.config.localAccounts, authLogin)) { ... }
else if (hasOwn(global.clientTokens, authLogin)) { ... }
if (accountData && typeof accountData.password === 'string' &&
    (accountData.password === authPassword ||
     accountData.password + '{:B:}trunk' === authPassword)) { ... }
```
Дополнительно: `Object.create(null)` для обоих словарей, strict equality, whitelist формата username.

### AUTH-02 — Unauthenticated HTTP API
**Component:** `XmppServerTcp/api.js`
**Description:** `/settoken` минтит токен для любого numeric id; `/getaccount` отдаёт пароль/active_token; `/kick`, `/punish` управляют без auth.
**Impact:** полный account takeover, утечка кредов, управление сессиями.
**Fix:** auth на API (secret/token), bind `127.0.0.1`, firewall, не логировать секреты, rate-limit.

### AUTH-03 — Component handshake secrets + from spoofing
**Component:** `XmppServerTcp/components.js`
**Description:** XEP-0114 handshake `SHA1(streamid + secret)`. Секреты компонентов в репо; `streamid` детерминированный (`listenerQueryId++`), но сервер сам отдаёт его коннектящемуся. После handshake компонент может слать стансы с произвольным `from`.
**Impact:** имперсонация masterserver/dedicated/любого пользователя; привилегированные k01/модули.
**Conditions:** порт 5347 достижим (по умолчанию `127.0.0.1`, но локальный процесс/SSRF/туннель/изменение bind).
**Fix:** сильные per-component секреты через env; `hasOwn` на `componentsInfo`; валидация `from` per-component; запрет дубликата component name; random streamid; TLS; bind local + firewall.

### AUTH-04/05 — Static creds / authAllowAnyone
**Fix:** ротировать служебные пароли через env; убрать/загейтить `authAllowAnyone`; не ship дефолтные секреты.

### AUTH-06 — Active-token impersonation + logging
**Description:** при `authByActiveTokenEnable:true` знание active_token жертвы позволяет вход под ней (resource dedicated). `clients.js` логирует пароль/токен.
**Fix:** отключить active-token если не нужен; иначе привязка к IP/HW + короткий TTL; redact логов.

### AUTH-07 — No brute-force protection
**Fix:** rate-limit/lockout на SASL, per-IP лимит соединений, exponential backoff.

### DOS-01 — queryDecompress crash / zip bomb
**Component:** `Masterserver/core.js`
**Description:** `zlib.inflateSync` и `ltx.parse` без try/catch; вызывается до profile-check. Битый zlib (`compressedData="AAAA"`) или zip-бомба валят процесс.
**Fix:**
```js
try {
  const buf = zlib.inflateSync(data, { maxOutputLength: MAX_DECOMPRESSED });
  const parsed = ltx.parse(buf.toString());
  ...
} catch (e) { responseError(...); return; }
```
+ try/catch вокруг dispatch + `process.on('uncaughtException')` для graceful degradation.

### DOS-02 — Deep XML nesting stack overflow
**Component:** `XmppServerTcp/parser.js`, `stanza.js`
**Description:** парсер строит дерево без кап глубины; рекурсивный `toString` при сериализации → `RangeError`.
**Fix:** кап глубины (~64) в парсере; итеративная сериализация или cap.

### DOS-03 / POLL-03 — Prototype-key crashes in maps
**Components:** cache maps, missions, commandHandlers, componentsInfo.
**Description:** клиентские ключи `__proto__`/`constructor` резолвятся в прототип; последующие обращения к полям → TypeError.
**Fix:** `hasOwn`/`Object.create(null)` на все клиентски-индексируемые карты; strict validation ключей.

### POLL-01 — Conference room-id pollution
**Component:** `ComponentConference/index.js`
**Description:** `chats = {}`; `chat_id` из клиентского `to`. Room id `__proto__` → запись в `Object.prototype`; кросс-комнатная утечка, амплификация, персистентность.
**Fix:**
```js
var chats = Object.create(null);
if (!hasOwn(chats, chat_id)) chats[chat_id] = Object.create(null);
```
+ валидация room id против сессии.

### CHAT-01/02/03/04 — Chat authorization/leak/flood
**Fix:** проверять членство в сессии при join/message; не светить реальный JID обычным участникам; кап участников ~200; rate-limit presence/message; try/catch вокруг handler.

### K01-01 — quickplay backend no sender check
**Fix:** проверка отправителя (masterserver/dedicated) + лимит `quickplayObjectsArr` + TTL.

### K01-02/03 — resource targeting / c2c forwarding
**Fix:** валидация `resource` против назначенного канала; запрет c2c-форварда k01-станс.

### LOGIC-01..17 — Logic/economy bugs
См. таблицу. Основные фиксы:
- HW ban: не нормализовать `-1` в `0`; валидировать hw_id.
- player_status: серверная валидация состояния против сессии.
- voting: cooldown + проверка состояния.
- clan_create: восстановить проверку предмета.
- boosters: `seconds_left > 0` / `expiration_time_utc > now`.
- gameroom_update: кик при уменьшении слотов.
- anticheat: восстановить обработку репортов.
- xmpp.js: `id: newid || id++`.

### RES-01..04 — Resource exhaustion
**Fix:** caps на notifications/invites/events/quickplay arr; TTL; rate-limit; не использовать клиентские имена для `console.time`.

### TRANS-01..04 — Transport/config
**Fix:** нормальный TLS-сертификат, не ship приватный ключ; enforce TLS на игровом listener; привязка токенов к IP/HW; redact секретов в логах.

---

## 4. Consolidated Remediation Checklist

### Authentication
- [ ] `hasOwn` + `Object.create(null)` на `localAccounts` и `clientTokens`
- [ ] `typeof accountData.password === 'string'` + strict equality
- [ ] Whitelist формата username; служебные аккаунты только own-записи
- [ ] Убрать/загейтить `authAllowAnyone`
- [ ] Ротировать `masterserver`/`dedicated` пароли через env
- [ ] Auth на HTTP API + bind local + firewall
- [ ] Отключить/усилить active-token; redact логов
- [ ] Rate-limit/lockout SASL; per-IP connection limit

### Components
- [ ] Сильные per-component секреты через env
- [ ] `hasOwn`/`Object.create(null)` на `componentsInfo`
- [ ] Валидация `from` per-component
- [ ] Запрет дубликата component name
- [ ] Random streamid; TLS; bind local + firewall

### DoS / Parsing
- [ ] try/catch вокруг dispatch в обоих серверах
- [ ] `inflateSync` с `maxOutputLength` + try/catch
- [ ] Кап глубины XML в парсере
- [ ] `hasOwn`/`Object.create(null)` на все клиентски-индексируемые карты
- [ ] Caps/TTL на массивы/документы; rate-limit

### Chat
- [ ] `chats = Object.create(null)` + hasOwn
- [ ] Валидация room id против сессии
- [ ] Проверка членства при join/message
- [ ] Не светить реальный JID
- [ ] Кап участников ~200; rate-limit presence/message

### Logic / Economy
- [ ] Валидация hw_id; не нормализовать -1 в 0
- [ ] Серверная валидация player_status
- [ ] Cooldown голосований
- [ ] Восстановить проверку предмета clan_create
- [ ] Boosters: `seconds_left > 0`
- [ ] Кик при уменьшении слотов
- [ ] Восстановить anticheat reports
- [ ] `xmpp.js` request id fix

### Transport
- [ ] Нормальный TLS-сертификат; не ship приватный ключ
- [ ] Enforce TLS на игровом listener
- [ ] Привязка токенов к IP/HW; короткий TTL
- [ ] Redact секретов в логах

---

## 5. Repro Index (single-shot, authorized test only)

| Script / Vector | Purpose | Expected after fix |
|-----------------|---------|--------------------|
| `repro_proto_auth.py` | SASL bypass `__proto__`/`undefined{:B:}trunk` | `not-authorized` |
| `repro_inflate.py` | `compressedData="AAAA"` → Z_DATA_ERROR | error response, process alive |
| `repro_proto_offer.py` | `offer_id="__proto__"` | error response, process alive |
| `repro_proto_room.py` | `mission="__proto__"` | error response, process alive |
| `repro_nesting.py` | deep XML nesting | stream error / disconnect, process alive |
| `repro_pollution.py` | room id `__proto__` in Conference | rejected / no pollution |
| `check_component.py` | component handshake secret rotation | old secret rejected; new accepted locally; external unreachable |
| `verify_fixes.py` | static patch presence + liveness + auth bypass closed | PASS |

**Single-stanza examples (for manual verification):**
```xml
<!-- DOS-01 -->
<iq to="masterserver@warface/pvp_pro_001" type="get" id="r1">
  <query xmlns="urn:cryonline:k01">
    <data query_name="shop_buy_offer" compressedData="AAAA"/>
  </query>
</iq>

<!-- DOS-03 -->
<iq to="masterserver@warface/pvp_pro_001" type="get" id="r2">
  <query xmlns="urn:cryonline:k01">
    <shop_buy_offer offer_id="__proto__"/>
  </query>
</iq>
```

---

## 6. Verification Procedure

1. Применить патчи из чек-листа.
2. Перезапустить XmppServerTcp / Masterserver / Components.
3. Прогнать одиночные repro по одному; после каждого — `verify_fixes.py` (живость + статика).
4. Убедиться:
   - `__proto__` auth → `not-authorized`
   - crash-векторы → error response, процесс жив
   - component old secret → rejected; new secret → accepted locally; external → unreachable
   - chat room id `__proto__` → rejected / no pollution
5. Проверить `netstat`: 5347/5224/8081 только `127.0.0.1`; 5222 TLS.
6. Грепнуть конфиги на дефолтные секреты/пароли — должны быть заменены.

---

## 7. Disclosure Notes

- Отчёт предназначен для мейнтейнера/владельца стенда.
- Приоритет: Critical (AUTH-01/02/03, DOS-01/02) → High (POLL-01, K01-01, TRANS-01/04, AUTH-06/07) → Medium/Low.
- Рекомендуется responsible disclosure: приватный issue/security advisory, патч, затем публичный отчёт после фикса.
