/**
 * PMEX GYM APP backend v3.0.6
 *
 * Script Properties:
 * TOKEN_SIGNING_KEY is generated automatically.
 * Set OWNER_RECOVERY_PIN then run configureSecuritySecrets() once, or set
 * OWNER_RECOVERY_PIN_HASH directly. DISCORD_WEBHOOK_URL is optional.
 * Event authority: BATTLE_CONFIG_URL (HTTPS JSON, cached 10 min; run refreshBattleConfigFromUrl()
 * to apply an edit at once), or legacy BATTLE_CONFIG_JSON.
 * When absent, PMEX_DEFAULT_BATTLE_CONFIG below is used; legacy BATTLE_START_DATE,
 * BATTLE_END_DATE and BATTLE_CURRENT_ROUND overrides remain supported in that case.
 * Run inspectBattleRules() to check the effective configuration before deployment.
 * Strategy writes require Google Sheets API enabled and an Operation_Log sheet:
 * run setupStrategyOperationLog() in the editor once before deployment.
 */

const PMEX_APP_VERSION = "3.0.6";
const PMEX_OPERATION_HEADERS = ["Operation_ID", "Actor_ID", "Gym_Code", "Payload_Hash", "Committed_At", "Result_JSON"];
const PMEX_PENDING_ATOMIC_KEY = "PMEX_ATOMIC_PENDING";
const PMEX_BACKUP_ROOT_FOLDER = "PMEX_GYM_APP_DATA";
const PMEX_CONFIG = Object.freeze({
  ACCESS_TOKEN_SECONDS: 86400,
  REFRESH_TOKEN_SECONDS: 180 * 86400,
  MAX_REQUEST_BYTES: 220000,
  MAX_ACTIONS: 100,
  MAX_GYM_MEMBERS: 20,
  MAX_NOTICE_LENGTH: 200,
  MAX_OPINION_LENGTH: 300,
  STRATEGY_LOCK_MS: 10000, // Wait for the single script lock instead of failing a concurrent save.
  STRATEGY_FULL_READ_MAX_GYMS: 8, // Small sheets keep one values read; larger sheets use the A:B directory.
  MEMBERSHIP_LOCK_MS: 10000,
  TIER_CACHE_SECONDS: 600,
  TIER_PUBLISH_SECONDS: 600, // Votes change everyone's tier version at most this often.
  TIER_PUBLISH_MARGIN_SECONDS: 20,
  MEMBER_VERIFIED_SECONDS: 600, // A sheet-verified login is trusted this long for read-only requests.
  GYM_VIEW_CACHE_SECONDS: 21600,
  CACHE_MAX_CHUNKS: 8,
  BATTLE_CONFIG_CACHE_SECONDS: 600, // Season config is re-fetched from its URL at most this often.
  BATTLE_CONFIG_STALE_SECONDS: 21600, // A failed refresh keeps serving the last good config this long.
  TIER_CACHE_CHUNK_CHARS: 25000
});

// Free-tier daily limits this app can realistically reach (consumer account), and how usage is tracked.
const PMEX_USAGE = Object.freeze({
  PROPERTY_CALLS_PER_DAY: 50000,
  URL_FETCH_PER_DAY: 20000,
  SAMPLE: 4,            // one request in four is counted (and weighted x4) to keep tracking cheap
  SAVE_EVERY: 50,       // counted requests between saves of the running total to Script Properties
  ALERT_PERCENT: [70, 90],
  MAINTENANCE_HOURS: 20,          // daily housekeeping runs at most this often
  MAINTENANCE_FALLBACK_HOURS: 48, // no trigger ran it for this long: a home request does it once
  PROPERTY_PRUNE_MAX: 60,         // stale settings removed per run (one service call each)
  PROPERTY_PRUNE_REQUEST_MAX: 15  // ... and when the run happens inside a member's request
});
// One cell holds every vote of a character; Sheets limits a cell to 50,000 characters.
const PMEX_VOTE_COMPACT_AT = 40000;
const PMEX_VOTE_CELL_MAX = 49000;
const PMEX_VOTE_WEIGHTS = Object.freeze({ Beginner: 1.0, Regular: 1.2, Super: 1.6, Hyper: 2.2, Master: 3.0 });
const PMEX_VOTE_TIER_CODES = Object.freeze({ Beginner: "B", Regular: "R", Super: "S", Hyper: "H", Master: "M", Deleted: "D" });

const PMEX_LIMITS = Object.freeze({
  GYM_CREATE: { max: 10, windowSeconds: 300, lockSeconds: 600 },
  MEMBER_JOIN: { max: 20, windowSeconds: 180, lockSeconds: 600 },
  LOGIN: { max: 7, windowSeconds: 300, lockSeconds: 300 },
  ADMIN_LOGIN: { max: 7, windowSeconds: 300, lockSeconds: 300 },
  PIN_RESET: { max: 7, windowSeconds: 300, lockSeconds: 300 },
  VOTE_GLOBAL: { max: 20, windowSeconds: 60, lockSeconds: 300 },
  VOTE_CHAR: { max: 20, windowSeconds: 120, lockSeconds: 600 }
});

const PMEX_HEADERS = Object.freeze({
  Gym_List: ["GYM_Code", "GYM_Name", "Admin_PIN", "Created_At", "Last_Login", "Notice"],
  Member_DB: ["User_ID", "GYM_Code", "Name", "PIN", "Tier", "Rep_Char", "Last_Login", "Left_At", "Roster_JSON", "Opinion", "Used_Tickets"],
  Strategy_DB: ["GYM_Code", "Updated_At", "R_1", "R_2", "R_3", "R_4", "R_5", "R_6", "R_7", "R_8", "R_9", "R_10", "R_11", "R_12", "R_13", "R_14", "R_15", "R_16", "R_17", "R_18", "R_19", "R_20"],
  // Columns after Char_Tag are located by header name (EX_Zone may sit before Vote_JSON).
  Char_DB: ["Char_Code", "Type", "Char_Name_KR", "EX_Unlockable", "Char_Tag"]
});

const PMEX_TYPE_KEYS = Object.freeze([
  "Type_Normal", "Type_Fire", "Type_Water", "Type_Electric", "Type_Grass", "Type_Ice",
  "Type_Fighting", "Type_Poison", "Type_Ground", "Type_Flying", "Type_Psychic", "Type_Bug",
  "Type_Rock", "Type_Ghost", "Type_Dragon", "Type_Dark", "Type_Steel", "Type_Fairy"
]);
// Initial snapshot of the supplied battle_config.json. Owner property overrides this.
const PMEX_DEFAULT_BATTLE_CONFIG = Object.freeze({
  "isActive": true,
  "seasonName": "「관동 체육관 시범 배틀」",
  "startDate": "2026-08-16",
  "endDate": "2026-08-23",
  "types": [
    "Type_Water",
    "Type_Grass",
    "Type_Ground",
    "Type_Flying",
    "Type_Psychic",
    "Type_Ghost",
    "Type_Rock",
    "Type_Poison"
  ],
  "jokerPicks": [
    {
      "charCode": "C452",
      "type": "ALL"
    },
    {
      "charCode": "C167",
      "type": "ALL"
    },
    {
      "charCode": "C325",
      "type": "Type_Fire"
    },
    {
      "charCode": "C031",
      "type": "ALL",
      "round": [
        1,
        2,
        3
      ]
    }
  ],
  "currentRound": 1
});
const PMEX_DEBUFF_KEYS = Object.freeze({
  status: ["paralyze", "burn", "poison", "toxic", "freeze", "sleep", "confuse", "bind", "flinch", "trap"],
  rebuff: ["normal", "fire", "water", "electric", "grass", "ice", "fighting", "poison", "ground", "flying", "psychic", "bug", "rock", "ghost", "dragon", "dark", "steel", "fairy", "stellar"],
  stats: ["defense", "spdefense", "attack", "special", "speed", "evade", "accuracy", "critical"],
  breaks: ["phys", "spec", "sync"]
});

const PMEX_ADMIN_SCOPES = Object.freeze(["notice", "kick", "admin_pin", "reissue_code", "strategy", "tickets", "opinion", "member_pin", "gym_name", "close_gym"]);
const PMEX_MEMBERSHIP_ACTIONS = Object.freeze({ createGym: true, registerMember: true, leaveGym: true, transferGym: true, kickMember: true, deleteMember: true, reissueGymCode: true, closeGym: true });
const PMEX_PUBLIC_ACTIONS = Object.freeze({ createGym: true, registerMember: true, login: true, emergencyUnlock: true });
// Read-only requests that can be answered without loading every member's roster.
const PMEX_LIGHT_AUTH_ACTIONS = Object.freeze({ getGymData: true, getStrategyData: true, getTierList: true, getMyVote: true });
const PMEX_MEMBER_IDENTITY_COLUMNS = 7; // User_ID .. Last_Login
const PMEX_ADMIN_ACTION_SCOPES = Object.freeze({
  kickMember: "kick",
  reissueGymCode: "reissue_code",
  updateNotice: "notice",
  changeAdminPin: "admin_pin",
  adminResetMemberPin: "member_pin",
  renameGym: "gym_name",
  closeGym: "close_gym",
  adminCancelPosition: "strategy"
});

let PMEX_REQUEST_CONTEXT = null;

function doPost(e) {
  PMEX_REQUEST_CONTEXT = {
    requestId: Utilities.getUuid().replace(/-/g, "").substring(0, 10),
    action: "",
    member: null,
    admin: null,
    authResponse: {},
    timing: newRequestTiming_()
  };
  try {
    const raw = e && e.postData ? String(e.postData.contents || "") : "";
    if (!raw) throw new PublicError_("BAD_REQUEST", "요청 내용이 비어 있습니다.");
    if ((raw.length > PMEX_CONFIG.MAX_REQUEST_BYTES || utf8ByteLength_(raw) > PMEX_CONFIG.MAX_REQUEST_BYTES)) throw new PublicError_("REQUEST_TOO_LARGE", "요청 데이터가 너무 큽니다.");
    let payload;
    try { payload = JSON.parse(raw); } catch (error) { throw new PublicError_("BAD_JSON", "요청 형식이 올바르지 않습니다."); }
    if (!payload || Array.isArray(payload) || typeof payload !== "object") throw new PublicError_("BAD_REQUEST", "요청 형식이 올바르지 않습니다.");
    const action = cleanString_(payload.action, 50);
    if (!action) throw new PublicError_("UNKNOWN_ACTION", "요청 기능을 확인할 수 없습니다.");
    PMEX_REQUEST_CONTEXT.action = action;
    if (action === "emergencyUnlock") return handleEmergencyUnlock_(payload);
    if (["batchStrategyUpdate", "applyPosition", "cancelPosition", "adminCancelPosition"].indexOf(action) >= 0) {
      return handleAuthenticatedStrategyWrite_(payload, action);
    }
    // Isolate modern strategy uncertainty by authenticated gym; structural operations stay global.
    guardAtomicRequest_(payload, action);
    if (PMEX_MEMBERSHIP_ACTIONS[action] || action === "recoverMembershipOperation") return handleMembershipOperation_(payload, action);
    if (!PMEX_PUBLIC_ACTIONS[action]) {
      authenticateMemberRequest_(payload, action);
      const scope = PMEX_ADMIN_ACTION_SCOPES[action];
      if (scope) requireAdmin_(payload, scope);
      else refreshPresentedAdminToken_(payload);
      markTiming_("auth");
    }
    const output = routeAction_(action, payload);
    // Housekeeping normally rides on the daily triggers; this is only the fallback when none ran.
    if (action === "getGymData") runMaintenanceIfOverdue_(PMEX_USAGE.MAINTENANCE_FALLBACK_HOURS, true);
    return output;
  } catch (error) {
    if (error && error.isPublicError) return createResponse(false, error.message, error.data || {}, error.code);
    const requestId = PMEX_REQUEST_CONTEXT ? PMEX_REQUEST_CONTEXT.requestId : "unknown";
    console.error("[" + requestId + "] " + (error && error.stack ? error.stack : String(error)));
    return createResponse(false, "서버 처리 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.", {}, "SERVER_ERROR");
  }
}

// Authenticate and calculate from one fresh member snapshot under the existing write lock.
// The flag/cache are internal request context, never accepted from a client payload.
function handleAuthenticatedStrategyWrite_(payload, action) {
  const gymScope = atomicRequestGym_(payload, action);
  if (!gymScope) throw new PublicError_("AUTH_REQUIRED", "로그인이 만료되었습니다. 다시 로그인해 주세요.");
  const lock = scriptLock_();
  if (!lock.tryLock(PMEX_CONFIG.STRATEGY_LOCK_MS)) throw busyError_();
  PMEX_REQUEST_CONTEXT.strategyWriteLockHeld = true;
  PMEX_REQUEST_CONTEXT.lockAuthVersions = Object.create(null);
  PMEX_REQUEST_CONTEXT.lockOperationLog = null;
  try {
    assertNoPendingAtomic_(gymScope);
    authenticateMemberRequest_(payload, action);
    const scope = PMEX_ADMIN_ACTION_SCOPES[action];
    if (scope) requireAdmin_(payload, scope);
    else refreshPresentedAdminToken_(payload);
    markTiming_("auth");
    return routeAction_(action, payload);
  } catch (error) {
    if (error && error.isPublicError && !(error.data && error.data.operationState)) {
      error.data = Object.assign({}, error.data || {}, { operationState: "not_committed" });
    }
    throw error;
  } finally {
    PMEX_REQUEST_CONTEXT.strategyWriteLockHeld = false;
    delete PMEX_REQUEST_CONTEXT.lockAuthVersions;
    delete PMEX_REQUEST_CONTEXT.lockOperationLog;
    lock.releaseLock();
  }
}

// Request-scoped services ------------------------------------------------------
// Script Properties are read with ONE getProperties() per request instead of one service
// call per key (quota: 50,000 property calls/day). The snapshot is dropped whenever this
// request takes the script lock, so anything read under a lock is at least as fresh as the
// lock itself. Writes go straight to the store and are mirrored into the snapshot.
// Outside doPost (editor runs, triggers) both helpers pass through to the real services.
function newRequestTiming_() {
  return { started: Date.now(), marks: {}, props: 0, propReads: 0, propWrites: 0, lock: 0, fetch: 0, fetches: 0 };
}
function requestTiming_() {
  const context = PMEX_REQUEST_CONTEXT;
  if (!context) return null;
  if (!context.timing) context.timing = newRequestTiming_();
  return context.timing;
}
function markTiming_(name) {
  const timing = requestTiming_();
  if (timing && timing.marks[name] === undefined) timing.marks[name] = Date.now() - timing.started;
}
function scriptProps_() {
  const real = PropertiesService.getScriptProperties();
  const context = PMEX_REQUEST_CONTEXT;
  if (!context) return real;
  if (context.propsFacade) return context.propsFacade;
  const timing = requestTiming_();
  const timed = function(counter, work) {
    const started = Date.now();
    try { return work(); } finally { timing.props += Date.now() - started; timing[counter] += 1; }
  };
  const load = function() {
    if (!context.propsSnapshot) context.propsSnapshot = timed("propReads", function() { return real.getProperties() || {}; });
    return context.propsSnapshot;
  };
  const facade = {
    getProperty: function(key) {
      const all = load();
      return Object.prototype.hasOwnProperty.call(all, key) ? all[key] : null;
    },
    getProperties: function() { return Object.assign({}, load()); },
    setProperty: function(key, value) {
      timed("propWrites", function() { real.setProperty(key, value); });
      if (context.propsSnapshot) context.propsSnapshot[key] = String(value);
      return facade;
    },
    // Several keys in one service call. Never deletes keys that are not listed.
    setProperties: function(values) {
      const keys = Object.keys(values || {});
      if (!keys.length) return facade;
      timed("propWrites", function() { real.setProperties(values, false); });
      if (context.propsSnapshot) keys.forEach(function(key) { context.propsSnapshot[key] = String(values[key]); });
      return facade;
    },
    deleteProperty: function(key) {
      timed("propWrites", function() { real.deleteProperty(key); });
      if (context.propsSnapshot) delete context.propsSnapshot[key];
      return facade;
    }
  };
  context.propsFacade = facade;
  return facade;
}
function scriptLock_() {
  const real = LockService.getScriptLock();
  const context = PMEX_REQUEST_CONTEXT;
  if (!context) return real;
  const timing = requestTiming_();
  const acquired = function() { context.propsSnapshot = null; };
  return {
    tryLock: function(ms) {
      const started = Date.now();
      let ok = false;
      try { ok = real.tryLock(ms); } finally { timing.lock += Date.now() - started; }
      if (ok) acquired();
      return ok;
    },
    waitLock: function(ms) {
      const started = Date.now();
      try { real.waitLock(ms); } finally { timing.lock += Date.now() - started; }
      acquired();
    },
    releaseLock: function() { real.releaseLock(); },
    hasLock: function() { return real.hasLock(); }
  };
}
function timedFetch_(url, options) {
  const timing = requestTiming_();
  const started = Date.now();
  try { return UrlFetchApp.fetch(url, options); }
  finally { if (timing) { timing.fetch += Date.now() - started; timing.fetches += 1; } }
}

// Daily usage against the free limits ---------------------------------------------
// Counts this app's own Script Properties calls and URL fetches (the two limits it can reach).
// The running total lives in CacheService and is saved to one property now and then, so the
// tracking itself costs almost nothing. Day boundary: midnight Pacific (UTC-8) approximation.
function usageDay_() { return Math.floor((Date.now() - 8 * 3600000) / 86400000); }
function usagePercent_(state) {
  return Math.round(Math.max(state.props / PMEX_USAGE.PROPERTY_CALLS_PER_DAY, state.fetches / PMEX_USAGE.URL_FETCH_PER_DAY) * 1000) / 10;
}
function readUsageState_(allowPropertyRead) {
  const day = usageDay_();
  let state = null;
  try { state = JSON.parse(CacheService.getScriptCache().get("PMEX_USAGE_STATE") || "null"); } catch (ignore) {}
  if ((!state || state.day !== day) && allowPropertyRead) {
    try { state = JSON.parse(scriptProps_().getProperty("PMEX_USAGE_DAY") || "null"); } catch (ignore) { state = null; }
  }
  if (!state || state.day !== day || !(state.props >= 0) || !(state.fetches >= 0)) state = { day: day, requests: 0, props: 0, fetches: 0, alerted: 0, counted: 0, saved: 0 };
  return state;
}
// Returns today's usage in percent when this request was sampled, else null. Never throws.
function recordUsage_(timing) {
  try {
    if (!timing || timing.usageRecorded) return null;
    timing.usageRecorded = true;
    if (timing.started % PMEX_USAGE.SAMPLE !== 0) return null;
    const state = readUsageState_(true);
    const weight = PMEX_USAGE.SAMPLE;
    state.requests += weight;
    state.props += (timing.propReads + timing.propWrites) * weight;
    state.fetches += timing.fetches * weight;
    state.counted = (state.counted || 0) + 1;
    const percent = usagePercent_(state);
    let level = 0;
    PMEX_USAGE.ALERT_PERCENT.forEach(function(limit) { if (percent >= limit) level = limit; });
    const alert = level > (state.alerted || 0);
    if (alert) state.alerted = level;
    if (alert || state.counted - (state.saved || 0) >= PMEX_USAGE.SAVE_EVERY) {
      state.saved = state.counted;
      state.props += 1;
      try { scriptProps_().setProperty("PMEX_USAGE_DAY", JSON.stringify(state)); } catch (ignore) {}
    }
    try { CacheService.getScriptCache().put("PMEX_USAGE_STATE", JSON.stringify(state), 21600); } catch (ignore) {}
    if (alert) {
      sendDiscordAlert_("무료 한도 사용량 " + level + "% 도달", "오늘 서버 무료 한도 사용량이 " + percent + "%입니다. 100%가 되면 한도가 풀릴 때까지 앱 저장·조회가 실패합니다.", [
        { name: "설정값 읽기·쓰기", value: state.props + " / " + PMEX_USAGE.PROPERTY_CALLS_PER_DAY, inline: true },
        { name: "외부 호출", value: state.fetches + " / " + PMEX_USAGE.URL_FETCH_PER_DAY, inline: true },
        { name: "요청 수(추정)", value: String(state.requests), inline: true }
      ], "PMEX 운영 알림: ");
    }
    return percent;
  } catch (error) { return null; }
}
// Owner/editor: today's estimated usage.
function inspectUsage() {
  const state = readUsageState_(true);
  const result = { day: state.day, requests: state.requests, propertyCalls: state.props, propertyLimit: PMEX_USAGE.PROPERTY_CALLS_PER_DAY,
    urlFetches: state.fetches, urlFetchLimit: PMEX_USAGE.URL_FETCH_PER_DAY, percent: usagePercent_(state), alertedAt: state.alerted || 0 };
  console.log(JSON.stringify(result));
  return result;
}

// Daily housekeeping ---------------------------------------------------------------
// Old operation receipts and settings left behind by deleted gyms/members are removed once a
// day. It rides on whichever daily trigger already exists (backup, cleanup, tier sync); when
// none has run for two days a home request does it instead. No new trigger or permission.
function runMaintenanceIfOverdue_(hours, fromRequest) {
  try {
    const last = Number(scriptProps_().getProperty("PMEX_MAINTENANCE_AT") || 0);
    if (fromRequest && !last) {
      // First sight of this version: start the clock instead of working inside a member's request.
      scriptProps_().setProperty("PMEX_MAINTENANCE_AT", String(Date.now()));
      return null;
    }
    if (Date.now() - last < hours * 3600000) return null;
    return runDailyMaintenance(fromRequest ? PMEX_USAGE.PROPERTY_PRUNE_REQUEST_MAX : PMEX_USAGE.PROPERTY_PRUNE_MAX);
  } catch (error) {
    console.warn("Maintenance skipped: " + String(error && error.message || error));
    return null;
  }
}
// Safe to run by hand from the editor at any time.
function runDailyMaintenance(maxSettings) {
  // Stamp first: a failing step must not be retried by every following request.
  PropertiesService.getScriptProperties().setProperty("PMEX_MAINTENANCE_AT", String(Date.now()));
  if (PMEX_REQUEST_CONTEXT) { PMEX_REQUEST_CONTEXT.propsSnapshot = null; requestTiming_().propWrites += 1; }
  const result = { receiptsRemoved: 0, settingsRemoved: 0, errors: [] };
  try { result.receiptsRemoved = pruneCommittedStrategyOperations().removed; } catch (error) { result.errors.push("receipts: " + String(error && error.message || error)); }
  try { result.settingsRemoved = pruneStaleProperties_(maxSettings).removed; } catch (error) { result.errors.push("settings: " + String(error && error.message || error)); }
  try { result.errorLogRemoved = pruneErrorLog_(); } catch (error) { result.errors.push("errorLog: " + String(error && error.message || error)); }
  console.log("Daily maintenance: " + JSON.stringify(result));
  return result;
}
// Removes only keys this code owns and can prove dead, under the script lock:
//  - expired rate-limit locks (LOCK_*: the value is the time the lock ends)
//  - login/data versions of members and gyms that no longer exist in the sheets
// Every request re-checks membership against the sheet, so a removed version key cannot
// revive an old login. Unknown keys are never touched.
function pruneStaleProperties_(maxRemove) {
  const lock = scriptLock_();
  if (!lock.tryLock(5000)) throw busyError_();
  try {
    assertNoPendingAtomic_();
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const memberSheet = requireSheet_(ss, "Member_DB");
    const gymSheet = requireSheet_(ss, "Gym_List");
    assertHeaders_(memberSheet, PMEX_HEADERS.Member_DB);
    assertHeaders_(gymSheet, PMEX_HEADERS.Gym_List);
    const users = {};
    const gyms = { "GYM-0000": true };
    const memberRows = Math.max(0, memberSheet.getLastRow() - 1);
    const gymRows = Math.max(0, gymSheet.getLastRow() - 1);
    (memberRows ? memberSheet.getRange(2, 1, memberRows, 2).getValues() : []).forEach(function(row) {
      if (String(row[0] || "").trim()) users[String(row[0]).trim()] = true;
      const gym = normalizeGymCode_(row[1]);
      if (gym) gyms[gym] = true;
    });
    (gymRows ? gymSheet.getRange(2, 1, gymRows, 1).getValues() : []).forEach(function(row) {
      const gym = normalizeGymCode_(row[0]);
      if (gym) gyms[gym] = true;
    });
    // An empty sheet read means something is wrong: never treat every key as stale.
    if (!Object.keys(users).length) return { removed: 0, skipped: "no members read" };
    const props = PropertiesService.getScriptProperties();
    const all = props.getProperties() || {};
    const now = Date.now();
    const stale = [];
    const markers = [];
    // A gym's data version carries the time of its last change; a gym that changed (was
    // deleted or re-coded) within the last day is left alone so nothing recent can be confused.
    const gymSettled = function(gym) {
      const value = all["GYM_DATA_VERSION_" + gym];
      if (value === undefined) return true;
      const match = /^(\d{13})_/.exec(String(value));
      return !!match && Number(match[1]) < now - 86400000;
    };
    Object.keys(all).forEach(function(key) {
      let match;
      if (key.indexOf("LOCK_") === 0) {
        const until = parseInt(all[key], 10);
        if (Number.isFinite(until) && until < now - 86400000) stale.push(key);
      } else if ((match = /^AUTH_VERSION_USER_(U-[A-Z0-9]{6,20})$/.exec(key))) {
        if (!users[match[1]]) { stale.push(key); markers.push(memberVerifiedKey_(match[1])); }
      } else if ((match = /^(?:AUTH_VERSION_GYM_ADMIN|GYM_DATA_VERSION)_(GYM-[A-Z0-9-]{1,20})$/.exec(key))) {
        if (!gyms[normalizeGymCode_(match[1])] && gymSettled(match[1])) stale.push(key);
      }
    });
    const batch = stale.slice(0, maxRemove > 0 ? Math.min(maxRemove, PMEX_USAGE.PROPERTY_PRUNE_MAX) : PMEX_USAGE.PROPERTY_PRUNE_MAX);
    // Drop the short-lived "verified" markers first, so a removed login version can never be
    // matched by a marker that is still alive.
    if (markers.length) CacheService.getScriptCache().removeAll(markers);
    batch.forEach(function(key) { props.deleteProperty(key); });
    if (PMEX_REQUEST_CONTEXT) { PMEX_REQUEST_CONTEXT.propsSnapshot = null; requestTiming_().propWrites += batch.length; requestTiming_().propReads += 1; }
    return { removed: batch.length, remaining: stale.length - batch.length };
  } finally { lock.releaseLock(); }
}

// Vote storage ---------------------------------------------------------------------
// Normal form (as always): {"U-ABC":{"score":8.5,"tier":"Master","weight":3,"req_level":3,"tower_potential":true}}
// Compact form:            {"U-ABC":[8.5,3,1,"M"]}   (score, required level, tower flag, tier letter)
// A cell switches to the compact form only when the normal form would pass PMEX_VOTE_COMPACT_AT
// characters (about 420 votes on one character). Below that nothing changes, byte for byte.
// Every reader goes through decodeVotes_, every writer through encodeVotes_.
function expandVote_(value) {
  if (!Array.isArray(value)) return value;
  let tier = "Beginner";
  Object.keys(PMEX_VOTE_TIER_CODES).forEach(function(name) { if (PMEX_VOTE_TIER_CODES[name] === value[3]) tier = name; });
  return { score: value[0], tier: tier, weight: tier === "Deleted" ? 1 : PMEX_VOTE_WEIGHTS[tier], req_level: value[1], tower_potential: !!value[2] };
}
function compactVote_(vote) {
  if (!vote || typeof vote !== "object" || Array.isArray(vote)) return vote;
  const code = PMEX_VOTE_TIER_CODES[vote.tier];
  const weight = vote.tier === "Deleted" ? 1 : PMEX_VOTE_WEIGHTS[vote.tier];
  const known = { score: true, tier: true, weight: true, req_level: true, tower_potential: true };
  // Anything the compact form cannot reproduce exactly stays as it is.
  if (!code || Number(vote.weight) !== weight || Object.keys(vote).some(function(key) { return !known[key]; })) return vote;
  if (typeof vote.score !== "number" || !Number.isFinite(vote.score) || !Number.isInteger(vote.req_level) || typeof vote.tower_potential !== "boolean") return vote;
  return [vote.score, vote.req_level, vote.tower_potential ? 1 : 0, code];
}
function decodeVotes_(cellValue) {
  const votes = parseJsonObject_(cellValue);
  Object.keys(votes).forEach(function(key) { if (Array.isArray(votes[key])) votes[key] = expandVote_(votes[key]); });
  return votes;
}
function encodeVotes_(votes) {
  const normal = JSON.stringify(votes);
  if (normal.length <= PMEX_VOTE_COMPACT_AT) return normal;
  const compact = {};
  Object.keys(votes).forEach(function(key) { compact[key] = compactVote_(votes[key]); });
  const encoded = JSON.stringify(compact);
  if (encoded.length > PMEX_VOTE_CELL_MAX) throw new PublicError_("VOTE_CELL_FULL", "이 캐릭터의 투표 저장 공간이 가득 찼습니다. 앱 소유자에게 문의해 주세요.");
  return encoded;
}

function routeAction_(action, payload) {
  switch (action) {
    case "createGym": return handleCreateGym(payload);
    case "registerMember": return handleRegisterMember(payload);
    case "login": return handleLogin(payload);
    case "getGymData": return handleGetGymData(payload);
    case "getTierList": return handleGetTierList(payload);
    case "getMyVote": return handleGetMyVote(payload);
    case "submitVote": return handleSubmitVote(payload);
    case "updateRoster": return handleUpdateRoster(payload);
    case "updateProfile": return handleUpdateProfile(payload);
    case "resetPin": return handleResetPin(payload);
    case "updateCandies": return handleUpdateCandies(payload);
    case "adminResetMemberPin": return handleAdminResetMemberPin(payload);
    case "renameGym": return handleRenameGym(payload);
    case "leaveGym": return handleLeaveGym(payload);
    case "transferGym": return handleTransferGym(payload);
    case "deleteMember": return handleDeleteMember(payload);
    case "kickMember": return handleKickMember(payload);
    case "reissueGymCode": return handleReissueGymCode(payload);
    case "submitOpinion": return handleSubmitOpinion(payload);
    case "deleteOpinion": return handleDeleteOpinion(payload);
    case "verifyAdminPin": return handleVerifyAdminPin(payload);
    case "updateNotice": return handleUpdateNotice(payload);
    case "changeAdminPin": return handleChangeAdminPin(payload);
    case "getStrategyData": return handleGetStrategyData(payload);
    case "batchStrategyUpdate": return handleBatchStrategyUpdate(payload);
    case "adminCancelPosition": return handleAdminCancelPosition(payload);
    case "applyPosition": return handleApplyPosition(payload);
    case "cancelPosition": return handleCancelPosition(payload);
    case "updateMemberTickets": return handleUpdateMemberTickets(payload);
    default: throw new PublicError_("UNKNOWN_ACTION", "지원하지 않는 요청입니다.");
  }
}

function PublicError_(code, message, data) {
  this.name = "PublicError";
  this.code = code;
  this.message = message;
  this.data = data || {};
  this.isPublicError = true;
}

