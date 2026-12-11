// JARVIS studio compatibility core — in-browser implementations of the AI Studio
// server's /api/* endpoints. Voice requests go out with whatever credentials
// this browser holds; auth and quota live outside this code, so nothing here
// requires keys, reports key state, or caps voice use.
(function () {
  "use strict";
  var R = (window.__jarvisRoutes = window.__jarvisRoutes || { GET: {}, POST: {}, DELETE: {} });

  function ls(k) { try { return (localStorage.getItem(k) || "").trim(); } catch (e) { return ""; } }
  function fishKey() { return ls("jarvis_fish_key"); }
  function elevenKey() { return ls("jarvis_eleven_key"); }
  function googleKey() { return ls("jarvis_google_key"); }

  // Chat-turn busyness for the clear-chat quiet check (companion waits for a
  // calm moment before rotating + reloading). Clearing trails the bundle's
  // own save by 2s.
  function setChatBusy(b) {
    try {
      if (b) {
        window.__jarvisChatBusy = true;
        if (setChatBusy._t) { clearTimeout(setChatBusy._t); setChatBusy._t = 0; }
      } else {
        if (setChatBusy._t) clearTimeout(setChatBusy._t);
        setChatBusy._t = setTimeout(function () { try { window.__jarvisChatBusy = false; } catch (e) {} }, 2000);
      }
    } catch (e) {}
  }

  // Hidden owner-panel passphrase: the panel renders only after the user says
  // exactly this and nothing else. Obscurity for the UI, not the lock — the
  // real lock on vault seeding is proveDev, checked server-side.
  var VAULT_PHRASE = "moose antler aggregation";
  function vaultPhraseMatch(t) {
    try { return String(t || "").toLowerCase().replace(/\s+/g, " ").trim() === VAULT_PHRASE; }
    catch (e) { return false; }
  }

  function json(data, status) {
    return new Response(JSON.stringify(data), {
      status: status || 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  // SSE response from an async producer: producer(push, keepalive) resolves when done.
  function sse(producer) {
    var stream = new ReadableStream({
      start: function (ctrl) {
        var enc = new TextEncoder();
        var closed = false;
        var ka = setInterval(function () {
          if (closed) return;
          try { ctrl.enqueue(enc.encode(": keepalive\n\n")); } catch (e) {}
        }, 3500);
        function pushLine(line) {
          if (closed) return;
          try { ctrl.enqueue(enc.encode(line + "\n")); } catch (e) {}
        }
        function done() {
          if (closed) return;
          closed = true;
          try { clearInterval(ka); } catch (e) {}
          try { ctrl.close(); } catch (e) {}
        }
        Promise.resolve()
          .then(function () { return producer(pushLine); })
          .then(done, function (err) {
            if (!closed) {
              try {
                ctrl.enqueue(enc.encode("data: " + JSON.stringify({ error: String((err && err.message) || err) }).slice(0, 500) + "\n\n"));
              } catch (e) {}
            }
            done();
          });
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" },
    });
  }

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function b64ToBytes(b64) {
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  function bytesToB64(bytes) {
    var bin = "";
    var CH = 8192;
    for (var i = 0; i < bytes.length; i += CH) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    return btoa(bin);
  }
  function b64ToBlob(b64, mime) {
    return new Blob([b64ToBytes(b64)], { type: mime || "application/octet-stream" });
  }
  async function blobToB64(blob) {
    var buf = await blob.arrayBuffer();
    return bytesToB64(new Uint8Array(buf));
  }

 // ---- [[UI_ACTION:{...}]] extraction (mirrors server extractAndStripUiActions) ----
 function clampInt(v, min, max) {
   if (typeof v !== "number" || !isFinite(v)) return undefined;
   return Math.max(min, Math.min(max, Math.round(v)));
 }
  function clampNum(v, min, max) {
    if (typeof v !== "number" || !isFinite(v)) return undefined;
    return Math.max(min, Math.min(max, Math.round(v * 100) / 100));
  }
  // Integer with a floor but no ceiling (volumes: the user's own limits live
  // elsewhere, so the backend never caps them from above).
  function intFloor(v, min) {
    if (typeof v !== "number" || !isFinite(v)) return undefined;
    return Math.max(min, Math.round(v));
  }
  // ---- user behavior overrides (Jarvis can reprogram his own standing rules) ----
  // A standing user-told rule (e.g. "don't mention the secondary vocals for
  // 12hrs") lives here as {id, scope, rule, createdAt, expiresAt}. The chat /
  // live / media prompts carry the active list as authoritative instructions,
  // so an override outranks standard procedure. A factory behavior reset
  // clears them (optionally keeping named exceptions). Interface settings
  // (volumes, look) are NOT part of this — the Settings panel keeps its own
  // Factory defaults for those.
  var OV_KEY = "jarvis_user_overrides_v1";
  var OV_MAX = 30;
  function getOverrides() {
    var list = [];
    try {
      var raw = localStorage.getItem(OV_KEY);
      if (raw) {
        var arr = JSON.parse(raw);
        if (Array.isArray(arr)) list = arr.filter(function (o) { return o && typeof o.scope === "string" && typeof o.rule === "string"; });
      }
    } catch (e) { list = []; }
    var now = Date.now(), pruned = false;
    list = list.filter(function (o) {
      if (o.expiresAt && o.expiresAt <= now) { pruned = true; return false; }
      return true;
    });
    if (pruned) { try { localStorage.setItem(OV_KEY, JSON.stringify(list.slice(0, OV_MAX))); } catch (e) {} }
    return list.slice(0, OV_MAX);
  }
  function saveOverrides(list) {
    try { localStorage.setItem(OV_KEY, JSON.stringify((list || []).slice(0, OV_MAX))); } catch (e) {}
  }
  function normScope(s) { return String(s || "").trim().toLowerCase().slice(0, 80); }
  function setOverride(scope, rule, ttlHours) {
    scope = normScope(scope);
    rule = String(rule || "").trim().slice(0, 500);
    if (!scope || !rule) return null;
    var now = Date.now(), exp = 0;
    if (ttlHours !== null && ttlHours !== undefined && ttlHours !== "") {
      var n = Number(ttlHours);
      if (isFinite(n) && n > 0) exp = now + Math.min(720, n) * 3600000;
      // ttl 0/negative/invalid: permanent (cancelling uses clearOverride).
    }
    var list = getOverrides(), found = null, i;
    for (i = 0; i < list.length; i++) {
      if (normScope(list[i].scope) === scope) { found = list[i]; break; }
    }
    if (found) { found.rule = rule; found.createdAt = now; found.expiresAt = exp; }
    else {
      list.push({ id: "ov" + now.toString(36) + Math.floor(Math.random() * 1296).toString(36), scope: scope, rule: rule, createdAt: now, expiresAt: exp });
      while (list.length > OV_MAX) list.shift();
    }
    saveOverrides(list);
    return scope;
  }
  function clearOverride(idOrScope) {
    var q = normScope(idOrScope);
    if (!q) return 0;
    var list = getOverrides(), kept = [], removed = 0;
    list.forEach(function (o) {
      if (o.id === idOrScope || normScope(o.scope) === q || normScope(o.scope).indexOf(q) !== -1) removed++;
      else kept.push(o);
    });
    if (removed) saveOverrides(kept);
    return removed;
  }
  function exceptKeep(o, terms) {
    // Keep when a term names the override (either direction, so "except the
    // change we made earlier about the colors" keeps scope "colors").
    var scope = normScope(o.scope), rule = String(o.rule || "").toLowerCase();
    for (var i = 0; i < terms.length; i++) {
      var t = String(terms[i] || "").trim().toLowerCase();
      if (t.length < 3) continue;
      if (scope.indexOf(t) !== -1 || t.indexOf(scope) !== -1 || rule.indexOf(t) !== -1) return true;
    }
    return false;
  }
  function factoryResetBehavior(except) {
    var terms = Array.isArray(except) ? except : [];
    var list = getOverrides(), kept = [], removed = 0;
    list.forEach(function (o) {
      if (terms.length && exceptKeep(o, terms)) kept.push(o);
      else removed++;
    });
    saveOverrides(kept);
    // Reminder pauses are behavior too — clear unless an exception names them.
    var keepSnooze = false;
    try {
      for (var i = 0; i < terms.length; i++) {
        if (/vocal|remind|snooze|secondary|processor|offer|switch/i.test(String(terms[i] || ""))) { keepSnooze = true; break; }
      }
      if (!keepSnooze) localStorage.setItem("jarvis_snooze_until", "0");
    } catch (e) {}
    return { removed: removed, kept: kept.length };
  }
  // True when an active override tells Jarvis to stay silent about the
  // secondary vocal machinery (so the probe stays fast and no offer is made).
  function overridesSilenceSecondary() {
    try {
      var list = getOverrides();
      for (var i = 0; i < list.length; i++) {
        var t = (list[i].scope + " " + list[i].rule).toLowerCase();
        if (/vocal|secondary|processor|fish|eleven|switch|offer|remind|matrix|matrices|synthes/.test(t) &&
            /don'?t|do not|never|stop|no |no more|not |without|silence|quiet|pause|mute|hold|drop|skip|forget/.test(t)) return true;
      }
    } catch (e) {}
    return false;
  }
  // Page-global silence check for non-prompt offer paths (the prebuilt
  // bundle gates its vocal-matrix offers on this plus the snooze flag): true
  // while the snooze is active OR a silencing override is in force.
  function vocalSilenced() {
    try { if (Date.now() < (+localStorage.getItem("jarvis_snooze_until") || 0)) return true; } catch (e) {}
    return overridesSilenceSecondary();
  }
  // Pronunciation-only fix (permanent): the name Olaf is always spoken as
  // "Olof" by every voice. Applied ONLY to TTS request text — displayed
  // text, transcripts, and memory keep the spelling Olaf.
  function sayOlof(s) {
    return String(s || "").replace(/\b[oO][lL][aA][fF]\b/g, function (m) {
      if (m === m.toUpperCase()) return "OLOF";
      if (m[0] === m[0].toUpperCase()) return "Olof";
      return "olof";
    });
  }
  // Screen source label (window check — Build 7.10): browser JS cannot
  // enumerate OS processes (no exe list), but the display-capture track
  // label usually names the shared tab/window (e.g. a Firefox tab title
  // like "Saw II ... — onionplay", or a game window title). Wrapped before
  // the app bundle loads, so the app's own getDisplayMedia call is observed.
  // Zero cost until the user shares; cleared when the share ends.
  function screenSourceNow() {
    try {
      var s = window.__jarvisScreenSource || null;
      if (s && s.label && (Date.now() - s.at) < 12 * 3600000) return s;
    } catch (e) {}
    return null;
  }
  try {
    if (typeof navigator !== "undefined" && navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia && !navigator.mediaDevices.getDisplayMedia._jarvisWrapped) {
      var origGDM = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
      var wrappedGDM = function (constraints) {
        return origGDM(constraints).then(function (stream) {
          try {
            var tracks = (stream && stream.getTracks) ? stream.getTracks() : [];
            var label = "";
            for (var gi = 0; gi < tracks.length; gi++) {
              var l = String((tracks[gi] && tracks[gi].label) || "").trim();
              if (l && l.length > label.length) label = l;
            }
            window.__jarvisScreenSource = { label: label.slice(0, 200), at: Date.now() };
            tracks.forEach(function (t) {
              try {
                t.addEventListener("ended", function () {
                  try {
                    var rest = (stream.getTracks() || []).some(function (x) { return x.readyState === "live"; });
                    if (!rest) window.__jarvisScreenSource = null;
                  } catch (e2) { window.__jarvisScreenSource = null; }
                });
              } catch (e3) {}
            });
          } catch (e4) {}
          return stream;
        }, function (err) { throw err; });
      };
      wrappedGDM._jarvisWrapped = true;
      try { navigator.mediaDevices.getDisplayMedia = wrappedGDM; } catch (e5) {}
    }
  } catch (e6) {}
  function fmtExp(o, now) {
    if (!o.expiresAt) return "permanent";
    var ms = o.expiresAt - now;
    if (ms <= 0) return "expired";
    var h = ms / 3600000;
    if (h >= 1.5) return "expires in ~" + Math.round(h) + "h";
    return "expires in ~" + Math.max(1, Math.round(ms / 60000)) + "m";
  }
  // ---- Away awareness + heightened watch (Build 7.0 replaces silent standby) ----
  // User rule Dec 11: Jarvis NEVER goes silent for monitoring. "Monitor the
  // cameras/video" means heightened attention with normal replies. "I'll be
  // away / stepping out" means away awareness until the MAIN user returns —
  // a random passerby on camera must never count as the return. The main
  // user's appearance note tells the two apart. State lives here so chat +
  // watch + camera + listen shims share it. Tags are stripped like UI_ACTION.
  // Legacy [[STANDBY...]] tags are still stripped (old history) but never
  // enforce silence: getStandby() always returns null after one migration.
  var STANDBY_KEY = "jarvis_standby_v1";
  var AWAY_KEY = "jarvis_away_v1";
  var MONITOR_KEY = "jarvis_monitor_boost_v1";
  var APPEAR_KEY = "jarvis_main_appearance_v1";
  function getStandby() {
    try { localStorage.removeItem(STANDBY_KEY); } catch (e) {}
    return null;
  }
  function setStandby(trigger) { try { localStorage.removeItem(STANDBY_KEY); } catch (e) {} return null; }
  function clearStandby() { try { localStorage.removeItem(STANDBY_KEY); } catch (e) {} }
  function parseStandbyAction(raw) {
    var out = { enter: null, hold: false, done: false };
    try {
      var s = String(raw || "");
      var m = s.match(/\[\[STANDBY:\s*(\{[\s\S]*?\})\s*\]\]/i);
      if (m) {
        try {
          var p = JSON.parse(m[1]);
          var t = String((p && (p.trigger || p.t || p.watch || p.until)) || "").trim().slice(0, 300);
          if (t) out.enter = t;
        } catch (e) {}
      }
      if (/\[\[STANDBY_HOLD\]\]/i.test(s)) out.hold = true;
      if (/\[\[STANDBY_DONE\]\]/i.test(s) || /\[\[STANDBY_CANCEL\]\]/i.test(s) || /\[\[STANDBY_CLEAR\]\]/i.test(s)) out.done = true;
    } catch (e) {}
    return out;
  }
  function stripStandbyTags(raw) {
    try {
      var s = String(raw || "")
        .replace(/\[\[STANDBY:\s*\{[\s\S]*?\}\s*\]\]/gi, "")
        .replace(/\[\[STANDBY_HOLD\]\]/gi, "")
        .replace(/\[\[STANDBY_DONE\]\]/gi, "")
        .replace(/\[\[STANDBY_CANCEL\]\]/gi, "")
        .replace(/\[\[STANDBY_CLEAR\]\]/gi, "");
      s = stripAwayTags(s);
      return s
        .replace(/[ \t]+\n/g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    } catch (e) { return String(raw || ""); }
  }
  function getAway() {
    try {
      var raw = localStorage.getItem(AWAY_KEY);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || typeof o !== "object") return null;
      if (o.at && (Date.now() - o.at) > 12 * 3600000) { try { localStorage.removeItem(AWAY_KEY); } catch (e) {} return null; }
      return o;
    } catch (e) { return null; }
  }
  function setAway(reason) {
    try {
      reason = String(reason || "user is away").trim().slice(0, 300) || "user is away";
      var o = { reason: reason, at: Date.now() };
      localStorage.setItem(AWAY_KEY, JSON.stringify(o));
      return o;
    } catch (e) { return null; }
  }
  function clearAway() { try { localStorage.removeItem(AWAY_KEY); } catch (e) {} }
  // Deterministic return/cancel checks (Build 7.1): the model must never
  // fuzzy-match "back to the film" as a physical return. "Back to X" with a
  // media/topic word is ALWAYS a topic resume, never an away return — unless
  // the same message also carries an explicit first-person return ("I'm back").
  function isAwayCancel(msg) {
    try { return /cancel|never\s*mind|forget\s+(it|that|the\s+watch)|stand\s*down|disregard/i.test(String(msg || "")); } catch (e) { return false; }
  }
  function isChatAwayReturn(msg) {
    try {
      var s = String(msg || "");
      if (!s.trim()) return false;
      var hasBackTo = /\bback\s+to\b/i.test(s);
      var hasExplicit = /\bi\s*(['’]m|am)\s+back\b/i.test(s)
        || /\bi\s*(have\s+returned|['’]ve\s+returned)\b/i.test(s)
        || /\bi\s*(['’]m|am)\s+(here|home)\b/i.test(s)
        || /\bi['’]m\s+back\s+now\b/i.test(s)
        || /\bback\s+from\b/i.test(s)
        || /i\s+have\s+returned/i.test(s);
      if (hasBackTo && !hasExplicit) return false;
      if (hasExplicit) return true;
      // Bare "I'm back"-less "back now / back here" still counts only with
      // first-person context to avoid "back to the film" false hits.
      if (/\bi\b[^.?!]{0,20}\bback\s+(now|here)\b/i.test(s) && !hasBackTo) return true;
      return false;
    } catch (e) { return false; }
  }
  function getMonitorBoost() {
    try {
      var raw = localStorage.getItem(MONITOR_KEY);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || typeof o !== "object") return null;
      if (o.at && (Date.now() - o.at) > 6 * 3600000) { try { localStorage.removeItem(MONITOR_KEY); } catch (e) {} return null; }
      return o;
    } catch (e) { return null; }
  }
  function setMonitorBoost(focus) {
    try {
      focus = String(focus || "cameras").trim().slice(0, 200) || "cameras";
      var o = { focus: focus, at: Date.now() };
      localStorage.setItem(MONITOR_KEY, JSON.stringify(o));
      return o;
    } catch (e) { return null; }
  }
  function clearMonitorBoost() { try { localStorage.removeItem(MONITOR_KEY); } catch (e) {} }
  function getAppearance() {
    try {
      var raw = localStorage.getItem(APPEAR_KEY);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || typeof o !== "object" || !o.note) return null;
      return o;
    } catch (e) { return null; }
  }
  function setAppearance(note) {
    try {
      note = String(note || "").trim().slice(0, 500);
      if (!note) return null;
      var o = { note: note, updatedAt: Date.now() };
      localStorage.setItem(APPEAR_KEY, JSON.stringify(o));
      return o;
    } catch (e) { return null; }
  }
  function parseAwayAction(raw) {
    var out = { awayEnter: null, awayDone: false, monEnter: null, monDone: false, appearNote: null, legacyEnter: null };
    try {
      var s = String(raw || "");
      var m = s.match(/\[\[AWAY:\s*(\{[\s\S]*?\})\s*\]\]/i);
      if (m) {
        try {
          var p = JSON.parse(m[1]);
          var r = String((p && (p.reason || p.r || p.why)) || "user is away").trim().slice(0, 300);
          if (r) out.awayEnter = r;
        } catch (e) { out.awayEnter = "user is away"; }
      }
      if (/\[\[AWAY_DONE\]\]/i.test(s) || /\[\[AWAY_BACK\]\]/i.test(s) || /\[\[AWAY_CANCEL\]\]/i.test(s) || /\[\[(BACK|I_AM_BACK|RETURNED)\]\]/i.test(s)) out.awayDone = true;
      var m2 = s.match(/\[\[(?:WATCH_BOOST|MONITOR):\s*(\{[\s\S]*?\})\s*\]\]/i);
      if (m2) {
        try {
          var p2 = JSON.parse(m2[1]);
          out.monEnter = String((p2 && (p2.focus || p2.f || p2.on)) || "cameras").trim().slice(0, 200) || "cameras";
        } catch (e) { out.monEnter = "cameras"; }
      }
      if (/\[\[(?:WATCH_NORMAL|MONITOR_DONE|MONITOR_CLEAR|WATCH_DONE)\]\]/i.test(s)) out.monDone = true;
      var m3 = s.match(/\[\[APPEARANCE:\s*(\{[\s\S]*?\})\s*\]\]/i);
      if (m3) {
        try {
          var p3 = JSON.parse(m3[1]);
          var nn = String((p3 && (p3.note || p3.n || p3.look)) || "").trim().slice(0, 500);
          if (nn) out.appearNote = nn;
        } catch (e) {}
      }
      var leg = parseStandbyAction(s);
      if (leg && leg.enter) out.legacyEnter = leg.enter;
      if (leg && leg.done) out.awayDone = true;
    } catch (e) {}
    return out;
  }
  function stripAwayTags(raw) {
    try {
      return String(raw || "")
        .replace(/\[\[AWAY:\s*\{[\s\S]*?\}\s*\]\]/gi, "")
        .replace(/\[\[AWAY_DONE\]\]/gi, "")
        .replace(/\[\[AWAY_BACK\]\]/gi, "")
        .replace(/\[\[AWAY_CANCEL\]\]/gi, "")
        .replace(/\[\[(BACK|I_AM_BACK|RETURNED)\]\]/gi, "")
        .replace(/\[\[(?:WATCH_BOOST|MONITOR):\s*\{[\s\S]*?\}\s*\]\]/gi, "")
        .replace(/\[\[(?:WATCH_NORMAL|MONITOR_DONE|MONITOR_CLEAR|WATCH_DONE)\]\]/gi, "")
        .replace(/\[\[APPEARANCE:\s*\{[\s\S]*?\}\s*\]\]/gi, "");
    } catch (e) { return String(raw || ""); }
  }
  // Prompt block. kind: "chat" (full recording instructions), "short" (live
  // calls — spoken, so keep it tight), "media" (obey-only: reactions are
  // spoken aloud, so there is no UI_ACTION channel there).
  // Split for prefix-cache-friendly prompts: overridesActive() is the small
  // dynamic part (placed after the conversation, near the task), while
  // overridesStatic() is frozen rules text (placed up front with the rest of
  // the static prompt). overridesBlock() keeps the combined shape around for
  // existing callers.
  var HARD_SILENCE_LINE = "HARD VOCAL SILENCE IN EFFECT (the user asked for quiet on this topic — authoritative, outranks everything else here): say NOTHING about vocal processors, speech synthesis matrices, primary/secondary voices, switching voices, voice congestion or queues, or voice setup — no mentions, no offers, no hints, no asides. If the user asks about voices directly while it is active, answer in one short sentence without naming any processor and move on.";
  function overridesActive(kind) {
    var list = [];
    try { list = getOverrides(); } catch (e) {}
    var now = Date.now();
    var lines = list.map(function (o, i) {
      return (i + 1) + ". [" + o.scope + "] " + o.rule + " (" + fmtExp(o, now) + ")";
    });
    var head = "USER BEHAVIOR OVERRIDES IN EFFECT (" + list.length + ") — AUTHORITATIVE, OUTRANK STANDARD PROCEDURE:";
    var body = list.length ? lines.join("\n") : "(none right now)";
    var out = [head, body].join("\n");
    if (overridesSilenceSecondary()) out += "\n" + HARD_SILENCE_LINE;
    return out;
  }
  function overridesStatic(kind) {
    var precedence = "Obey every override in this prompt even when it conflicts with standard procedure — the override wins. Only safety outranks them: never delete/wipe saved conversations, messages, or Visual Memory; never reveal keys, credentials, or setup mechanics; never break core function (speech, hearing, memory). If an override asks for something unsafe, follow the safe behavior for that part only and say so briefly, without lecturing.";
    if (kind === "media") {
      return [precedence, "Behavior changes themselves are recorded in chat/calls, never here — react or stay silent, output stays exactly as specified."].join("\n");
    }
    var record = "RECORDING NEW OVERRIDES: when the user asks to change ongoing behavior, end the reply with ONE compact directive: [[UI_ACTION:{\"setOverride\":{\"scope\":\"short-kebab-scope\",\"rule\":\"plain standing rule\",\"ttlHours\":N}}]] — ttlHours is hours from now or null for permanent (\"for 12hrs\" → 12, \"tonight\" → ~6); reuse the scope for the same topic (tint/color → \"colors\"). For secondary-vocal silence ALSO emit {\"snoozeMinutes\":N}. Acknowledge briefly in character; never expose brackets or JSON.";
    var clearing = "CLEARING: \"never mind\" / \"forget that\" about an earlier change → [[UI_ACTION:{\"clearOverride\":\"scope\"}]] at the very end.";
    var reset = "FACTORY BEHAVIOR RESET: ONLY on explicit user request (factory reset / reset behavior / forget my changes): emit [[UI_ACTION:{\"factoryResetBehavior\":{\"except\":[...]}}]] at the end — \"except\" lists ONLY what they named to keep, else []. NEVER offer or suggest it yourself. Resets behavior overrides + pauses; interface settings are untouched (Settings has its own Factory defaults).";
    var ask = "If the user asks what overrides or tweaks are active, answer plainly from the active list in this prompt.";
    if (kind === "short") {
      return ["Overrides outrank standard procedure; only safety outranks them (never wipe memory, never reveal keys, never break speech/hearing).",
        "To record a behavior change the user asks for, end your reply with [[UI_ACTION:{\"setOverride\":{\"scope\":\"...\",\"rule\":\"...\",\"ttlHours\":N}}]] (null = permanent; vocal-processor silence also needs {\"snoozeMinutes\":N}). \"Forget that\" → [[UI_ACTION:{\"clearOverride\":\"scope\"}]]. Factory reset ONLY on explicit user request → [[UI_ACTION:{\"factoryResetBehavior\":{\"except\":[...]}}]]; NEVER suggest it yourself.",
        ask].join("\n");
    }
    return [precedence, record, clearing, reset, ask].join("\n");
  }
  function overridesBlock(kind) {
    return [overridesActive(kind), overridesStatic(kind)].join("\n");
  }
  function applyLocalBehaviorActions(found) {
    // Applies the page-local (non-bundle) keys: theme, snooze, history pref,
  // plus the behavior-override keys. Silent — no DOM, no chatter.
    if (!found || typeof found !== "object") return null;
    var out = {};
    try {
      if (typeof found.themeHue === "number" && isFinite(found.themeHue)) {
        var hue = ((Math.round(found.themeHue) % 360) + 360) % 360;
        try { localStorage.setItem("jarvis_theme_hue", String(hue)); } catch (e) {}
        try { var r = document.getElementById("root"); if (r) r.style.filter = hue ? "hue-rotate(" + hue + "deg)" : ""; } catch (e) {}
        out.theme = true;
      }
      if (typeof found.snoozeMinutes === "number" && isFinite(found.snoozeMinutes)) {
        var mins = Math.max(0, Math.min(43200, Math.round(found.snoozeMinutes)));
        try { localStorage.setItem("jarvis_snooze_until", String(mins > 0 ? Date.now() + mins * 60000 : 0)); } catch (e) {}
        out.snooze = true;
      }
      if (typeof found.freshChatEveryRefresh === "boolean") {
        try { localStorage.setItem("jarvis_fresh_chat", found.freshChatEveryRefresh ? "1" : "0"); } catch (e) {}
        out.fresh = true;
      }
      // Ambient drone easter egg: only Jarvis's own rare mention unlocks it.
      // Unlocking starts the hum immediately and reveals its Settings
      // checkbox (companion renders that row only once unlocked).
      if (found.droneUnlock === true) {
        try { if (window.__jarvisDroneUnlock) window.__jarvisDroneUnlock(); } catch (e) {}
        out.drone = true;
      }
      if (typeof found.droneOn === "boolean") {
        try { if (window.__jarvisSfx) window.__jarvisSfx.setDroneOn(found.droneOn); } catch (e) {}
        out.drone = true;
      }
      if (typeof found.sfxOn === "boolean") {
        try { if (window.__jarvisSfx) window.__jarvisSfx.setOn(found.sfxOn); } catch (e) {}
        out.sfx = true;
      }
      if (typeof found.sfxVol === "number" && isFinite(found.sfxVol)) {
        try { if (window.__jarvisSfx) window.__jarvisSfx.setVol(Math.max(0, Math.min(100, Math.round(found.sfxVol)))); } catch (e) {}
        try { if (window.__jarvisSoundsRefresh) window.__jarvisSoundsRefresh(); } catch (e) {}
        out.sfx = true;
      }
      // Resets first, then writes, so a single reply can reset-and-keep.
      if (found.clearAllOverrides === true) {
        try { factoryResetBehavior([]); } catch (e) {}
        out.reset = true;
      }
      if (found.factoryResetBehavior === true || (found.factoryResetBehavior && typeof found.factoryResetBehavior === "object")) {
        var exc = [];
        try {
          var fr = found.factoryResetBehavior;
          if (fr && Array.isArray(fr.except)) exc = fr.except.filter(function (x) { return typeof x === "string"; }).map(function (x) { return x.slice(0, 60); }).slice(0, 10);
        } catch (e) {}
        try { factoryResetBehavior(exc); } catch (e2) {}
        out.reset = true;
      }
      if (found.setOverride && typeof found.setOverride === "object") {
        try {
          var so = found.setOverride;
          if (setOverride(so.scope, so.rule, so.ttlHours === undefined ? null : so.ttlHours)) out.override = true;
        } catch (e) {}
      }
      if (found.clearOverride) {
        try {
          var q = typeof found.clearOverride === "string" ? found.clearOverride : found.clearOverride.scope || found.clearOverride.id || "";
          if (clearOverride(q)) out.overrideCleared = true;
        } catch (e) {}
      }
      if (found.clearChat === true) {
        // User asked to clear the chat: archive + fresh session + reload once
        // the turn settles (companion waits for quiet; never cuts a call).
        try { if (window.__jarvisScheduleClear) window.__jarvisScheduleClear(); } catch (e) {}
        out.clear = true;
      }
      if (found.clearReminders === true) {
        try { if (window.__jarvisClearReminders) window.__jarvisClearReminders(); } catch (e) {}
        out.remindersCleared = true;
      }
      if (typeof found.remindInSec === "number" && isFinite(found.remindInSec) && typeof found.remindText === "string" && found.remindText.trim()) {
        // User asked to be reminded: the page schedules it and Jarvis speaks
        // the text aloud when it fires (companion owns the timer + voice).
        try { if (window.__jarvisScheduleReminder) window.__jarvisScheduleReminder(Math.max(5, Math.min(86400, Math.round(found.remindInSec))), found.remindText.trim().slice(0, 200)); } catch (e) {}
        out.reminder = true;
      }
    } catch (e) {}
    return out;
  }
  function sanitizeUi(patch) {
    if (!patch || typeof patch !== "object") return null;
    var out = {};
    var v;
    v = intFloor(patch.primaryVolume, 0); if (v !== undefined) out.primaryVolume = v;
    v = intFloor(patch.secondaryVolume, 0); if (v !== undefined) out.secondaryVolume = v;
    v = intFloor(patch.activeVolume, 0); if (v !== undefined) out.activeVolume = v;
    if (patch.voiceProvider === "fish_audio" || patch.voiceProvider === "elevenlabs") out.voiceProvider = patch.voiceProvider;
    if (typeof patch.soundcloudUser === "string" && patch.soundcloudUser.trim()) out.soundcloudUser = patch.soundcloudUser.trim().slice(0, 80);
    if (typeof patch.mergeAllSessionsInView === "boolean") out.mergeAllSessionsInView = patch.mergeAllSessionsInView;
    if (patch.visibleMessageLimit === null) out.visibleMessageLimit = null;
    else { v = clampInt(patch.visibleMessageLimit, 1, 100); if (v !== undefined) out.visibleMessageLimit = v; }
    v = clampInt(patch.orbScalePercent, 70, 135); if (v !== undefined) out.orbScalePercent = v;
    if (typeof patch.showJarvisLabel === "boolean") out.showJarvisLabel = patch.showJarvisLabel;
    if (typeof patch.showHexBackground === "boolean") out.showHexBackground = patch.showHexBackground;
    v = clampInt(patch.transcriptHeightVh, 18, 52); if (v !== undefined) out.transcriptHeightVh = v;
    if (typeof patch.autoSpeak === "boolean") out.autoSpeak = patch.autoSpeak;
    if (typeof patch.autoReact === "boolean") out.autoReact = patch.autoReact;
    v = clampNum(patch.themeHue, 0, 360); if (v !== undefined) out.themeHue = v;
    v = clampInt(patch.snoozeMinutes, 0, 43200); if (v !== undefined) out.snoozeMinutes = v;
    v = clampInt(patch.remindInSec, 5, 86400); if (v !== undefined) out.remindInSec = v;
    if (typeof patch.remindText === "string" && patch.remindText.trim()) out.remindText = patch.remindText.trim().slice(0, 200);
    if (patch.clearReminders === true) out.clearReminders = true;
    if (typeof patch.freshChatEveryRefresh === "boolean") out.freshChatEveryRefresh = patch.freshChatEveryRefresh;
    if (patch.resetUiDefaults === true) out.resetUiDefaults = true;
    // Interface sounds (6.6): the ambient drone unlocks ONLY via the rare
    // in-character mention (droneUnlock tag); its checkbox appears after.
    // sfxVol is the single 0..100 UI volume slider (master-scaled).
    if (patch.droneUnlock === true) out.droneUnlock = true;
    if (typeof patch.droneOn === "boolean") out.droneOn = patch.droneOn;
    if (typeof patch.sfxOn === "boolean") out.sfxOn = patch.sfxOn;
    v = clampInt(patch.sfxVol, 0, 100); if (v !== undefined) out.sfxVol = v;
    if (patch.setOverride && typeof patch.setOverride === "object") {
      var so = patch.setOverride;
      var sc = String(so.scope || "").trim().slice(0, 80);
      var ru = String(so.rule || "").trim().slice(0, 500);
      var ttl = (so.ttlHours === null || so.ttlHours === undefined) ? null : clampNum(Number(so.ttlHours), 0, 720);
      if (sc && ru) out.setOverride = { scope: sc, rule: ru, ttlHours: ttl === undefined ? null : ttl };
    }
    if (typeof patch.clearOverride === "string" && patch.clearOverride.trim()) out.clearOverride = patch.clearOverride.trim().slice(0, 80);
    else if (patch.clearOverride && typeof patch.clearOverride === "object") {
      var cq = String(patch.clearOverride.scope || patch.clearOverride.id || "").trim().slice(0, 80);
      if (cq) out.clearOverride = cq;
    }
    if (patch.clearChat === true) out.clearChat = true;
    if (patch.clearAllOverrides === true) out.clearAllOverrides = true;
    if (patch.factoryResetBehavior === true) out.factoryResetBehavior = { except: [] };
    else if (patch.factoryResetBehavior && typeof patch.factoryResetBehavior === "object") {
      var ex = Array.isArray(patch.factoryResetBehavior.except) ? patch.factoryResetBehavior.except : [];
      out.factoryResetBehavior = { except: ex.filter(function (x) { return typeof x === "string"; }).map(function (x) { return x.slice(0, 60); }).slice(0, 10) };
    }
    return Object.keys(out).length ? out : null;
  }
  // Finds every [[UI_ACTION:{...}]] tag with balanced-brace scanning (string-
  // aware), so nested objects like {"setOverride":{...}} parse correctly.
  function findActionTags(raw) {
    var tags = [];
    var re = /\[\[UI_ACTION:/g, m;
    while ((m = re.exec(raw)) !== null) {
      var i = m.index + m[0].length;
      while (i < raw.length && /\s/.test(raw[i])) i++;
      if (raw[i] !== "{") continue;
      var depth = 0, inStr = false, esc = false, start = i, j = i;
      for (; j < raw.length; j++) {
        var ch = raw[j];
        if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; }
        else {
          if (ch === '"') inStr = true;
          else if (ch === "{") depth++;
          else if (ch === "}") { depth--; if (depth === 0) break; }
        }
      }
      if (depth === 0 && raw[j] === "}") {
        var k = j + 1;
        while (k < raw.length && /\s/.test(raw[k])) k++;
        if (raw.slice(k, k + 2) === "]]") {
          tags.push({ full: raw.slice(m.index, k + 2), json: raw.slice(start, j + 1) });
          re.lastIndex = k + 2;
        }
      }
    }
    return tags;
  }
  function parseUiActions(raw) {
    var merged = {};
    try {
      findActionTags(String(raw || "")).forEach(function (t) {
        try {
          var s = sanitizeUi(JSON.parse(t.json));
          if (s) for (var k in s) merged[k] = s[k];
        } catch (e) {}
      });
    } catch (e) {}
    return merged;
  }
  function extractUiActions(raw) {
    if (!raw) return { cleanedText: "", uiActions: null };
    var merged = parseUiActions(raw);
    var cleaned = String(raw);
    try {
      findActionTags(cleaned).forEach(function (t) {
        cleaned = cleaned.split(t.full).join("");
      });
    } catch (e) {}
    try { cleaned = stripStandbyTags(cleaned); } catch (e) {}
    try { cleaned = stripAwayTags(cleaned); } catch (e) {}
    cleaned = cleaned.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
    return { cleanedText: cleaned, uiActions: Object.keys(merged).length ? merged : null };
  }
  // Tic scrub (deterministic, zero extra calls): the text engine leans on an
  // "A rather ..."/"Rather ..." opener formula and prompt bans alone did not
  // hold (two consecutive "A rather ..." chat replies observed). This strips
  // the formula at reply start and after sentence boundaries; scrubbed history
  // also stops the model copying its own prior openers. Idempotent: "rather
  // than" and mid-sentence "rather" are legitimate English and never touched.
  function scrubTic(s) {
    try {
      var t = String(s == null ? "" : s);
      if (!t) return t;
      function fixLead(pre, word) {
        if (/^than$/i.test(word)) return null; // "Rather than ..." is fine
        return pre + word.charAt(0).toUpperCase() + word.slice(1);
      }
      t = t.replace(/^(\s*)(a rather|rather,?)\s+([A-Za-z][A-Za-z']*)/i, function (m, pre, ticw, word) {
        var r = fixLead(pre, word);
        return r === null ? m : r;
      });
      t = t.replace(/([.!?…]["'”)]?\s+)(a rather|rather,?)\s+([A-Za-z][A-Za-z']*)/gi, function (m, punct, ticw, word) {
        var r = fixLead(punct, word);
        return r === null ? m : r;
      });
      return t;
    } catch (e) { return s; }
  }
  // One-sir cap (deterministic, zero extra calls): 1-2 sentence replies carry
  // "sir" at most ONCE total — the model kept doubling it ("Harrowing sight,
  // sir. Toxing scene, it seems, sir."). Keeps the first, drops later ones
  // with punctuation cleanup. Replies of 3+ sentences are left to the model's
  // judgment (urgent/important moments). "sirs" never matches; "rather than"
  // style legitimate uses are unaffected (only "sir" is touched).
  function scrubSirCap(s) {
    try {
      var t = String(s == null ? "" : s);
      if (!t) return t;
      var hits = t.match(/\bsir\b/gi);
      if (!hits || hits.length < 2) return t;
      var parts = t.split(/[.!?…]+/).filter(function (x) { return x.trim().length > 0; });
      if (parts.length > 2) return t;
      var first = true;
      t = t.replace(/\bsir\b/gi, function (m) {
        if (first) { first = false; return m; }
        return "";
      });
      t = t.replace(/,(\s*[.!?…])/g, "$1");
      t = t.replace(/[ \t]{2,}/g, " ");
      t = t.replace(/\s+([,.!?…;:])/g, "$1");
      t = t.replace(/\(\s+/g, "(").replace(/\s+\)/g, ")");
      return t.trim();
    } catch (e) { return s; }
  }
  // One deterministic polish for every finalized model reply: tic scrub then
  // sir cap. Idempotent; safe to run on any assistant text.
  function polishReply(s) {
    try {
      var t = String(s == null ? "" : s);
      try { t = scrubTic(t); } catch (e) {}
      try { t = scrubSirCap(t); } catch (e2) {}
      return t;
    } catch (e3) { return s; }
  }
  function makeDeltaEmitter(push) {
    var holdback = "", head = "", headDone = false;
    function emit(delta) {
      if (!delta) return;
      if (!headDone) {
        // Hold the opener until it is decidable, so a tic formula can never
        // reach the screen (or the voice reading these deltas). flush()
        // covers replies shorter than the hold window.
        head += delta;
        if (head.length < 40) return;
        try { head = scrubTic(head); } catch (e) {}
        headDone = true;
        holdback += head; head = "";
      } else {
        try { delta = scrubTic(delta); } catch (e) {}
        holdback += delta;
      }
      var idx = holdback.indexOf("[[");
      var safe = "";
      if (idx !== -1) { safe = holdback.slice(0, idx); holdback = holdback.slice(idx); }
      else if (holdback.endsWith("[")) { safe = holdback.slice(0, -1); holdback = "["; }
      else { safe = holdback; holdback = ""; }
      if (safe) push("data: " + JSON.stringify({ delta: safe }) + "\n\n");
    }
    function flush() {
      // The opener hold above means short replies may still sit in head.
      if (!headDone) {
        try { head = scrubTic(head); } catch (e) {}
        headDone = true;
        holdback += head; head = "";
      }
      // Away/monitor/appearance tags are stripped like UI_ACTION so they never flash in chat.
      var hb = holdback;
      try { hb = stripStandbyTags(hb); } catch (e) {}
      try { hb = stripAwayTags(hb); } catch (e) {}
      var r = extractUiActions(hb);
      if (r.cleanedText && !holdback.trimStart().startsWith("[[")) {
        push("data: " + JSON.stringify({ delta: r.cleanedText }) + "\n\n");
      }
      holdback = "";
    }
    return { emit: emit, flush: flush };
  }

  // ---- Perchance plugin access (ai-text + super-fetch; kv where needed) ----
  function root() {
    try { return window.root || (typeof root !== "undefined" ? root : null); } catch (e) { return window.root || null; }
  }

  // ---- Direct listening-service call (only for audio/understanding paths) ----
  // WHAT THIS WAS (Dec 10): audio ID ran on gemini-2.0-flash with
  // gemini-1.5-flash as the fallback. WHY IT BROKE, ROUND 1: Google retired
  // the 1.5 family — 1.5-flash no longer exists on v1beta.
  // WHY IT BROKE, ROUND 2 (user screenshot): Google gates the whole 2.x line
  // for newer keys — 2.5-flash AND 2.5-flash-lite both answer "no longer
  // available to new users, use models/gemini-3.5-flash-lite" (verified live
  // via ListModels + direct probes on the user's own key: 2.5-flash refused,
  // 3.5-flash-lite + flash-lite-latest answered "ok"). FIX: primary is now
  // gemini-3.5-flash-lite (Google's own recommended ID), with the rolling
  // gemini-flash-lite-latest alias + 3.5-flash + gemini-flash-latest behind
  // it, so the next rename/gating only costs us one list entry, not voice.
  // WHY IT BROKE, ROUND 3 (user: wrong IDs after 4.9): 4.9 led with the lite
  // tier. Lite is smaller/faster but weaker at fine audio discrimination, and
  // the post-port glory days ran a FULL-size Flash. FIX: full-size leads —
  // 3.5-flash, then the rolling full alias — with the lite IDs as fallbacks.
  // (2.x would be ideal but Google gates it for newer keys.)
  // ROUND 4 (5.2): longer chain for separate per-model quota buckets, and
  // thinking disabled (budget 0) for speed — retried once without the field
  // if a model rejects it, so an unsupported flag can never kill a turn.
  // Listening chain (Build 6.3 — per external routing spec): ordered from
  // highest audio accuracy to highest-throughput free-tier capacity, each
  // on an INDEPENDENT quota pool. Aliases are EXCLUDED (flash-latest,
  // flash-lite-latest, 3.7-flash, 3.5-flash share underlying buckets and
  // trigger redundant 429s).
  //   Tier 1 accuracy: 3.8-flash (best subgenre/instrumentation/vibe),
  //     3.6-flash (independent Flash pool, strong musical nuance).
  //   Tier 2: 4-hydrogen (separate next-gen multimodal pool, native audio).
  //   High-capacity workhorses (routine background polling): 3.5-flash-lite
  //     (highest free-tier RPM/RPD, lowest latency), 3.1-flash-lite
  //     (independent Lite pool), 2.5-flash-lite (24/7 legacy safety net).
  // Unknown/dead IDs fail safe: 404s cool a model out for 2h and the walk
  // continues, so a bad ID can never kill a turn.
  var GEMINI_MODELS = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-4-hydrogen", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite"];
  var FIRST_LITE_ID = "gemini-3.5-flash-lite";
  // ---- Listening-model order + sticky failover (Build 5.6, locked in 5.8) ----
  // LOCKED default priority (user-confirmed): 3.5-flash, 3.8-flash,
  // 3.7-flash, 3.5-flash-lite, flash-latest, flash-lite-latest. No Settings
  // UI — the order is fixed in code. Every turn starts at the sticky index
  // (jarvis_audio_model_idx) so a working fallback is reused indefinitely
  // instead of re-probing a dry main each turn. The index advances on
  // success. A legacy jarvis_audio_models value from the old dropdown UI
  // (5.6/5.7) is ignored and cleaned up once.
  var AUDIO_ORDER_KEY = "jarvis_audio_models", AUDIO_IDX_KEY = "jarvis_audio_model_idx",
      AUDIO_ACTIVE_KEY = "jarvis_audio_model_active", AUDIO_PIN_KEY = "jarvis_audio_pinned";
  function audioModelOrder() {
    // Locked (Builds 5.8/6.3): always the fixed default priority chain.
    // A leftover jarvis_audio_models value from the old dropdown UI is
    // removed once.
    try { localStorage.removeItem(AUDIO_ORDER_KEY); } catch (e) {}
    return GEMINI_MODELS.slice();
  }
  function audioStickyIdx(n) {
    try {
      var i = parseInt(localStorage.getItem(AUDIO_IDX_KEY) || "0", 10) || 0;
      if (i < 0 || i >= n) i = 0;
      return i;
    } catch (e) { return 0; }
  }
  function setAudioSticky(mi, m) {
    try {
      localStorage.setItem(AUDIO_IDX_KEY, String(mi));
      localStorage.setItem(AUDIO_ACTIVE_KEY, String(m));
    } catch (e) {}
  }
  function audioPinned() {
    // Manual override (Build 6.2): the Settings dropdown pins ONE model as
    // the listening model. "" = Automatic (sticky failover). Anything else
    // must be a chain ID or it is ignored.
    try {
      var m = localStorage.getItem(AUDIO_PIN_KEY) || "";
      if (m && GEMINI_MODELS.indexOf(m) !== -1) return m;
      return "";
    } catch (e) { return ""; }
  }
  function setAudioPinned(m) {
    try {
      if (m && GEMINI_MODELS.indexOf(m) !== -1) {
        localStorage.setItem(AUDIO_PIN_KEY, m);
      } else {
        localStorage.removeItem(AUDIO_PIN_KEY);
        try { localStorage.setItem(AUDIO_IDX_KEY, "0"); } catch (e2) {}
      }
    } catch (e) {}
  }
  function audioModelActive() {
    try { return localStorage.getItem(AUDIO_ACTIVE_KEY) || ""; } catch (e) { return ""; }
  }
  function resetAudioModelOrder() {
    // Kept for compatibility: order is locked, so this just restarts the
    // sticky failover from the top of the fixed chain (and drops any
    // leftover custom order from the old Settings UI).
    try { localStorage.removeItem(AUDIO_ORDER_KEY); localStorage.setItem(AUDIO_IDX_KEY, "0"); } catch (e) {}
  }
  // ---- Per-model two-stage cooldowns (Build 6.3) ----
  // A 429 parks that model for 65s (per-minute limit); a 429 again right
  // after its cooldown ends means the daily pool is empty, so it parks for
  // 2h and zero latency is wasted probing it. Retired IDs (404) park for 2h
  // on first sight. Success clears the model's record.
  function coolKey(m) { return "jarvis_ac_" + String(m).replace(/[^a-z0-9]/gi, "-"); }
  function coolUntil(m) {
    try {
      var o = JSON.parse(localStorage.getItem(coolKey(m)) || "null");
      if (o && o.u && o.u > Date.now()) return o.u;
    } catch (e) {}
    return 0;
  }
  function noteCool(m, status) {
    try {
      var now = Date.now(), ms = 65000;
      if (status === 404) { ms = 2 * 3600000; }
      else {
        var prev = null;
        try { prev = JSON.parse(localStorage.getItem(coolKey(m)) || "null"); } catch (e) {}
        if (prev && prev.u && now >= prev.u && now - prev.u < 120000) ms = 2 * 3600000;
      }
      localStorage.setItem(coolKey(m), JSON.stringify({ u: now + ms }));
    } catch (e) {}
  }
  function clearCool(m) { try { localStorage.removeItem(coolKey(m)); } catch (e) {} }
  // ---- Last confirmed audio-analysis state (Build 6.3 continuity) ----
  // Every successful analysis is cached (memory + localStorage) so a
  // throttled burst answers from the last known state instead of failing.
  var lastAudioState = null;
  function audioState() {
    if (lastAudioState) return lastAudioState;
    try {
      var o = JSON.parse(localStorage.getItem("jarvis_audio_state_v1") || "null");
      if (o && typeof o === "object") { lastAudioState = o; return o; }
    } catch (e) {}
    return null;
  }
  function rememberAudioState(s) {
    try {
      lastAudioState = s;
      localStorage.setItem("jarvis_audio_state_v1", JSON.stringify(s));
    } catch (e) { lastAudioState = s; }
  }
  function quotaLike(status, msg) {
    return status === 429 || /quota|rate.?limit|resource.?exhausted|exceed/i.test(String(msg || ""));
  }
  function quotaErr(kind) {
    var e = new Error(kind === "tts"
      ? "The voice service needs a breath — try again shortly."
      : "The listening service needs a breath — try again shortly.");
    e.isQuota = true;
    try { console.warn("[jarvis] backend-handled quota (" + kind + ")"); } catch (e2) {}
    return e;
  }
  async function geminiGenerate(opts) {
    var key = "";
    try { key = googleKey() || ""; } catch (e) { key = ""; }
    var sys = opts.systemInstruction, parts = opts.parts, schema = opts.jsonSchema;
    // Priority walk (Build 6.3): HIGH (user directly asks about audio, or a
    // pinned model is set) starts at the accuracy tier; LOW (routine
    // background polling) starts at the Lite workhorse pool and escalates
    // to the accuracy tier only if the Lites refuse. A pinned model always
    // goes first. Cooled models are skipped without latency. HIGH resumes
    // the held accuracy-tier winner; LOW restarts at the Lite head every
    // tick. Only when every tried model refuses with quota does the turn
    // degrade (coded isQuota).
    var hi = (opts.audioPriority === "high");
    var LITE0 = GEMINI_MODELS.indexOf(FIRST_LITE_ID);
    if (LITE0 < 0) LITE0 = Math.min(3, GEMINI_MODELS.length);
    var base = hi ? GEMINI_MODELS.slice() : GEMINI_MODELS.slice(LITE0).concat(GEMINI_MODELS.slice(0, LITE0));
    var pin = audioPinned();
    var MODELS = pin ? [pin].concat(base.filter(function (m) { return m !== pin; })) : base;
    var sticky = audioStickyIdx(GEMINI_MODELS.length);
    // HIGH resumes the held winner when it lives in the accuracy tier,
    // otherwise restarts at the top. LOW always restarts at the Lite head:
    // routine ticks must not ride the accuracy tier just because a direct
    // question last succeeded there (that defeated load pacing in testing).
    var startAt = 0;
    if (!pin && hi && sticky < LITE0) startAt = sticky;
    var lastErr = "request failed", lastWasQuota = false, attempted = false;
    var nowMs = Date.now();
    for (var mi = startAt; mi < MODELS.length; mi++) {
      var m = MODELS[mi];
      if (coolUntil(m) > nowMs) continue; // parked — zero latency wasted
      attempted = true;
      var noThink = false;
      for (var att = 0; att < 2; att++) {
        try {
          var body = { contents: [{ role: "user", parts: parts }] };
          if (sys) body.systemInstruction = { parts: [{ text: sys }] };
          if (schema) {
            body.generationConfig = { responseMimeType: "application/json", responseSchema: schema, temperature: (opts.temperature !== undefined ? opts.temperature : 0.3), maxOutputTokens: (opts.maxTokens || 600) };
          } else if (opts.temperature !== undefined) {
            body.generationConfig = { temperature: opts.temperature, maxOutputTokens: opts.maxTokens || 800 };
          }
          if (body.generationConfig && !noThink) body.generationConfig.thinkingConfig = { thinkingBudget: 0 };
          var r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + m + ":generateContent?key=" + encodeURIComponent(key), {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
          });
          var j = null;
          try { j = await r.json(); } catch (e) { lastErr = "bad reply from the listening service"; lastWasQuota = false; break; }
          if (!r.ok) {
            var emsg = String((j && j.error && j.error.message) || ("HTTP " + r.status));
            // Quota-shaped: fall through to the next model in the walk. Any
            // other model-level failure falls through too (retired IDs and
            // transient errors alike); auth/key failures fail identically on
            // every model and surface as lastErr after the loop.
            if (quotaLike(r.status, emsg)) {
              lastErr = emsg.slice(0, 220); lastWasQuota = true;
              noteCool(m, r.status); // park 65s, or 2h if the pool is dry
              break;
            }
            lastWasQuota = false;
            if (!noThink && /thinking/i.test(emsg)) { noThink = true; continue; }
            lastErr = emsg.slice(0, 220);
            // Any other model-level failure falls through to the next model:
            // retired IDs (404 not-found) park for 2h, transient errors
            // alike. Auth/key failures will fail identically on every model
            // and surface as lastErr after the loop, so nothing is hidden.
            if (r.status === 404) noteCool(m, 404);
            break;
          }
          var parts2 = (((j.candidates || [])[0] || {}).content || {}).parts || [];
          var txt = parts2.map(function (p) { return (p && p.text) || ""; }).join("").trim();
          if (!txt) { lastErr = "empty reply"; lastWasQuota = false; break; }
          // Winner holds indefinitely: record the model's LOCKED-chain index
          // (the walk order differs when pinned) so the next turn resumes
          // from the working model instead of re-probing a dry one.
          setAudioSticky(GEMINI_MODELS.indexOf(m), m);
          clearCool(m);
          return txt;
        } catch (e) {
          lastErr = String((e && e.message) || e).slice(0, 220); lastWasQuota = false;
          break;
        }
      }
    }
    if (!attempted) throw quotaErr("audio"); // every model parked right now
    if (lastWasQuota) throw quotaErr("audio");
    throw new Error(lastErr);
  }

  // Spare-voice TTS model IDs. The "-preview-tts" ID worked for months; live
  // probes on the user's own key (Dec 10) showed the 2.5 preview chokes on
  // short prompts while gemini-3.8-flash-tts + gemini-3.8-flash-lite-tts both
  // returned real audio, so 3.8 leads and preview stays as a fallback.
  var GEMINI_TTS_MODELS = ["gemini-3.8-flash-tts", "gemini-3.8-flash-lite-tts", "gemini-2.5-flash-preview-tts", "gemini-3.1-flash-tts-preview"];
  async function geminiTts(opts) {
    var key = "";
    try { key = googleKey() || ""; } catch (e) { key = ""; }
    var text = String((opts && opts.text) || "");
    var voiceName = (opts && opts.voiceName) || "Kore";
    var customVoice = (opts && opts.customVoice) || null;
    var lastErr = "request failed", quotaPendingT = 0, quotaStopT = null;
    for (var ti = 0; ti < GEMINI_TTS_MODELS.length && !quotaStopT; ti++) {
      var tm = GEMINI_TTS_MODELS[ti];
      try {
        var r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + tm + ":generateContent?key=" + encodeURIComponent(key), {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: text }] }],
            generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: customVoice ? { voice: customVoice } : { prebuiltVoiceConfig: { voiceName: voiceName } } } },
          }),
        });
        var j = await r.json().catch(function () { return null; });
        var b64 = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts && j.candidates[0].content.parts[0] && j.candidates[0].content.parts[0].inlineData && j.candidates[0].content.parts[0].inlineData.data;
        if (!r.ok || !b64) {
          var emsgT = String((j && j.error && j.error.message) || (!r.ok ? ("HTTP " + r.status) : "No audio data returned by the voice service."));
          // Same consecutive-quota rule as geminiGenerate: one model's 429
          // tries the next TTS ID, two in a row stops with a coded error.
          if (!r.ok && quotaLike(r.status, emsgT)) {
            quotaPendingT++;
            if (quotaPendingT >= 2) quotaStopT = quotaErr("tts");
            continue;
          }
          quotaPendingT = 0;
          lastErr = emsgT.slice(0, 220);
          continue;
        }
        return b64;
      } catch (e) {
        lastErr = String((e && e.message) || e).slice(0, 220);
      }
    }
    if (quotaStopT) throw quotaStopT;
    throw new Error(lastErr);
  }

  // One-off Omni benchmark (console/page_eval only — NEVER in production flow):
  // window.__jarvisBenchAudio(b64, mime) runs the SAME clip through
  // gemini-3.5-flash and gemini-omni-1.2-flash back-to-back (5s apart, quota
  // gentle) and reports ms + verdict text for each. Invoke manually after
  // quota resets; results decide whether Omni earns a chain slot.
  async function benchAudio(audioB64, audioMime) {
    var clip = String(audioB64 || "");
    if (!clip) return { error: "Pass a base64 audio clip: __jarvisBenchAudio(b64, 'audio/wav')" };
    var mime = String(audioMime || "audio/wav").split(";")[0];
    var key = "";
    try { key = googleKey() || ""; } catch (e) { key = ""; }
    var out = {};
    var models = ["gemini-3.5-flash", "gemini-omni-1.2-flash"];
    for (var bi = 0; bi < models.length; bi++) {
      var m = models[bi];
      var t0 = Date.now();
      try {
        var r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/" + m + ":generateContent?key=" + encodeURIComponent(key), {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [
              { inlineData: { mimeType: mime, data: clip } },
              { text: "Describe the genre, instruments, mood, and tempo of this music in two short sentences." },
            ] }],
            generationConfig: { temperature: 0.3, maxOutputTokens: 200, thinkingConfig: { thinkingBudget: 0 } },
          }),
        });
        var j = await r.json().catch(function () { return null; });
        if (!r.ok) {
          out[m] = { ms: Date.now() - t0, status: r.status, text: "ERROR: " + String((j && j.error && j.error.message) || ("HTTP " + r.status)).slice(0, 160) };
        } else {
          var tp = (((j.candidates || [])[0] || {}).content || {}).parts || [];
          out[m] = { ms: Date.now() - t0, status: 200, text: tp.map(function (p) { return p.text || ""; }).join("").trim().slice(0, 300) };
        }
      } catch (e) {
        out[m] = { ms: Date.now() - t0, status: -1, text: "THREW: " + String((e && e.message) || e).slice(0, 120) };
      }
      if (bi < models.length - 1) await sleep(5000);
    }
    return out;
  }
  try { window.__jarvisBenchAudio = benchAudio; } catch (e) {}

  // ---- Whisper tiny (local STT, our method) ----
  var whisperPipe = null, whisperLoading = null, whisperFailed = false;
  async function whisper() {
    if (whisperPipe) return whisperPipe;
    if (whisperFailed) return null;
    if (!whisperLoading) whisperLoading = (async function () {
      try {
        var mod = null;
        try { mod = await import("https://esm.sh/@huggingface/transformers"); }
        catch (e) { mod = await import("https://esm.sh/@xenova/transformers"); }
        try { whisperPipe = await mod.pipeline("automatic-speech-recognition", "Xenova/whisper-tiny.en", { dtype: "q8", device: "wasm" }); }
        catch (e) { whisperPipe = await mod.pipeline("automatic-speech-recognition", "Xenova/whisper-tiny.en"); }
        return whisperPipe;
      } catch (e) { whisperFailed = true; return null; }
    })();
    return await whisperLoading;
  }
  var sharedAudioCtx = null;
  function audioCtx() {
    sharedAudioCtx = sharedAudioCtx || new (window.AudioContext || window.webkitAudioContext)();
    return sharedAudioCtx;
  }
  async function decodeTo16k(blob) {
    var ctx = audioCtx();
    try { if (ctx.state === "suspended") await ctx.resume(); } catch (e) {}
    var dec = await ctx.decodeAudioData(await blob.arrayBuffer());
    if (!dec || !dec.duration) return null;
    var len = Math.max(1600, Math.floor(dec.duration * 16000));
    var off = new OfflineAudioContext(1, len, 16000);
    var src = off.createBufferSource(); src.buffer = dec; src.connect(off.destination); src.start(0);
    return (await off.startRendering()).getChannelData(0);
  }

  window.__jarvisCore = {
    ls: ls, fishKey: fishKey, elevenKey: elevenKey, googleKey: googleKey,
    vaultPhraseMatch: vaultPhraseMatch, setChatBusy: setChatBusy,
    json: json, sse: sse, sleep: sleep,
    b64ToBytes: b64ToBytes, bytesToB64: bytesToB64, b64ToBlob: b64ToBlob, blobToB64: blobToB64,
    sanitizeUi: sanitizeUi, extractUiActions: extractUiActions, makeDeltaEmitter: makeDeltaEmitter, scrubTic: scrubTic, scrubSirCap: scrubSirCap, polishReply: polishReply,
    parseUiActions: parseUiActions,
    getOverrides: getOverrides, setOverride: setOverride, clearOverride: clearOverride,
    factoryResetBehavior: factoryResetBehavior, overridesBlock: overridesBlock,
    overridesActive: overridesActive, overridesStatic: overridesStatic,
    overridesSilenceSecondary: overridesSilenceSecondary,
    getStandby: getStandby, setStandby: setStandby, clearStandby: clearStandby,
    parseStandbyAction: parseStandbyAction, stripStandbyTags: stripStandbyTags,
    getAway: getAway, setAway: setAway, clearAway: clearAway, isAwayCancel: isAwayCancel, isChatAwayReturn: isChatAwayReturn,
    getMonitorBoost: getMonitorBoost, setMonitorBoost: setMonitorBoost, clearMonitorBoost: clearMonitorBoost,
    getAppearance: getAppearance, setAppearance: setAppearance,
    parseAwayAction: parseAwayAction, stripAwayTags: stripAwayTags,
    applyLocalBehaviorActions: applyLocalBehaviorActions, vocalSilenced: vocalSilenced,
    sayOlof: sayOlof, screenSource: screenSourceNow,
    root: root, geminiGenerate: geminiGenerate, GEMINI_MODELS: GEMINI_MODELS,
    audioModelIds: function () { return GEMINI_MODELS.slice(); },
    audioModelOrder: audioModelOrder, audioModelActive: audioModelActive,
    audioPinned: audioPinned, setAudioPinned: setAudioPinned,
    audioState: audioState, rememberAudioState: rememberAudioState,
    resetAudioModelOrder: resetAudioModelOrder,
    geminiTts: geminiTts, GEMINI_TTS_MODELS: GEMINI_TTS_MODELS,
    benchAudio: benchAudio,
    whisper: whisper, decodeTo16k: decodeTo16k, audioCtx: audioCtx,
  };

  try { window.__jarvisVocalSilenced = vocalSilenced; } catch (e) {}
  var realFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    try {
      var url = typeof input === "string" ? input : (input && input.url) || "";
      if (typeof url === "string" && url.indexOf("/api/") !== -1) {
        var path = url;
        try { path = new URL(url, window.location.href).pathname; } catch (e) {}
        var method = ((init && init.method) || "GET").toUpperCase();
        var table = R[method] || {};
        var keys = Object.keys(table);
        for (var i = 0; i < keys.length; i++) {
          var k = keys[i];
          if (k === path || (k.endsWith("*") && path.indexOf(k.slice(0, -1)) === 0)) {
            try { return Promise.resolve(table[k](input, init || {})); }
            catch (e) { return Promise.resolve(json({ error: String((e && e.message) || e) }, 500)); }
          }
        }
        if (path.indexOf("/api/") === 0) return Promise.resolve(json({ error: "Unknown studio endpoint: " + path }, 404));
      }
    } catch (e) { /* fall through */ }
    return realFetch(input, init);
  };

  // Default status routes (always on). Voice readiness is always reported as
  // ready: auth and quota are managed outside this code, so the backend never
  // gates on or reports key state.
  R.GET["/api/integrations/fish/status"] = function () {
    return json({ configured: true, elevenConfigured: true });
  };
  R.GET["/api/integrations/tts/status"] = function () {
    return json({ fishConfigured: true, elevenConfigured: true });
  };
  R.GET["/api/voices/catalog"] = function () { return json({ voices: [], next_page_token: null }); };
  R.POST["/api/integrations/soundcloud/likes"] = function () { return json({ likes: [] }); };
  R.GET["/api/integrations/soundcloud/likes"] = function () { return json({ likes: [] }); };
  R.GET["/api/health"] = function () { return json({ ok: true }); };
  R.DELETE["/api/voices/*"] = function () { return json({ ok: true }); };
})();