function createResponse(success, message, data, errorCode) {
  const response = {
    success: !!success,
    message: String(message || ""),
    data: data === undefined ? {} : data,
    requestId: PMEX_REQUEST_CONTEXT ? PMEX_REQUEST_CONTEXT.requestId : ""
  };
  // Reuse existing responses, including notModified and validation rejections.
  // Configuration faults must not turn an already committed write into a failure.
  if (PMEX_REQUEST_CONTEXT && ["login", "getGymData", "getStrategyData", "batchStrategyUpdate", "updateMemberTickets"].indexOf(PMEX_REQUEST_CONTEXT.action) >= 0) {
    try { response.battleRules = { config: getServerBattleConfig_(), version: getBattleRulesVersion_(), serverNow: Date.now() }; }
    catch (_) { response.battleRulesError = "BATTLE_CONFIG_INVALID"; }
  }
  if (errorCode) response.errorCode = errorCode;
  if (!success) logFailedResponse_(response);
  if (PMEX_REQUEST_CONTEXT && Object.keys(PMEX_REQUEST_CONTEXT.authResponse || {}).length) response.auth = PMEX_REQUEST_CONTEXT.authResponse;
  // Where the server spent its time (ms). Diagnostics only; clients may ignore it.
  const timing = PMEX_REQUEST_CONTEXT && PMEX_REQUEST_CONTEXT.timing;
  if (timing) {
    response.timing = { total: Date.now() - timing.started, auth: timing.marks.auth === undefined ? null : timing.marks.auth,
      props: timing.props, propReads: timing.propReads, propWrites: timing.propWrites, lock: timing.lock, fetch: timing.fetch, fetches: timing.fetches };
    const quotaPercent = recordUsage_(timing);
    if (quotaPercent !== null) response.timing.quotaPercent = quotaPercent;
  }
  return ContentService.createTextOutput(JSON.stringify(response)).setMimeType(ContentService.MimeType.JSON);
}

// Every failed reply leaves one row in the Error_Log sheet, keyed by the inquiry code
// (requestId) the app shows, so a reported code can be looked up later. Web app runs by
// anonymous visitors keep no console logs, so the sheet is the durable record.
// No PINs or tokens are written. Old rows are trimmed by runDailyMaintenance.
const PMEX_ERROR_LOG_SHEET = "Error_Log";
const PMEX_ERROR_LOG_HEADERS = ["Logged_At", "Request_ID", "Action", "Error_Code", "Message", "User_ID", "Gym_Code", "Data_Keys"];
const PMEX_ERROR_LOG_KEEP_ROWS = 3000;

const PMEX_ERROR_LOG_PER_MINUTE = 30;
// Overload replies are expected under load; logging them would only make overload worse.
const PMEX_ERROR_LOG_SKIP_CODES = Object.freeze({ DB_BUSY: true, SERVER_BUSY: true, RATE_LIMITED: true, TX_THROTTLED: true });

// Sheet cells starting with = + - @ would be read as formulas; force them to plain text.
function errorLogCell_(value, max) {
  const text = String(value === undefined || value === null ? "" : value).substring(0, max || 200);
  return /^[=+\-@\t\r]/.test(text) ? "'" + text : text;
}

function logFailedResponse_(response) {
  try {
    const ctx = PMEX_REQUEST_CONTEXT || {};
    const code = String(response.errorCode || "");
    if (PMEX_ERROR_LOG_SKIP_CODES[code]) return;
    const member = ctx.member || {};
    const action = /^[A-Za-z]{1,50}$/.test(String(ctx.action || "")) ? ctx.action : (ctx.action ? "(invalid)" : "");
    const row = [new Date().toISOString(), String(response.requestId || ""), action, code,
      response.message, member.userId, member.gymCode,
      Object.keys(response.data || {}).slice(0, 10).join(",")].map(function(value) { return errorLogCell_(value, 200); });
    console.warn("[" + row[1] + "] FAIL " + JSON.stringify(row));
    // At most PMEX_ERROR_LOG_PER_MINUTE rows a minute, so a flood of bad requests cannot fill the sheet.
    const cache = CacheService.getScriptCache();
    const minuteKey = "PMEX_ERRLOG_" + Math.floor(Date.now() / 60000);
    const count = Number(cache.get(minuteKey) || 0);
    if (count >= PMEX_ERROR_LOG_PER_MINUTE) return;
    cache.put(minuteKey, String(count + 1), 120);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sheet = ss.getSheetByName(PMEX_ERROR_LOG_SHEET);
    if (!sheet) {
      sheet = ss.insertSheet(PMEX_ERROR_LOG_SHEET);
      sheet.getRange(1, 1, 1, PMEX_ERROR_LOG_HEADERS.length).setValues([PMEX_ERROR_LOG_HEADERS]);
    }
    sheet.appendRow(row);
    // Once a minute, trim here too so a flood between daily cleanups stays bounded.
    if (count === 0 && sheet.getLastRow() > PMEX_ERROR_LOG_KEEP_ROWS + 1000) pruneErrorLog_();
  } catch (ignore) {}
}

function pruneErrorLog_() {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PMEX_ERROR_LOG_SHEET);
  if (!sheet) return 0;
  const extra = sheet.getLastRow() - 1 - PMEX_ERROR_LOG_KEEP_ROWS;
  if (extra <= 0) return 0;
  sheet.deleteRows(2, extra);
  return extra;
}

// Editor helper: findErrorCode("86a87f36c5") prints the matching Error_Log row.
function findErrorCode(code) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(PMEX_ERROR_LOG_SHEET);
  const id = String(code || "").trim();
  if (!sheet || !id) { console.log("not found"); return null; }
  const hit = sheet.createTextFinder(id).matchEntireCell(true).findNext();
  const result = hit ? sheet.getRange(hit.getRow(), 1, 1, PMEX_ERROR_LOG_HEADERS.length).getValues()[0] : null;
  console.log(JSON.stringify(result));
  return result;
}

// Token authentication --------------------------------------------------------

function authenticateMemberRequest_(payload, action) {
  const access = verifySignedToken_(payload.accessToken, "member_access");
  let claims = access.ok ? access.claims : null;
  let usedRefresh = false;
  if (!claims) {
    const refresh = verifySignedToken_(payload.refreshToken, "member_refresh");
    if (!refresh.ok) throw new PublicError_("AUTH_REQUIRED", "로그인이 만료되었습니다. 다시 로그인해 주세요.", { authFailure: refresh.error, accessFailure: access.error });
    claims = refresh.claims;
    usedRefresh = true;
  }
  const snapshotDataVersion = (action === "getGymData" || action === "getStrategyData") ? getGymDataVersion_(normalizeGymCode_(claims.gymCode)) : null;
  const light = !!PMEX_LIGHT_AUTH_ACTIONS[action];
  let member = light ? loadLightMemberContext_(claims) : null;
  if (!member) {
    member = loadMemberContextById_(claims.sub);
    if (!member) throw new PublicError_("AUTH_INVALID", "계정을 확인할 수 없습니다. 다시 로그인해 주세요.");
    const currentGym = normalizeGymCode_(member.row[member.headers.GYM_Code]);
    const currentVersion = getAuthVersion_("USER", claims.sub);
    if (String(claims.authVersion) !== String(currentVersion) || normalizeGymCode_(claims.gymCode) !== currentGym) {
      throw new PublicError_("AUTH_INVALID", "계정 또는 소속 정보가 변경되었습니다. 다시 로그인해 주세요.", { gymNotFound: true });
    }
    member.userId = String(member.row[member.headers.User_ID]);
    member.gymCode = currentGym;
    member.name = safeDisplayText_(stripPrefix_(member.row[member.headers.Name], "N_"), 12);
    member.tier = String(member.row[member.headers.Tier] || "Beginner");
    if (light) rememberVerifiedMember_(member.userId, claims.authVersion, member.gymCode);
  }
  member.snapshotDataVersion = snapshotDataVersion;
  member.authVersion = claims.authVersion;
  PMEX_REQUEST_CONTEXT.member = member;
  payload.userId = member.userId;
  payload.gymCode = member.gymCode;
  // Light contexts answered from the verified marker carry no name/tier; light actions never use them.
  if (member.name !== undefined) payload.memberName = member.name;
  if (member.tier !== undefined) payload.userTier = member.tier;
  const now = Math.floor(Date.now() / 1000);
  if (usedRefresh || action === "getGymData" || Number(claims.exp || 0) - now < 3600) {
    const tokens = issueMemberTokens_(member.userId, member.gymCode);
    PMEX_REQUEST_CONTEXT.authResponse.accessToken = tokens.accessToken;
    if (usedRefresh || action === "getGymData") PMEX_REQUEST_CONTEXT.authResponse.refreshToken = tokens.refreshToken;
  }
}

// Light member context ---------------------------------------------------------
// Read-only requests skip the full Member_DB read (every roster of every user):
//  1. a marker left by a sheet-verified request in the last 10 minutes, or
//  2. the identity columns only (User_ID .. Last_Login).
// Any doubt returns null and the caller falls back to the full, authoritative path.
// App-driven membership changes are still caught at once: they bump the user's auth version
// (kick/leave/transfer/delete/cleanup) or the old gym's data version (code reissue).
function memberVerifiedKey_(userId) { return "PMEX_MEMBER_OK_" + userId; }
function rememberVerifiedMember_(userId, authVersion, gymCode) {
  try { CacheService.getScriptCache().put(memberVerifiedKey_(userId), String(authVersion) + "|" + gymCode, PMEX_CONFIG.MEMBER_VERIFIED_SECONDS); } catch (ignore) {}
}
function loadLightMemberContext_(claims) {
  try {
    const userId = String(claims.sub || "");
    const gymCode = normalizeGymCode_(claims.gymCode);
    if (!/^U-[A-Z0-9]{6,20}$/.test(userId) || !gymCode) return null;
    if (String(claims.authVersion) !== String(getAuthVersion_("USER", userId))) return null;
    const member = { light: true, userId: userId, gymCode: gymCode };
    let marker = null;
    try { marker = CacheService.getScriptCache().get(memberVerifiedKey_(userId)); } catch (ignore) {}
    if (marker === String(claims.authVersion) + "|" + gymCode) return member;
    const sheet = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Member_DB");
    const rows = sheet.getLastRow();
    const width = PMEX_MEMBER_IDENTITY_COLUMNS;
    if (rows < 2 || sheet.getLastColumn() < width) return null;
    const data = sheet.getRange(1, 1, rows, width).getValues();
    for (let c = 0; c < width; c++) if (String(data[0][c]) !== PMEX_HEADERS.Member_DB[c]) return null;
    const headers = headerMap_(data[0]);
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][headers.User_ID]) !== userId) continue;
      if (normalizeGymCode_(data[i][headers.GYM_Code]) !== gymCode) return null;
      member.sheet = sheet;
      member.headers = headers;
      member.rowIndex = i + 1;
      member.row = data[i];
      member.name = safeDisplayText_(stripPrefix_(data[i][headers.Name], "N_"), 12);
      member.tier = String(data[i][headers.Tier] || "Beginner");
      rememberVerifiedMember_(userId, claims.authVersion, gymCode);
      return member;
    }
    return null;
  } catch (error) { return null; }
}
// Upgrade a light context to the full one (whole Member_DB) with the same checks as a full login.
function ensureFullMember_(member) {
  if (!member || !member.light) return member;
  const full = loadMemberContextById_(member.userId);
  if (!full) throw new PublicError_("AUTH_INVALID", "계정을 확인할 수 없습니다. 다시 로그인해 주세요.");
  if (normalizeGymCode_(full.row[full.headers.GYM_Code]) !== member.gymCode ||
      (member.authVersion !== undefined && String(member.authVersion) !== String(getAuthVersion_("USER", member.userId)))) {
    throw new PublicError_("AUTH_INVALID", "계정 또는 소속 정보가 변경되었습니다. 다시 로그인해 주세요.", { gymNotFound: true });
  }
  member.sheet = full.sheet;
  member.data = full.data;
  member.headers = full.headers;
  member.rowIndex = full.rowIndex;
  member.row = full.row;
  member.name = safeDisplayText_(stripPrefix_(full.row[full.headers.Name], "N_"), 12);
  member.tier = String(full.row[full.headers.Tier] || "Beginner");
  member.light = false;
  return member;
}

// JSON values larger than one cache entry (100KB), read and written with one service call each.
function cachePutChunked_(key, value, seconds) {
  try {
    const serialized = JSON.stringify(value);
    const size = PMEX_CONFIG.TIER_CACHE_CHUNK_CHARS;
    const count = Math.ceil(serialized.length / size);
    if (count < 1 || count > PMEX_CONFIG.CACHE_MAX_CHUNKS) return false;
    const entries = {};
    for (let i = 0; i < count; i++) entries[key + "#" + i] = serialized.substring(i * size, (i + 1) * size);
    entries[key] = JSON.stringify({ chunks: count, length: serialized.length });
    CacheService.getScriptCache().putAll(entries, seconds);
    return true;
  } catch (error) { return false; }
}
function cacheGetChunked_(key) {
  try {
    const keys = [key];
    for (let i = 0; i < PMEX_CONFIG.CACHE_MAX_CHUNKS; i++) keys.push(key + "#" + i);
    const values = CacheService.getScriptCache().getAll(keys) || {};
    const meta = JSON.parse(values[key] || "null");
    if (!meta || !(meta.chunks >= 1) || meta.chunks > PMEX_CONFIG.CACHE_MAX_CHUNKS) return null;
    let json = "";
    for (let i = 0; i < meta.chunks; i++) {
      const part = values[key + "#" + i];
      if (part == null) return null;
      json += part;
    }
    if (json.length !== meta.length) return null;
    return JSON.parse(json);
  } catch (error) { return null; }
}

function requireAdmin_(payload, requiredScope) {
  const result = PMEX_REQUEST_CONTEXT.admin
    ? { ok: true, claims: PMEX_REQUEST_CONTEXT.admin.claims }
    : verifySignedToken_(payload.adminToken, "gym_admin");
  if (!result.ok) throw new PublicError_("ADMIN_AUTH_REQUIRED", "체육관 관리자 인증이 필요합니다.");
  const claims = result.claims;
  const member = PMEX_REQUEST_CONTEXT.member;
  if (!member || normalizeGymCode_(claims.gymCode) !== member.gymCode) throw new PublicError_("ADMIN_SCOPE_INVALID", "다른 체육관의 관리자 권한은 사용할 수 없습니다.");
  if (!adminClaimsMatchMember_(claims, member)) {
    throw new PublicError_("ADMIN_AUTH_REQUIRED", "관리자 권한이 변경되었습니다. PIN을 다시 인증해 주세요.");
  }
  assertAdminScope_(claims, requiredScope);
  PMEX_REQUEST_CONTEXT.admin = { claims: claims };
  return PMEX_REQUEST_CONTEXT.admin;
}

function adminClaimsMatchMember_(claims, member) {
  return !!(member && claims.lifetime === "app" && claims.sub === member.userId &&
    normalizeGymCode_(claims.gymCode) === member.gymCode &&
    String(claims.userAuthVersion) === String(getAuthVersion_("USER", member.userId)) &&
    String(claims.authVersion) === String(getAuthVersion_("GYM_ADMIN", member.gymCode)));
}

function refreshPresentedAdminToken_(payload) {
  if (!payload.adminToken || PMEX_REQUEST_CONTEXT.admin) return false;
  const result = verifySignedToken_(payload.adminToken, "gym_admin");
  if (!result.ok) { PMEX_REQUEST_CONTEXT.authResponse.adminRevoked = true; return false; }
  const claims = result.claims;
  const member = PMEX_REQUEST_CONTEXT.member;
  if (!adminClaimsMatchMember_(claims, member)) {
    PMEX_REQUEST_CONTEXT.authResponse.adminRevoked = true;
    return false;
  }
  PMEX_REQUEST_CONTEXT.admin = { claims: claims };
  return true;
}

function assertAdminScope_(claims, requiredScope) {
  const scopes = Array.isArray(claims.scopes) ? claims.scopes : [];
  // Admin tokens issued before member_pin/gym_name existed still carry full admin rights.
  if ((requiredScope === "member_pin" || requiredScope === "gym_name" || requiredScope === "close_gym") && scopes.indexOf("admin_pin") >= 0) return;
  if (requiredScope && scopes.indexOf(requiredScope) === -1) throw new PublicError_("ADMIN_SCOPE_INVALID", "해당 관리자 기능을 실행할 권한이 없습니다.");
}

function issueMemberTokens_(userId, gymCode) {
  const version = getAuthVersion_("USER", userId);
  return {
    accessToken: createSignedToken_({ type: "member_access", sub: userId, gymCode: gymCode, authVersion: version }, PMEX_CONFIG.ACCESS_TOKEN_SECONDS),
    refreshToken: createSignedToken_({ type: "member_refresh", sub: userId, gymCode: gymCode, authVersion: version }, PMEX_CONFIG.REFRESH_TOKEN_SECONDS)
  };
}

function issueAdminToken_(gymCode) {
  const member = PMEX_REQUEST_CONTEXT.member;
  if (!member || member.gymCode !== gymCode) throw new PublicError_("ADMIN_SCOPE_INVALID", "관리자 인증 대상을 확인할 수 없습니다.");
  return createSignedToken_({
    type: "gym_admin",
    lifetime: "app",
    sub: member.userId,
    userAuthVersion: getAuthVersion_("USER", member.userId),
    gymCode: gymCode,
    authVersion: getAuthVersion_("GYM_ADMIN", gymCode),
    scopes: PMEX_ADMIN_SCOPES.slice()
  }, null);
}

function createSignedToken_(claims, lifetimeSeconds) {
  const now = Math.floor(Date.now() / 1000);
  const body = base64UrlEncode_(JSON.stringify(Object.assign({}, claims, {
    iat: now,
    exp: lifetimeSeconds === null && claims.type === "gym_admin" && claims.lifetime === "app" ? null : now + lifetimeSeconds,
    nonce: Utilities.getUuid().replace(/-/g, "").substring(0, 16)
  })));
  const signature = base64UrlEncodeBytes_(Utilities.computeHmacSha256Signature(body, getTokenSigningKey_(), Utilities.Charset.UTF_8));
  return body + "." + signature;
}

function verifySignedToken_(token, expectedType) {
  if (!token || typeof token !== "string") return { ok: false, error: "MISSING" };
  const parts = token.split(".");
  if (parts.length !== 2 || parts[0].length > 3000 || parts[1].length > 500) return { ok: false, error: "FORMAT" };
  const expected = base64UrlEncodeBytes_(Utilities.computeHmacSha256Signature(parts[0], getTokenSigningKey_(), Utilities.Charset.UTF_8));
  if (!constantTimeEqual_(parts[1], expected)) return { ok: false, error: "SIGNATURE" };
  let claims;
  try { claims = JSON.parse(base64UrlDecode_(parts[0])); } catch (error) { return { ok: false, error: "PAYLOAD" }; }
  const now = Math.floor(Date.now() / 1000);
  if (!claims || claims.type !== expectedType) return { ok: false, error: "TYPE" };
  // App grants are kept only in page memory; revocation uses both member/gym versions.
  // Only this explicit signed format has no wall-clock expiry. Member tokens still expire.
  const appGrant = expectedType === "gym_admin" && claims.lifetime === "app" && claims.exp === null &&
    typeof claims.sub === "string" && claims.sub.length > 0 && typeof claims.userAuthVersion === "string";
  if (!appGrant && (!Number.isFinite(Number(claims.exp)) || Number(claims.exp) <= now)) return { ok: false, error: "EXPIRED" };
  if (!Number.isFinite(Number(claims.iat)) || Number(claims.iat) > now + 300) return { ok: false, error: "IAT" };
  return { ok: true, claims: claims };
}

function base64UrlEncode_(text) { return Utilities.base64EncodeWebSafe(String(text), Utilities.Charset.UTF_8).replace(/=+$/g, ""); }
function base64UrlEncodeBytes_(bytes) { return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/g, ""); }
function base64UrlDecode_(value) {
  let padded = String(value);
  while (padded.length % 4) padded += "=";
  return Utilities.newBlob(Utilities.base64DecodeWebSafe(padded)).getDataAsString();
}
function constantTimeEqual_(a, b) {
  a = String(a || ""); b = String(b || "");
  let diff = a.length ^ b.length;
  const length = Math.max(a.length, b.length);
  for (let i = 0; i < length; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

function getTokenSigningKey_() {
  // Reuse only within a single doPost. No ScriptCache, no reuse across requests.
  const context = PMEX_REQUEST_CONTEXT && PMEX_REQUEST_CONTEXT.action ? PMEX_REQUEST_CONTEXT : null;
  if (context && context.signingKey) return context.signingKey;
  const props = scriptProps_();
  let key = props.getProperty("TOKEN_SIGNING_KEY");
  if (!key) {
    const ownsLock = !(context && context.strategyWriteLockHeld);
    const lock = ownsLock ? scriptLock_() : null;
    if (ownsLock) lock.waitLock(5000);
    try {
      key = props.getProperty("TOKEN_SIGNING_KEY");
      if (!key) {
        key = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "");
        props.setProperty("TOKEN_SIGNING_KEY", key);
      }
    } finally { if (ownsLock) lock.releaseLock(); }
  }
  if (context) context.signingKey = key;
  return key;
}

function getAuthVersion_(kind, id) {
  const key = "AUTH_VERSION_" + kind + "_" + String(id);
  // Cache only while holding the strategy write lock; other paths always read fresh.
  const cache = PMEX_REQUEST_CONTEXT && PMEX_REQUEST_CONTEXT.strategyWriteLockHeld && PMEX_REQUEST_CONTEXT.lockAuthVersions;
  if (cache && Object.prototype.hasOwnProperty.call(cache, key)) return cache[key];
  const value = scriptProps_().getProperty(key) || "1";
  if (cache) cache[key] = value;
  return value;
}
function bumpAuthVersion_(kind, id) {
  const props = scriptProps_();
  const key = "AUTH_VERSION_" + kind + "_" + String(id);
  const next = String((parseInt(props.getProperty(key) || "1", 10) || 1) + 1);
  props.setProperty(key, next);
  const cache = PMEX_REQUEST_CONTEXT && PMEX_REQUEST_CONTEXT.lockAuthVersions;
  if (cache) delete cache[key];
  return next;
}
function configureSecuritySecrets() {
  getTokenSigningKey_();
  const props = scriptProps_();
  const rawPin = props.getProperty("OWNER_RECOVERY_PIN");
  if (rawPin) {
    props.setProperty("OWNER_RECOVERY_PIN_HASH", ownerPinHash_(rawPin));
    props.deleteProperty("OWNER_RECOVERY_PIN");
  }
  return "Security properties configured.";
}

// Rate limits and owner recovery ----------------------------------------------

function assertRateAllowed_(type, key, config) {
  const props = scriptProps_();
  const lockKey = rateLockKey_(type, key);
  if (parseInt(props.getProperty(lockKey) || "0", 10) > Date.now()) throw new PublicError_("RATE_LIMITED", rateLimitMessage_(type));
  const cache = CacheService.getScriptCache();
  const epoch = props.getProperty("RATE_LIMIT_EPOCH") || "1";
  const cacheKey = "RL_" + epoch + "_" + type + "_" + key;
  let state;
  try { state = JSON.parse(cache.get(cacheKey) || "null"); } catch (error) { state = null; }
  const now = Date.now();
  if (!state || now - Number(state.startedAt || 0) >= config.windowSeconds * 1000) state = { startedAt: now, count: 0 };
  state.count += 1;
  if (state.count > config.max) {
    props.setProperty(lockKey, String(now + config.lockSeconds * 1000));
    cache.remove(cacheKey);
    sendDiscordAlert_("요청 제한 작동", type + " 요청 제한이 작동했습니다.", [
      { name: "구분", value: type, inline: true },
      { name: "식별값", value: String(key).substring(0, 40), inline: true }
    ]);
    throw new PublicError_("RATE_LIMITED", rateLimitMessage_(type));
  }
  cache.put(cacheKey, JSON.stringify(state), Math.min(21600, config.windowSeconds + 30));
}

function recordFailure_(type, key, config) { assertRateAllowed_(type, key, config); }
function clearRateCounter_(type, key) {
  const props = scriptProps_();
  props.deleteProperty(rateLockKey_(type, key));
  CacheService.getScriptCache().remove("RL_" + (props.getProperty("RATE_LIMIT_EPOCH") || "1") + "_" + type + "_" + key);
}
function rateLockKey_(type, key) { return "LOCK_" + type + "_" + String(key); }
function rateLimitMessage_(type) {
  if (type === "LOGIN" || type === "ADMIN_LOGIN" || type === "PIN_RESET") return "인증 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.";
  if (type === "VOTE_CHAR") return "해당 캐릭터의 투표가 몰리고 있습니다. 잠시 후 다시 시도해 주세요.";
  if (type === "VOTE_GLOBAL") return "투표 요청이 많습니다. 잠시 후 다시 시도해 주세요.";
  if (type === "GYM_CREATE") return "체육관 생성 요청이 많습니다. 잠시 후 다시 시도해 주세요.";
  return "가입 요청이 많습니다. 잠시 후 다시 시도해 주세요.";
}

function handleEmergencyUnlock_(payload) {
  if (!verifyOwnerRecoveryPin_(cleanString_(payload.masterPin, 100))) return createResponse(false, "복구키가 일치하지 않습니다.", {}, "RECOVERY_DENIED");
  const scope = cleanString_(payload.scope || "all", 40);
  const allowed = { all: true, gym_create: true, member_join: true, login: true, vote_all: true, vote_char: true };
  if (!allowed[scope]) throw new PublicError_("BAD_SCOPE", "해제 범위가 올바르지 않습니다.");
  const charCode = scope === "vote_char" ? validateCharCode_(payload.charCode) : "";
  const props = scriptProps_();
  const targets = [];
  Object.keys(props.getProperties()).forEach(function(key) {
    if (key.indexOf("HIST_") === 0) { if (scope === "all") targets.push(key); return; }
    if (key.indexOf("LOCK_") !== 0) return;
    if (scope === "all") targets.push(key);
    else if (scope === "gym_create" && key.indexOf("LOCK_GYM_CREATE_") === 0) targets.push(key);
    else if (scope === "member_join" && key.indexOf("LOCK_MEMBER_JOIN_") === 0) targets.push(key);
    else if (scope === "login" && (key.indexOf("LOCK_LOGIN_") === 0 || key.indexOf("LOCK_ADMIN_LOGIN_") === 0 || key.indexOf("LOCK_PIN_RESET_") === 0)) targets.push(key);
    else if (scope === "vote_all" && (key.indexOf("LOCK_VOTE_GLOBAL_") === 0 || key.indexOf("LOCK_VOTE_CHAR_") === 0)) targets.push(key);
    else if (scope === "vote_char" && key === rateLockKey_("VOTE_CHAR", charCode)) targets.push(key);
  });
  targets.forEach(function(key) { props.deleteProperty(key); });
  props.setProperty("RATE_LIMIT_EPOCH", String(Date.now()));
  return createResponse(true, "잠금이 해제되었습니다.", { scope: scope, clearedCount: targets.length });
}

function verifyOwnerRecoveryPin_(pin) {
  if (!pin) return false;
  const props = scriptProps_();
  const expected = props.getProperty("OWNER_RECOVERY_PIN_HASH");
  if (expected) return constantTimeEqual_(ownerPinHash_(pin), expected);
  const raw = props.getProperty("OWNER_RECOVERY_PIN");
  return raw ? constantTimeEqual_(pin, raw) : false;
}
function ownerPinHash_(pin) {
  return bytesToHex_(Utilities.computeHmacSha256Signature(String(pin), getTokenSigningKey_(), Utilities.Charset.UTF_8));
}
function clearSecurityLocksByOwner() {
  const props = scriptProps_();
  let count = 0;
  Object.keys(props.getProperties()).forEach(function(key) {
    if (key.indexOf("LOCK_") === 0 || key.indexOf("HIST_") === 0) { props.deleteProperty(key); count += 1; }
  });
  props.setProperty("RATE_LIMIT_EPOCH", String(Date.now()));
  console.log("Security locks cleared: " + count);
  return count;
}
function clearAllLocks() { return clearSecurityLocksByOwner(); }

function sendDiscordAlert_(title, description, fields, prefix) {
  const url = scriptProps_().getProperty("DISCORD_WEBHOOK_URL");
  if (!url) return;
  try {
    timedFetch_(url, {
      method: "post",
      contentType: "application/json",
      muteHttpExceptions: true,
      payload: JSON.stringify({ embeds: [{
        title: (prefix || "PMEX 보안 알림: ") + cleanString_(title, 100),
        description: cleanString_(description, 500),
        color: 16711680,
        fields: Array.isArray(fields) ? fields.slice(0, 10) : [],
        timestamp: new Date().toISOString()
      }] })
    });
  } catch (error) { console.warn("Discord alert failed: " + String(error)); }
}

// Gym and member accounts -----------------------------------------------------

function handleCreateGym(payload) { return handleMembershipOperation_(payload, "createGym"); }

function handleRegisterMember(payload) { return handleMembershipOperation_(payload, "registerMember"); }

function handleLogin(payload) {
  const gymCode = validateGymCode_(payload.gymCode, true);
  const memberName = validateDisplayName_(payload.memberName, "닉네임", 12);
  const pin = validatePin_(payload.pin, "PIN");
  const rateKey = hashIdentifier_(gymCode + "|" + memberName);
  const props = scriptProps_();
  if (parseInt(props.getProperty(rateLockKey_("LOGIN", rateKey)) || "0", 10) > Date.now()) throw new PublicError_("RATE_LIMITED", rateLimitMessage_("LOGIN"));
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const memberSheet = requireSheet_(ss, "Member_DB");
  const gymSheet = requireSheet_(ss, "Gym_List");
  assertHeaders_(memberSheet, PMEX_HEADERS.Member_DB);
  assertHeaders_(gymSheet, PMEX_HEADERS.Gym_List);
  const snapshotDataVersion = getGymDataVersion_(gymCode);
  const memberData = memberSheet.getDataRange().getValues();
  const headers = headerMap_(memberData[0]);
  let found = null;
  let foundElsewhere = false;
  let foundUnaffiliated = false;
  for (let i = 1; i < memberData.length; i++) {
    if (stripPrefix_(memberData[i][headers.Name], "N_") === memberName && pinMatches_(memberData[i][headers.PIN], pin, "member")) {
      const rowGym = normalizeGymCode_(memberData[i][headers.GYM_Code]);
      if (rowGym === gymCode) { found = { row: memberData[i], rowIndex: i + 1 }; break; }
      foundElsewhere = true;
      if (rowGym === "GYM-0000") foundUnaffiliated = true;
    }
  }
  if (!found) {
    recordFailure_("LOGIN", rateKey, PMEX_LIMITS.LOGIN);
    // Same nickname+PIN exists only as an unaffiliated account: say so instead of "membership changed",
    // which made members think their gym account was broken.
    if (foundUnaffiliated) throw new PublicError_("GYM_MEMBERSHIP_CHANGED", "이 체육관에는 해당 닉네임·PIN 계정이 없습니다. 같은 닉네임·PIN의 무소속 계정이 있으니, 체육관 코드 GYM-0000으로 로그인하거나 체육관 멤버 목록의 닉네임과 PIN을 확인해 주세요.", { gymNotFound: true });
    if (foundElsewhere) throw new PublicError_("GYM_MEMBERSHIP_CHANGED", "체육관 소속 정보가 변경되었습니다. 새 체육관 코드로 로그인해 주세요.", { gymNotFound: true });
    throw new PublicError_("LOGIN_FAILED", "체육관 코드, 닉네임 또는 PIN이 일치하지 않습니다.");
  }
  clearRateCounter_("LOGIN", rateKey);
  const gymInfo = findGymRow_(gymSheet, gymCode);
  if (!gymInfo && gymCode !== "GYM-0000") throw new PublicError_("GYM_NOT_FOUND", "존재하지 않거나 삭제된 체육관입니다.", { gymNotFound: true });
  const userId = String(found.row[headers.User_ID]);
  const member = {
    sheet: memberSheet, data: memberData, headers: headers, rowIndex: found.rowIndex,
    row: found.row, userId: userId, gymCode: gymCode, name: memberName, snapshotDataVersion: snapshotDataVersion,
    tier: String(found.row[headers.Tier] || "Beginner")
  };
  PMEX_REQUEST_CONTEXT.member = member;
  touchMemberLastLogin_(member, true, pin);
  const tokens = issueMemberTokens_(userId, gymCode);
  PMEX_REQUEST_CONTEXT.authResponse.accessToken = tokens.accessToken;
  PMEX_REQUEST_CONTEXT.authResponse.refreshToken = tokens.refreshToken;
  return createResponse(true, "로그인되었습니다.", {
    userId: userId, gymCode: gymCode, name: memberName, tier: member.tier,
    repChar: String(found.row[headers.Rep_Char] || "C001"),
    bootstrap: buildGymData_({ forceFull: true }, gymInfo, true),
    gymName: gymCode === "GYM-0000" ? "무소속 (개인 로스터)" : safeDisplayText_(stripPrefix_(gymInfo.row[1], "N_"), 12)
  });
}

function handleGetGymData(payload) {
  const data = buildGymData_(payload);
  // Optional: the strategy check rides along so the app needs one round trip, not two.
  if (payload.includeStrategy) {
    try {
      data.strategyBundle = buildStrategyData_(PMEX_REQUEST_CONTEXT.member,
        { strategyVersion: payload.strategyVersion, force: !!payload.strategyForce }, { skipMembers: true });
    } catch (error) { data.strategyBundleError = error && error.isPublicError ? error.code : "SERVER_ERROR"; }
  }
  return createResponse(true, "조회 성공", data);
}

// One gym's public member list, shared by every member of that gym until the gym data,
// tier list or tier cutoffs change (all three are part of the key).
function gymViewCacheKey_(gymCode, dataVersion, tierVersion, cutoffAt) {
  return "PMEX_GYM_VIEW_" + gymCode + "_" + dataVersion + "_" + tierVersion + "_" + cutoffAt;
}

function buildGymData_(payload, knownGymInfo, skipTouch) {
  const member = PMEX_REQUEST_CONTEXT.member;
  const gymCode = member.gymCode;
  const dataVersion = member.snapshotDataVersion || getGymDataVersion_(gymCode);
  const tierVersion = getTierVersion_();
  const tierList = String(payload.tierVersion || "") !== tierVersion ? getTierListCached_() : null;
  // A marker-only context has no row: its last sheet-verified request already handled Last_Login.
  const touch = function() { if (!skipTouch && member.row) touchMemberLastLogin_(member, false); };
  if (String(payload.dataVersion || "") === dataVersion && !payload.forceFull) {
    touch();
    return { notModified: true, dataVersion: dataVersion, tierVersion: tierVersion, tierList: tierList };
  }
  const cacheable = gymCode !== "GYM-0000";
  if (cacheable && knownGymInfo === undefined && !payload.forceFull) {
    const stored = readStoredSpecTierCutoffEntry_();
    const view = stored ? cacheGetChunked_(gymViewCacheKey_(gymCode, dataVersion, tierVersion, stored.at)) : null;
    const me = view && Array.isArray(view.gymMembers) ? view.gymMembers.filter(function(item) { return item && item.userId === member.userId; })[0] : null;
    if (me) {
      touch();
      return {
        appVersion: PMEX_APP_VERSION, gymName: view.gymName, notice: view.notice, currentUser: me, gymMembers: view.gymMembers,
        dataVersion: dataVersion, tierVersion: tierVersion, tierList: tierList, specTierCutoffs: stored.cutoffs
      };
    }
  }
  ensureFullMember_(member);
  const gymInfo = knownGymInfo !== undefined ? knownGymInfo : (gymCode === "GYM-0000" ? null :
    findGymRow_(requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Gym_List"), gymCode));
  if (!gymInfo && gymCode !== "GYM-0000") throw new PublicError_("GYM_NOT_FOUND", "존재하지 않거나 삭제된 체육관입니다.", { gymNotFound: true });
  const members = [];
  let currentUser = null;
  const tierByCode = tierListByCode_(tierList || getTierListCached_());
  const cutoffEntry = getSpecTierCutoffEntry_(member.data, member.headers, tierByCode);
  const specTierCutoffs = cutoffEntry.cutoffs;
  for (let i = 1; i < member.data.length; i++) {
    const row = member.data[i];
    const rowGym = normalizeGymCode_(row[member.headers.GYM_Code]);
    const userId = String(row[member.headers.User_ID]);
    const isMe = userId === member.userId;
    if (rowGym !== gymCode || (gymCode === "GYM-0000" && !isMe)) continue;
    const publicMember = memberRowToPublic_(row, member.headers);
    publicMember.tier = tierFromSpecScore_(calculateRosterScore_(publicMember.roster, tierByCode) + candyScore_(publicMember.candies), specTierCutoffs);
    members.push(publicMember);
    if (isMe) currentUser = publicMember;
  }
  if (!currentUser) throw new PublicError_("AUTH_INVALID", "현재 회원 정보를 확인할 수 없습니다.");
  touch();
  const gymName = gymCode === "GYM-0000" ? "무소속 (개인 로스터)" : safeDisplayText_(stripPrefix_(gymInfo.row[1], "N_"), 12);
  const notice = parseStoredNotice_(gymInfo ? gymInfo.row[5] : "");
  if (cacheable) {
    cachePutChunked_(gymViewCacheKey_(gymCode, dataVersion, tierVersion, cutoffEntry.at),
      { gymName: gymName, notice: notice, gymMembers: members }, PMEX_CONFIG.GYM_VIEW_CACHE_SECONDS);
  }
  return {
    appVersion: PMEX_APP_VERSION,
    gymName: gymName,
    notice: notice,
    currentUser: currentUser,
    gymMembers: members,
    dataVersion: dataVersion,
    tierVersion: tierVersion,
    tierList: tierList,
    specTierCutoffs: specTierCutoffs
  };
}

function handleUpdateRoster(payload) {
  const member = PMEX_REQUEST_CONTEXT.member;
  const roster = validateRoster_(payload.roster);
  const tierList = getTierListCached_();
  const knownCodes = {};
  tierList.forEach(function(item) { knownCodes[item.charCode] = true; });
  Object.keys(roster).forEach(function(code) {
    if (!knownCodes[code]) throw new PublicError_("CHAR_NOT_FOUND", "존재하지 않는 캐릭터 코드가 포함되어 있습니다.");
  });
  const tier = calculateRosterTier_(roster, tierList, null, Number.isInteger(member.headers.Candy_JSON) ? member.row[member.headers.Candy_JSON] : null);
  return withMemberWrite_(member, function(flush) {
    if (payload.baseRoster !== undefined) {
      const base = validateRoster_(payload.baseRoster);
      const current = validateRoster_(parseJsonObject_(member.row[member.headers.Roster_JSON]));
      const currentJSON = stableOperationJson_(current);
      if (currentJSON === stableOperationJson_(roster)) {
        return createResponse(true, "이미 같은 로스터가 저장되어 있습니다.", { roster: current, tier: String(member.row[member.headers.Tier] || "Beginner"), dataVersion: getGymDataVersion_(member.gymCode) });
      }
      if (currentJSON !== stableOperationJson_(base)) throw new PublicError_("ROSTER_CONFLICT", "다른 저장으로 로스터가 변경되었습니다. 최신 저장 상태와 남겨 둔 편집 내용을 확인한 뒤 다시 저장해 주세요.", { roster: current, tier: String(member.row[member.headers.Tier] || "Beginner") });
    }
    writeMemberFieldsUnderLock_(member, { Roster_JSON: JSON.stringify(roster), Tier: tier });
    flush();
    bumpGymDataVersion_(member.gymCode);
    return createResponse(true, "로스터가 저장되었습니다.", { roster: roster, tier: tier, dataVersion: getGymDataVersion_(member.gymCode) });
  });
}

function handleUpdateProfile(payload) {
  const member = PMEX_REQUEST_CONTEXT.member;
  const newName = validateDisplayName_(payload.newName, "닉네임", 12);
  const newRepChar = validateCharCode_(payload.newRepChar);
  if (!getTierListCached_().some(function(item) { return item.charCode === newRepChar; })) {
    throw new PublicError_("CHAR_NOT_FOUND", "대표 캐릭터를 확인할 수 없습니다.");
  }
  return withMemberWrite_(member, function(flush) {
    const currentPin = member.row[member.headers.PIN];
    for (let i = 1; i < member.data.length; i++) {
      if (i + 1 === member.rowIndex) continue;
      if (stripPrefix_(member.data[i][member.headers.Name], "N_") === newName && sameStoredPin_(member.data[i][member.headers.PIN], currentPin, "member")) {
        throw new PublicError_("DUPLICATE_LOGIN", "같은 닉네임에서 현재 PIN을 사용할 수 없습니다.");
      }
    }
    writeMemberFieldsUnderLock_(member, { Name: "N_" + newName, Rep_Char: newRepChar });
    member.name = newName;
    flush();
    bumpGymDataVersion_(member.gymCode);
    return createResponse(true, "프로필이 변경되었습니다.", { name: newName, repChar: newRepChar, dataVersion: getGymDataVersion_(member.gymCode) });
  });
}

function handleUpdateCandies(payload) {
  const member = PMEX_REQUEST_CONTEXT.member;
  const source = payload.candies;
  if (!source || Array.isArray(source) || typeof source !== "object") throw new PublicError_("BAD_CANDY", "사탕 정보 형식이 올바르지 않습니다.");
  const candies = {};
  PMEX_CANDY_KEYS.forEach(function(key) {
    const count = validateInteger_(source[key] === undefined || source[key] === "" ? 0 : source[key], 0, 999999, "사탕 개수");
    if (count > 0) candies[key] = count;
  });
  return withMemberWrite_(member, function(flush) {
    if (!Number.isInteger(member.headers.Candy_JSON)) throw new PublicError_("SCHEMA_ERROR", "사탕 저장 열(Candy_JSON)이 아직 준비되지 않았습니다. 앱 소유자에게 문의해 주세요.");
    writeMemberFieldsUnderLock_(member, { Candy_JSON: JSON.stringify(candies) });
    flush();
    bumpGymDataVersion_(member.gymCode);
    return createResponse(true, "사탕 개수가 저장되었습니다.", { candies: candies, dataVersion: getGymDataVersion_(member.gymCode) });
  });
}

function handleResetPin(payload) {
  const member = PMEX_REQUEST_CONTEXT.member;
  const oldPin = validatePin_(payload.oldPin, "현재 PIN");
  const newPin = validatePin_(payload.newPin, "새 PIN");
  const lock = scriptLock_();
  if (!lock.tryLock(PMEX_CONFIG.MEMBERSHIP_LOCK_MS)) throw busyError_();
  try {
    assertNoPendingAtomic_(member.gymCode);
    refreshMemberContextUnderLock_(member);
    // Keep a still-valid grant on this device; never revive a concurrently revoked one.
    if (PMEX_REQUEST_CONTEXT.admin && !adminClaimsMatchMember_(PMEX_REQUEST_CONTEXT.admin.claims, member)) {
      PMEX_REQUEST_CONTEXT.admin = null;
      PMEX_REQUEST_CONTEXT.authResponse.adminRevoked = true;
    }
    const rateKey = hashIdentifier_(member.userId + "|pin_reset");
    const props = scriptProps_();
    if (parseInt(props.getProperty(rateLockKey_("PIN_RESET", rateKey)) || "0", 10) > Date.now()) throw new PublicError_("RATE_LIMITED", rateLimitMessage_("PIN_RESET"));
    if (!pinMatches_(member.row[member.headers.PIN], oldPin, "member")) {
      recordFailure_("PIN_RESET", rateKey, PMEX_LIMITS.PIN_RESET);
      throw new PublicError_("PIN_MISMATCH", "현재 PIN이 일치하지 않습니다.");
    }
    for (let i = 1; i < member.data.length; i++) {
      if (i + 1 === member.rowIndex) continue;
      if (stripPrefix_(member.data[i][member.headers.Name], "N_") === member.name && pinMatches_(member.data[i][member.headers.PIN], newPin, "member")) {
        throw new PublicError_("DUPLICATE_LOGIN", "같은 닉네임에서 해당 PIN은 사용할 수 없습니다.");
      }
    }
    const encodedPin = hashPin_(newPin, "member", true);
    member.sheet.getRange(member.rowIndex, member.headers.PIN + 1).setValue(encodedPin);
    member.row[member.headers.PIN] = encodedPin;
    bumpAuthVersion_("USER", member.userId);
    const tokens = issueMemberTokens_(member.userId, member.gymCode);
    PMEX_REQUEST_CONTEXT.authResponse.accessToken = tokens.accessToken;
    PMEX_REQUEST_CONTEXT.authResponse.refreshToken = tokens.refreshToken;
    clearRateCounter_("PIN_RESET", rateKey);
    if (PMEX_REQUEST_CONTEXT.admin) PMEX_REQUEST_CONTEXT.authResponse.adminToken = issueAdminToken_(member.gymCode);
    return createResponse(true, "PIN이 변경되었습니다.", {});
  } finally { releaseSheetWriteLock_(lock); }
}

function handleLeaveGym(payload) { return handleMembershipOperation_(payload, "leaveGym"); }

function handleTransferGym(payload) { return handleMembershipOperation_(payload, "transferGym"); }

function handleKickMember(payload) { return handleMembershipOperation_(payload, "kickMember"); }

function handleDeleteMember(payload) { return handleMembershipOperation_(payload, "deleteMember"); }

function handleReissueGymCode(payload) { return handleMembershipOperation_(payload, "reissueGymCode"); }

function handleVerifyAdminPin(payload) {
  const member = PMEX_REQUEST_CONTEXT.member;
  if (member.gymCode === "GYM-0000") throw new PublicError_("INVALID_GYM", "무소속 계정에는 관리자 기능이 없습니다.");
  const pin = validatePin_(payload.adminPin, "관리자 PIN");
  const lock = scriptLock_();
  if (!lock.tryLock(PMEX_CONFIG.MEMBERSHIP_LOCK_MS)) throw busyError_();
  try {
    assertNoPendingAtomic_(member.gymCode);
    refreshMemberContextUnderLock_(member);
    const rateKey = hashIdentifier_(member.gymCode + "|admin");
    const props = scriptProps_();
    if (parseInt(props.getProperty(rateLockKey_("ADMIN_LOGIN", rateKey)) || "0", 10) > Date.now()) {
      throw new PublicError_("RATE_LIMITED", rateLimitMessage_("ADMIN_LOGIN"));
    }
    const gymSheet = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Gym_List");
    const gymInfo = findGymRow_(gymSheet, member.gymCode);
    if (!gymInfo) throw new PublicError_("GYM_NOT_FOUND", "체육관 정보를 찾을 수 없습니다.");
    if (!pinMatches_(gymInfo.row[2], pin, "admin")) {
      recordFailure_("ADMIN_LOGIN", rateKey, PMEX_LIMITS.ADMIN_LOGIN);
      throw new PublicError_("ADMIN_PIN_MISMATCH", "관리자 PIN이 일치하지 않습니다.");
    }
    if (!isPinHash_(gymInfo.row[2])) gymSheet.getRange(gymInfo.rowIndex, 3).setValue(hashPin_(pin, "admin", true));
    clearRateCounter_("ADMIN_LOGIN", rateKey);
    const token = issueAdminToken_(member.gymCode);
    PMEX_REQUEST_CONTEXT.authResponse.adminToken = token;
    PMEX_REQUEST_CONTEXT.admin = { claims: verifySignedToken_(token, "gym_admin").claims };
    return createResponse(true, "관리자 인증 성공", { scopes: PMEX_ADMIN_SCOPES.slice() });
  } finally { releaseSheetWriteLock_(lock); }
}

// Admin sets a new PIN for a member of the same gym (forgotten PIN recovery).
function handleAdminResetMemberPin(payload) {
  const member = PMEX_REQUEST_CONTEXT.member;
  if (member.gymCode === "GYM-0000") throw new PublicError_("INVALID_GYM", "무소속 계정에는 관리자 기능이 없습니다.");
  const targetUserId = validateUserId_(payload.targetUserId);
  const newPin = validatePin_(payload.newPin, "새 PIN");
  const lock = scriptLock_();
  if (!lock.tryLock(PMEX_CONFIG.MEMBERSHIP_LOCK_MS)) throw busyError_();
  try {
    assertNoPendingAtomic_(member.gymCode);
    refreshMemberContextUnderLock_(member);
    requireAdmin_(payload, "member_pin");
    const h = member.headers;
    let targetRow = -1;
    for (let i = 1; i < member.data.length; i++) {
      if (String(member.data[i][h.User_ID]) === targetUserId && normalizeGymCode_(member.data[i][h.GYM_Code]) === member.gymCode) { targetRow = i + 1; break; }
    }
    if (targetRow < 0) throw new PublicError_("MEMBER_NOT_FOUND", "대상 멤버를 찾을 수 없습니다.");
    const targetName = stripPrefix_(member.data[targetRow - 1][h.Name], "N_");
    for (let i = 1; i < member.data.length; i++) {
      if (i + 1 === targetRow) continue;
      if (stripPrefix_(member.data[i][h.Name], "N_") === targetName && pinMatches_(member.data[i][h.PIN], newPin, "member")) {
        throw new PublicError_("DUPLICATE_LOGIN", "같은 닉네임에서 해당 PIN은 사용할 수 없습니다.");
      }
    }
    const encodedPin = hashPin_(newPin, "member", true);
    member.sheet.getRange(targetRow, h.PIN + 1).setValue(encodedPin);
    if (targetRow === member.rowIndex) member.row[h.PIN] = encodedPin;
    // Sign the target out everywhere; they log in again with the new PIN.
    bumpAuthVersion_("USER", targetUserId);
    if (targetUserId === member.userId) {
      const tokens = issueMemberTokens_(member.userId, member.gymCode);
      PMEX_REQUEST_CONTEXT.authResponse.accessToken = tokens.accessToken;
      PMEX_REQUEST_CONTEXT.authResponse.refreshToken = tokens.refreshToken;
      PMEX_REQUEST_CONTEXT.authResponse.adminToken = issueAdminToken_(member.gymCode);
    }
    return createResponse(true, targetName + "님의 PIN이 초기화되었습니다.", { targetUserId: targetUserId });
  } finally { releaseSheetWriteLock_(lock); }
}

function handleRenameGym(payload) {
  const member = PMEX_REQUEST_CONTEXT.member;
  if (member.gymCode === "GYM-0000") throw new PublicError_("INVALID_GYM", "무소속 계정에는 관리자 기능이 없습니다.");
  const gymName = validateDisplayName_(payload.gymName, "체육관 이름", 12);
  return withMemberWrite_(member, function(flush) {
    requireAdmin_(payload, "gym_name");
    const gymSheet = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Gym_List");
    const gymInfo = findGymRow_(gymSheet, member.gymCode);
    if (!gymInfo) throw new PublicError_("GYM_NOT_FOUND", "체육관 정보를 찾을 수 없습니다.");
    gymSheet.getRange(gymInfo.rowIndex, headerMap_(gymInfo.data[0]).GYM_Name + 1).setValue("N_" + gymName);
    flush();
    bumpGymDataVersion_(member.gymCode);
    return createResponse(true, "체육관 이름이 변경되었습니다.", { gymName: gymName, dataVersion: getGymDataVersion_(member.gymCode) });
  });
}

function handleUpdateNotice(payload) {
  const member = PMEX_REQUEST_CONTEXT.member;
  const segments = normalizeNoticeSegments_(payload.noticeSegments);
  return withMemberWrite_(member, function(flush) {
    requireAdmin_(payload, "notice");
    const gymSheet = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Gym_List");
    const gymInfo = findGymRow_(gymSheet, member.gymCode);
    if (!gymInfo) throw new PublicError_("GYM_NOT_FOUND", "체육관 정보를 찾을 수 없습니다.");
    gymSheet.getRange(gymInfo.rowIndex, headerMap_(gymInfo.data[0]).Notice + 1).setValue(JSON.stringify(segments));
    flush();
    bumpGymDataVersion_(member.gymCode);
    return createResponse(true, "공지사항이 업데이트되었습니다.", { notice: segments, dataVersion: getGymDataVersion_(member.gymCode) });
  });
}

function handleChangeAdminPin(payload) {
  const member = PMEX_REQUEST_CONTEXT.member;
  const newPin = validatePin_(payload.newPin, "새 관리자 PIN");
  const lock = scriptLock_();
  if (!lock.tryLock(PMEX_CONFIG.MEMBERSHIP_LOCK_MS)) throw busyError_();
  try {
    assertNoPendingAtomic_(member.gymCode);
    refreshMemberContextUnderLock_(member);
    requireAdmin_(payload, "admin_pin");
    const gymSheet = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Gym_List");
    const gymInfo = findGymRow_(gymSheet, member.gymCode);
    if (!gymInfo) throw new PublicError_("GYM_NOT_FOUND", "체육관 정보를 찾을 수 없습니다.");
    gymSheet.getRange(gymInfo.rowIndex, 3).setValue(hashPin_(newPin, "admin", true));
    bumpAuthVersion_("GYM_ADMIN", member.gymCode);
    PMEX_REQUEST_CONTEXT.authResponse.adminToken = issueAdminToken_(member.gymCode);
    return createResponse(true, "관리자 PIN이 변경되었습니다.", {});
  } finally { releaseSheetWriteLock_(lock); }
}

function handleSubmitOpinion(payload) {
  const member = PMEX_REQUEST_CONTEXT.member;
  const opinion = cleanMultilineText_(payload.opinion, PMEX_CONFIG.MAX_OPINION_LENGTH);
  if (!opinion) throw new PublicError_("EMPTY_OPINION", "의견을 입력해 주세요.");
  return withMemberWrite_(member, function(flush) {
    member.sheet.getRange(member.rowIndex, member.headers.Opinion + 1).setValue(opinion);
    member.row[member.headers.Opinion] = opinion;
    flush();
    bumpGymDataVersion_(member.gymCode);
    return createResponse(true, "의견이 등록되었습니다.", { userId: member.userId, opinion: opinion, dataVersion: getGymDataVersion_(member.gymCode) });
  });
}

function handleDeleteOpinion(payload) {
  const member = PMEX_REQUEST_CONTEXT.member;
  const targetUserId = validateUserId_(payload.targetUserId || member.userId);
  return withMemberWrite_(member, function(flush) {
    if (targetUserId !== member.userId) requireAdmin_(payload, "opinion");
    const data = member.data;
    const h = headerMap_(data[0]);
    let targetRow = -1;
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][h.User_ID]) === targetUserId && normalizeGymCode_(data[i][h.GYM_Code]) === member.gymCode) { targetRow = i + 1; break; }
    }
    if (targetRow < 0) throw new PublicError_("MEMBER_NOT_FOUND", "대상 유저를 찾을 수 없습니다.");
    member.sheet.getRange(targetRow, h.Opinion + 1).setValue("");
    flush();
    bumpGymDataVersion_(member.gymCode);
    return createResponse(true, "의견이 삭제되었습니다.", { targetUserId: targetUserId, dataVersion: getGymDataVersion_(member.gymCode) });
  });
}

function normalizeNoticeSegments_(input, truncateForOutput) {
  if (!Array.isArray(input)) throw new PublicError_("BAD_NOTICE", "공지사항 형식이 올바르지 않습니다.");
  const output = [];
  let total = 0;
  for (let i = 0; i < input.length && i < 500; i++) {
    if (!input[i] || typeof input[i] !== "object") continue;
    let text = String(input[i].text || "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
    if (!text) continue;
    const remaining = PMEX_CONFIG.MAX_NOTICE_LENGTH - total;
    if (text.length > remaining) {
      if (!truncateForOutput) throw new PublicError_("NOTICE_TOO_LONG", "공지사항은 최대 200자까지 작성할 수 있습니다.");
      text = text.substring(0, Math.max(0, remaining));
    }
    if (!text) break;
    total += text.length;
    const segment = { text: text, bold: !!input[i].bold, red: !!input[i].red };
    const previous = output[output.length - 1];
    if (previous && previous.bold === segment.bold && previous.red === segment.red) previous.text += segment.text;
    else output.push(segment);
  }
  return output;
}

function parseStoredNotice_(value) {
  const raw = String(value || "");
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return normalizeNoticeSegments_(parsed, true);
  } catch (error) {}
  return legacyNoticeToSegments_(raw);
}

function legacyNoticeToSegments_(html) {
  const source = String(html || "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "");
  if (source.indexOf("<") === -1) return normalizeNoticeSegments_([{ text: source, bold: false, red: false }], true);
  const stack = [];
  const output = [];
  let boldDepth = 0;
  let redDepth = 0;
  function pushText(text) {
    text = decodeHtmlEntities_(text);
    if (text) output.push({ text: text, bold: boldDepth > 0, red: redDepth > 0 });
  }
  source.split(/(<[^>]+>)/g).forEach(function(token) {
    if (!token || token.charAt(0) !== "<") { pushText(token); return; }
    const lower = token.toLowerCase();
    if (/^<br\s*\/?\s*>/.test(lower)) { pushText("\n"); return; }
    const closing = /^<\//.test(lower);
    const match = lower.match(/^<\/?\s*([a-z0-9]+)/);
    const name = match ? match[1] : "";
    if (closing) {
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i].name === name) {
          const entry = stack.splice(i, 1)[0];
          if (entry.bold) boldDepth -= 1;
          if (entry.red) redDepth -= 1;
          break;
        }
      }
      if (name === "div" || name === "p" || name === "li") pushText("\n");
      return;
    }
    const isBold = name === "b" || name === "strong" || /font-weight\s*:\s*(bold|[6-9]00)/.test(lower);
    const isRed = (name === "font" || name === "span" || name === "div" || name === "p") &&
      /(color\s*=\s*["']?(red|#e74c3c|#ef233c)|color\s*:\s*(red|#e74c3c|#ef233c|rgb\s*\(\s*231\s*,\s*76\s*,\s*60\s*\)))/.test(lower);
    if (name) {
      stack.push({ name: name, bold: isBold, red: isRed });
      if (isBold) boldDepth += 1;
      if (isRed) redDepth += 1;
    }
  });
  return normalizeNoticeSegments_(output, true);
}

function decodeHtmlEntities_(text) {
  return String(text || "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, "\"")
    .replace(/&#39;/gi, "'")
    .replace(/&amp;/gi, "&");
}

// Tier voting -----------------------------------------------------------------

function handleGetTierList(payload) {
  const version = getTierVersion_();
  if (!payload.force && String(payload.tierVersion || "") === version) {
    return createResponse(true, "변경된 티어 데이터가 없습니다.", { notModified: true, tierVersion: version });
  }
  // A manual refresh while votes wait for the next version: answer straight from the sheet.
  const state = payload.force ? tierVersionState_() : null;
  if (state && state.pending && !state.published) {
    return createResponse(true, "티어리스트 조회 성공", { tierList: calculateTierListBase_(), tierVersion: version });
  }
  return createResponse(true, "티어리스트 조회 성공", { tierList: getTierListCached_(), tierVersion: version });
}

function handleGetMyVote(payload) {
  const charCode = validateCharCode_(payload.charCode);
  const member = PMEX_REQUEST_CONTEXT.member;
  // Only the code column and one vote cell: not the whole sheet with every vote ever cast.
  const sheet = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Char_DB");
  const count = Math.max(0, sheet.getLastRow() - 1);
  const codes = count ? sheet.getRange(2, 1, count, 1).getValues() : [];
  for (let i = 0; i < codes.length; i++) {
    if (String(codes[i][0]) === charCode) {
      const layout = charDbLayoutFromSheet_(sheet);
      const cell = sheet.getRange(i + 2, 1, 1, layout.width).getValues()[0];
      // An unlocked read can race a row move; never answer with another character's votes.
      if (String(cell[0]) !== charCode) throw new PublicError_("CHAR_ROW_CHANGED", "캐릭터 위치가 변경되었습니다. 잠시 후 다시 시도해 주세요.");
      const votes = decodeVotes_(cell[layout.vote]);
      return createResponse(true, "투표 내역 조회 성공", { charCode: charCode, vote: votes[member.userId] || null });
    }
  }
  throw new PublicError_("CHAR_NOT_FOUND", "캐릭터를 찾을 수 없습니다.");
}

function handleSubmitVote(payload) {
  const member = PMEX_REQUEST_CONTEXT.member;
  const charCode = validateCharCode_(payload.charCode);
  const score = validateNumber_(payload.voteScore, 0, 10, "투표 점수");
  const reqLevel = validateInteger_(payload.reqLevel, 1, 6, "권장 레벨");
  assertRateAllowed_("VOTE_GLOBAL", "GLOBAL", PMEX_LIMITS.VOTE_GLOBAL);
  assertRateAllowed_("VOTE_CHAR", charCode, PMEX_LIMITS.VOTE_CHAR);
  const lock = scriptLock_();
  if (!lock.tryLock(PMEX_CONFIG.STRATEGY_LOCK_MS)) throw busyError_();
  let row;
  let votes;
  let version;
  let layout;
  let encoded;
  let flushed = false;
  try {
    assertNoPendingAtomic_(member.gymCode);
    refreshMemberContextUnderLock_(member);
    const sheet = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Char_DB");
    const count = Math.max(0, sheet.getLastRow() - 1);
    const codes = count ? sheet.getRange(2, 1, count, 1).getValues() : [];
    let targetRow = -1;
    for (let i = 0; i < codes.length; i++) if (String(codes[i][0]) === charCode) { targetRow = i + 2; break; }
    if (targetRow < 0) throw new PublicError_("CHAR_NOT_FOUND", "캐릭터를 찾을 수 없습니다.");
    layout = charDbLayoutFromSheet_(sheet);
    row = sheet.getRange(targetRow, 1, 1, layout.width).getValues()[0];
    votes = decodeVotes_(row[layout.vote]);
    votes[member.userId] = {
      score: score,
      tier: member.tier,
      weight: PMEX_VOTE_WEIGHTS[member.tier] || 1,
      req_level: reqLevel,
      tower_potential: !!payload.towerPotential
    };
    encoded = encodeVotes_(votes);
    sheet.getRange(targetRow, layout.vote + 1).setValue(encoded);
    SpreadsheetApp.flush();
    flushed = true;
    version = noteTierVote_();
  } finally { if (flushed) lock.releaseLock(); else releaseSheetWriteLock_(lock); }
  row[layout.vote] = encoded;
  return createResponse(true, "투표가 적용되었습니다.", {
    char: buildTierItem_(row, layout), myVote: votes[member.userId], tierVersion: version
  });
}

function getTierListCached_() {
  const version = getTierVersion_();
  const cache = CacheService.getScriptCache();
  let meta;
  try { meta = JSON.parse(cache.get("TIER_META_" + version) || "null"); } catch (error) { meta = null; }
  if (meta && meta.chunks > 0 && meta.chunks < 30) {
    const keys = [];
    for (let i = 0; i < meta.chunks; i++) keys.push("TIER_" + version + "_" + i);
    const values = cache.getAll(keys);
    let json = "";
    let complete = true;
    keys.forEach(function(key) { if (values[key] == null) complete = false; else json += values[key]; });
    if (complete) { try { return JSON.parse(json); } catch (error) {} }
  }
  const result = calculateTierListBase_();
  const serialized = JSON.stringify(result);
  const chunks = [];
  for (let offset = 0; offset < serialized.length; offset += PMEX_CONFIG.TIER_CACHE_CHUNK_CHARS) chunks.push(serialized.substring(offset, offset + PMEX_CONFIG.TIER_CACHE_CHUNK_CHARS));
  const entries = {};
  for (let i = 0; i < chunks.length; i++) entries["TIER_" + version + "_" + i] = chunks[i];
  // A cache hiccup must not fail the request: the list was already built from the sheet.
  try {
    if (chunks.length) cache.putAll(entries, PMEX_CONFIG.TIER_CACHE_SECONDS);
    cache.put("TIER_META_" + version, JSON.stringify({ chunks: chunks.length }), PMEX_CONFIG.TIER_CACHE_SECONDS);
  } catch (ignore) {}
  return result;
}

function calculateTierListBase_() {
  const sheet = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Char_DB");
  const data = sheet.getDataRange().getValues();
  const layout = charDbLayout_(data[0]);
  const result = [];
  for (let i = 1; i < data.length; i++) {
    const item = buildTierItem_(data[i], layout);
    if (item) result.push(item);
  }
  return result;
}

// Char_DB layout from its header row. Vote_JSON is required; EX_Zone is optional.
function charDbLayout_(headerRow) {
  const headers = (headerRow || []).map(String);
  assertAtomicHeaders_(headers, PMEX_HEADERS.Char_DB, "Char_DB");
  const map = headerMap_(headers);
  if (!Number.isInteger(map.Vote_JSON)) throw new PublicError_("SCHEMA_ERROR", "Char_DB의 Vote_JSON 열을 찾을 수 없습니다.");
  return { vote: map.Vote_JSON, exZone: Number.isInteger(map.EX_Zone) ? map.EX_Zone : -1, width: headers.length };
}
function charDbLayoutFromSheet_(sheet) {
  return charDbLayout_(sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getValues()[0]);
}

function buildTierItem_(row, layout) {
  const charCode = String(row[0] || "").toUpperCase().trim();
  if (!/^C\d{3}$/.test(charCode)) return null;
  const rawType = String(row[1] || "Type_Normal").trim();
  const type = PMEX_TYPE_KEYS.indexOf(rawType) >= 0 ? rawType : "Type_Normal";
  const votes = decodeVotes_(row[layout.vote]);
  const voteList = [];
  const levels = [];
  let towerCount = 0;
  Object.keys(votes).forEach(function(key) {
    const vote = votes[key] || {};
    voteList.push({ score: clampNumber_(vote.score, 0, 10, 0), weight: clampNumber_(vote.weight, 0.1, 10, 1) });
    levels.push(clampInteger_(vote.req_level, 1, 6, 1));
    if (vote.tower_potential) towerCount += 1;
  });
  const workingVotes = voteList.slice().sort(function(a, b) { return a.score - b.score; });
  const workingLevels = levels.slice().sort(function(a, b) { return a - b; });
  if (workingVotes.length >= 3) { workingVotes.shift(); workingVotes.pop(); }
  if (workingLevels.length >= 3) { workingLevels.shift(); workingLevels.pop(); }
  let weighted = 0;
  let weight = 0;
  workingVotes.forEach(function(vote) { weighted += vote.score * vote.weight; weight += vote.weight; });
  const levelSum = workingLevels.reduce(function(sum, value) { return sum + value; }, 0);
  return {
    charCode: charCode,
    type: type,
    name: safeCharName_(row[2] || charCode, 40),
    finalScore: weight ? Number((weighted / weight).toFixed(2)) : 0,
    voteCount: voteList.length,
    towerPotRequired: voteList.length ? towerCount / voteList.length >= 0.5 : false,
    avgReqLevel: workingLevels.length ? Math.round(levelSum / workingLevels.length) : 1,
    exUnlockable: row[3] == 1 || String(row[3]) === "1",
    tag: cleanKey_(row[4], 10),
    // Optional Char_DB column "EX_Zone": 1 when the sync pair has an EX zone of its own type,
    // or a type name (Type_Fire / Fire / 불꽃) when the EX zone type differs from the pair's type.
    exZone: layout.exZone >= 0 && exZoneCellType_(row[layout.exZone], type) !== "",
    exZoneType: layout.exZone >= 0 ? exZoneCellType_(row[layout.exZone], type) : ""
  };
}

// EX_Zone cell -> EX zone type key ("" when the pair has no EX zone).
function exZoneCellType_(cell, ownType) {
  const value = String(cell == null ? "" : cell).trim();
  if (!value || value === "0") return "";
  if (value === "1") return String(ownType || "");
  const kr = { "노말": "Normal", "불꽃": "Fire", "물": "Water", "풀": "Grass", "전기": "Electric", "얼음": "Ice", "격투": "Fighting", "독": "Poison", "땅": "Ground", "비행": "Flying", "에스퍼": "Psychic", "벌레": "Bug", "바위": "Rock", "고스트": "Ghost", "드래곤": "Dragon", "악": "Dark", "강철": "Steel", "페어리": "Fairy" };
  const bare = value.replace(/^Type_/i, "").replace(/\s*타입$/, "");
  const name = kr[bare] || (bare.charAt(0).toUpperCase() + bare.slice(1).toLowerCase());
  const known = Object.keys(kr).map(function(key) { return kr[key]; });
  return known.indexOf(name) >= 0 ? "Type_" + name : "";
}

// Tier list version --------------------------------------------------------------
// Every member re-downloads the whole tier list when this version changes, so votes do not
// change it one by one. The first vote schedules ONE new version (TIER_NEXT_VERSION) that
// takes effect at TIER_PUBLISH_AT; votes until then ride along without another write.
// The voter still sees their own result at once (the vote response carries that character).
// Structural changes (vote cleanup, owner refresh) switch the version immediately.
function tierVersionState_() {
  const props = scriptProps_();
  const base = props.getProperty("TIER_DATA_VERSION") || "1";
  const next = String(props.getProperty("TIER_NEXT_VERSION") || "");
  const publishAt = Number(props.getProperty("TIER_PUBLISH_AT") || 0);
  const pending = !!next && publishAt > 0 && next !== base;
  return { base: base, next: next, publishAt: publishAt, pending: pending, published: pending && Date.now() >= publishAt };
}
function getTierVersion_() {
  const context = PMEX_REQUEST_CONTEXT;
  if (context && context.tierVersion) return context.tierVersion; // one answer per request
  const state = tierVersionState_();
  const version = state.published ? state.next : state.base;
  if (context) context.tierVersion = version;
  return version;
}
function newTierVersionId_() { return String(Date.now()) + "_" + Utilities.getUuid().substring(0, 6); }
// Call under the script lock, after the vote is flushed. Returns the version clients keep.
function noteTierVote_() {
  const props = scriptProps_();
  const state = tierVersionState_();
  const now = Date.now();
  const current = state.published ? state.next : state.base;
  if (!(state.pending && !state.published && state.publishAt - now > PMEX_CONFIG.TIER_PUBLISH_MARGIN_SECONDS * 1000)) {
    const updates = { TIER_NEXT_VERSION: newTierVersionId_(), TIER_PUBLISH_AT: String(now + PMEX_CONFIG.TIER_PUBLISH_SECONDS * 1000) };
    if (state.published) updates.TIER_DATA_VERSION = state.next; // keep the version clients already hold
    props.setProperties(updates);
  }
  // The list cached under the current version predates this vote: rebuild it on next use.
  try { CacheService.getScriptCache().remove("TIER_META_" + current); } catch (ignore) {}
  if (PMEX_REQUEST_CONTEXT) PMEX_REQUEST_CONTEXT.tierVersion = current;
  return current;
}
function invalidateTierCache_() {
  const version = newTierVersionId_();
  scriptProps_().setProperties({ TIER_DATA_VERSION: version, TIER_PUBLISH_AT: "0" });
  if (PMEX_REQUEST_CONTEXT) PMEX_REQUEST_CONTEXT.tierVersion = version;
  return version;
}
function updateTierCache() { return invalidateTierCache_(); }

// Spec tiers are relative: rank every user's spec score and cut by percentile.
// Top 7% Master, to 25% Hyper, to 55% Super, to 90% Regular, bottom 10% Beginner.
const PMEX_SPEC_TIER_RATIOS = Object.freeze([["Master", 0.07], ["Hyper", 0.25], ["Super", 0.55], ["Regular", 0.90]]);
// Cutoffs are recomputed at most once a day (daily trigger or first request after 24h)
// and kept in Script Properties, with a 6h CacheService copy in front of it.
const PMEX_SPEC_CUTOFF_CACHE_SECONDS = 21600;
const PMEX_SPEC_CUTOFF_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const PMEX_SPEC_CUTOFF_KEY = "PMEX_SPEC_CUTOFFS_V5";

function tierListByCode_(tierList) {
  const byCode = {};
  (tierList || []).forEach(function(item) { byCode[item.charCode] = item; });
  return byCode;
}

function calculateRosterScore_(roster, byCode) {
  let total = 0;
  Object.keys(roster || {}).forEach(function(code) {
    const item = byCode[code];
    if (item) total += Number(item.finalScore || 0) * rosterMultiplier_(item, roster[code]);
  });
  return total;
}

// Candies count toward the overall spec score only (one candy = one level, so they are valuable).
// Yellow is universal, role candies fit one role, super-awakening only works past level 5.
const PMEX_CANDY_SCORES = Object.freeze({ yellow: 5, attack: 3.5, tech: 3.5, support: 3.5, speed: 3.5, field: 3.5, awaken: 2 });
function candyScore_(candies) {
  const source = sanitizeCandies_(candies);
  let total = 0;
  Object.keys(source).forEach(function(key) { total += (PMEX_CANDY_SCORES[key] || 0) * source[key]; });
  return total;
}
function rowCandyScore_(row, headers) {
  return Number.isInteger(headers.Candy_JSON) ? candyScore_(row[headers.Candy_JSON]) : 0;
}

function cutoffsFromScores_(scores) {
  scores = scores.filter(function(score) { return score > 0; }).sort(function(a, b) { return b - a; });
  const cutoffs = { total: scores.length };
  PMEX_SPEC_TIER_RATIOS.forEach(function(pair) {
    if (!scores.length) { cutoffs[pair[0]] = null; return; }
    const index = Math.min(scores.length - 1, Math.max(1, Math.ceil(scores.length * pair[1] - 1e-9)) - 1);
    cutoffs[pair[0]] = Math.round(scores[index] * 1000) / 1000;
  });
  return cutoffs;
}

function currentBattleTypesSafe_() {
  try {
    const types = (getServerBattleConfig_() || {}).types;
    return Array.isArray(types) ? types.filter(function(type) { return PMEX_TYPE_KEYS.indexOf(type) >= 0; }) : [];
  } catch (ignore) { return []; }
}

// Overall cutoffs plus display-only cutoffs per type and for the current battle types.
function computeSpecTierCutoffs_(memberData, headers, byCode) {
  const battleTypes = currentBattleTypesSafe_();
  const overall = [], battle = [], perType = {};
  PMEX_TYPE_KEYS.forEach(function(type) { perType[type] = []; });
  for (let i = 1; i < memberData.length; i++) {
    const row = memberData[i];
    if (!String(row[headers.User_ID] || "").trim()) continue;
    const roster = sanitizeStoredRoster_(row[headers.Roster_JSON]);
    const typeTotals = {};
    let total = 0;
    Object.keys(roster).forEach(function(code) {
      const item = byCode[code];
      if (!item) return;
      const value = Number(item.finalScore || 0) * rosterMultiplier_(item, roster[code]);
      total += value;
      typeTotals[item.type] = (typeTotals[item.type] || 0) + value;
    });
    overall.push(total + rowCandyScore_(row, headers));
    let battleTotal = 0;
    Object.keys(typeTotals).forEach(function(type) {
      if (perType[type]) perType[type].push(typeTotals[type]);
      if (battleTypes.indexOf(type) >= 0) battleTotal += typeTotals[type];
    });
    battle.push(battleTotal);
  }
  const cutoffs = cutoffsFromScores_(overall);
  cutoffs.byType = {};
  PMEX_TYPE_KEYS.forEach(function(type) { cutoffs.byType[type] = cutoffsFromScores_(perType[type]); });
  cutoffs.battle = cutoffsFromScores_(battle);
  cutoffs.battle.types = battleTypes;
  return cutoffs;
}

function saveSpecTierCutoffs_(cutoffs) {
  const entry = { at: Date.now(), cutoffs: cutoffs };
  const json = JSON.stringify(entry);
  try { scriptProps_().setProperty(PMEX_SPEC_CUTOFF_KEY, json); } catch (ignore) {}
  try { CacheService.getScriptCache().put(PMEX_SPEC_CUTOFF_KEY, json, PMEX_SPEC_CUTOFF_CACHE_SECONDS); } catch (ignore) {}
  return entry;
}

function parseSpecTierCutoffEntry_(raw) {
  if (!raw) return null;
  try {
    const stored = JSON.parse(raw);
    if (!stored || !stored.cutoffs || !(Date.now() - Number(stored.at || 0) < PMEX_SPEC_CUTOFF_MAX_AGE_MS)) return null;
    return { at: Number(stored.at), cutoffs: stored.cutoffs };
  } catch (ignore) { return null; }
}

// { at, cutoffs } or null. Inside a request the Script Properties snapshot is already loaded,
// so it is checked first (no extra service call); the cache copy serves editor/trigger runs.
function readStoredSpecTierCutoffEntry_() {
  let fromProps = null;
  try { fromProps = parseSpecTierCutoffEntry_(scriptProps_().getProperty(PMEX_SPEC_CUTOFF_KEY)); } catch (ignore) {}
  if (fromProps) return fromProps;
  try { return parseSpecTierCutoffEntry_(CacheService.getScriptCache().get(PMEX_SPEC_CUTOFF_KEY)); } catch (ignore) { return null; }
}
function readStoredSpecTierCutoffs_() {
  const entry = readStoredSpecTierCutoffEntry_();
  return entry ? entry.cutoffs : null;
}

function getSpecTierCutoffEntry_(memberData, headers, byCode) {
  const stored = readStoredSpecTierCutoffEntry_();
  if (stored) return stored;
  if (!memberData) {
    memberData = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Member_DB").getDataRange().getValues();
    headers = headerMap_(memberData[0]);
  }
  return saveSpecTierCutoffs_(computeSpecTierCutoffs_(memberData, headers, byCode || tierListByCode_(getTierListCached_())));
}
function getSpecTierCutoffs_(memberData, headers, byCode) {
  return getSpecTierCutoffEntry_(memberData, headers, byCode).cutoffs;
}

function tierFromSpecScore_(score, cutoffs) {
  if (!(score > 0) || !cutoffs) return "Beginner";
  for (let i = 0; i < PMEX_SPEC_TIER_RATIOS.length; i++) {
    const tier = PMEX_SPEC_TIER_RATIOS[i][0];
    if (cutoffs[tier] !== null && cutoffs[tier] !== undefined && score >= cutoffs[tier] - 1e-6) return tier;
  }
  return "Beginner";
}

function calculateRosterTier_(roster, tierList, cutoffs, candies) {
  const byCode = tierListByCode_(tierList);
  return tierFromSpecScore_(calculateRosterScore_(roster, byCode) + candyScore_(candies), cutoffs || getSpecTierCutoffs_(null, null, byCode));
}

// Rewrites Member_DB.Tier for every user from the current percentile cutoffs.
function refreshAllMemberTiers() {
  return withSheetWriteLock_(function(flush) {
    const sheet = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Member_DB");
    const data = sheet.getDataRange().getValues();
    const h = headerMap_(data[0]);
    const byCode = tierListByCode_(getTierListCached_());
    const cutoffs = computeSpecTierCutoffs_(data, h, byCode);
    saveSpecTierCutoffs_(cutoffs);
    const output = [];
    const gyms = {};
    let changed = 0;
    for (let i = 1; i < data.length; i++) {
      const old = String(data[i][h.Tier] || "");
      const userId = String(data[i][h.User_ID] || "").trim();
      const next = userId ? tierFromSpecScore_(calculateRosterScore_(sanitizeStoredRoster_(data[i][h.Roster_JSON]), byCode) + rowCandyScore_(data[i], h), cutoffs) : old;
      if (next !== old) { changed += 1; gyms[normalizeGymCode_(data[i][h.GYM_Code])] = true; }
      output.push([next]);
    }
    if (changed) {
      sheet.getRange(2, h.Tier + 1, output.length, 1).setValues(output);
      flush();
      Object.keys(gyms).forEach(function(gymCode) { if (gymCode) bumpGymDataVersion_(gymCode); });
    }
    console.log("Spec tier refresh: " + changed + " changed, cutoffs " + JSON.stringify(cutoffs));
    return { changed: changed, cutoffs: cutoffs };
  });
}

function rosterMultiplier_(item, level) {
  level = parseInt(level, 10) || 0;
  if (level < 1) return 0;
  const tag = String(item.tag || "").toUpperCase();
  if (tag === "M" || tag === "A") {
    if (level === 2) return 1.1;
    if (level === 3) return 3;
    if (level === 4) return 5;
    if (level >= 5) return 6;
    return 1;
  }
  if (item.exUnlockable) {
    if (level === 2) return 1;
    if (level === 3) return 1.7;
    if (level === 4) return 1.9;
    if (level === 5) return 2;
    if (level > 5) return 6;
    return 1;
  }
  if (level === 2) return 1.1;
  if (level === 3) return 3;
  if (level === 4) return 3.05;
  if (level >= 5) return 3.1;
  return 1;
}

// Strategy and ticket data ----------------------------------------------------

// Never cache absolute row numbers across requests: membership/code changes and cleanup can move them.
function readGymStrategySnapshot_(sheet, gymCode, options) {
  options = options || {};
  const rowCount = sheet.getLastRow();
  if (rowCount < 1) throw new PublicError_("SCHEMA_ERROR", "Strategy_DB 헤더를 확인해 주세요.");
  const small = rowCount <= PMEX_CONFIG.STRATEGY_FULL_READ_MAX_GYMS + 1;
  const data = small ? sheet.getDataRange().getValues() : sheet.getRange(1, 1, rowCount, 2).getValues();
  const headers = small ? data[0] : (options.forWrite ?
    sheet.getRange(1, 1, 1, Math.max(22, sheet.getLastColumn())).getValues()[0] : data[0]);
  assertAtomicHeaders_(headers, small || options.forWrite ? PMEX_HEADERS.Strategy_DB : PMEX_HEADERS.Strategy_DB.slice(0, 2), "Strategy_DB");
  let rowIndex = -1;
  for (let i = 1; i < data.length; i++) {
    if (normalizeGymCode_(data[i][0]) !== gymCode) continue;
    if (rowIndex !== -1) throw new PublicError_("SCHEMA_ERROR", "Strategy_DB에 체육관 코드가 중복되어 있습니다. 소유자가 확인해야 합니다.");
    rowIndex = i + 1;
  }
  if (rowIndex === -1) return { row: null, rowIndex: -1, headers: headers };
  const indexed = data[rowIndex - 1];
  if (small) return { row: indexed, rowIndex: rowIndex, headers: headers };
  // A read-only notModified response needs no round JSON. A save must always read latest values.
  if (!options.forWrite && !options.force && String(options.knownVersion || "") === String(indexed[1] || "0")) {
    return { row: indexed, rowIndex: rowIndex, headers: headers };
  }
  const row = sheet.getRange(rowIndex, 1, 1, 22).getValues()[0];
  if (normalizeGymCode_(row[0]) !== gymCode) {
    // An unlocked read can race a row deletion/reissue. Re-resolve once; never return another gym.
    if (!options.forWrite && !options.retried) return readGymStrategySnapshot_(sheet, gymCode, Object.assign({}, options, { retried: true }));
    throw new PublicError_("STRATEGY_ROW_CHANGED", "전략 위치가 변경되었습니다. 새로고침 후 다시 시도해 주세요.");
  }
  return { row: row, rowIndex: rowIndex, headers: headers };
}

function handleGetStrategyData(payload) {
  const member = PMEX_REQUEST_CONTEXT.member;
  if (member.gymCode === "GYM-0000") {
    return createResponse(true, "무소속 계정에는 전략 데이터가 없습니다.", buildStrategyData_(member, payload, {}));
  }
  return createResponse(true, "전략 데이터 조회 성공", buildStrategyData_(member, payload, {}));
}

// request: { strategyVersion, dataVersion, force }. options.skipMembers: the caller already
// returns the full member list (getGymData bundle).
function buildStrategyData_(member, request, options) {
  if (member.gymCode === "GYM-0000") return { strategy: {}, members: [], strategyVersion: "0" };
  const sheet = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Strategy_DB");
  const snapshot = readGymStrategySnapshot_(sheet, member.gymCode, { knownVersion: request.strategyVersion, force: !!request.force });
  const row = snapshot.row;
  const strategyVersion = row ? String(row[1] || "0") : "0";
  const dataVersion = member.snapshotDataVersion || getGymDataVersion_(member.gymCode);
  const response = { strategyVersion: strategyVersion, dataVersion: dataVersion };
  if (!request.force && String(request.strategyVersion || "") === strategyVersion) response.notModified = true;
  else response.strategy = strategyRowToMap_(row);
  if (!(options && options.skipMembers) && String(request.dataVersion || "") !== dataVersion) {
    ensureFullMember_(member);
    response.members = [];
    response.membersComplete = true;
    for (let i = 1; i < member.data.length; i++) {
      if (normalizeGymCode_(member.data[i][member.headers.GYM_Code]) === member.gymCode) response.members.push(memberRowToStrategyPublic_(member.data[i], member.headers));
    }
  }
  return response;
}

function handleBatchStrategyUpdate(payload) {
  const member = PMEX_REQUEST_CONTEXT.member;
  if (member.gymCode === "GYM-0000") throw new PublicError_("INVALID_GYM", "무소속 계정은 전략을 수정할 수 없습니다.");
  if (!Array.isArray(payload.actions) || !payload.actions.length) throw new PublicError_("EMPTY_ACTIONS", "저장할 전략 변경사항이 없습니다.");
  if (payload.actions.length > PMEX_CONFIG.MAX_ACTIONS) throw new PublicError_("TOO_MANY_ACTIONS", "한 번에 저장할 변경사항이 너무 많습니다.");
  const ownsLock = !PMEX_REQUEST_CONTEXT.strategyWriteLockHeld;
  const lock = ownsLock ? scriptLock_() : null;
  if (ownsLock && !lock.tryLock(PMEX_CONFIG.STRATEGY_LOCK_MS)) throw busyError_();
  try {
    if (ownsLock) assertNoPendingAtomic_(member.gymCode);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const operation = prepareStrategyOperation_(ss, payload, member);
    const strategySheet = requireSheet_(ss, "Strategy_DB");
    const snapshot = readGymStrategySnapshot_(strategySheet, member.gymCode, { forWrite: true });
    const targetRow = snapshot.rowIndex;
    let rowValues = snapshot.row ? snapshot.row.slice(0, 22) : null;
    if (targetRow < 0) {
      rowValues = new Array(22).fill("");
      rowValues[0] = member.gymCode;
      rowValues[1] = "0";
    }
    while (rowValues.length < 22) rowValues.push("");
    const baseStrategyVersion = String(rowValues[1] || "0");

    let actualRound; // Computed after receipt recovery; invalid new config never replays a write.

    const freshMembers = ownsLock ? member.sheet.getDataRange().getValues() : member.data;
    const h = headerMap_(freshMembers[0]);
    if (h.Used_Tickets === undefined) throw new PublicError_("SCHEMA_ERROR", "Member_DB의 Used_Tickets 열이 없습니다.");
    const memberMap = {};
    for (let i = 1; i < freshMembers.length; i++) {
      const id = String(freshMembers[i][h.User_ID]);
      memberMap[id] = { row: freshMembers[i], rowIndex: i + 1 };
    }
    const actor = memberMap[member.userId];
    if (!actor || normalizeGymCode_(actor.row[h.GYM_Code]) !== member.gymCode) throw new PublicError_("AUTH_INVALID", "소속 정보가 변경되었습니다. 다시 로그인해 주세요.");
    if (member.authVersion !== undefined && String(member.authVersion) !== String(getAuthVersion_("USER", member.userId))) throw new PublicError_("AUTH_INVALID", "계정 인증 정보가 변경되었습니다.");
    member.tier = String(actor.row[h.Tier] || "Beginner");
    if (operation.receipt) {
      const currentTickets = {};
      Object.keys(memberMap).forEach(function(id) {
        if (normalizeGymCode_(memberMap[id].row[h.GYM_Code]) === member.gymCode) currentTickets[id] = clampInteger_(memberMap[id].row[h.Used_Tickets], 0, 9999, 0);
      });
      return createResponse(true, "이미 저장된 요청입니다. 중복 반영하지 않았습니다.", {
        operationId: operation.id, replayed: true, strategy: strategyRowToMap_(targetRow < 0 ? null : rowValues),
        strategyVersion: baseStrategyVersion, memberTicketUpdates: currentTickets,
        dataVersion: getGymDataVersion_(member.gymCode), conflictMessages: operation.receipt.conflictMessages || [],
        roundCleared: false, newRound: null
      });
    }

    const modifiedRounds = {};
    const conflictMessages = [];
    const ticketUpdates = {};
    const ticketChangedRows = {};
    const battleRules = getServerBattleConfig_();
    validateBattleRulesVersion_(payload);
    if (!battleRules.isActive) requireAdmin_(payload, "strategy");
    const initialStrategy = strategyRowToMap_(rowValues);
    actualRound = getActualStrategyRound_(initialStrategy, battleRules.currentRound);
    const issuedTicketLimit = getIssuedTicketLimit_();
    let ticketsChanged = false;
    let roundCleared = false;
    let newRound = null;
    function roundDataFor(round) {
      if (!modifiedRounds[round]) modifiedRounds[round] = sanitizeStrategyRoundForOutput_(parseJsonObject_(rowValues[round + 1]));
      return modifiedRounds[round];
    }

    payload.actions.forEach(function(action) {
      if (!action || Array.isArray(action) || typeof action !== "object") throw new PublicError_("BAD_ACTION", "전략 변경 형식이 올바르지 않습니다.");
      ["hasRecorded", "isConflictConfirm", "forceDebuffRequest", "isRoundAllCleared"].forEach(function(key) {
        if (action[key] !== undefined && typeof action[key] !== "boolean") throw new PublicError_("BAD_ACTION", "전략 상태 값이 올바르지 않습니다.");
      });
      if (action.status !== undefined && ["", "req", "done"].indexOf(action.status) === -1) throw new PublicError_("BAD_ACTION", "전략 기록 상태가 올바르지 않습니다.");
      const kind = cleanString_(action.action, 40);
      const round = validateInteger_(action.round !== undefined ? action.round : (payload.round !== undefined ? payload.round : 1), 1, 20, "라운드");
      const roundData = roundDataFor(round);
      if (kind === "UPDATE_ROUND_STATUS" && roundData.isRoundAllCleared === true) return;
      // Round 20 remains closed after clearing even though the display cannot advance to 21.
      if (roundData.isRoundAllCleared === true) requireAdmin_(payload, "strategy");
      if (kind === "UPDATE_ROUND_STATUS") {
        if (round !== actualRound) requireAdmin_(payload, "strategy");
        if (!canMarkRoundCleared_(roundData, battleRules.types)) requireAdmin_(payload, "strategy");
        roundData.isRoundAllCleared = true;
        roundCleared = true;
        actualRound = getActualStrategyRound_(Object.assign({}, initialStrategy, modifiedRounds), battleRules.currentRound);
        newRound = actualRound;
        return;
      }

      const typeKey = validateTypeKey_(action.typeKey);
      if (battleRules.types.indexOf(typeKey) === -1) throw new PublicError_("BAD_TYPE", "현재 이벤트에 없는 타입입니다.");
      const posKey = validatePositionKey_(action.posKey, kind === "UPDATE_DEBUFF_REQ");
      if (!roundData[typeKey]) roundData[typeKey] = { positions: {}, bossHP: [100, 100, 100] };
      const typeData = roundData[typeKey];
      if (!typeData.positions || typeof typeData.positions !== "object") typeData.positions = {};
      if (posKey && !Array.isArray(typeData.positions[posKey])) typeData.positions[posKey] = [];

      if (kind === "UPDATE_DEBUFF_REQ") {
        if (round < actualRound) requireAdmin_(payload, "strategy");
        const requesterId = validateUserId_(action.reqUserId || member.userId);
        if (requesterId !== member.userId) requireAdmin_(payload, "strategy");
        const requester = memberMap[requesterId];
        if (!requester || normalizeGymCode_(requester.row[h.GYM_Code]) !== member.gymCode) throw new PublicError_("MEMBER_NOT_FOUND", "요청자를 체육관에서 찾을 수 없습니다.");
        if (typeData.hasOrderDone) throw new PublicError_("DEBUFF_DONE", "이미 디버프 기록이 완료된 타입입니다.");
        const isMain = isMainDpsMember_(typeData, requesterId);
        const existingMain = isMainDpsMember_(typeData, typeData.debuffReqUserId);
        if (action.forceDebuffRequest === true) requireAdmin_(payload, "strategy");
        if (existingMain && !isMain && action.forceDebuffRequest !== true) {
          throw new PublicError_("DEBUFF_PRIORITY", "현재 Main DPS의 디버프 요청을 우선합니다. 최신 포지션을 확인해 주세요.");
        }
        const requestData = sanitizeDebuffData_(action.debuffReqData);
        if (hasSanitizedDebuff_(requestData)) {
          typeData.debuffReqUserId = requesterId;
          typeData.debuffReqUserName = safeDisplayText_(stripPrefix_(memberMap[requesterId].row[h.Name], "N_"), 12);
          typeData.isMainDpsReq = isMain;
          typeData.debuffReqData = requestData;
        } else {
          delete typeData.debuffReqUserId; delete typeData.debuffReqUserName;
          delete typeData.isMainDpsReq; delete typeData.debuffReqData;
        }
        recalculateTypeFlags_(typeData);
        return;
      }

      const targetUserId = validateUserId_(action.userId || member.userId);
      if (targetUserId !== member.userId) requireAdmin_(payload, "strategy");
      const targetMember = memberMap[targetUserId];
      if (!targetMember || normalizeGymCode_(targetMember.row[h.GYM_Code]) !== member.gymCode) throw new PublicError_("MEMBER_NOT_FOUND", "대상 멤버를 체육관에서 찾을 수 없습니다.");
      const posArr = typeData.positions[posKey];

      if (kind === "APPLY") {
        if (round < actualRound) requireAdmin_(payload, "strategy");
        if (!posArr.some(function(user) { return String(user.userId) === targetUserId; })) {
          if (posArr.length >= 5) conflictMessages.push("[" + round + "R " + typeKey + "] " + posKey + " 최대 인원을 초과했습니다.");
          else if (posArr.length > 0 && !action.isConflictConfirm) conflictMessages.push("[" + round + "R " + typeKey + "] " + posKey + " 최신 데이터와 충돌했습니다.");
          else posArr.push({
            userId: targetUserId,
            name: safeDisplayText_(stripPrefix_(targetMember.row[h.Name], "N_"), 12),
            tickets: validateInteger_(action.tickets !== undefined ? action.tickets : 1, 1, 3, "소모 예정 티켓"),
            status: ""
          });
        }
      } else if (kind === "CANCEL") {
        if (round < actualRound) requireAdmin_(payload, "strategy");
        typeData.positions[posKey] = posArr.filter(function(user) { return String(user.userId) !== targetUserId; });
      } else if (kind === "UPDATE_ORDER") {
        if (round !== actualRound) requireAdmin_(payload, "strategy");
        // Compare the HP the editor saw, before any ticket or position mutation.
        // Other types/rounds may change freely without rejecting this record.
        if (action.bossHP !== undefined) {
          const expectedHP = validateHpArray_(action.baseBossHP, "편집 시작 시 보스 HP");
          const currentHP = Array.isArray(typeData.bossHP) ? typeData.bossHP : [100, 100, 100];
          if (expectedHP.some(function(value, index) { return value !== currentHP[index]; })) {
            conflictMessages.push("[" + round + "R " + typeKey + "] 다른 기록으로 HP가 변경되었습니다. 최신 HP를 확인하고 다시 기록해 주세요.");
            return;
          }
        }

        const target = posArr.find(function(user) { return String(user.userId) === targetUserId; });
        if (!target) throw new PublicError_("POSITION_NOT_FOUND", "기록할 포지션 정보를 찾을 수 없습니다.");
        const wasRecorded = !!target.hasRecorded;
        const requestedTickets = validateInteger_(action.tickets !== undefined ? action.tickets : (target.tickets !== undefined ? target.tickets : 1), 1, 3, "사용 티켓");
        const tickets = wasRecorded ? clampInteger_(target.tickets, 1, 3, requestedTickets) : requestedTickets;
        target.tickets = tickets;
        target.status = ["", "req", "done"].indexOf(String(action.status || "")) >= 0 ? String(action.status || "") : "";
        target.hasRecorded = !!action.hasRecorded || wasRecorded;
        if (action.dealtDamage !== undefined) target.dealtDamage = validateHpArray_(action.dealtDamage, "기여 데미지");
        delete target.debuffData;
        if (!wasRecorded && target.hasRecorded) {
          const nextUsed = clampInteger_(targetMember.row[h.Used_Tickets], 0, 9999, 0) + tickets;
          if (nextUsed > 9999 || (issuedTicketLimit !== null && nextUsed > issuedTicketLimit)) {
            throw new PublicError_("TICKET_LIMIT", "현재 지급된 티켓보다 많이 사용할 수 없습니다.");
          }
          targetMember.row[h.Used_Tickets] = nextUsed;
          ticketChangedRows[targetMember.rowIndex] = true;
          ticketUpdates[targetUserId] = nextUsed;
          ticketsChanged = true;
        }
        if (action.bossHP !== undefined) typeData.bossHP = validateHpArray_(action.bossHP, "보스 HP");
        const bossCleared = Array.isArray(typeData.bossHP) && typeData.bossHP.reduce(function(sum, value) { return sum + value; }, 0) === 0;
        if (action.debuffData !== undefined && !bossCleared) {
          typeData.debuffData = sanitizeDebuffData_(action.debuffData);
          delete typeData.debuffReqData;
          delete typeData.debuffReqUserId;
          delete typeData.debuffReqUserName;
          delete typeData.isMainDpsReq;
        }
        if (action.isRoundAllCleared === true && bossCleared && canMarkRoundCleared_(roundData, battleRules.types)) {
          roundData.isRoundAllCleared = true;
          roundCleared = true;
          actualRound = getActualStrategyRound_(Object.assign({}, initialStrategy, modifiedRounds), battleRules.currentRound);
          newRound = actualRound;
        }
      } else {
        throw new PublicError_("BAD_ACTION", "지원하지 않는 전략 변경입니다.");
      }
      recalculateTypeFlags_(typeData);
    });

    // Ensure distinct versions even for consecutive saves within one millisecond.
    const previousTime = Date.parse(baseStrategyVersion);
    const updatedAt = new Date(Math.max(Date.now(), Number.isFinite(previousTime) ? previousTime + 1 : 0)).toISOString();
    Object.keys(modifiedRounds).forEach(function(roundKey) { rowValues[parseInt(roundKey, 10) + 1] = JSON.stringify(modifiedRounds[roundKey]); });
    rowValues[1] = updatedAt;
    assertAtomicHeaders_(snapshot.headers, PMEX_HEADERS.Strategy_DB, "Strategy_DB");
    const writes = [];
    if (targetRow < 0) writes.push({ appendCells: { sheetId: strategySheet.getSheetId(), rows: atomicRows_([rowValues]), fields: "userEnteredValue" } });
    else writes.push(atomicUpdateCells_(strategySheet, targetRow, 2, [rowValues.slice(1, 22)]));
    if (ticketsChanged) {
      const rows = Object.keys(ticketChangedRows).map(Number).sort(function(a, b) { return a - b; });
      rows.forEach(function(rowIndex) {
        writes.push(atomicUpdateCells_(member.sheet, rowIndex, h.Used_Tickets + 1, [[clampInteger_(freshMembers[rowIndex - 1][h.Used_Tickets], 0, 9999, 0)]]));
      });
    }
    operation.kind = "strategy"; // Internal declaration, never taken from the request.

    commitStrategyOperation_(ss, operation, writes, { conflictMessages: conflictMessages });
    return createResponse(true, "전략 변경사항이 저장되었습니다.", {
      updatedRounds: String(payload.baseStrategyVersion || "") === baseStrategyVersion ? modifiedRounds : undefined,
      strategy: String(payload.baseStrategyVersion || "") === baseStrategyVersion ? undefined : strategyRowToMap_(rowValues),
      baseStrategyVersion: baseStrategyVersion,
      strategyVersion: updatedAt,
      memberTicketUpdates: ticketUpdates,
      dataVersion: getGymDataVersion_(member.gymCode),
      conflictMessages: conflictMessages,
      roundCleared: roundCleared,
      newRound: newRound,
      operationId: operation.id
    });
  } catch (error) {
    // Public pre-commit rejections permit the UI to edit and submit a NEW payload.
    // Generic failures and ambiguous network outcomes retain the original operation ID.
    if (error && error.isPublicError && !(error.data && error.data.operationState)) {
      error.data = Object.assign({}, error.data || {}, { operationState: "not_committed" });
    }
    throw error;
  } finally { if (ownsLock) lock.releaseLock(); }
}

// Exactly-once *effects* for strategy batches, with durable reconciliation.
// The owner must enable Google Sheets API and run setupStrategyOperationLog() once.
function setupStrategyOperationLog() {
  const lock = scriptLock_();
  if (!lock.tryLock(5000)) throw busyError_();
  try {
    assertNoPendingAtomic_();
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    let sheet = ss.getSheetByName("Operation_Log");
    if (!sheet) {
      sheet = ss.insertSheet("Operation_Log");
      sheet.getRange(1, 1, 1, PMEX_OPERATION_HEADERS.length).setValues([PMEX_OPERATION_HEADERS]);
      SpreadsheetApp.flush();
    }
    assertAtomicHeaders_(sheet.getRange(1, 1, 1, 6).getValues()[0], PMEX_OPERATION_HEADERS, "Operation_Log");
    return { ready: true, sheet: "Operation_Log" };
  } finally { lock.releaseLock(); }
}

function assertAtomicHeaders_(actual, expected, name) {
  if (expected.some(function(value, index) { return String(actual[index] || "") !== value; }) ||
      actual.some(function(value, index) { return String(value) !== "" && actual.indexOf(value) !== index; })) throw new PublicError_("SCHEMA_ERROR", name + " 열 순서를 확인해 주세요.");
}
function stableOperationJson_(value) {
  if (Array.isArray(value)) return "[" + value.map(stableOperationJson_).join(",") + "]";
  if (value && typeof value === "object") return "{" + Object.keys(value).sort().map(function(key) { return JSON.stringify(key) + ":" + stableOperationJson_(value[key]); }).join(",") + "}";
  return JSON.stringify(value);
}
function operationLog_(ss) {
  // This context belongs to one bound-spreadsheet strategy request while its lock is held.
  // Other requests and unlocked/owner paths must check the live header again.
  const reusable = PMEX_REQUEST_CONTEXT && PMEX_REQUEST_CONTEXT.strategyWriteLockHeld;
  if (reusable && PMEX_REQUEST_CONTEXT.lockOperationLog) return PMEX_REQUEST_CONTEXT.lockOperationLog.sheet;
  const sheet = ss.getSheetByName("Operation_Log");
  if (!sheet) throw new PublicError_("OPERATION_SETUP_REQUIRED", "소유자가 저장 이력 초기 설정을 먼저 실행해야 합니다.");
  assertAtomicHeaders_(sheet.getRange(1, 1, 1, 6).getValues()[0], PMEX_OPERATION_HEADERS, "Operation_Log");
  if (reusable) PMEX_REQUEST_CONTEXT.lockOperationLog = { sheet: sheet, receipts: Object.create(null) };
  return sheet;
}
function findStrategyReceipt_(sheet, operationId) {
  const context = PMEX_REQUEST_CONTEXT && PMEX_REQUEST_CONTEXT.strategyWriteLockHeld && PMEX_REQUEST_CONTEXT.lockOperationLog;
  const receipts = context && context.sheet === sheet ? context.receipts : null;
  if (receipts && Object.prototype.hasOwnProperty.call(receipts, operationId)) return receipts[operationId].slice();
  const last = sheet.getLastRow();
  if (last < 2) return null;
  const matches = sheet.getRange(2, 1, last - 1, 1).createTextFinder(operationId).matchEntireCell(true).matchCase(true).findAll();
  if (matches.length > 1) throw new PublicError_("OPERATION_LOG_CORRUPT", "저장 이력에 중복 식별자가 있습니다. 소유자 확인이 필요합니다.", { operationState: "unknown" });
  if (!matches.length) return null; // Never remember absence: a delayed remote write can still arrive.
  const row = sheet.getRange(matches[0].getRow(), 1, 1, 6).getValues()[0];
  if (String(row[0]) !== operationId) throw new PublicError_("OPERATION_LOG_CORRUPT", "저장 이력 위치가 변경되었습니다. 소유자 확인이 필요합니다.", { operationState: "unknown" });
  if (receipts) receipts[operationId] = row.slice();
  return row;
}
function prepareStrategyOperation_(ss, payload, member) {
  const id = String(payload.operationId || "");
  const match = /^OP-(\d{13})-([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/.exec(id);
  if (!match) throw new PublicError_("BAD_OPERATION_ID", "최신 앱에서 다시 저장해 주세요.");
  const hash = bytesToHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,
    stableOperationJson_(Object.assign({ round: payload.round || 1, actions: payload.actions }, payload.battleRulesVersion === undefined ? {} : { battleRulesVersion: payload.battleRulesVersion })), Utilities.Charset.UTF_8));
  const sheet = operationLog_(ss);
  const row = findStrategyReceipt_(sheet, id);
  let receipt = null;
  if (row) {
    if (String(row[1]) !== member.userId || String(row[2]) !== member.gymCode || String(row[3]) !== hash) throw new PublicError_("OPERATION_CONFLICT", "같은 저장 식별자로 다른 내용을 보낼 수 없습니다.", { operationState: "unknown" });
    receipt = parseJsonObject_(row[5]);
  } else if (Date.now() - Number(match[1]) > 86400000 || Number(match[1]) > Date.now() + 300000) {
    throw new PublicError_("OPERATION_EXPIRED", "미처리 저장 요청이 만료되었거나 기기 시각이 잘못되었습니다. 최신 상태에서 다시 저장해 주세요.");
  }
  return { id: id, hash: hash, actor: member.userId, gym: member.gymCode, sheet: sheet, receipt: receipt };
}
function atomicRows_(matrix) {
  return matrix.map(function(row) { return { values: row.map(function(value) {
    if (typeof value === "number") return { userEnteredValue: { numberValue: value } };
    const text = String(value === null || value === undefined ? "" : value);
    if (text.length > 45000) throw new PublicError_("CELL_TOO_LARGE", "전략 데이터가 셀 저장 한도를 초과했습니다.");
    return { userEnteredValue: { stringValue: text } };
  }) }; });
}
function atomicUpdateCells_(sheet, row, column, matrix) {
  return { updateCells: { start: { sheetId: sheet.getSheetId(), rowIndex: row - 1, columnIndex: column - 1 }, rows: atomicRows_(matrix), fields: "userEnteredValue" } };
}
// One bounded ledger; old single-entry intent remains readable and globally blocking.
function pendingAtomics_() {
  const raw = scriptProps_().getProperty(PMEX_PENDING_ATOMIC_KEY);
  if (!raw) return [];
  let value;
  try { value = JSON.parse(raw); } catch (_) {}
  const list = value && value.version === 2 ? value.operations : value ? [value] : null;
  if (!Array.isArray(list) || !list.length || list.length > 8) throw pendingCorrupt_();
  const ids = {};
  list.forEach(function(p) {
    if (!p || !p.id || !p.actor || !p.gym || !p.hash || ids[p.id] || (p.kind === "strategy" && p.effects)) throw pendingCorrupt_();
    ids[p.id] = true;
  });
  return list;
}
function pendingCorrupt_() { return new PublicError_("TX_PENDING", "저장 확인 정보가 손상되어 소유자 확인이 필요합니다.", { operationState: "unknown" }); }
function pendingAtomic_() { return pendingAtomics_()[0] || null; }
function encodePendingAtomics_(list) {
  const encoded = JSON.stringify(list.length === 1 ? list[0] : { version: 2, operations: list });
  if (list.length > 8 || encoded.length > 8000) throw new PublicError_("TX_CAPACITY", "확인 대기 중인 저장이 많습니다. 소유자가 저장 상태를 확인해야 합니다.", { operationState: "not_committed" });
  return encoded;
}
function persistPendingAtomics_(list) {
  const props = scriptProps_();
  if (!list.length) { props.deleteProperty(PMEX_PENDING_ATOMIC_KEY); return; }
  props.setProperty(PMEX_PENDING_ATOMIC_KEY, encodePendingAtomics_(list));
}
function removePendingAtomic_(id) { persistPendingAtomics_(pendingAtomics_().filter(function(p) { return p.id !== id; })); }
function finishAtomic_(pending) {
  // Version effects and the shrunken pending ledger go out in one setProperties call.
  const updates = {};
  if (pending.effects) {
    Object.keys(pending.effects).forEach(function(key) {
      if (!/^(AUTH_VERSION_(USER|GYM_ADMIN)_|GYM_DATA_VERSION_|TIER_DATA_VERSION$)/.test(key) || typeof pending.effects[key] !== "string") throw pendingCorrupt_();
      updates[key] = pending.effects[key];
    });
    // A structural tier change replaces any vote-scheduled version.
    if (updates.TIER_DATA_VERSION) {
      updates.TIER_PUBLISH_AT = "0";
      if (PMEX_REQUEST_CONTEXT) PMEX_REQUEST_CONTEXT.tierVersion = null;
    }
  } else updates["GYM_DATA_VERSION_" + pending.gym] = String(Date.now()) + "_" + Utilities.getUuid().substring(0, 6);
  // Never erase another gym's unresolved request.
  const remaining = pendingAtomics_().filter(function(p) { return p.id !== pending.id; });
  const props = scriptProps_();
  if (remaining.length) {
    updates[PMEX_PENDING_ATOMIC_KEY] = encodePendingAtomics_(remaining);
    props.setProperties(updates);
  } else {
    // Effects first: a crash in between leaves the intent in place and it is re-applied.
    props.setProperties(updates);
    props.deleteProperty(PMEX_PENDING_ATOMIC_KEY);
  }
}
function pendingAffects_(pending, gymScope) {
  return !gymScope || pending.kind !== "strategy" || pending.gym === gymScope;
}
function assertNoPendingAtomic_(gymScope) {
  const relevant = pendingAtomics_().filter(function(p) { return pendingAffects_(p, gymScope); });
  if (!relevant.length) return;
  const unresolved = [];
  relevant.forEach(function(pending) {
    let row;
    try { row = findStrategyReceipt_(operationLog_(SpreadsheetApp.getActiveSpreadsheet()), pending.id); }
    catch (_) { throw new PublicError_("TX_PENDING", "이전 저장 이력을 읽을 수 없습니다. 소유자 확인이 필요합니다.", { operationState: "unknown" }); }
    if (row && String(row[1]) === pending.actor && String(row[2]) === pending.gym && String(row[3]) === pending.hash) finishAtomic_(pending);
    else unresolved.push(pending);
  });
  if (unresolved.length) throw new PublicError_("TX_PENDING", gymScope ? "이 체육관에 영향을 주는 이전 저장 결과를 확인 중입니다. 잠시 후 다시 확인해 주세요." : "행 이동·회원 변경 전에 미확인 저장을 먼저 확인해야 합니다. 소유자에게 문의해 주세요.", { operationState: "unknown", retryAfterSeconds: 5 });
}
function atomicRequestGym_(payload, action) {
  // Membership/unknown actions may move rows or touch multiple gyms: no scoped bypass.
  const scoped = ["getGymData", "getTierList", "getMyVote", "submitVote", "updateRoster", "updateProfile", "resetPin", "submitOpinion", "deleteOpinion", "verifyAdminPin", "updateNotice", "changeAdminPin", "getStrategyData", "batchStrategyUpdate", "adminCancelPosition", "applyPosition", "cancelPosition", "updateMemberTickets"];
  if (action === "login") return normalizeGymCode_(payload.gymCode) || null;
  if (scoped.indexOf(action) < 0) return null;
  const access = verifySignedToken_(payload.accessToken, "member_access");
  const auth = access.ok ? access : verifySignedToken_(payload.refreshToken, "member_refresh");
  return auth.ok ? normalizeGymCode_(auth.claims.gymCode) : null;
}
function guardAtomicRequest_(payload, action) {
  const list = pendingAtomics_();
  if (!list.length) return;
  const scope = payload ? atomicRequestGym_(payload, action) : null;
  if (!list.some(function(p) { return pendingAffects_(p, scope); })) return;
  const lock = scriptLock_();
  if (!lock.tryLock(PMEX_CONFIG.STRATEGY_LOCK_MS)) throw busyError_();
  try { assertNoPendingAtomic_(scope); } finally { lock.releaseLock(); }
}

// Admission control for this app's REST writes, under the same ScriptLock.
// Counts attempted writes conservatively, including explicit remote rejection.
function atomicWriteWindow_() {
  const raw = scriptProps_().getProperty("PMEX_ATOMIC_WRITE_WINDOW");
  let value;
  try { value = raw ? JSON.parse(raw) : { at: [], blockedUntil: 0 }; } catch (_) {}
  if (!value || !Array.isArray(value.at) || value.at.length > 45 || !Number.isFinite(value.blockedUntil) || value.at.some(function(t) { return !Number.isFinite(t); })) throw new PublicError_("TX_THROTTLED", "서버 저장 대기 정보를 확인해야 합니다.", { operationState: "not_committed", retryAfterSeconds: 60 });
  value.at = value.at.filter(function(t) { return t > Date.now() - 60000; });
  return value;
}
// Returns the admitted window as JSON; the caller stores it together with the pending intent.
function admitAtomicWrite_() {
  const window = atomicWriteWindow_(), now = Date.now();
  const retryAt = Math.max(window.blockedUntil, window.at.length >= 45 ? Math.min.apply(null, window.at) + 60000 : 0);
  if (retryAt > now) throw new PublicError_("TX_THROTTLED", "저장 요청이 몰려 잠시 대기합니다. 대기 후 다시 저장해 주세요.", { operationState: "not_committed", retryAfterSeconds: Math.max(1, Math.ceil((retryAt - now) / 1000)) });
  window.at.push(now);
  return JSON.stringify(window);
}
function pauseAtomicWrites_() {
  const window = atomicWriteWindow_();
  window.blockedUntil = Math.max(window.blockedUntil, Date.now() + 60000);
  scriptProps_().setProperty("PMEX_ATOMIC_WRITE_WINDOW", JSON.stringify(window));
}
function commitStrategyOperation_(ss, operation, writes, receipt) {
  writes.push({ appendCells: { sheetId: operation.sheet.getSheetId(), rows: atomicRows_([[
    operation.id, operation.actor, operation.gym, operation.hash, new Date().toISOString(), JSON.stringify(receipt)
  ]]), fields: "userEnteredValue" } });
  const body = JSON.stringify({ requests: writes, includeSpreadsheetInResponse: false });
  if (body.length > 1500000) throw new PublicError_("BATCH_TOO_LARGE", "저장할 데이터가 너무 많습니다.");
  const pending = { id: operation.id, actor: operation.actor, gym: operation.gym, hash: operation.hash, startedAt: new Date().toISOString() };
  if (operation.effects) pending.effects = operation.effects;
  if (operation.kind === "strategy" && !operation.effects) pending.kind = "strategy";
  const props = scriptProps_();
  // This intent is durable BEFORE contacting Sheets. CacheService eviction is irrelevant.
  const token = ScriptApp.getOAuthToken();
  SpreadsheetApp.flush();
  const waiting = pendingAtomics_();
  if (waiting.some(function(p) { return pendingAffects_(p, pending.kind === "strategy" ? pending.gym : null); })) throw pendingCorrupt_();
  if (waiting.length >= 8) throw new PublicError_("TX_CAPACITY", "확인 대기 중인 저장이 많습니다. 소유자가 저장 상태를 확인해야 합니다.", { operationState: "not_committed" });
  // Admission window and the durable intent in one property write, before contacting Sheets.
  const admitted = {};
  admitted.PMEX_ATOMIC_WRITE_WINDOW = admitAtomicWrite_();
  admitted[PMEX_PENDING_ATOMIC_KEY] = encodePendingAtomics_(waiting.concat([pending]));
  props.setProperties(admitted);
  try {
    const response = timedFetch_("https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(ss.getId()) + ":batchUpdate", {
      method: "post", contentType: "application/json", headers: { Authorization: "Bearer " + token }, payload: body, muteHttpExceptions: true
    });
    const status = response.getResponseCode();
    if (status >= 200 && status < 300) { finishAtomic_(pending); return; }
    if ([400, 401, 403, 404, 413, 429].indexOf(status) >= 0) {
      // Explicit rejection: Sheets applied none of the requested cells.
      removePendingAtomic_(pending.id);
      if (status === 429) pauseAtomicWrites_();
      throw new PublicError_("TX_REJECTED", status === 429 ? "저장 한도에 도달했습니다. 1분 후 같은 요청을 다시 저장해 주세요." : "일괄 저장이 거절되었습니다. 소유자가 Sheets API 설정과 데이터 구조를 확인해야 합니다.", { operationState: "not_committed", retryAfterSeconds: status === 429 ? 60 : 0 });
    }
    throw new Error("Uncertain Sheets response");
  } catch (error) {
    if (error && error.isPublicError && error.code === "TX_REJECTED") throw error;
    // A timeout may have committed everything. Resolve only from a durable receipt.
    // NEVER retry the remote write, clear intent by elapsed time, or roll back old values.
    throw new PublicError_("TX_PENDING", "저장 결과가 아직 확인되지 않았습니다. 같은 저장을 다시 눌러 결과를 확인해 주세요.", { operationState: "unknown" });
  }
}

// Owner diagnostics do not discard unresolved intent, even when no receipt is visible.
function inspectPendingStrategyCommit() {
  const lock = scriptLock_();
  if (!lock.tryLock(5000)) throw busyError_();
  try {
    const before = pendingAtomics_();
    if (!before.length) return { pending: false, operations: [] };
    try { assertNoPendingAtomic_(); } catch (error) { if (!error || error.code !== "TX_PENDING") throw error; }
    const remaining = pendingAtomics_();
    const operations = remaining.map(function(p) {
      let visible = null;
      try { visible = !!findStrategyReceipt_(operationLog_(SpreadsheetApp.getActiveSpreadsheet()), p.id); } catch (_) {}
      return { operationId: p.id, gymCode: p.gym, scope: p.kind === "strategy" ? "gym" : "global", startedAt: p.startedAt, receiptVisible: visible };
    });
    return { pending: remaining.length > 0, operations: operations, receiptVisible: operations.length === 1 ? operations[0].receiptVisible : undefined, requiresOwnerInvestigation: remaining.length > 0 };
  } finally { lock.releaseLock(); }
}

// Optional daily owner trigger. Keep seven days of receipts; unseen operations
// older than 24 hours are rejected, so removal cannot make an old ID executable.
function pruneCommittedStrategyOperations() {
  const lock = scriptLock_();
  if (!lock.tryLock(5000)) throw busyError_();
  try {
    assertNoPendingAtomic_();
    const sheet = operationLog_(SpreadsheetApp.getActiveSpreadsheet());
    const rows = sheet.getRange(1, 1, sheet.getLastRow(), 5).getValues();
    let removed = 0;
    const deleteRows = [];
    for (let index = rows.length - 1; index >= 1; index--) {
      const match = /^OP-(\d{13})-/.exec(String(rows[index][0]));
      const committed = cleanupTimestamp_(rows[index][4]);
      if (match && committed !== null && committed < Date.now() - 7 * 86400000 && Number(match[1]) < Date.now() - 7 * 86400000) {
        deleteRows.push(index + 1); removed++;
      }
    }
    // Descending contiguous runs: one service call per run, not per receipt.
    for (let i = 0; i < deleteRows.length;) {
      let j = i + 1;
      while (j < deleteRows.length && deleteRows[j] === deleteRows[j - 1] - 1) j++;
      sheet.deleteRows(deleteRows[j - 1], j - i); i = j;
    }
    return { removed: removed };
  } finally { lock.releaseLock(); }
}

function handleAdminCancelPosition(payload) {
  payload.actions = [{ action: "CANCEL", round: payload.round, typeKey: payload.typeKey, posKey: payload.posKey, userId: payload.targetUserId }];
  return handleBatchStrategyUpdate(payload);
}
function handleApplyPosition(payload) {
  payload.actions = [{
    action: "APPLY", round: payload.round, typeKey: payload.typeKey, posKey: payload.posKey,
    userId: payload.userId, tickets: payload.ticketsPlanned || payload.tickets || 1,
    isConflictConfirm: !!payload.isConflictConfirm
  }];
  return handleBatchStrategyUpdate(payload);
}
function handleCancelPosition(payload) {
  payload.actions = [{ action: "CANCEL", round: payload.round, typeKey: payload.typeKey, posKey: payload.posKey, userId: payload.userId }];
  return handleBatchStrategyUpdate(payload);
}

function handleUpdateMemberTickets(payload) {
  const member = PMEX_REQUEST_CONTEXT.member;
  const targetUserId = validateUserId_(payload.targetUserId);
  if (targetUserId !== member.userId) requireAdmin_(payload, "tickets");
  const usedTickets = validateInteger_(payload.usedTickets, 0, 999, "사용 티켓");
  validateBattleRulesVersion_(payload);
  const issuedLimit = getIssuedTicketLimit_();
  if (issuedLimit !== null && usedTickets > issuedLimit) throw new PublicError_("TICKET_LIMIT", "현재 지급된 티켓보다 큰 값으로 수정할 수 없습니다.");
  const lock = scriptLock_();
  if (!lock.tryLock(PMEX_CONFIG.STRATEGY_LOCK_MS)) throw busyError_();
  try {
    assertNoPendingAtomic_(member.gymCode);
    const data = member.sheet.getDataRange().getValues();
    const h = headerMap_(data[0]);
    const actor = data.slice(1).find(function(row) { return String(row[h.User_ID]) === member.userId; });
    if (!actor || normalizeGymCode_(actor[h.GYM_Code]) !== member.gymCode) throw new PublicError_("AUTH_INVALID", "소속 정보가 변경되었습니다. 다시 로그인해 주세요.");
    if (member.authVersion !== undefined && String(member.authVersion) !== String(getAuthVersion_("USER", member.userId))) throw new PublicError_("AUTH_INVALID", "회원 인증 정보가 변경되었습니다.");
    if (targetUserId !== member.userId) requireAdmin_(payload, "tickets");
    let targetRow = -1;
    for (let i = 1; i < data.length; i++) {
      if (String(data[i][h.User_ID]) === targetUserId && normalizeGymCode_(data[i][h.GYM_Code]) === member.gymCode) { targetRow = i + 1; break; }
    }
    if (targetRow < 0) throw new PublicError_("MEMBER_NOT_FOUND", "대상 멤버를 찾을 수 없습니다.");
    member.sheet.getRange(targetRow, h.Used_Tickets + 1).setValue(usedTickets);
    bumpGymDataVersion_(member.gymCode);
    return createResponse(true, "티켓 수량이 수정되었습니다.", {
      targetUserId: targetUserId, usedTickets: usedTickets, dataVersion: getGymDataVersion_(member.gymCode)
    });
  } finally {
    releaseSheetWriteLock_(lock);
  }
}

// Event configuration is read once per request; URL mode shares a short ScriptCache.
// Only the script owner can edit these settings; request payloads are never used.
function getServerBattleConfig_() {
  if (PMEX_REQUEST_CONTEXT && PMEX_REQUEST_CONTEXT.battleConfig) return PMEX_REQUEST_CONTEXT.battleConfig;
  const props = scriptProps_();
  const configUrl = String(props.getProperty("BATTLE_CONFIG_URL") || "").trim();
  if (configUrl) {
    const config = readBattleConfigUrl_(configUrl);
    if (PMEX_REQUEST_CONTEXT) PMEX_REQUEST_CONTEXT.battleConfig = config;
    return config;
  }
  const raw = props.getProperty("BATTLE_CONFIG_JSON");
  let source;
  try {
    source = raw ? JSON.parse(raw) : JSON.parse(JSON.stringify(PMEX_DEFAULT_BATTLE_CONFIG));
    if (!raw) {
      const start = props.getProperty("BATTLE_START_DATE"), end = props.getProperty("BATTLE_END_DATE");
      const round = props.getProperty("BATTLE_CURRENT_ROUND");
      if (start !== null) source.startDate = start;
      if (end !== null) source.endDate = end;
      if (round !== null) source.currentRound = Number(round);
    }
    const config = validateBattleConfig_(source);
    if (PMEX_REQUEST_CONTEXT) PMEX_REQUEST_CONTEXT.battleConfig = config;
    return config;
  } catch (_) { throw new PublicError_("BATTLE_CONFIG_INVALID", "서버 배틀 설정을 확인할 수 없습니다. 앱 소유자에게 문의해 주세요."); }
}
// The URL comes only from owner-managed Script Properties, never a client request.
function battleConfigUrlCacheKey_(url) { return "PMEX_BATTLE_URL_V1_" + hashIdentifier_(url); }
function readBattleConfigUrl_(url, forceRefresh) {
  if (url.length > 2048 || !/^https:\/\/[^\s/@?#]+\/[^\s#]*$/i.test(url) || /[\r\n]/.test(url)) {
    throw new PublicError_("BATTLE_CONFIG_URL_INVALID", "BATTLE_CONFIG_URL에 공개 HTTPS JSON 주소를 설정해 주세요.");
  }
  let cache;
  try { cache = CacheService.getScriptCache(); } catch (_) {}
  const key = battleConfigUrlCacheKey_(url);
  let cached;
  try { if (!forceRefresh) cached = JSON.parse(cache.get(key) || "null"); } catch (_) {}
  if (cached && Number(cached.until) > Date.now()) {
    if (cached.error) throw new PublicError_("BATTLE_CONFIG_FETCH_FAILED", "배틀 JSON을 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.");
    try { return validateBattleConfig_(cached.config); } catch (_) {}
  }
  try {
    // Rotate the URL to reduce stale CDN responses; owner refresh uses a unique timestamp.
    const fetchUrl = url + (url.indexOf("?") >= 0 ? "&" : "?") + "pmex_config=" + (forceRefresh ? Date.now() : Math.floor(Date.now() / 60000));
    const response = timedFetch_(fetchUrl, { method: "get", followRedirects: false, muteHttpExceptions: true });
    if (response.getResponseCode() !== 200) throw new Error("Config HTTP error");
    const raw = response.getContentText();
    if (raw.length > 50000) throw new Error("Config too large");
    const config = validateBattleConfig_(JSON.parse(raw));
    const ttl = PMEX_CONFIG.BATTLE_CONFIG_CACHE_SECONDS;
    try {
      cache.put(key, JSON.stringify({ until: Date.now() + ttl * 1000, config: config }), ttl);
      cache.put(key + "_LAST", JSON.stringify(config), PMEX_CONFIG.BATTLE_CONFIG_STALE_SECONDS);
    } catch (_) {}
    return config;
  } catch (_) {
    // A brief outage of the config host must not reject every save: keep serving the last
    // config this script fetched successfully (at most BATTLE_CONFIG_STALE_SECONDS old) and
    // try the URL again in a minute. An owner refresh never falls back.
    if (!forceRefresh) {
      let last = null;
      try { last = validateBattleConfig_(JSON.parse(cache.get(key + "_LAST") || "null")); } catch (_) { last = null; }
      if (last) {
        try { cache.put(key, JSON.stringify({ until: Date.now() + 60000, config: last, stale: true }), 60); } catch (_) {}
        return last;
      }
    }
    // No known-good config: do not guess a season. A short failure cache avoids retrying
    // the host on every subsequent app request.
    try { cache.put(key, JSON.stringify({ until: Date.now() + 15000, error: true }), 15); } catch (_) {}
    throw new PublicError_("BATTLE_CONFIG_FETCH_FAILED", "배틀 JSON을 불러오지 못했습니다. 파일 주소와 JSON 내용을 확인해 주세요.");
  }
}
function refreshBattleConfigFromUrl() {
  const url = String(scriptProps_().getProperty("BATTLE_CONFIG_URL") || "").trim();
  if (!url) throw new PublicError_("BATTLE_CONFIG_URL_INVALID", "BATTLE_CONFIG_URL을 먼저 설정해 주세요.");
  try { CacheService.getScriptCache().remove(battleConfigUrlCacheKey_(url)); } catch (_) {}
  if (PMEX_REQUEST_CONTEXT) { delete PMEX_REQUEST_CONTEXT.battleConfig; delete PMEX_REQUEST_CONTEXT.battleRulesVersion; }
  const config = readBattleConfigUrl_(url, true);
  if (PMEX_REQUEST_CONTEXT) PMEX_REQUEST_CONTEXT.battleConfig = config;
  const result = { ok: true, source: "url", config: config, version: getBattleRulesVersion_() };
  console.log(JSON.stringify(result));
  return result;
}

function validateBattleConfig_(source) {
  if (!source || Array.isArray(source) || typeof source !== "object" || typeof source.isActive !== "boolean") throw new Error("Invalid config");
  const date = function(value) {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("Invalid date");
    const parsed = new Date(value + "T00:00:00.000Z");
    if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new Error("Invalid calendar date");
    return value;
  };
  const start = date(source.startDate), end = date(source.endDate);
  if (end <= start) throw new Error("Invalid event interval");
  if (!Array.isArray(source.types) || !source.types.length || source.types.length > 18 || source.types.some(function(type) { return PMEX_TYPE_KEYS.indexOf(type) < 0; }) || new Set(source.types).size !== source.types.length) throw new Error("Invalid types");
  const round = source.currentRound === undefined ? 1 : source.currentRound;
  if (!Number.isInteger(round) || round < 1 || round > 20) throw new Error("Invalid round");
  const jokers = source.jokerPicks === undefined ? [] : source.jokerPicks;
  if (!Array.isArray(jokers) || jokers.length > 100) throw new Error("Invalid jokers");
  const safeJokers = jokers.map(function(item) {
    if (!item || !/^C\d{3}$/.test(item.charCode) || (item.type !== "ALL" && PMEX_TYPE_KEYS.indexOf(item.type) < 0)) throw new Error("Invalid joker");
    const output = { charCode: item.charCode, type: item.type };
    if (item.round !== undefined) {
      if (!Array.isArray(item.round) || !item.round.length || item.round.some(function(r) { return !Number.isInteger(r) || r < 1 || r > 20; })) throw new Error("Invalid joker round");
      output.round = Array.from(new Set(item.round));
    }
    return output;
  });
  return { isActive: source.isActive, seasonName: safeDisplayText_(source.seasonName || "진행중인 체육관 배틀", 60), startDate: start, endDate: end, currentRound: round, types: source.types.slice(), jokerPicks: safeJokers };
}
function getBattleRulesVersion_() {
  if (PMEX_REQUEST_CONTEXT && PMEX_REQUEST_CONTEXT.battleRulesVersion) return PMEX_REQUEST_CONTEXT.battleRulesVersion;
  const version = bytesToHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, stableOperationJson_(getServerBattleConfig_()), Utilities.Charset.UTF_8));
  if (PMEX_REQUEST_CONTEXT) PMEX_REQUEST_CONTEXT.battleRulesVersion = version;
  return version;
}
function validateBattleRulesVersion_(payload) {
  // Older persisted requests have no version; retain receipt compatibility.
  if (payload.battleRulesVersion !== undefined && payload.battleRulesVersion !== getBattleRulesVersion_()) throw new PublicError_("BATTLE_RULES_CHANGED", "배틀 설정이 변경되었습니다. 새 설정과 대기 중인 변경을 확인한 뒤 다시 저장해 주세요.");
}
function inspectBattleRules() {
  // Owner-only editor helper, deliberately not present in doPost routes.
  const config = getServerBattleConfig_();
  return { config: config, issuedTickets: getIssuedTicketLimit_(), serverNow: new Date().toISOString() };
}
function getIssuedTicketLimit_() {
  const config = getServerBattleConfig_();
  const start = new Date(config.startDate + "T15:00:00+09:00").getTime();
  const end = new Date(config.endDate + "T15:00:00+09:00").getTime() - 1;
  const now = Date.now();
  if (now < start) return 0;
  return 12 + Math.floor((Math.min(now, end) - start) / 86400000) * 3;
}
function getActualStrategyRound_(strategy, initialRound) {
  let round = initialRound;
  while (round < 20 && strategy[round] && strategy[round].isRoundAllCleared === true) round++;
  return round;
}
function isMainDpsMember_(typeData, userId) {
  const users = typeData.positions && typeData.positions.MainDPS;
  return !!userId && Array.isArray(users) && users.some(function(user) { return String(user.userId) === String(userId); });
}

function strategyRowToMap_(row) {
  const result = {};
  if (!row) return result;
  for (let round = 1; round <= 20; round++) result[round] = sanitizeStrategyRoundForOutput_(parseJsonObject_(row[round + 1]));
  return result;
}
function sanitizeStrategyRoundForOutput_(roundData) {
  const source = roundData && !Array.isArray(roundData) && typeof roundData === "object" ? roundData : {};
  const output = {};
  if (source.isRoundAllCleared === true) output.isRoundAllCleared = true;
  Object.keys(source).forEach(function(typeKey) {
    if (PMEX_TYPE_KEYS.indexOf(typeKey) === -1) return;
    const input = source[typeKey];
    if (!input || Array.isArray(input) || typeof input !== "object") return;
    const hpSource = Array.isArray(input.bossHP) ? input.bossHP : input.boss;
    const typeData = {
      positions: {},
      bossHP: Array.isArray(hpSource) && hpSource.length === 3
        ? hpSource.map(function(value) { return clampInteger_(value, 0, 100, 100); })
        : [100, 100, 100]
    };
    const positions = input.positions && !Array.isArray(input.positions) && typeof input.positions === "object" ? input.positions : {};
    Object.keys(positions).forEach(function(posKey) {
      if (!/^(DeBuffer|MainDPS|SubDPS_\d{1,2})$/.test(posKey)) return;
      const users = Array.isArray(positions[posKey]) ? positions[posKey] : [];
      typeData.positions[posKey] = users.slice(0, 5).map(function(user) {
        if (!user || Array.isArray(user) || typeof user !== "object") return null;
        const userId = String(user.userId || "").trim();
        if (!/^U-[A-Z0-9]{6,20}$/.test(userId)) return null;
        const safeUser = {
          userId: userId,
          name: safeDisplayText_(user.name || "", 12),
          tickets: clampInteger_(user.tickets, 1, 3, 1),
          status: ["", "req", "done"].indexOf(String(user.status || "")) >= 0 ? String(user.status || "") : "",
          hasRecorded: user.hasRecorded === true
        };
        if (Array.isArray(user.dealtDamage) && user.dealtDamage.length === 3) {
          safeUser.dealtDamage = user.dealtDamage.map(function(value) { return clampInteger_(value, 0, 100, 0); });
        }
        const userDebuff = sanitizeDebuffData_(user.debuffData);
        if (hasSanitizedDebuff_(userDebuff)) safeUser.debuffData = userDebuff;
        return safeUser;
      }).filter(function(user) { return !!user; });
    });
    const debuffData = sanitizeDebuffData_(input.debuffData);
    if (hasSanitizedDebuff_(debuffData)) typeData.debuffData = debuffData;
    const debuffReqData = sanitizeDebuffData_(input.debuffReqData);
    if (hasSanitizedDebuff_(debuffReqData)) {
      typeData.debuffReqData = debuffReqData;
      const reqUserId = String(input.debuffReqUserId || "").trim();
      if (/^U-[A-Z0-9]{6,20}$/.test(reqUserId)) typeData.debuffReqUserId = reqUserId;
      typeData.debuffReqUserName = safeDisplayText_(input.debuffReqUserName || "", 12);
      typeData.isMainDpsReq = isMainDpsMember_(typeData, typeData.debuffReqUserId);
    }
    recalculateTypeFlags_(typeData);
    output[typeKey] = typeData;
  });
  return output;
}
function hasSanitizedDebuff_(data) {
  return !!(data && ((Array.isArray(data.status) && data.status.length) || (Array.isArray(data.breaks) && data.breaks.length) || Object.keys(data.rebuff || {}).length || Object.keys(data.stats || {}).length));
}
function recalculateTypeFlags_(typeData) {
  let conflict = false;
  Object.keys(typeData.positions || {}).forEach(function(key) {
    const list = Array.isArray(typeData.positions[key]) ? typeData.positions[key] : [];
    if (list.length > 1) conflict = true;
  });
  const done = sanitizeDebuffData_(typeData.debuffData || {});
  typeData.hasConflict = conflict;
  typeData.hasOrderDone = done.status.length > 0 || Object.keys(done.rebuff).length > 0 || Object.keys(done.stats).length > 0 || done.breaks.length > 0;
  typeData.hasOrderReq = hasSanitizedDebuff_(typeData.debuffReqData) && !typeData.hasOrderDone;
  if (typeData.debuffReqData) typeData.isMainDpsReq = isMainDpsMember_(typeData, typeData.debuffReqUserId);
}
function canMarkRoundCleared_(roundData, requiredTypes) {
  const types = requiredTypes || getServerBattleConfig_().types;
  return types.length > 0 && types.every(function(key) {
    const hp = roundData[key] && roundData[key].bossHP;
    return Array.isArray(hp) && hp.length === 3 && hp.every(function(value) { return value === 0; });
  });
}

function sanitizeDebuffData_(input) {
  input = input && typeof input === "object" ? input : {};
  const status = [];
  const breaks = [];
  (Array.isArray(input.status) ? input.status : []).forEach(function(value) {
    const key = cleanKey_(value, 30);
    if (PMEX_DEBUFF_KEYS.status.indexOf(key) >= 0 && status.indexOf(key) < 0) status.push(key);
  });
  (Array.isArray(input.breaks) ? input.breaks : []).forEach(function(value) {
    const key = cleanKey_(value, 30);
    if (PMEX_DEBUFF_KEYS.breaks.indexOf(key) >= 0 && breaks.indexOf(key) < 0) breaks.push(key);
  });
  const rebuff = {};
  const stats = {};
  Object.keys(input.rebuff || {}).slice(0, 30).forEach(function(key) {
    const clean = cleanKey_(key, 30);
    const value = clampInteger_(input.rebuff[key], 0, 3, 0);
    if (PMEX_DEBUFF_KEYS.rebuff.indexOf(clean) >= 0 && value > 0) rebuff[clean] = value;
  });
  Object.keys(input.stats || {}).slice(0, 30).forEach(function(key) {
    const clean = cleanKey_(key, 30);
    const max = clean === "critical" ? 3 : 6;
    const value = clampInteger_(input.stats[key], 0, max, 0);
    if (PMEX_DEBUFF_KEYS.stats.indexOf(clean) >= 0 && value > 0) stats[clean] = value;
  });
  return { status: status, rebuff: rebuff, stats: stats, breaks: breaks };
}

// Backups and cleanup ---------------------------------------------------------

function autoBackupRegular() {
  const result = executeBackup_("backups", 14, "");
  runMaintenanceIfOverdue_(PMEX_USAGE.MAINTENANCE_HOURS);
  return result;
}
function triggerEmergencyBackup() { return executeBackup_("backups/emergency", 10, "[긴급_백업] "); }
function executeBackup_(subPath, maxKeep, prefix) {
  let root = getOrCreateFolder_(DriveApp.getRootFolder(), PMEX_BACKUP_ROOT_FOLDER);
  let target = root;
  String(subPath).split("/").forEach(function(name) { target = getOrCreateFolder_(target, name); });
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const stamp = Utilities.formatDate(new Date(), "GMT+9", "yyyyMMdd_HHmm");
  DriveApp.getFileById(ss.getId()).makeCopy(prefix + "PMEX_DB_" + stamp, target);
  cleanupBackups_(target, maxKeep);
  scriptProps_().setProperty("LAST_REGULAR_BACKUP_AT", new Date().toISOString());
  return true;
}
function getOrCreateFolder_(parent, name) {
  const iterator = parent.getFoldersByName(name);
  return iterator.hasNext() ? iterator.next() : parent.createFolder(name);
}
function cleanupBackups_(folder, maxKeep) {
  const iterator = folder.getFiles();
  const files = [];
  while (iterator.hasNext()) {
    const file = iterator.next();
    files.push({ file: file, created: file.getDateCreated().getTime() });
  }
  files.sort(function(a, b) { return b.created - a.created; });
  for (let i = maxKeep; i < files.length; i++) files[i].file.setTrashed(true);
}

function runAutomatedCleanup() {
  const result = runAutomatedCleanupLocked_();
  runMaintenanceIfOverdue_(PMEX_USAGE.MAINTENANCE_HOURS);
  return result;
}
function runAutomatedCleanupLocked_() {
  if (!hasRecentBackup_()) throw new Error("Automated cleanup stopped: no backup within the last 7 days.");
  const lock = scriptLock_();
  if (!lock.tryLock(5000)) throw new Error("Automated cleanup skipped: database is busy.");
  try {
    assertNoPendingAtomic_();
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const gymSheet = requireSheet_(ss, "Gym_List");
    const memberSheet = requireSheet_(ss, "Member_DB");
    const strategySheet = requireSheet_(ss, "Strategy_DB");
    const gymData = gymSheet.getDataRange().getValues();
    const memberData = memberSheet.getDataRange().getValues();
    const strategyData = strategySheet.getDataRange().getValues();
    const mh = headerMap_(memberData[0]);
    const now = Date.now();
    const plan = buildAutomatedCleanupPlan_(gymData, memberData, strategyData, now);
    // Only changed rows are written; unrelated members and identifiers stay intact.
    writeCleanupMemberColumn_(memberSheet, plan.membersToDetach, mh.GYM_Code + 1, function() { return "GYM-0000"; });
    writeCleanupMemberColumn_(memberSheet, plan.membersToDetach, mh.Left_At + 1, function() { return new Date(now).toISOString(); });
    if (mh.Prev_Gym !== undefined) writeCleanupMemberColumn_(memberSheet, plan.membersToDetach, mh.Prev_Gym + 1, function(item) { return item.gymCode ? prevGymLabel_(item.gymCode, item.gymName, "closed") : ""; });
    plan.membersToDetach.forEach(function(item) { bumpAuthVersion_("USER", item.userId); });
    plan.strategyRows.slice().reverse().forEach(function(row) { strategySheet.deleteRow(row); });
    plan.gymRows.slice().reverse().forEach(function(row) { gymSheet.deleteRow(row); });
    if (plan.usersToDelete.length) {
      preserveDeletedVotes_(plan.usersToDelete.map(function(item) { return item.userId; }));
      plan.usersToDelete.slice().reverse().forEach(function(item) {
        memberSheet.deleteRow(item.rowIndex);
        bumpAuthVersion_("USER", item.userId);
      });
    }
    plan.expiredGymCodes.forEach(function(code) {
      bumpAuthVersion_("GYM_ADMIN", code);
      bumpGymDataVersion_(code);
    });
    if (plan.membersToDetach.length || plan.usersToDelete.length) bumpGymDataVersion_("GYM-0000");
    return { expiredGyms: plan.expiredGymCodes.length, deletedMembers: plan.usersToDelete.length, detachedMembers: plan.membersToDetach.length };
  } finally { releaseSheetWriteLock_(lock); }
}
function hasRecentBackup_() {
  const value = scriptProps_().getProperty("LAST_REGULAR_BACKUP_AT");
  const time = cleanupTimestamp_(value);
  return time !== null && time <= Date.now() && time > Date.now() - 7 * 86400000;
}

// Owner/editor-only preview: reads the same data and selection logic, never writes.
function previewAutomatedCleanup() {
  const lock = scriptLock_();
  if (!lock.tryLock(5000)) throw new Error("Cleanup preview skipped: database is busy.");
  try {
    assertNoPendingAtomic_();
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const plan = buildAutomatedCleanupPlan_(
      requireSheet_(ss, "Gym_List").getDataRange().getValues(),
      requireSheet_(ss, "Member_DB").getDataRange().getValues(),
      requireSheet_(ss, "Strategy_DB").getDataRange().getValues(), Date.now());
    return { backupReady: hasRecentBackup_(), plan: plan };
  } finally { lock.releaseLock(); }
}

// ---- Owner maintenance (run from the Apps Script editor; never reachable from the web app) ----
// 1) Legacy plaintext PINs ("P_xxxx") -> PH1 hashes. Logins keep working with the same PIN.
function previewLegacyPins() { return migrateLegacyPins_(true); }
function migrateLegacyPins() { return migrateLegacyPins_(false); }
function migrateLegacyPins_(dryRun) {
  const lock = scriptLock_();
  if (!lock.tryLock(5000)) throw new Error("Legacy PIN migration skipped: database is busy.");
  try {
    assertNoPendingAtomic_();
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const result = { dryRun: dryRun, gyms: [], members: [] };
    [["Gym_List", "Admin_PIN", "admin", "GYM_Code", "gyms"], ["Member_DB", "PIN", "member", "User_ID", "members"]].forEach(function(spec) {
      const sheet = requireSheet_(ss, spec[0]);
      const data = sheet.getDataRange().getValues();
      const h = headerMap_(data[0]);
      const col = h[spec[1]];
      if (!Number.isInteger(col)) throw new Error("Missing column " + spec[0] + "." + spec[1]);
      const values = data.slice(1).map(function(row) { return [row[col]]; });
      let changed = false;
      values.forEach(function(cell, index) {
        const stored = String(cell[0] == null ? "" : cell[0]);
        if (!stored || isPinHash_(stored) || stored.indexOf("PH1$") === 0) return;
        if (normalizePin_(stored).length < 1) return;
        result[spec[4]].push(String(data[index + 1][h[spec[3]]]));
        cell[0] = hashPin_(stored, spec[2], false);
        changed = true;
      });
      if (!dryRun && changed) sheet.getRange(2, col + 1, values.length, 1).setValues(values);
    });
    result.gymCount = result.gyms.length;
    result.memberCount = result.members.length;
    console.log(JSON.stringify(result));
    return result;
  } finally { releaseSheetWriteLock_(lock); }
}

// 2) Remove gyms the owner picked. Members are kept and moved to GYM-0000 (무소속), like the
// 180-day automatic cleanup. Put codes in Script Property PMEX_REMOVE_GYM_CODES (comma separated),
// run previewListedGymRemoval() first, then removeListedGyms().
function listedGymCodes_() {
  const raw = String(scriptProps_().getProperty("PMEX_REMOVE_GYM_CODES") || "");
  const codes = raw.split(/[\s,]+/).map(normalizeGymCode_).filter(function(code) { return code && code !== "GYM-0000"; });
  if (!codes.length) throw new Error("Set Script Property PMEX_REMOVE_GYM_CODES first.");
  return codes;
}
function buildListedGymRemovalPlan_(gymData, memberData, strategyData, codes) {
  const wanted = Object.create(null);
  codes.forEach(function(code) { wanted[code] = true; });
  const gh = cleanupHeaders_(gymData, PMEX_HEADERS.Gym_List, "Gym_List");
  const mh = cleanupHeaders_(memberData, PMEX_HEADERS.Member_DB, "Member_DB");
  const sh = cleanupHeaders_(strategyData, PMEX_HEADERS.Strategy_DB, "Strategy_DB");
  const plan = { gymCodes: [], gymNames: [], gymRows: [], strategyRows: [], membersToDetach: [], notFound: [] };
  for (let i = 1; i < gymData.length; i++) {
    const code = normalizeGymCode_(gymData[i][gh.GYM_Code]);
    if (!wanted[code]) continue;
    plan.gymCodes.push(code);
    plan.gymNames.push(stripPrefix_(gymData[i][gh.GYM_Name], "N_"));
    plan.gymRows.push(i + 1);
  }
  codes.forEach(function(code) { if (plan.gymCodes.indexOf(code) < 0) plan.notFound.push(code); });
  for (let i = 1; i < memberData.length; i++) {
    if (wanted[normalizeGymCode_(memberData[i][mh.GYM_Code])]) {
      const detachCode = normalizeGymCode_(memberData[i][mh.GYM_Code]);
      const nameAt = plan.gymCodes.indexOf(detachCode);
      plan.membersToDetach.push({ userId: String(memberData[i][mh.User_ID]).trim(), name: stripPrefix_(memberData[i][mh.Name], "N_"), rowIndex: i + 1, gymCode: detachCode, gymName: nameAt >= 0 ? plan.gymNames[nameAt] : "" });
    }
  }
  for (let i = 1; i < strategyData.length; i++) {
    if (wanted[normalizeGymCode_(strategyData[i][sh.GYM_Code])]) plan.strategyRows.push(i + 1);
  }
  return plan;
}
function previewListedGymRemoval() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const plan = buildListedGymRemovalPlan_(
    requireSheet_(ss, "Gym_List").getDataRange().getValues(),
    requireSheet_(ss, "Member_DB").getDataRange().getValues(),
    requireSheet_(ss, "Strategy_DB").getDataRange().getValues(), listedGymCodes_());
  console.log(JSON.stringify(plan));
  return plan;
}
function removeListedGyms() {
  const codes = listedGymCodes_();
  const lock = scriptLock_();
  if (!lock.tryLock(5000)) throw new Error("Gym removal skipped: database is busy.");
  try {
    assertNoPendingAtomic_();
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const gymSheet = requireSheet_(ss, "Gym_List");
    const memberSheet = requireSheet_(ss, "Member_DB");
    const strategySheet = requireSheet_(ss, "Strategy_DB");
    const memberData = memberSheet.getDataRange().getValues();
    const mh = headerMap_(memberData[0]);
    const plan = buildListedGymRemovalPlan_(gymSheet.getDataRange().getValues(), memberData, strategySheet.getDataRange().getValues(), codes);
    const now = new Date().toISOString();
    writeCleanupMemberColumn_(memberSheet, plan.membersToDetach, mh.GYM_Code + 1, function() { return "GYM-0000"; });
    writeCleanupMemberColumn_(memberSheet, plan.membersToDetach, mh.Left_At + 1, function() { return now; });
    if (mh.Prev_Gym !== undefined) writeCleanupMemberColumn_(memberSheet, plan.membersToDetach, mh.Prev_Gym + 1, function(item) { return item.gymCode ? prevGymLabel_(item.gymCode, item.gymName, "closed") : ""; });
    plan.membersToDetach.forEach(function(item) { bumpAuthVersion_("USER", item.userId); });
    plan.strategyRows.slice().sort(function(a, b) { return b - a; }).forEach(function(row) { strategySheet.deleteRow(row); });
    plan.gymRows.slice().sort(function(a, b) { return b - a; }).forEach(function(row) { gymSheet.deleteRow(row); });
    plan.gymCodes.forEach(function(code) { bumpAuthVersion_("GYM_ADMIN", code); bumpGymDataVersion_(code); });
    if (plan.membersToDetach.length) bumpGymDataVersion_("GYM-0000");
    scriptProps_().deleteProperty("PMEX_REMOVE_GYM_CODES");
    const result = { removedGyms: plan.gymCodes.length, detachedMembers: plan.membersToDetach.length, notFound: plan.notFound };
    console.log(JSON.stringify(result));
    return result;
  } finally { releaseSheetWriteLock_(lock); }
}

function cleanupTimestamp_(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  // A bare number may be a spreadsheet date serial; never guess its epoch.
  if (typeof value === "number") return null;
  if (typeof value === "string") {
    const parts = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[T\s]|$)/.exec(value.trim());
    if (!parts) return null;
    const day = new Date(Date.UTC(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3])));
    if (day.getUTCFullYear() !== Number(parts[1]) || day.getUTCMonth() !== Number(parts[2]) - 1 || day.getUTCDate() !== Number(parts[3])) return null;
  }
  const time = new Date(value).getTime();
  return Number.isFinite(time) && time > 0 ? time : null;
}

function cleanupHeaders_(data, required, sheetName) {
  const header = data[0] || [];
  required.forEach(function(name) {
    if (header.filter(function(value) { return String(value) === name; }).length !== 1) {
      throw new Error("Cleanup stopped: missing or duplicate header in " + sheetName + ": " + name);
    }
  });
  return headerMap_(header);
}

function buildAutomatedCleanupPlan_(gymData, memberData, strategyData, now) {
  const gh = cleanupHeaders_(gymData, PMEX_HEADERS.Gym_List, "Gym_List");
  const mh = cleanupHeaders_(memberData, PMEX_HEADERS.Member_DB, "Member_DB");
  const sh = cleanupHeaders_(strategyData, PMEX_HEADERS.Strategy_DB, "Strategy_DB");
  const cutoff = now - 180 * 86400000;
  const activity = Object.create(null);
  const gymRowsByCode = Object.create(null);
  const gymNamesByCode = Object.create(null);
  const seenUsers = Object.create(null);
  const plan = { expiredGymCodes: [], gymRows: [], strategyRows: [], membersToDetach: [], usersToDelete: [], protectedGymCodes: [] };
  for (let i = 1; i < gymData.length; i++) {
    const row = gymData[i];
    const code = normalizeGymCode_(row[gh.GYM_Code]);
    if (!code || gymRowsByCode[code]) throw new Error("Cleanup stopped: blank or duplicate gym code.");
    gymRowsByCode[code] = i + 1;
    gymNamesByCode[code] = stripPrefix_(row[gh.GYM_Name], "N_");
    const created = cleanupTimestamp_(row[gh.Created_At]);
    const login = cleanupTimestamp_(row[gh.Last_Login]);
    activity[code] = { last: Math.max(created || 0, login || 0), uncertain: created === null || login === null };
  }
  for (let i = 1; i < memberData.length; i++) {
    const row = memberData[i];
    const id = String(row[mh.User_ID] || "").trim();
    if (!id || seenUsers[id]) throw new Error("Cleanup stopped: blank or duplicate user ID.");
    seenUsers[id] = true;
    const code = normalizeGymCode_(row[mh.GYM_Code]);
    const login = cleanupTimestamp_(row[mh.Last_Login]);
    if (activity[code]) {
      activity[code].last = Math.max(activity[code].last, login || 0);
      if (login === null) activity[code].uncertain = true;
    }
    const left = cleanupTimestamp_(row[mh.Left_At]);
    // Active unaffiliated users keep their personal roster, even if they left long ago.
    if (code === "GYM-0000" && left !== null && login !== null && Math.max(left, login) < cutoff) {
      plan.usersToDelete.push({ userId: id, rowIndex: i + 1 });
    }
  }
  for (let i = 1; i < strategyData.length; i++) {
    const code = normalizeGymCode_(strategyData[i][sh.GYM_Code]);
    if (!activity[code]) continue;
    const updated = cleanupTimestamp_(strategyData[i][sh.Updated_At]);
    activity[code].last = Math.max(activity[code].last, updated || 0);
    if (updated === null) activity[code].uncertain = true;
  }
  Object.keys(activity).forEach(function(code) {
    if (code === "GYM-0000") return;
    if (activity[code].uncertain) plan.protectedGymCodes.push(code);
    else if (activity[code].last < cutoff) {
      plan.expiredGymCodes.push(code);
      plan.gymRows.push(gymRowsByCode[code]);
    }
  });
  const expired = Object.create(null);
  plan.expiredGymCodes.forEach(function(code) { expired[code] = true; });
  for (let i = 1; i < memberData.length; i++) {
    if (expired[normalizeGymCode_(memberData[i][mh.GYM_Code])]) {
      const detachCode = normalizeGymCode_(memberData[i][mh.GYM_Code]);
      plan.membersToDetach.push({ userId: String(memberData[i][mh.User_ID]).trim(), rowIndex: i + 1, gymCode: detachCode, gymName: gymNamesByCode[detachCode] || "" });
    }
  }
  for (let i = 1; i < strategyData.length; i++) {
    if (expired[normalizeGymCode_(strategyData[i][sh.GYM_Code])]) plan.strategyRows.push(i + 1);
  }
  return plan;
}

function writeCleanupMemberColumn_(sheet, rows, column, valueFor) {
  let start = 0;
  while (start < rows.length) {
    let end = start + 1;
    while (end < rows.length && rows[end].rowIndex === rows[end - 1].rowIndex + 1) end += 1;
    sheet.getRange(rows[start].rowIndex, column, end - start, 1).setValues(rows.slice(start, end).map(function(item) { return [valueFor(item)]; }));
    start = end;
  }
}

function syncDailyVoteTiers() {
  refreshAllMemberTiers();
  const changed = syncDailyVoteTiersLocked_();
  runMaintenanceIfOverdue_(PMEX_USAGE.MAINTENANCE_HOURS);
  return changed;
}
function syncDailyVoteTiersLocked_() {
  return withSheetWriteLock_(function(flush) {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const memberSheet = requireSheet_(ss, "Member_DB");
    const charSheet = requireSheet_(ss, "Char_DB");
    const memberData = memberSheet.getDataRange().getValues();
    const h = headerMap_(memberData[0]);
    const tiers = {};
    for (let i = 1; i < memberData.length; i++) tiers[String(memberData[i][h.User_ID])] = String(memberData[i][h.Tier] || "Beginner");
    const weights = { Beginner: 1, Regular: 1.2, Super: 1.6, Hyper: 2.2, Master: 3 };
    const data = charSheet.getDataRange().getValues();
    const voteCol = charDbLayout_(data[0]).vote;
    const output = [];
    let changed = 0;
    let firstDirty = -1, lastDirty = -1;
    for (let i = 1; i < data.length; i++) {
      const votes = decodeVotes_(data[i][voteCol]);
      let dirty = false;
      Object.keys(votes).forEach(function(userId) {
        if (tiers[userId] && votes[userId] && typeof votes[userId] === "object" &&
            (votes[userId].tier !== tiers[userId] || votes[userId].weight !== (weights[tiers[userId]] || 1))) {
          votes[userId].tier = tiers[userId];
          votes[userId].weight = weights[tiers[userId]] || 1;
          dirty = true;
          changed += 1;
        }
      });
      if (dirty) { if (firstDirty < 0) firstDirty = i - 1; lastDirty = i - 1; }
      output.push([dirty ? encodeVotes_(votes) : data[i][voteCol]]);
    }
    if (changed) {
      charSheet.getRange(firstDirty + 2, voteCol + 1, lastDirty - firstDirty + 1, 1).setValues(output.slice(firstDirty, lastDirty + 1));
      flush();
      invalidateTierCache_();
    }
    console.log("Vote tier sync updated: " + changed);
    return changed;
  });
}

function deleteUserVotesManually() {
  return withSheetWriteLock_(function() {
    const props = scriptProps_();
    const userId = props.getProperty("MANUAL_DELETE_VOTE_USER_ID");
    if (!userId) throw new Error("Set MANUAL_DELETE_VOTE_USER_ID in Script Properties first.");
    const changed = deleteVotesWithoutPreserving_([userId]);
    props.deleteProperty("MANUAL_DELETE_VOTE_USER_ID");
    return changed;
  });
}

function validateDatabaseSchema() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const result = {};
  const schemas = Object.assign({}, PMEX_HEADERS, { Operation_Log: PMEX_OPERATION_HEADERS });
  Object.keys(schemas).forEach(function(name) {
    const sheet = ss.getSheetByName(name);
    if (!sheet) { result[name] = { ok: false, missingSheet: true }; return; }
    const actual = sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getValues()[0].map(String);
    const expected = schemas[name];
    const missing = expected.filter(function(header) { return actual.indexOf(header) === -1; });
    const duplicates = actual.filter(function(header, index) {
      return header !== "" && actual.indexOf(header) === index && actual.lastIndexOf(header) !== index;
    });
    const mismatches = [];
    expected.forEach(function(header, index) {
      if (actual[index] !== header) mismatches.push({ column: index + 1, expected: header, actual: actual[index] || "" });
    });
    // Fixed-index handlers require the documented order. Report only: never repair headers here.
    result[name] = { ok: missing.length === 0 && duplicates.length === 0 && mismatches.length === 0,
      missingHeaders: missing, duplicateHeaders: duplicates, columnMismatches: mismatches };
  });
  console.log(JSON.stringify(result));
  return result;
}

// Owner/editor-only preflight. One read-only Sheets REST call, no sheet/property writes.
// Editor-only diagnostic. No PIN, token or secret is returned or logged.
function inspectTokenCodec_() {
  if (!scriptProps_().getProperty("TOKEN_SIGNING_KEY")) return { ok: false, error: "SIGNING_KEY_MISSING" };
  try {
    const token = createSignedToken_({ type: "member_access", sub: "diagnostic", gymCode: "GYM-0000", authVersion: "1" }, 60);
    const result = verifySignedToken_(token, "member_access");
    return { ok: !!result.ok, error: result.ok ? null : result.error };
  } catch (_) { return { ok: false, error: "CODEC_ERROR" }; }
}

function checkDeploymentReadiness() {
  const report = { appVersion: PMEX_APP_VERSION, schema: validateDatabaseSchema() };
  const props = scriptProps_();
  report.security = { signingKeyConfigured: !!props.getProperty("TOKEN_SIGNING_KEY"),
    ownerRecoveryConfigured: !!props.getProperty("OWNER_RECOVERY_PIN_HASH"),
    webhookConfigured: !!props.getProperty("DISCORD_WEBHOOK_URL") };
  report.tokenCodec = inspectTokenCodec_();
  report.security.pinHashKeyConfigured = !!props.getProperty("PIN_HASH_KEY");
  report.recentBackup = hasRecentBackup_();
  try {
    const rules = getServerBattleConfig_();
    report.event = { valid: true, usesExplicitConfig: !!(props.getProperty("BATTLE_CONFIG_URL") || props.getProperty("BATTLE_CONFIG_JSON")),
      source: props.getProperty("BATTLE_CONFIG_URL") ? "url" : (props.getProperty("BATTLE_CONFIG_JSON") ? "properties" : "default"),
      isActive: rules.isActive, startDate: rules.startDate, endDate: rules.endDate, types: rules.types };
  } catch (_) { report.event = { valid: false }; }
  try { report.pendingOperations = pendingAtomics_().length; }
  catch (_) { report.pendingOperations = "INVALID"; }
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const response = UrlFetchApp.fetch("https://sheets.googleapis.com/v4/spreadsheets/" + encodeURIComponent(ss.getId()) + "?fields=spreadsheetId", {
      method: "get", headers: { Authorization: "Bearer " + ScriptApp.getOAuthToken() }, muteHttpExceptions: true
    });
    const status = response.getResponseCode();
    report.sheetsApi = { ok: status === 200, status: status };
  } catch (_) { report.sheetsApi = { ok: false, status: "CONNECTION_FAILED" }; }
  report.readyForSmokeTest = Object.keys(report.schema).every(function(name) { return report.schema[name].ok; }) &&
    report.security.signingKeyConfigured && report.security.ownerRecoveryConfigured && report.tokenCodec.ok && report.recentBackup &&
    report.event.valid && report.event.usesExplicitConfig && report.pendingOperations === 0 && report.sheetsApi.ok;
  report.note = "읽기 점검입니다. 쓰기 권한, 동시 저장 및 실제 화면 동작은 별도 확인이 필요합니다.";
  console.log(JSON.stringify(report));
  return report;
}

// Data helpers ----------------------------------------------------------------

function releaseSheetWriteLock_(lock) {
  // Commit the SpreadsheetApp write buffer before another holder can read the sheet.
  try { SpreadsheetApp.flush(); } finally { lock.releaseLock(); }
}

function withSheetWriteLock_(work, gymScope) {
  const lock = scriptLock_();
  if (!lock.tryLock(PMEX_CONFIG.MEMBERSHIP_LOCK_MS)) throw busyError_();
  let flushed = false;
  const flush = function() { SpreadsheetApp.flush(); flushed = true; };
  try { assertNoPendingAtomic_(gymScope); return work(flush); }
  finally { if (flushed) lock.releaseLock(); else releaseSheetWriteLock_(lock); }
}

function withMemberWrite_(member, work) {
  return withSheetWriteLock_(function(flush) {
    refreshMemberContextUnderLock_(member);
    return work(flush);
  }, member.gymCode);
}

function writeMemberFieldsUnderLock_(member, fields) {
  const names = Object.keys(fields);
  const columns = names.map(function(name) {
    const column = member.headers[name];
    if (!Number.isInteger(column)) throw new PublicError_("SCHEMA_ERROR", "회원 정보 열을 확인할 수 없습니다.");
    return column;
  });
  const first = Math.min.apply(null, columns), last = Math.max.apply(null, columns);
  const next = member.row.slice(first, last + 1);
  names.forEach(function(name) { next[member.headers[name] - first] = fields[name]; });
  // The intervening fields come from the freshly read row while holding the same lock.
  member.sheet.getRange(member.rowIndex, first + 1, 1, last - first + 1).setValues([next]);
  names.forEach(function(name) { member.row[member.headers[name]] = fields[name]; });
}

function requireSheet_(ss, name) {
  const sheet = ss.getSheetByName(name);
  if (!sheet) throw new PublicError_("SCHEMA_ERROR", name + " 시트를 찾을 수 없습니다.");
  return sheet;
}
function assertHeaders_(sheet, required) {
  const headers = sheet.getRange(1, 1, 1, Math.max(1, sheet.getLastColumn())).getValues()[0].map(String);
  assertAtomicHeaders_(headers, required, sheet.getName());
}
function headerMap_(headers) {
  const map = {};
  (headers || []).forEach(function(header, index) { map[String(header)] = index; });
  return map;
}
function loadMemberContextById_(userId) {
  if (!userId) return null;
  const sheet = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Member_DB");
  const data = sheet.getDataRange().getValues();
  const headers = headerMap_(data[0]);
  for (let i = 1; i < data.length; i++) if (String(data[i][headers.User_ID]) === String(userId)) return { sheet: sheet, data: data, headers: headers, rowIndex: i + 1, row: data[i] };
  return null;
}
function refreshMemberContextUnderLock_(member) {
  if (member.authVersion !== undefined && String(member.authVersion) !== String(getAuthVersion_("USER", member.userId))) throw new PublicError_("AUTH_INVALID", "회원 인증 정보가 변경되었습니다.");
  const data = member.sheet.getDataRange().getValues();
  const headers = headerMap_(data[0]);
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][headers.User_ID]) !== String(member.userId)) continue;
    const currentGym = normalizeGymCode_(data[i][headers.GYM_Code]);
    if (currentGym !== member.gymCode) throw new PublicError_("AUTH_INVALID", "소속 정보가 변경되었습니다. 다시 로그인해 주세요.");
    member.data = data;
    member.headers = headers;
    member.rowIndex = i + 1;
    member.row = data[i];
    member.name = safeDisplayText_(stripPrefix_(data[i][headers.Name], "N_"), 12);
    member.tier = String(data[i][headers.Tier] || "Beginner");
    member.light = false;
    return member;
  }
  throw new PublicError_("AUTH_INVALID", "회원 정보를 찾을 수 없습니다. 다시 로그인해 주세요.");
}
function memberRowToPublic_(row, headers) {
  const rawUserId = String(row[headers.User_ID] || "").trim();
  const rawRepChar = String(row[headers.Rep_Char] || "C001").toUpperCase().trim();
  const rawTier = String(row[headers.Tier] || "Beginner");
  return {
    userId: /^U-[A-Z0-9]{6,20}$/.test(rawUserId) ? rawUserId : "",
    name: safeDisplayText_(stripPrefix_(row[headers.Name], "N_"), 12),
    tier: ["Beginner", "Regular", "Super", "Hyper", "Master"].indexOf(rawTier) >= 0 ? rawTier : "Beginner",
    repChar: /^C\d{3}$/.test(rawRepChar) ? rawRepChar : "C001",
    roster: sanitizeStoredRoster_(row[headers.Roster_JSON]),
    opinion: safeMultilineOutput_(row[headers.Opinion], PMEX_CONFIG.MAX_OPINION_LENGTH),
    usedTickets: clampInteger_(row[headers.Used_Tickets], 0, 9999, 0),
    candies: Number.isInteger(headers.Candy_JSON) ? sanitizeCandies_(row[headers.Candy_JSON]) : {}
  };
}
// Member candy counts live in the optional Member_DB column L "Candy_JSON".
const PMEX_CANDY_KEYS = Object.freeze(["yellow", "attack", "tech", "support", "speed", "field", "awaken"]);
function sanitizeCandies_(value) {
  const source = typeof value === "object" && value ? value : parseJsonObject_(value);
  const output = {};
  PMEX_CANDY_KEYS.forEach(function(key) {
    const count = clampInteger_(source[key], 0, 999999, 0);
    if (count > 0) output[key] = count;
  });
  return output;
}
function memberRowToStrategyPublic_(row, headers) {
  const member = memberRowToPublic_(row, headers);
  return {
    userId: member.userId,
    name: member.name,
    tier: member.tier,
    repChar: member.repChar,
    usedTickets: member.usedTickets
  };
}
function sanitizeStoredRoster_(value) {
  const source = parseJsonObject_(value);
  const output = {};
  Object.keys(source).slice(0, 700).forEach(function(rawCode) {
    const code = String(rawCode || "").toUpperCase().trim();
    if (!/^C\d{3}$/.test(code)) return;
    const level = clampInteger_(source[rawCode], 0, 6, 0);
    if (level > 0) output[code] = level;
  });
  return output;
}
function findGymRow_(sheet, gymCode) {
  const data = sheet.getDataRange().getValues();
  for (let i = 1; i < data.length; i++) if (normalizeGymCode_(data[i][0]) === gymCode) return { row: data[i], rowIndex: i + 1, data: data };
  return null;
}
function touchMemberLastLogin_(member, force, loginPin) {
  const last = cleanupTimestamp_(member.row[member.headers.Last_Login]);
  if (!force && last !== null && Date.now() - last <= 12 * 3600000) return;
  // Re-resolve the user under the cleanup lock: row numbers can move after a delete.
  // This path runs at most once per 12 hours of ordinary auto-login activity.
  const lock = scriptLock_();
  if (!lock.tryLock(PMEX_CONFIG.MEMBERSHIP_LOCK_MS)) throw new PublicError_("SERVER_BUSY", "접속 기록을 갱신하는 중입니다. 잠시 후 다시 시도해 주세요.");
  try {
    assertNoPendingAtomic_(member.gymCode);
    const previousPin = member.row[member.headers.PIN];
    refreshMemberContextUnderLock_(member);
    if (force && (loginPin !== undefined ? !pinMatches_(member.row[member.headers.PIN], loginPin, "member") :
        !sameStoredPin_(previousPin, member.row[member.headers.PIN], "member"))) throw new PublicError_("AUTH_INVALID", "PIN이 변경되었습니다. 다시 로그인해 주세요.");
    if (force && loginPin !== undefined && !isPinHash_(member.row[member.headers.PIN])) {
      const encodedPin = hashPin_(loginPin, "member", true);
      member.sheet.getRange(member.rowIndex, member.headers.PIN + 1).setValue(encodedPin);
      member.row[member.headers.PIN] = encodedPin;
    }
    const refreshed = cleanupTimestamp_(member.row[member.headers.Last_Login]);
    if (!force && refreshed !== null && Date.now() - refreshed <= 12 * 3600000) return;
    const now = new Date().toISOString();
    member.sheet.getRange(member.rowIndex, member.headers.Last_Login + 1).setValue(now);
    member.row[member.headers.Last_Login] = now;
    if (force && member.gymCode !== "GYM-0000") {
      const sheet = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Gym_List");
      const gym = findGymRow_(sheet, member.gymCode);
      if (gym) sheet.getRange(gym.rowIndex, headerMap_(gym.data[0]).Last_Login + 1).setValue(now);
    }
  } finally { releaseSheetWriteLock_(lock); }
}

function preserveDeletedVotes_(userIds) {
  const ids = {};
  userIds.forEach(function(id) { ids[String(id)] = true; });
  const sheet = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Char_DB");
  const data = sheet.getDataRange().getValues();
  const voteCol = charDbLayout_(data[0]).vote;
  const output = [];
  let changed = 0;
  for (let i = 1; i < data.length; i++) {
    const votes = decodeVotes_(data[i][voteCol]);
    let dirty = false;
    Object.keys(ids).forEach(function(userId) {
      if (!votes[userId]) return;
      const vote = votes[userId];
      if (votes.Deleted_member) votes.Deleted_member.score = Number(((Number(votes.Deleted_member.score || 0) + Number(vote.score || 0)) / 2).toFixed(2));
      else votes.Deleted_member = Object.assign({}, vote, { tier: "Deleted", weight: 1 });
      delete votes[userId];
      dirty = true;
      changed += 1;
    });
    output.push([dirty ? encodeVotes_(votes) : data[i][voteCol]]);
  }
  if (output.length && changed) sheet.getRange(2, voteCol + 1, output.length, 1).setValues(output);
  if (changed) invalidateTierCache_();
  return changed;
}

function deleteVotesWithoutPreserving_(userIds) {
  const ids = {};
  userIds.forEach(function(id) { ids[String(id)] = true; });
  const sheet = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Char_DB");
  const data = sheet.getDataRange().getValues();
  const voteCol = charDbLayout_(data[0]).vote;
  const output = [];
  let changed = 0;
  for (let i = 1; i < data.length; i++) {
    const votes = decodeVotes_(data[i][voteCol]);
    let dirty = false;
    Object.keys(ids).forEach(function(userId) { if (votes[userId]) { delete votes[userId]; dirty = true; changed += 1; } });
    output.push([dirty ? encodeVotes_(votes) : data[i][voteCol]]);
  }
  if (output.length && changed) sheet.getRange(2, voteCol + 1, output.length, 1).setValues(output);
  if (changed) invalidateTierCache_();
  return changed;
}

function removeUserFromStrategies_(gymCode, userId) {
  if (!gymCode || gymCode === "GYM-0000") return false;
  const sheet = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Strategy_DB");
  const data = sheet.getDataRange().getValues();
  let targetRow = -1;
  let row = null;
  for (let i = 1; i < data.length; i++) if (normalizeGymCode_(data[i][0]) === gymCode) { targetRow = i + 1; row = data[i].slice(0, 22); break; }
  if (targetRow < 0) return false;
  let dirty = false;
  for (let round = 1; round <= 20; round++) {
    const roundData = sanitizeStrategyRoundForOutput_(parseJsonObject_(row[round + 1]));
    let roundDirty = false;
    Object.keys(roundData).forEach(function(typeKey) {
      const typeData = roundData[typeKey];
      if (!typeData || !typeData.positions) return;
      Object.keys(typeData.positions).forEach(function(posKey) {
        const before = Array.isArray(typeData.positions[posKey]) ? typeData.positions[posKey] : [];
        const after = before.filter(function(user) { return String(user.userId) !== String(userId); });
        if (after.length !== before.length) { typeData.positions[posKey] = after; roundDirty = true; }
      });
      if (String(typeData.debuffReqUserId || "") === String(userId)) {
        delete typeData.debuffReqUserId;
        delete typeData.debuffReqUserName;
        delete typeData.debuffReqData;
        delete typeData.isMainDpsReq;
        roundDirty = true;
      }
      recalculateTypeFlags_(typeData);
    });
    if (roundDirty) { row[round + 1] = JSON.stringify(roundData); dirty = true; }
  }
  if (dirty) {
    row[1] = new Date().toISOString();
    sheet.getRange(targetRow, 2, 1, 21).setValues([row.slice(1, 22)]);
  }
  return dirty;
}

function getGymDataVersion_(gymCode) { return scriptProps_().getProperty("GYM_DATA_VERSION_" + gymCode) || "1"; }
function bumpGymDataVersion_(gymCode) {
  const value = String(Date.now()) + "_" + Utilities.getUuid().substring(0, 6);
  scriptProps_().setProperty("GYM_DATA_VERSION_" + gymCode, value);
  return value;
}

// Validation ------------------------------------------------------------------

function busyError_() { return new PublicError_("DB_BUSY", "다른 사용자의 저장 작업이 진행 중입니다. 잠시 후 다시 시도해 주세요."); }
function cleanString_(value, maxLength) { return String(value == null ? "" : value).trim().substring(0, maxLength || 1000); }
function cleanMultilineText_(value, maxLength) {
  const text = String(value == null ? "" : value).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim();
  if (text.length > maxLength) throw new PublicError_("TEXT_TOO_LONG", "입력 가능한 글자 수를 초과했습니다.");
  return text;
}
function safeMultilineOutput_(value, maxLength) {
  return String(value == null ? "" : value)
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .substring(0, maxLength || 1000);
}
function validateDisplayName_(value, label, maxLength) {
  const text = cleanString_(value, maxLength + 1);
  if (!text || text.length > maxLength) throw new PublicError_("BAD_NAME", label + "은(는) 1~" + maxLength + "자로 입력해 주세요.");
  if (/[<>&"'`\u0000-\u001F\u007F]/.test(text)) throw new PublicError_("BAD_NAME", label + "에 사용할 수 없는 문자가 포함되어 있습니다.");
  return text;
}
function validatePin_(value, label) {
  const pin = normalizePin_(value);
  if (pin.length < 4 || pin.length > 16 || /[\s<>"'`]/.test(pin)) throw new PublicError_("BAD_PIN", (label || "PIN") + "은(는) 공백 없이 4~16자로 입력해 주세요.");
  return pin;
}
// PH1 is a keyed HMAC verifier, not encryption or a slow password KDF.
// A separate, stable server key allows token-key rotation without destroying PIN verification.
function isPinHash_(value) { return /^PH1\$[a-f0-9]{64}$/.test(String(value || "")); }
function pinHashKey_(allowCreate) {
  const context = PMEX_REQUEST_CONTEXT && PMEX_REQUEST_CONTEXT.action ? PMEX_REQUEST_CONTEXT : null;
  if (context && context.pinHashKey) return context.pinHashKey;
  const props = scriptProps_();
  let key = props.getProperty("PIN_HASH_KEY");
  if (!key && allowCreate) {
    // All creation callers hold the existing login/admin/membership write lock.
    // Never replace a lost key when previously hashed credentials already exist.
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    [["Member_DB", 4], ["Gym_List", 3]].forEach(function(spec) {
      const sheet = ss.getSheetByName(spec[0]);
      if (sheet && sheet.getLastRow() > 1 && sheet.getRange(2, spec[1], sheet.getLastRow() - 1, 1).getValues().some(function(row) { return String(row[0] || "").indexOf("PH1$") === 0; })) {
        throw new PublicError_("PIN_KEY_MISSING", "기존 PIN 검증키가 없습니다. PIN_HASH_KEY를 백업에서 복원해야 합니다.");
      }
    });
    key = Utilities.getUuid().replace(/-/g, "") + Utilities.getUuid().replace(/-/g, "");
    props.setProperty("PIN_HASH_KEY", key);
  }
  if (!key) throw new PublicError_("PIN_KEY_MISSING", "PIN 검증키 설정을 확인해야 합니다. 소유자에게 문의해 주세요.");
  if (context) context.pinHashKey = key;
  return key;
}
function hashPin_(pin, kind, allowCreate) {
  return "PH1$" + bytesToHex_(Utilities.computeHmacSha256Signature("pmex-pin-v1|" + kind + "|" + normalizePin_(pin), pinHashKey_(!!allowCreate), Utilities.Charset.UTF_8));
}
function pinMatches_(stored, input, kind) {
  if (isPinHash_(stored)) return constantTimeEqual_(String(stored), hashPin_(input, kind, false));
  if (String(stored || "").indexOf("PH1$") === 0) return false;
  return constantTimeEqual_(normalizePin_(stored), normalizePin_(input));
}
function sameStoredPin_(a, b, kind) {
  if (isPinHash_(a) && isPinHash_(b)) return constantTimeEqual_(String(a), String(b));
  if (isPinHash_(a)) return pinMatches_(a, normalizePin_(b), kind);
  if (isPinHash_(b)) return pinMatches_(b, normalizePin_(a), kind);
  return constantTimeEqual_(normalizePin_(a), normalizePin_(b));
}

function normalizePin_(value) { return String(value == null ? "" : value).replace(/^P_/, "").trim(); }
function stripPrefix_(value, prefix) {
  const text = String(value == null ? "" : value);
  return text.indexOf(prefix) === 0 ? text.substring(prefix.length) : text;
}
function safeDisplayText_(value, maxLength) {
  return String(value == null ? "" : value)
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/[<>&"'`]/g, "")
    .trim()
    .substring(0, maxLength || 100);
}
// Character names come from the owner-managed Char_DB and may contain "&" (e.g. sync pair names).
function safeCharName_(value, maxLength) {
  return String(value == null ? "" : value)
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/[<>"'`]/g, "")
    .trim()
    .substring(0, maxLength || 100);
}
function normalizeGymCode_(value) { return String(value || "").toUpperCase().trim(); }
function validateGymCode_(value, allowUnaffiliated) {
  const code = normalizeGymCode_(value);
  if (allowUnaffiliated && code === "GYM-0000") return code;
  if (!/^GYM-[A-Z0-9]{6}$/.test(code)) throw new PublicError_("BAD_GYM_CODE", "체육관 코드 형식이 올바르지 않습니다.");
  return code;
}
function validateUserId_(value) {
  const id = String(value || "").trim();
  if (!/^U-[A-Z0-9]{6,20}$/.test(id)) throw new PublicError_("BAD_USER_ID", "유저 식별자가 올바르지 않습니다.");
  return id;
}
function validateCharCode_(value) {
  const code = String(value || "").toUpperCase().trim();
  if (!/^C\d{3}$/.test(code)) throw new PublicError_("BAD_CHAR_CODE", "캐릭터 코드가 올바르지 않습니다.");
  return code;
}
function validateTypeKey_(value) {
  const key = String(value || "").trim();
  if (PMEX_TYPE_KEYS.indexOf(key) === -1) throw new PublicError_("BAD_TYPE", "타입 정보가 올바르지 않습니다.");
  return key;
}
function validatePositionKey_(value, optional) {
  const key = String(value || "").trim();
  if (optional && !key) return "";
  if (!/^(DeBuffer|MainDPS|SubDPS_\d{1,2})$/.test(key)) throw new PublicError_("BAD_POSITION", "포지션 정보가 올바르지 않습니다.");
  return key;
}
function utf8ByteLength_(value) {
  let bytes = 0;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 0x80) bytes++;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < value.length &&
      value.charCodeAt(i + 1) >= 0xDC00 && value.charCodeAt(i + 1) <= 0xDFFF) { bytes += 4; i++; }
    else bytes += 3; // Includes replacement encoding of an unpaired surrogate.
  }
  return bytes;
}
function validateNumber_(value, min, max, label) {
  // Form inputs may be numeric strings; JSON null/booleans/containers are never numbers.
  if (typeof value !== "number" && (typeof value !== "string" || value.trim() === "")) {
    throw new PublicError_("BAD_NUMBER", label + " 값이 올바르지 않습니다.");
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) throw new PublicError_("BAD_NUMBER", label + " 값이 올바르지 않습니다.");
  return number;
}
function validateInteger_(value, min, max, label) {
  const number = validateNumber_(value, min, max, label);
  if (!Number.isInteger(number) || number < min || number > max) throw new PublicError_("BAD_NUMBER", label + " 값이 올바르지 않습니다.");
  return number;
}
function clampNumber_(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
}
function clampInteger_(value, min, max, fallback) {
  const number = parseInt(value, 10);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
}
function validateHpArray_(value, label) {
  if (!Array.isArray(value) || value.length !== 3) throw new PublicError_("BAD_HP", label + " 배열이 올바르지 않습니다.");
  return value.map(function(item) { return validateInteger_(item, 0, 100, label); });
}
function validateRoster_(value) {
  if (!value || Array.isArray(value) || typeof value !== "object") throw new PublicError_("BAD_ROSTER", "로스터 형식이 올바르지 않습니다.");
  const output = {};
  const keys = Object.keys(value);
  if (keys.length > 700) throw new PublicError_("BAD_ROSTER", "로스터 항목이 너무 많습니다.");
  keys.forEach(function(key) {
    const code = validateCharCode_(key);
    const level = validateInteger_(value[key], 0, 6, "캐릭터 레벨");
    if (level > 0) output[code] = level;
  });
  return output;
}
function parseJsonObject_(value) {
  if (!value) return {};
  try {
    const parsed = typeof value === "string" ? JSON.parse(value) : value;
    return parsed && !Array.isArray(parsed) && typeof parsed === "object" ? parsed : {};
  } catch (error) { return {}; }
}
function cleanKey_(value, maxLength) {
  const key = String(value || "").trim();
  return /^[A-Za-z0-9_-]+$/.test(key) ? key.substring(0, maxLength || 50) : "";
}
function generateGymCode_(existing) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const code = "GYM-" + Utilities.getUuid().replace(/-/g, "").substring(0, 6).toUpperCase();
    if (!existing[code]) return code;
  }
  throw new Error("Unable to generate a unique gym code.");
}
function generateUserId_() { return "U-" + Utilities.getUuid().replace(/-/g, "").substring(0, 12).toUpperCase(); }
function hashIdentifier_(value) {
  return bytesToHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(value), Utilities.Charset.UTF_8)).substring(0, 24);
}
function bytesToHex_(bytes) {
  return bytes.map(function(byte) {
    const value = byte < 0 ? byte + 256 : byte;
    return ("0" + value.toString(16)).slice(-2);
  }).join("");
}

// Membership change planners: no SpreadsheetApp writes or token issuance.
function planCreateGym_(payload, plan) {
  const gymName = validateDisplayName_(payload.gymName, "체육관 이름", 12);
  const adminPin = validatePin_(payload.adminPin, "관리자 PIN");
  assertRateAllowed_("GYM_CREATE", "GLOBAL", PMEX_LIMITS.GYM_CREATE);
  assertNoPendingAtomic_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const gymSheet = requireSheet_(ss, "Gym_List");
  const strategySheet = requireSheet_(ss, "Strategy_DB");
  assertHeaders_(gymSheet, PMEX_HEADERS.Gym_List);
  assertHeaders_(strategySheet, PMEX_HEADERS.Strategy_DB);
  const gymData = gymSheet.getDataRange().getValues();
  const existing = {};
  for (let i = 1; i < gymData.length; i++) existing[normalizeGymCode_(gymData[i][0])] = true;
  const gymCode = generateGymCode_(existing);
  const now = new Date().toISOString();
  membershipAppend_(plan, gymSheet, [gymCode, "N_" + gymName, hashPin_(adminPin, "admin", true), now, now, ""]);
  const strategyRow = new Array(22).fill("");
  strategyRow[0] = gymCode; strategyRow[1] = now; strategyRow[2] = JSON.stringify({});
  membershipAppend_(plan, strategySheet, strategyRow);
  membershipGymVersion_(plan, gymCode);
  return membershipPlanResult_(plan, "체육관이 생성되었습니다.", { gymCode: gymCode });

}

function planRegisterMember_(payload, plan) {
  let gymCode = validateGymCode_(payload.gymCode, true);
  const memberName = validateDisplayName_(payload.memberName, "닉네임", 12);
  const pin = validatePin_(payload.pin, "PIN");
  assertRateAllowed_("MEMBER_JOIN", "GLOBAL", PMEX_LIMITS.MEMBER_JOIN);
  assertNoPendingAtomic_();
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const gymSheet = requireSheet_(ss, "Gym_List");
  const memberSheet = requireSheet_(ss, "Member_DB");
  assertHeaders_(gymSheet, PMEX_HEADERS.Gym_List);
  assertHeaders_(memberSheet, PMEX_HEADERS.Member_DB);
  const gymData = gymSheet.getDataRange().getValues();
  let gymName = "무소속 (개인 로스터)";
  let gymExists = gymCode === "GYM-0000";
  for (let i = 1; i < gymData.length; i++) {
    if (normalizeGymCode_(gymData[i][0]) === gymCode) {
      gymExists = true; gymName = safeDisplayText_(stripPrefix_(gymData[i][1], "N_"), 12); break;
    }
  }
  if (!gymExists) throw new PublicError_("GYM_NOT_FOUND", "존재하지 않는 체육관 코드입니다.");
  const memberData = memberSheet.getDataRange().getValues();
  const headers = headerMap_(memberData[0]);
  let count = 0;
  for (let i = 1; i < memberData.length; i++) {
    if (normalizeGymCode_(memberData[i][headers.GYM_Code]) === gymCode) count += 1;
    if (stripPrefix_(memberData[i][headers.Name], "N_") === memberName && pinMatches_(memberData[i][headers.PIN], pin, "member")) {
      throw new PublicError_("DUPLICATE_LOGIN", "같은 닉네임에서 해당 PIN은 사용할 수 없습니다.");
    }
  }
  let isFull = false;
  if (gymCode !== "GYM-0000" && count >= PMEX_CONFIG.MAX_GYM_MEMBERS) {
    gymCode = "GYM-0000"; gymName = "무소속 (개인 로스터)"; isFull = true;
  }
  const userId = generateUserId_();
  const now = new Date().toISOString();
  const row = [userId, gymCode, "N_" + memberName, hashPin_(pin, "member", true), "Beginner", "C001", now, "", "{}", "", 0];
  membershipAppend_(plan, memberSheet, row);
  membershipGymVersion_(plan, gymCode);
  PMEX_REQUEST_CONTEXT.member = {
    sheet: memberSheet, data: memberData.concat([row]), headers: headers,
    rowIndex: memberData.length + 1, row: row, userId: userId,
    gymCode: gymCode, name: memberName, tier: "Beginner"
  };
  return membershipPlanResult_(plan, "회원 가입이 완료되었습니다.", {
    userId: userId, gymCode: gymCode, name: memberName, tier: "Beginner",
    repChar: "C001", gymName: gymName, isFull: isFull
  });

}

// Member_DB.Prev_Gym (optional column, found by header) keeps the gym a member left,
// so an unaffiliated (GYM-0000) account can be traced back to its old gym.
// Stored as "[reason] GYM-XXXXXX (gym name)". Reasons: 탈퇴 (left on their own), 강퇴 (kicked),
// 이동 (moved to another gym), 폐쇄 (the gym itself was closed or cleaned up).
// The name is looked up in Gym_List when not given.
const PMEX_PREV_GYM_REASONS = Object.freeze({ leave: "탈퇴", kick: "강퇴", transfer: "이동", closed: "폐쇄" });
function prevGymLabel_(code, name, reason) {
  const gymName = String(name === undefined || name === null ? "" : name).replace(/[\r\n\t]+/g, " ").trim();
  const tag = PMEX_PREV_GYM_REASONS[reason] || "";
  return (tag ? "[" + tag + "] " : "") + code + (gymName ? " (" + gymName + ")" : "");
}
function gymNameForCode_(code) {
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName("Gym_List");
  const found = sheet ? findGymRow_(sheet, code) : null;
  return found ? stripPrefix_(found.row[1], "N_") : "";
}
function planPrevGym_(plan, sheet, headers, rowIndex, oldGym, reason, gymName) {
  if (!headers || headers.Prev_Gym === undefined || !oldGym || oldGym === "GYM-0000") return;
  if (gymName === undefined) gymName = gymNameForCode_(oldGym);
  membershipSet_(plan, sheet, [rowIndex, headers.Prev_Gym + 1], [[prevGymLabel_(oldGym, gymName, reason)]]);
}

function planLeaveGym_(payload, plan) {
  const member = PMEX_REQUEST_CONTEXT.member;
  const oldGym = member.gymCode;
  if (oldGym === "GYM-0000") throw new PublicError_("ALREADY_UNAFFILIATED", "이미 무소속 상태입니다.");
  assertNoPendingAtomic_();
  refreshMemberContextUnderLock_(member);
  membershipSet_(plan, member.sheet, [member.rowIndex, member.headers.GYM_Code + 1], [["GYM-0000"]]);
  membershipSet_(plan, member.sheet, [member.rowIndex, member.headers.Left_At + 1], [[new Date().toISOString()]]);
  planPrevGym_(plan, member.sheet, member.headers, member.rowIndex, oldGym, "leave");
  planRemoveUserFromStrategies_(plan, oldGym, member.userId);
  membershipAuthVersion_(plan, "USER", member.userId);
  membershipGymVersion_(plan, oldGym);
  membershipGymVersion_(plan, "GYM-0000");
  return membershipPlanResult_(plan, "체육관에서 탈퇴하여 무소속 상태가 되었습니다.", { loggedOut: true });

}

function planTransferGym_(payload, plan) {
  const member = PMEX_REQUEST_CONTEXT.member;
  const targetGym = validateGymCode_(payload.targetGymCode, true);
  if (targetGym === member.gymCode) throw new PublicError_("SAME_GYM", "현재 소속된 체육관입니다.");
  assertNoPendingAtomic_();
  const gymSheet = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Gym_List");
  if (targetGym !== "GYM-0000" && !findGymRow_(gymSheet, targetGym)) throw new PublicError_("GYM_NOT_FOUND", "존재하지 않는 체육관 코드입니다.");
  const data = member.sheet.getDataRange().getValues();
  const h = headerMap_(data[0]);
  let targetRow = -1;
  let targetCount = 0;
  for (let i = 1; i < data.length; i++) {
    if (normalizeGymCode_(data[i][h.GYM_Code]) === targetGym) targetCount += 1;
    if (String(data[i][h.User_ID]) === member.userId) targetRow = i + 1;
  }
  if (targetRow < 0) throw new PublicError_("AUTH_INVALID", "회원 정보를 찾을 수 없습니다.");
  if (normalizeGymCode_(data[targetRow - 1][h.GYM_Code]) !== member.gymCode) throw new PublicError_("AUTH_INVALID", "소속 정보가 변경되었습니다. 다시 로그인해 주세요.");
  if (targetGym !== "GYM-0000" && targetCount >= PMEX_CONFIG.MAX_GYM_MEMBERS) throw new PublicError_("GYM_FULL", "이동하려는 체육관의 정원이 가득 찼습니다.");
  const oldGym = member.gymCode;
  membershipSet_(plan, member.sheet, [targetRow, h.GYM_Code + 1], [[targetGym]]);
  membershipSet_(plan, member.sheet, [targetRow, h.Left_At + 1], [[targetGym === "GYM-0000" ? new Date().toISOString() : ""]]);
  planPrevGym_(plan, member.sheet, h, targetRow, oldGym, targetGym === "GYM-0000" ? "leave" : "transfer");
  planRemoveUserFromStrategies_(plan, oldGym, member.userId);
  membershipAuthVersion_(plan, "USER", member.userId);
  membershipGymVersion_(plan, oldGym);
  membershipGymVersion_(plan, targetGym);
  return membershipPlanResult_(plan, "체육관 이전이 완료되었습니다.", { gymCode: targetGym, loggedOut: true });

}

function planKickMember_(payload, plan) {
  const member = PMEX_REQUEST_CONTEXT.member;
  const targetUserId = validateUserId_(payload.targetUserId);
  if (targetUserId === member.userId) throw new PublicError_("INVALID_TARGET", "관리자 본인은 강퇴할 수 없습니다.");
  assertNoPendingAtomic_();
  requireAdmin_(payload, "kick");
  const data = member.sheet.getDataRange().getValues();
  const h = headerMap_(data[0]);
  const actor = data.slice(1).find(function(row) { return String(row[h.User_ID]) === member.userId; });
  if (!actor || normalizeGymCode_(actor[h.GYM_Code]) !== member.gymCode) throw new PublicError_("AUTH_INVALID", "소속 정보가 변경되었습니다. 다시 로그인해 주세요.");
  let targetRow = -1;
  for (let i = 1; i < data.length; i++) {
    if (String(data[i][h.User_ID]) === targetUserId && normalizeGymCode_(data[i][h.GYM_Code]) === member.gymCode) { targetRow = i + 1; break; }
  }
  if (targetRow < 0) throw new PublicError_("MEMBER_NOT_FOUND", "해당 멤버를 찾을 수 없습니다.");
  membershipSet_(plan, member.sheet, [targetRow, h.GYM_Code + 1], [["GYM-0000"]]);
  membershipSet_(plan, member.sheet, [targetRow, h.Left_At + 1], [[new Date().toISOString()]]);
  planPrevGym_(plan, member.sheet, h, targetRow, member.gymCode, "kick");
  planRemoveUserFromStrategies_(plan, member.gymCode, targetUserId);
  membershipAuthVersion_(plan, "USER", targetUserId);
  membershipGymVersion_(plan, member.gymCode);
  membershipGymVersion_(plan, "GYM-0000");
  return membershipPlanResult_(plan, "멤버 강퇴가 완료되었습니다.", { targetUserId: targetUserId, dataVersion: membershipPlannedGymVersion_(plan, member.gymCode) });

}

function planDeleteMember_(payload, plan) {
  const member = PMEX_REQUEST_CONTEXT.member;
  assertNoPendingAtomic_();
  refreshMemberContextUnderLock_(member);
  planPreserveDeletedVotes_(plan, [member.userId]);
  planRemoveUserFromStrategies_(plan, member.gymCode, member.userId);
  plan.writes.push({ deleteDimension: { range: { sheetId: member.sheet.getSheetId(), dimension: "ROWS", startIndex: member.rowIndex - 1, endIndex: member.rowIndex } } });
  membershipAuthVersion_(plan, "USER", member.userId);
  membershipGymVersion_(plan, member.gymCode);
  return membershipPlanResult_(plan, "회원 탈퇴 및 데이터 삭제가 완료되었습니다.", { loggedOut: true });

}

const PMEX_CLOSE_GYM_PHRASE = "체육관 폐쇄";
// Closing a gym moves every member (the admin too) to GYM-0000 with Prev_Gym recorded,
// then deletes the gym and its strategy row. Rosters, votes and accounts stay.
// The admin must type "<gym name>/체육관 폐쇄" exactly.
function planCloseGym_(payload, plan) {
  const member = PMEX_REQUEST_CONTEXT.member;
  const gym = member.gymCode;
  if (gym === "GYM-0000") throw new PublicError_("INVALID_GYM", "무소속은 폐쇄할 수 없습니다.");
  assertNoPendingAtomic_();
  refreshMemberContextUnderLock_(member);
  requireAdmin_(payload, "close_gym");
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const gymSheet = requireSheet_(ss, "Gym_List");
  const strategySheet = requireSheet_(ss, "Strategy_DB");
  const gymInfo = findGymRow_(gymSheet, gym);
  if (!gymInfo) throw new PublicError_("GYM_NOT_FOUND", "체육관 정보를 찾을 수 없습니다.");
  const gymName = String(stripPrefix_(gymInfo.row[1], "N_")).trim();
  const typed = String(payload.confirmText === undefined || payload.confirmText === null ? "" : payload.confirmText).trim();
  const cut = typed.lastIndexOf("/");
  const typedName = cut >= 0 ? typed.substring(0, cut).trim() : "";
  const typedPhrase = cut >= 0 ? typed.substring(cut + 1).trim() : "";
  if (!gymName || typedName !== gymName || typedPhrase !== PMEX_CLOSE_GYM_PHRASE) {
    throw new PublicError_("CLOSE_CONFIRM_MISMATCH", "확인 문구가 일치하지 않습니다. \"" + gymName + "/" + PMEX_CLOSE_GYM_PHRASE + "\"를 정확히 입력해 주세요.");
  }
  const data = member.sheet.getDataRange().getValues();
  const h = headerMap_(data[0]);
  const now = new Date().toISOString();
  let moved = 0;
  for (let i = 1; i < data.length; i++) {
    if (normalizeGymCode_(data[i][h.GYM_Code]) !== gym) continue;
    const userId = String(data[i][h.User_ID]).trim();
    membershipSet_(plan, member.sheet, [i + 1, h.GYM_Code + 1], [["GYM-0000"]]);
    membershipSet_(plan, member.sheet, [i + 1, h.Left_At + 1], [[now]]);
    planPrevGym_(plan, member.sheet, h, i + 1, gym, "closed", gymName);
    membershipAuthVersion_(plan, "USER", userId);
    moved += 1;
  }
  membershipSheet_(plan, strategySheet);
  const strategyData = strategySheet.getDataRange().getValues();
  for (let i = 1; i < strategyData.length; i++) {
    if (normalizeGymCode_(strategyData[i][0]) === gym) {
      plan.writes.push({ deleteDimension: { range: { sheetId: strategySheet.getSheetId(), dimension: "ROWS", startIndex: i, endIndex: i + 1 } } });
      break;
    }
  }
  membershipSheet_(plan, gymSheet);
  plan.writes.push({ deleteDimension: { range: { sheetId: gymSheet.getSheetId(), dimension: "ROWS", startIndex: gymInfo.rowIndex - 1, endIndex: gymInfo.rowIndex } } });
  membershipAuthVersion_(plan, "GYM_ADMIN", gym);
  membershipGymVersion_(plan, gym);
  membershipGymVersion_(plan, "GYM-0000");
  return membershipPlanResult_(plan, "체육관이 폐쇄되었습니다. 멤버 " + moved + "명이 무소속으로 옮겨졌습니다.", { closedGymCode: gym, movedMembers: moved, loggedOut: true });
}

function planReissueGymCode_(payload, plan) {
  const member = PMEX_REQUEST_CONTEXT.member;
  const oldGym = member.gymCode;
  if (oldGym === "GYM-0000") throw new PublicError_("INVALID_GYM", "무소속 코드는 재발급할 수 없습니다.");
  assertNoPendingAtomic_();
  refreshMemberContextUnderLock_(member);
  requireAdmin_(payload, "reissue_code");
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const gymSheet = requireSheet_(ss, "Gym_List");
  const strategySheet = requireSheet_(ss, "Strategy_DB");
  const gymData = gymSheet.getDataRange().getValues();
  const existing = {};
  let gymRow = -1;
  for (let i = 1; i < gymData.length; i++) {
    const code = normalizeGymCode_(gymData[i][0]);
    existing[code] = true;
    if (code === oldGym) gymRow = i + 1;
  }
  if (gymRow < 0) throw new PublicError_("GYM_NOT_FOUND", "체육관 정보를 찾을 수 없습니다.");
  const newGym = generateGymCode_(existing);
  membershipSet_(plan, gymSheet, [gymRow, 1], [[newGym]]);
  const memberData = member.data;
  const h = headerMap_(memberData[0]);
  const gymColumn = [];
  for (let i = 1; i < memberData.length; i++) {
    const value = normalizeGymCode_(memberData[i][h.GYM_Code]);
    gymColumn.push([value === oldGym ? newGym : value]);
  }
  if (gymColumn.length) membershipSet_(plan, member.sheet, [2, h.GYM_Code + 1, gymColumn.length, 1], gymColumn);
  const strategyData = strategySheet.getDataRange().getValues();
  for (let i = 1; i < strategyData.length; i++) {
    if (normalizeGymCode_(strategyData[i][0]) === oldGym) { membershipSet_(plan, strategySheet, [i + 1, 1], [[newGym]]); break; }
  }
  membershipAuthVersion_(plan, "GYM_ADMIN", oldGym);
  membershipAuthVersion_(plan, "GYM_ADMIN", newGym);
  membershipGymVersion_(plan, oldGym);
  membershipGymVersion_(plan, newGym);
  member.gymCode = newGym;
  return membershipPlanResult_(plan, "체육관 코드가 재발급되었습니다.", {
    oldGymCode: oldGym, newGymCode: newGym, dataVersion: membershipPlannedGymVersion_(plan, newGym)
  });

}

function planRemoveUserFromStrategies_(plan, gymCode, userId) {
  if (!gymCode || gymCode === "GYM-0000") return false;
  const sheet = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Strategy_DB");
  const data = sheet.getDataRange().getValues();
  let targetRow = -1;
  let row = null;
  for (let i = 1; i < data.length; i++) if (normalizeGymCode_(data[i][0]) === gymCode) { targetRow = i + 1; row = data[i].slice(0, 22); break; }
  if (targetRow < 0) return false;
  let dirty = false;
  for (let round = 1; round <= 20; round++) {
    const roundData = sanitizeStrategyRoundForOutput_(parseJsonObject_(row[round + 1]));
    let roundDirty = false;
    Object.keys(roundData).forEach(function(typeKey) {
      const typeData = roundData[typeKey];
      if (!typeData || !typeData.positions) return;
      Object.keys(typeData.positions).forEach(function(posKey) {
        const before = Array.isArray(typeData.positions[posKey]) ? typeData.positions[posKey] : [];
        const after = before.filter(function(user) { return String(user.userId) !== String(userId); });
        if (after.length !== before.length) { typeData.positions[posKey] = after; roundDirty = true; }
      });
      if (String(typeData.debuffReqUserId || "") === String(userId)) {
        delete typeData.debuffReqUserId;
        delete typeData.debuffReqUserName;
        delete typeData.debuffReqData;
        delete typeData.isMainDpsReq;
        roundDirty = true;
      }
      recalculateTypeFlags_(typeData);
    });
    if (roundDirty) { row[round + 1] = JSON.stringify(roundData); dirty = true; }
  }
  if (dirty) {
    row[1] = new Date().toISOString();
    membershipSet_(plan, sheet, [targetRow, 2, 1, 21], [row.slice(1, 22)]);
  }
  return dirty;
}

function planPreserveDeletedVotes_(plan, userIds) {
  const ids = {};
  userIds.forEach(function(id) { ids[String(id)] = true; });
  const sheet = requireSheet_(SpreadsheetApp.getActiveSpreadsheet(), "Char_DB");
  const data = sheet.getDataRange().getValues();
  const voteCol = charDbLayout_(data[0]).vote;
  const output = [];
  let changed = 0;
  for (let i = 1; i < data.length; i++) {
    const votes = decodeVotes_(data[i][voteCol]);
    let dirty = false;
    Object.keys(ids).forEach(function(userId) {
      if (!votes[userId]) return;
      const vote = votes[userId];
      if (votes.Deleted_member) votes.Deleted_member.score = Number(((Number(votes.Deleted_member.score || 0) + Number(vote.score || 0)) / 2).toFixed(2));
      else votes.Deleted_member = Object.assign({}, vote, { tier: "Deleted", weight: 1 });
      delete votes[userId];
      dirty = true;
      changed += 1;
    });
    output.push([dirty ? encodeVotes_(votes) : data[i][voteCol]]);
  }
  if (output.length && changed) membershipSet_(plan, sheet, [2, voteCol + 1, output.length, 1], output);
  if (changed) membershipTierVersion_(plan);
  return changed;
}

// Durable membership operations. Recovery key is a temporary bearer credential,
// never a PIN and never sufficient to restore gym-admin mode after page close.
function membershipIdentity_(payload) {
  const id = String(payload.operationId || ""), key = String(payload.operationKey || "");
  const match = /^OP-(\d{13})-([a-f0-9-]{36})$/.exec(id);
  if (!match || !/^[a-f0-9]{64}$/.test(key)) throw new PublicError_("BAD_OPERATION_ID", "최신 앱에서 회원 작업을 다시 시작해 주세요.", { operationState: "not_committed" });
  const digest = bytesToHex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, key, Utilities.Charset.UTF_8));
  const uuid = digest.substring(0,8)+"-"+digest.substring(8,12)+"-"+digest.substring(12,16)+"-"+digest.substring(16,20)+"-"+digest.substring(20,32);
  if (match[2] !== uuid) throw new PublicError_("BAD_OPERATION_PROOF", "작업 확인 키가 일치하지 않습니다.");
  return { id: id, keyHash: digest, createdAt: Number(match[1]) };
}
function membershipBodyHash_(payload, action) {
  const fields = { createGym: ["gymName","adminPin"], registerMember: ["gymCode","memberName","pin"],
    leaveGym: [], transferGym: ["targetGymCode"], kickMember: ["targetUserId"], deleteMember: [], reissueGymCode: [], closeGym: ["confirmText"] };
  const body = { action: action };
  fields[action].forEach(function(key) { body[key] = payload[key] === undefined ? null : payload[key]; });
  // A keyed hash prevents offline guessing of short PINs from receipt hashes.
  return base64UrlEncodeBytes_(Utilities.computeHmacSha256Signature(stableOperationJson_(body), getTokenSigningKey_(), Utilities.Charset.UTF_8));
}
function membershipSheet_(plan, sheet) {
  const name = sheet.getName();
  if (plan.checked[name]) return;
  const headers = PMEX_HEADERS[name];
  if (!headers) throw new PublicError_("SCHEMA_ERROR", "회원 변경 대상 시트를 확인할 수 없습니다.");
  assertAtomicHeaders_(sheet.getRange(1,1,1,headers.length).getValues()[0], headers, name);
  plan.checked[name] = true;
}
function membershipSet_(plan, sheet, range, values) {
  membershipSheet_(plan, sheet);
  plan.writes.push(atomicUpdateCells_(sheet, range[0], range[1], values));
}
function membershipAppend_(plan, sheet, row) {
  membershipSheet_(plan, sheet);
  plan.writes.push({ appendCells: { sheetId: sheet.getSheetId(), rows: atomicRows_([row]), fields: "userEnteredValue" } });
}
function membershipAuthVersion_(plan, kind, id) {
  const key = "AUTH_VERSION_" + kind + "_" + id;
  if (!plan.effects[key]) plan.effects[key] = String((parseInt(getAuthVersion_(kind,id),10)||1)+1);
  return plan.effects[key];
}
function membershipGymVersion_(plan, gym) {
  const key = "GYM_DATA_VERSION_" + gym;
  if (!plan.effects[key]) plan.effects[key] = String(Date.now()) + "_" + Utilities.getUuid().substring(0,6);
  return plan.effects[key];
}
function membershipTierVersion_(plan) { plan.effects.TIER_DATA_VERSION = String(Date.now()) + "_" + Utilities.getUuid().substring(0,6); }
function membershipPlannedGymVersion_(plan, gym) { return plan.effects["GYM_DATA_VERSION_"+gym] || getGymDataVersion_(gym); }
function membershipPlanResult_(plan, message, data) { plan.message=message;plan.result=data;return plan; }
function membershipAfter_(plan, action) {
  if (action === "createGym") return null;
  if (action === "deleteMember") return { deleted: true };
  const member = PMEX_REQUEST_CONTEXT.member;
  const gym = (action === "leaveGym" || action === "closeGym") ? "GYM-0000" : action === "transferGym" ? plan.result.gymCode : member.gymCode;
  return { userId: member.userId, gymCode: gym,
    authVersion: plan.effects["AUTH_VERSION_USER_"+member.userId] || getAuthVersion_("USER",member.userId),
    adminVersion: plan.effects["AUTH_VERSION_GYM_ADMIN_"+gym] || getAuthVersion_("GYM_ADMIN",gym) };
}
function handleMembershipOperation_(payload, action) {
  const identity = membershipIdentity_(payload);
  // Initialize/read signing key before taking the transaction lock (no nested lock).
  const hash = action === "recoverMembershipOperation" ? null : membershipBodyHash_(payload, action);
  const lock = scriptLock_();
  if (!lock.tryLock(PMEX_CONFIG.MEMBERSHIP_LOCK_MS)) throw busyError_();
  let started = false;
  try {
    assertNoPendingAtomic_();
    const ss = SpreadsheetApp.getActiveSpreadsheet(), log = operationLog_(ss);
    const row = findStrategyReceipt_(log, identity.id);
    if (row) {
      const receipt = parseJsonObject_(row[5]);
      if (receipt.kind !== "membership" || receipt.keyHash !== identity.keyHash ||
          (hash && (String(row[3]) !== hash || receipt.action !== action))) throw new PublicError_("OPERATION_CONFLICT", "다른 내용의 회원 작업 식별자를 재사용할 수 없습니다.", { operationState: "unknown" });
      return membershipResultResponse_(receipt, identity.id, payload, true);
    }
    const props = scriptProps_();
    if (action === "recoverMembershipOperation") {
      if (identity.createdAt < Date.now()-86400000 || identity.createdAt > Date.now()+300000) throw new PublicError_("OPERATION_HISTORY_UNAVAILABLE", "보관된 처리 이력을 찾을 수 없습니다. 소유자가 현재 데이터를 확인해야 합니다.", {operationState:"unknown"});
      // A queued original request might not have begun. Tombstone it under the same lock.
      cancelMembershipIdentity_(identity.id);
      return createResponse(true, "회원 작업은 반영되지 않았습니다. 내용을 확인하고 다시 실행해 주세요.", { operationId: identity.id, operationState: "not_committed" });
    }
    if (membershipCancellations_()[identity.id]) throw new PublicError_("OPERATION_CANCELLED", "미처리 확인 과정에서 취소된 작업입니다. 다시 시작해 주세요.", { operationState: "not_committed" });
    if (Date.now()-identity.createdAt > 86400000 || identity.createdAt > Date.now()+300000) throw new PublicError_("OPERATION_EXPIRED", "작업 유효 시간이 지났습니다. 다시 시작해 주세요.", { operationState: "not_committed" });
    if (!PMEX_PUBLIC_ACTIONS[action]) {
      authenticateMemberRequest_(payload, action);
      const scope = PMEX_ADMIN_ACTION_SCOPES[action];
      if (scope) requireAdmin_(payload, scope);
      else refreshPresentedAdminToken_(payload);
    } else PMEX_REQUEST_CONTEXT.member = null;
    const actor = PMEX_REQUEST_CONTEXT.member;
    const before = actor ? { userId:actor.userId,gymCode:actor.gymCode,authVersion:getAuthVersion_("USER",actor.userId),adminVersion:getAuthVersion_("GYM_ADMIN",actor.gymCode) } : null;
    const plan = { writes:[], effects:{}, checked:{} };
    if (actor) membershipSheet_(plan, actor.sheet);
    const planners = { createGym:planCreateGym_,registerMember:planRegisterMember_,leaveGym:planLeaveGym_,transferGym:planTransferGym_,kickMember:planKickMember_,deleteMember:planDeleteMember_,reissueGymCode:planReissueGymCode_,closeGym:planCloseGym_ };
    planners[action](payload,plan);
    const receipt = { kind:"membership",action:action,keyHash:identity.keyHash,message:plan.message,result:plan.result,before:before,after:membershipAfter_(plan,action) };
    const operation = { id:identity.id,hash:hash,actor:before?before.userId:"PUBLIC",gym:before?before.gymCode:"GYM-0000",sheet:log,effects:plan.effects };
    started = true;
    commitStrategyOperation_(ss,operation,plan.writes,receipt);
    return membershipResultResponse_(receipt,identity.id,payload,false);
  } catch(error) {
    // Only pre-write validation is definitively uncommitted. Unknown transport stays pending.
    if (!started && error && error.isPublicError && !(error.data && error.data.operationState) && !["TX_PENDING","OPERATION_CONFLICT"].includes(error.code)) error.data=Object.assign({},error.data,{operationState:"not_committed"});
    throw error;
  } finally { lock.releaseLock(); }
}
function membershipResultResponse_(receipt, id, payload, replayed) {
  const after=receipt.after;
  let current=null;
  if (replayed && receipt.action === "createGym" && !findGymRow_(requireSheet_(SpreadsheetApp.getActiveSpreadsheet(),"Gym_List"),receipt.result.gymCode)) throw new PublicError_("MEMBERSHIP_STATE_CHANGED", "체육관 생성은 처리됐지만 이후 코드가 변경되거나 체육관이 삭제되었습니다.", {operationId:id,operationState:"committed"});
  if (after && !after.deleted && replayed) {
    current=loadMemberContextById_(after.userId);
    if (!current || normalizeGymCode_(current.row[current.headers.GYM_Code]) !== after.gymCode ||
        String(getAuthVersion_("USER",after.userId)) !== after.authVersion) throw new PublicError_("MEMBERSHIP_STATE_CHANGED", "작업은 처리됐지만 이후 회원 상태가 바뀌었습니다. 현재 계정으로 다시 접속해 주세요.", {operationId:id,operationState:"committed"});
  } else if (after && !after.deleted) current=PMEX_REQUEST_CONTEXT.member;
  if (receipt.action === "registerMember" || receipt.action === "reissueGymCode") {
    const tokens=issueMemberTokens_(after.userId,after.gymCode);
    PMEX_REQUEST_CONTEXT.authResponse.accessToken=tokens.accessToken;
    PMEX_REQUEST_CONTEXT.authResponse.refreshToken=tokens.refreshToken;
    // Only the still-open original app can carry its old admin grant. Recovery key alone
    // must NEVER restore admin mode after reload or disclose the gym PIN.
    if (receipt.action === "reissueGymCode") {
      const old=verifySignedToken_(payload.adminToken,"gym_admin"),b=receipt.before;
      if (old.ok && old.claims.sub===b.userId && old.claims.gymCode===b.gymCode &&
          old.claims.userAuthVersion===b.authVersion && old.claims.authVersion===b.adminVersion &&
          getAuthVersion_("GYM_ADMIN",after.gymCode)===after.adminVersion) {
        current.userId=after.userId;current.gymCode=after.gymCode;PMEX_REQUEST_CONTEXT.member=current;
        PMEX_REQUEST_CONTEXT.authResponse.adminToken=issueAdminToken_(after.gymCode);
      }
    }
  }
  const result=Object.assign({},receipt.result);
  if (replayed && receipt.action === "registerMember") {
    const user=memberRowToPublic_(current.row,current.headers);
    result.name=user.name;result.tier=user.tier;result.repChar=user.repChar;
  }
  return createResponse(true, receipt.message, Object.assign(result,{operationId:id,operationState:"committed",membershipAction:receipt.action,replayed:!!replayed}));
}
function membershipCancellations_() {
  const raw=scriptProps_().getProperty("MEMBERSHIP_CANCELLATIONS");
  let entries={};try {if(raw)entries=JSON.parse(raw);}catch(error){throw new PublicError_("TX_PENDING","회원 작업 취소 확인 정보가 손상되었습니다.",{operationState:"unknown"});}
  if(!entries || Array.isArray(entries) || typeof entries!=="object")throw new PublicError_("TX_PENDING","회원 작업 취소 확인 정보가 손상되었습니다.",{operationState:"unknown"});
  Object.keys(entries).forEach(function(id){const m=/^OP-(\d{13})-/.exec(id);if(!m||Number(m[1])<Date.now()-2*86400000)delete entries[id];});
  return entries;
}
function cancelMembershipIdentity_(id) {
  const entries=membershipCancellations_();
  if(!entries[id]&&Object.keys(entries).length>=40)throw new PublicError_("RECOVERY_CAPACITY","미처리 확인 요청이 많습니다. 잠시 후 다시 확인하거나 소유자에게 문의해 주세요.",{operationState:"unknown"});
  entries[id]=true;
  scriptProps_().setProperty("MEMBERSHIP_CANCELLATIONS",JSON.stringify(entries));
}
// Optional owner trigger; expired IDs cannot start new writes after tombstone cleanup.
function pruneCancelledMembershipOperations() {
  const lock=scriptLock_();if(!lock.tryLock(2000))throw busyError_();
  try {
    const entries=membershipCancellations_();scriptProps_().setProperty("MEMBERSHIP_CANCELLATIONS",JSON.stringify(entries));
    return {retained:Object.keys(entries).length};
  } finally {lock.releaseLock();}
}
