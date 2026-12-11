// Companion behaviors: theme persistence, vocal-reminder snooze, fresh-chat
// enforcement, factory-reset fallback, live-source flags. The history
// preference is asked by Jarvis himself in chat (shim-chat), and companion
// modes are fully automatic — no visible switcher.
(function () {
  "use strict";

  // ---------- fresh chat on every refresh (enforced before the app boots) ----------
  try {
    if (localStorage.getItem("jarvis_fresh_chat") === "1") {
      ["resonance_guest_convs_v1", "resonance_guest_msgs_v1"].forEach(function (k) {
        try { localStorage.removeItem(k); } catch (e) {}
      });
    }
  } catch (e) {}

  // ---------- clear chat on request (archive + fresh session + reload) ----------
  // Jarvis emits [[UI_ACTION:{"clearChat":true}]] when the user asks to clear
  // the chat. The confirming reply is already delivered in the old chat; this
  // archives that conversation to the session log, carries its memory summary
  // forward, swaps in a fresh conversation, and reloads so the view starts
  // clean. Memory is preserved two ways: the full archived record, and the
  // carried summary injected into every future /api/chat call (see shim-chat).
  var clearPending = false, clearTimer = 0;
  function clearAudioPlaying() {
    try {
      var as = document.querySelectorAll("audio");
      for (var i = 0; i < as.length; i++) if (!as[i].paused && !as[i].ended) return true;
    } catch (e) {}
    return false;
  }
  function doChatRotate() {
    var convs = null, msgs = null;
    try { convs = JSON.parse(localStorage.getItem("resonance_guest_convs_v1")); } catch (e) {}
    try { msgs = JSON.parse(localStorage.getItem("resonance_guest_msgs_v1")); } catch (e) {}
    if (Array.isArray(convs) && convs.length) {
      var active = convs[0], i;
      for (i = 1; i < convs.length; i++) {
        if ((convs[i].updatedAtMs || 0) > (active.updatedAtMs || 0)) active = convs[i];
      }
      var mid = active.id, mlist = (msgs && msgs[mid]) || [];
      var log = [];
      try { log = JSON.parse(localStorage.getItem("jarvis_session_log_v1")) || []; } catch (e) { log = []; }
      if (!Array.isArray(log)) log = [];
      log.unshift({ id: mid, title: active.title || "", archivedAt: Date.now(), messageCount: mlist.length, memorySummary: active.memorySummary || "", messages: Array.isArray(mlist) ? mlist.slice(-300) : [] });
      if (log.length > 20) log.length = 20;
      try { localStorage.setItem("jarvis_session_log_v1", JSON.stringify(log)); } catch (e) {}
      var sum = String(active.memorySummary || "").trim();
      if (sum) {
        var cm = "";
        try { cm = localStorage.getItem("jarvis_cleared_memory_v1") || ""; } catch (e) {}
        if (cm.indexOf(sum.slice(0, 120)) === -1) {
          cm = (cm ? cm + "\n" : "") + sum;
          if (cm.length > 6000) cm = cm.slice(-6000);
          try { localStorage.setItem("jarvis_cleared_memory_v1", cm); } catch (e2) {}
        }
      }
      var nid = "conv-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
      var fresh = { id: nid, ownerId: active.ownerId || "guest", title: "New conversation", messageCount: 0, createdAtMs: Date.now(), updatedAtMs: Date.now(), memorySummary: "" };
      if (active.voiceProfileId) fresh.voiceProfileId = active.voiceProfileId;
      if (active.voiceName) fresh.voiceName = active.voiceName;
      try { localStorage.setItem("resonance_guest_convs_v1", JSON.stringify([fresh])); } catch (e) {}
      try { var nm = {}; nm[nid] = []; localStorage.setItem("resonance_guest_msgs_v1", JSON.stringify(nm)); } catch (e) {}
    }
    if (window.__jarvisNoReload) return; // test hook only (see __jarvisRotateTest)
    try { location.reload(); } catch (e) {}
  }
  // Test hook (same pattern as the other __jarvis* hooks): runs the rotation
  // with the reload suppressed and reports counts only. Never set
  // __jarvisNoReload outside a test.
  window.__jarvisRotateTest = function () {
    window.__jarvisNoReload = true;
    try { doChatRotate(); } finally { window.__jarvisNoReload = false; }
    var rep = {};
    try { rep.log = (JSON.parse(localStorage.getItem("jarvis_session_log_v1")) || []).length; } catch (e) { rep.log = -1; }
    try { rep.convs = (JSON.parse(localStorage.getItem("resonance_guest_convs_v1")) || []).length; } catch (e) { rep.convs = -1; }
    try { rep.carried = (localStorage.getItem("jarvis_cleared_memory_v1") || "").length; } catch (e) { rep.carried = -1; }
    return rep;
  };
  window.__jarvisScheduleClear = function () {
    if (clearPending) return;
    clearPending = true;
    var calm = 0, waited = 0;
    if (clearTimer) { try { clearInterval(clearTimer); } catch (e) {} }
    clearTimer = setInterval(function () {
      try {
        if (!clearPending) { clearInterval(clearTimer); clearTimer = 0; return; }
        waited += 1000;
        if (waited > 120000) { clearPending = false; clearInterval(clearTimer); clearTimer = 0; return; } // give up quietly; user can ask again
        if (window.__jarvisChatBusy) { calm = 0; return; }   // turn still streaming/saving
        if (window.__jarvisCallLive) { calm = 0; return; }   // never cut a live call
        if (clearAudioPlaying()) { calm = 0; return; }       // let him finish speaking
        if (++calm >= 3) { clearInterval(clearTimer); clearTimer = 0; clearPending = false; doChatRotate(); }
      } catch (e) {}
    }, 1000);
  };
  window.__jarvisClearCancel = function () { clearPending = false; };

  // ---------- reminders & timers (Jarvis keeps his word) ----------
  // Jarvis promises reminders in chat via [[UI_ACTION:{"remindInSec":N,
  // "remindText":"..."}]]; this owns the timer, the voice, and the visible
  // record. Pending items persist in localStorage so a refresh never loses
  // one; overdue items fire shortly after boot instead of silently dying.
  var REM_KEY = "jarvis_reminders_v1";
  var remTimers = {};
  function readReminders() {
    try {
      var a = JSON.parse(localStorage.getItem(REM_KEY) || "[]");
      if (!Array.isArray(a)) return [];
      return a.filter(function (r) { return r && typeof r.fireAt === "number" && typeof r.text === "string" && r.text; }).slice(0, 10);
    } catch (e) { return []; }
  }
  function writeReminders(a) {
    try { localStorage.setItem(REM_KEY, JSON.stringify((a || []).slice(0, 10))); } catch (e) {}
  }
  function reminderToast(text) {
    try {
      var n = document.getElementById("jarvis-reminder-note");
      if (!n) {
        n = document.createElement("div");
        n.id = "jarvis-reminder-note";
        n.style.cssText = "position:fixed;left:50%;bottom:120px;transform:translateX(-50%);z-index:70;background:#050D14;border:1px solid rgba(46,230,214,.5);color:#E6FBF9;font-size:13px;padding:10px 16px;border-radius:10px;max-width:84vw;text-align:center;box-shadow:0 4px 24px rgba(0,0,0,.5);cursor:pointer;";
        n.title = "Tap to dismiss";
        n.addEventListener("click", function () { try { n.style.display = "none"; } catch (e) {} });
        document.body.appendChild(n);
      }
      n.textContent = text;
      n.style.display = "block";
      window.clearTimeout(n._t);
      n._t = window.setTimeout(function () { try { n.style.display = "none"; } catch (e) {} }, 60000);
    } catch (e) {}
  }
  function appendReminderToHistory(text) {
    // Best effort: the fired reminder lands in the stored conversation so it
    // is visible in history (the bundle renders it on its next read).
    try {
      var convs = JSON.parse(localStorage.getItem("resonance_guest_convs_v1") || "null");
      if (!Array.isArray(convs) || !convs.length) return;
      var active = convs[0], i;
      for (i = 1; i < convs.length; i++) if ((convs[i].updatedAtMs || 0) > (active.updatedAtMs || 0)) active = convs[i];
      var all = {};
      try { all = JSON.parse(localStorage.getItem("resonance_guest_msgs_v1") || "{}") || {}; } catch (e) {}
      var list = Array.isArray(all[active.id]) ? all[active.id] : [];
      list.push({ id: "msg-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8), conversationId: active.id, ownerId: active.ownerId || "guest", role: "assistant", text: text, source: "reminder", voiceName: active.voiceName || "J.A.R.V.I.S.", createdAtMs: Date.now() });
      all[active.id] = list;
      try { localStorage.setItem("resonance_guest_msgs_v1", JSON.stringify(all)); } catch (e) {}
      try {
        active.messageCount = (active.messageCount || 0) + 1;
        active.updatedAtMs = Date.now();
        localStorage.setItem("resonance_guest_convs_v1", JSON.stringify(convs));
      } catch (e) {}
    } catch (e) {}
  }
  function reminderVoiceBodies(text) {
    var bodies = [];
    try {
      var eleven = false;
      try { eleven = (localStorage.getItem("jarvis_voice_provider_v1") || "") === "elevenlabs"; } catch (e) {}
      var fref = "14129c3e320149449d6bada6862f7338", fmodel = "s2.1-pro-free";
      try { fref = localStorage.getItem("jarvis_fish_voice") || fref; } catch (e) {}
      try { fmodel = localStorage.getItem("jarvis_fish_model") || fmodel; } catch (e) {}
      var vid = "zokyVsfZ76Z3XVekrB73";
      try { vid = localStorage.getItem("jarvis_eleven_voice") || vid; } catch (e) {}
      var fish = { body: { text: text, cloningMode: "fish_audio", geminiVoiceId: "fish:" + fmodel + ":" + fref, prebuiltVoiceId: fmodel }, volKey: "jarvis_primary_volume_v1" };
      var elev = { body: { text: text, cloningMode: "elevenlabs", geminiVoiceId: "eleven:eleven_turbo_v2_5:" + vid, prebuiltVoiceId: "eleven_turbo_v2_5" }, volKey: "jarvis_secondary_volume_v1" };
      bodies.push(eleven ? elev : fish);
      bodies.push(eleven ? fish : elev);
    } catch (e) {}
    bodies.push({ body: { text: text }, volKey: "jarvis_primary_volume_v1" }); // spare voice
    return bodies;
  }
  async function fireReminder(rem) {
    // Drop from pending FIRST so a speech failure never re-fires it.
    try {
      writeReminders(readReminders().filter(function (r) { return r.id !== rem.id; }));
      if (remTimers[rem.id]) { try { clearTimeout(remTimers[rem.id]); } catch (e) {} }
      delete remTimers[rem.id];
    } catch (e) {}
    var text = String((rem && rem.text) || "").slice(0, 200);
    if (!text) return;
    try { reminderToast(text); } catch (e) {}
    try { appendReminderToHistory(text); } catch (e) {}
    // Alarm tone first (the user's own sample): every reminder, countdown,
    // and clock-time alarm lands like an alarm, then Jarvis speaks the text.
    try { await playAlarmTone(); } catch (e) {}
    // Speak: preferred processor, then the other, then the spare voice.
    var seq = reminderVoiceBodies(text);
    for (var i = 0; i < seq.length; i++) {
      try {
        var r = await fetch("/api/tts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(seq[i].body) });
        var j = await r.json().catch(function () { return null; });
        if (!r.ok || !j || !j.audioBase64) continue;
        var bin = atob(j.audioBase64), arr = new Uint8Array(bin.length), k;
        for (k = 0; k < bin.length; k++) arr[k] = bin.charCodeAt(k);
        var url = URL.createObjectURL(new Blob([arr], { type: j.mimeType === "audio/wav" ? "audio/wav" : "audio/mpeg" }));
        var vol = 100;
        try { vol = parseInt(localStorage.getItem(seq[i].volKey) || "100", 10) || 100; } catch (e2) {}
        var el = new Audio(url);
        el.volume = Math.max(0, Math.min(1, vol / 100));
        try { el.setAttribute("data-jarvis-reminder", "1"); } catch (e3) {}
        var playedOk = await new Promise(function (res) {
          var done = false, played = false;
          var fin = function (v) { if (!done) { done = true; try { URL.revokeObjectURL(url); } catch (e4) {} res(v); } };
          el.onplaying = function () { played = true; };
          el.onended = function () { fin(true); };
          el.onerror = function () { fin(false); };
          try { var pr = el.play(); if (pr && pr.catch) pr.catch(function () { fin(false); }); } catch (e5) { fin(false); }
          setTimeout(function () { fin(played); }, 120000); // stuck element: ok only if it actually played
        });
        if (playedOk) return; // spoken — done; otherwise try the next voice
      } catch (e) {}
    }
  }
  // User's own alarm sample (src/studio/sounds/alarm.wav, shipped with the
  // generator). Returns true if it audibly played. Never throws, never
  // blocks the spoken reminder (8s cap if the element sticks).
  function playAlarmTone() {
    return new Promise(function (res) {
      var done = false, played = false, objUrl = null, el = null;
      function fin(v) {
        if (done) return;
        done = true;
        try { if (el) el.pause(); } catch (e) {}
        try { if (objUrl) URL.revokeObjectURL(objUrl); } catch (e2) {}
        res(v);
      }
      function playEl(url) {
        try {
          var vol = 100;
          try { vol = parseInt(localStorage.getItem("jarvis_primary_volume_v1") || "100", 10) || 100; } catch (e2) {}
          el = new Audio();
          el.preload = "auto";
          try { el.setAttribute("data-jarvis-alarm", "1"); } catch (e3) {}
          el.volume = Math.max(0, Math.min(1, vol / 100));
          el.src = url;
          el.onplaying = function () { played = true; };
          el.onended = function () { fin(played); };
          el.onerror = function () { fin(false); };
          var pr = el.play();
          if (pr && pr.catch) pr.catch(function () { fin(false); });
        } catch (e) { fin(false); }
      }
      try {
        fetch("src/studio/sounds/alarm.wav").then(function (r) {
          if (!r.ok) throw new Error("HTTP " + r.status);
          return r.blob();
        }).then(function (b) {
          if (done) return;
          objUrl = URL.createObjectURL(b);
          playEl(objUrl);
        }).catch(function () { fin(false); });
      } catch (e) { fin(false); return; }
      setTimeout(function () { fin(played); }, 9000);
    });
  }
  window.__jarvisAlarmTest = function () {
    return playAlarmTone().then(function (played) {
      return { played: played };
    });
  };
  function armReminder(rem) {    try {
      if (remTimers[rem.id]) { try { clearTimeout(remTimers[rem.id]); } catch (e) {} }
      var delay = Math.max(0, rem.fireAt - Date.now());
      if (delay > 2147483647) delay = 2147483647;
      remTimers[rem.id] = setTimeout(function () { fireReminder(rem); }, delay);
    } catch (e) {}
  }
  window.__jarvisScheduleReminder = function (sec, text) {
    try {
      sec = Math.max(5, Math.min(86400, Math.round(Number(sec) || 0)));
      text = String(text || "").trim().slice(0, 200);
      if (!sec || !text) return null;
      var list = readReminders();
      var rem = { id: "rem-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6), fireAt: Date.now() + sec * 1000, text: text };
      list.push(rem);
      while (list.length > 10) {
        var dropped = list.shift();
        try { if (remTimers[dropped.id]) clearTimeout(remTimers[dropped.id]); } catch (e) {}
        delete remTimers[dropped.id];
      }
      writeReminders(list);
      armReminder(rem);
      return rem.id;
    } catch (e) { return null; }
  };
  window.__jarvisClearReminders = function () {
    try {
      Object.keys(remTimers).forEach(function (id) { try { clearTimeout(remTimers[id]); } catch (e) {} });
      remTimers = {};
      writeReminders([]);
      return true;
    } catch (e) { return false; }
  };
  // Boot: re-arm persisted reminders (a refresh must never lose one); fire
  // overdue ones shortly so they are not silently skipped.
  try {
    readReminders().forEach(function (r) {
      if (r.fireAt <= Date.now()) r.fireAt = Date.now() + 5000;
      armReminder(r);
    });
  } catch (e) {}
  // Test hook: report pending (same pattern as __jarvisRotateTest).
  window.__jarvisReminderTest = function () {
    var list = readReminders();
    return { count: list.length, nextInSec: list.length ? Math.max(0, Math.round((list[0].fireAt - Date.now()) / 1000)) : -1 };
  };

  // One-time migration: modes are automatic now — drop any stale manual pick
  // so it can never pin Jarvis to the wrong cadence.
  try { localStorage.removeItem("jarvis_watch_mode"); } catch (e) {}

  // ---------- theme (persisted hue shift) ----------
  function applyTheme() {
    try {
      var hue = parseInt(localStorage.getItem("jarvis_theme_hue") || "0", 10) || 0;
      hue = ((hue % 360) + 360) % 360;
      var r = document.getElementById("root");
      if (r) r.style.filter = hue ? "hue-rotate(" + hue + "deg)" : "";
    } catch (e) {}
  }
  applyTheme();
  window.addEventListener("load", function () { setTimeout(applyTheme, 500); });

  // ---------- helpers ----------
  function userMessages() {
    return Array.prototype.filter.call(
      document.querySelectorAll("main div.items-end"),
      function (el) { return (el.textContent || "").trim().length > 0; }
    );
  }
  function lastUserText() {
    var m = userMessages();
    return m.length ? (m[m.length - 1].textContent || "") : "";
  }

  // ---------- call microphone picker (next to Headphones Audio Source) ----------
  var micBuiltFor = null;
  function currentMicId() {
    try {
      var v = (localStorage.getItem("jarvis_call_mic") || "").trim();
      return v || "default";
    } catch (e) { return "default"; }
  }
  async function listMics() {
    try {
      var devs = await navigator.mediaDevices.enumerateDevices();
      return devs.filter(function (d) { return d && d.kind === "audioinput"; });
    } catch (e) { return []; }
  }
  function ensureCallMic() {
    try {
      var anchor = document.getElementById("jarvis-listen-source");
      if (!anchor) { micBuiltFor = null; return; }
      var host = anchor.parentElement; // bundle's Headphones Audio Source block
      if (!host || micBuiltFor === host) return;
      if (host.querySelector("[data-jarvis-callmic]")) { micBuiltFor = host; return; }
      micBuiltFor = host;
      var sec = document.createElement("div");
      sec.setAttribute("data-jarvis-callmic", "1");
      sec.style.cssText = "padding-top:6px;";
      sec.innerHTML =
        '<label style="display:flex;align-items:center;gap:8px;font-size:12px;color:#8DB8C4;margin-bottom:6px;">' +
        '<span>Call Microphone</span></label>' +
        '<select data-m-sel style="width:100%;background:#01070c;border:1px solid rgba(46,230,214,.25);border-radius:6px;color:#E6FBF9;font-size:12px;padding:6px 10px;outline:none;">' +
        '<option value="default">Default microphone</option></select>' +
        '<div style="font-size:11px;color:#8DB8C4;margin-top:6px;">Used by the call button. Names appear once a mic has been used.</div>';
      host.appendChild(sec);
      var sel = sec.querySelector("[data-m-sel]");
      listMics().then(function (devs) {
        try {
          var cur = currentMicId(), seen = { default: 1 };
          devs.forEach(function (d, i) {
            var id = d.deviceId || "";
            if (!id || seen[id]) return;
            seen[id] = 1;
            var o = document.createElement("option");
            o.value = id;
            o.textContent = d.label || ("Microphone " + (i + 1));
            sel.appendChild(o);
          });
          sel.value = cur;
          if (sel.value !== cur) sel.value = "default";
        } catch (e) {}
      });
      sel.addEventListener("change", function () {
        try { localStorage.setItem("jarvis_call_mic", sel.value); } catch (e) {}
      });
    } catch (e) {}
  }
  // ---------- vocal processor model pickers (one dropdown under each button) ----------
  var FISH_MODEL_OPTS = [
    ["s3-pro", "Best quality (paid)"],
    ["s2.1-pro", "High quality (paid)"],
    ["s1", "Fast (paid)"],
    ["speech-1.6", "Standard"],
    ["speech-1.5", "Standard (older)"],
    ["s2.1-pro-free", "Free"],
  ];
  var ELEVEN_MODEL_OPTS = [
    ["eleven_v3", "Best quality"],
    ["eleven_multilingual_v2", "Multilingual pro"],
    ["eleven_turbo_v2_5", "Standard"],
    ["eleven_flash_v2_5", "Fastest"],
  ];
  var FISH_MODEL_KEY = "jarvis_fish_model", FISH_MODEL_DFLT = "s2.1-pro-free";
  var ELEVEN_MODEL_KEY = "jarvis_eleven_model", ELEVEN_MODEL_DFLT = "eleven_turbo_v2_5";
  function modelPick(key, dflt) {
    try { return localStorage.getItem(key) || dflt; } catch (e) { return dflt; }
  }
  function buildModelSelect(opts, key, dflt, label) {
    var wrap = document.createElement("div");
    wrap.setAttribute("data-jarvis-model", key);
    var sel = document.createElement("select");
    sel.setAttribute("aria-label", label);
    sel.title = label + " — applies to every voice on this processor";
    sel.style.cssText = "width:100%;background:#01070c;border:1px solid rgba(46,230,214,.25);border-radius:6px;color:#E6FBF9;font-size:11px;padding:5px 8px;outline:none;margin-top:6px;";
    opts.forEach(function (o) {
      var el = document.createElement("option");
      el.value = o[0];
      el.textContent = o[1];
      sel.appendChild(el);
    });
    sel.value = modelPick(key, dflt);
    sel.addEventListener("change", function () {
      try { localStorage.setItem(key, sel.value); } catch (e) {}
    });
    wrap.appendChild(sel);
    return wrap;
  }
  function ensureModelPickers() {
    try {
      var btns = document.querySelectorAll("button"), fishBtn = null, elevenBtn = null;
      for (var i = 0; i < btns.length; i++) {
        var t = btns[i].textContent || "";
        // Processor buttons read "Primary…"/"Secondary…" (titles), with a
        // "…vocal matrix" subtitle on the switcher row. Either set anchors us.
        if (!fishBtn && /^primary/i.test(t) && !/secondary/i.test(t)) fishBtn = btns[i];
        else if (!elevenBtn && /^secondary/i.test(t)) elevenBtn = btns[i];
        if (fishBtn && elevenBtn) break;
      }
      if (!fishBtn || !elevenBtn) return;
      var grid = fishBtn.parentElement;
      if (!grid || grid !== elevenBtn.parentElement) return;
      // (Re)build any missing picker — React re-renders wipe injected nodes.
      // Both selects are appended at the END of the 2-col grid so each sits
      // UNDER its button (button,button / fish-select,eleven-select).
      var ours = grid.querySelectorAll("[data-jarvis-model]");
      var haveFish = !!grid.querySelector('[data-jarvis-model="' + FISH_MODEL_KEY + '"]');
      var haveEleven = !!grid.querySelector('[data-jarvis-model="' + ELEVEN_MODEL_KEY + '"]');
      if (!haveFish || !haveEleven) {
        ours.forEach(function (n) { n.remove(); });
        grid.appendChild(buildModelSelect(FISH_MODEL_OPTS, FISH_MODEL_KEY, FISH_MODEL_DFLT, "Primary processor model"));
        grid.appendChild(buildModelSelect(ELEVEN_MODEL_OPTS, ELEVEN_MODEL_KEY, ELEVEN_MODEL_DFLT, "Secondary processor model"));
      }
      var host = grid.parentElement;
      if (host && !host.querySelector("[data-jarvis-model-note]")) {
        var note = document.createElement("div");
        note.setAttribute("data-jarvis-model-note", "1");
        note.style.cssText = "font-size:10px;color:rgba(141,184,196,.75);";
        note.textContent = "Model applies to every voice on that processor.";
        grid.after(note);
      }
    } catch (e) {}
  }
  // ---------- camera watch (own toggle — runs ALONGSIDE Watch Screen/Video) ----------
  // Companion-owned: captures webcam frames for the bundle's watch interval
  // (via window.__jarvisCamFrame*) and chat frames. Camera and screen share
  // run together now, so Jarvis can watch a film AND the user's reactions at
  // once — the shims route each frame by source flags, never by guessing.
  var CAM_KEY_ON = "[data-jarvis-cam-btn]";
  var camStream = null, camVideo = null, camTimer = 0, camLastThumb = null;
  var DEFAULT_ICON_URL = "https://user.uploads.dev/file/6cc2fb9ccae2911aadf14ebdd499bb3c.png";
  window.__jarvisCamOn = !!window.__jarvisCamOn;
  window.__jarvisScreenOn = !!window.__jarvisScreenOn;
  window.__jarvisCamFrame = window.__jarvisCamFrame || null;
  window.__jarvisCamFireT = window.__jarvisCamFireT || 0;
  window.__jarvisCamFrameNow = function () {
    try {
      var c = window.__jarvisCamFrame;
      if (window.__jarvisCamOn && c && (Date.now() - c.t) < 15000) return c.b64;
    } catch (e) {}
    return null;
  };
  function camNote(m) {
    try {
      var n = document.getElementById("jarvis-cam-note");
      if (!n) {
        n = document.createElement("div");
        n.id = "jarvis-cam-note";
        n.style.cssText = "position:fixed;left:50%;bottom:86px;transform:translateX(-50%);z-index:60;background:#050D14;border:1px solid rgba(46,230,214,.4);color:#E6FBF9;font-size:12px;padding:8px 14px;border-radius:8px;max-width:82vw;text-align:center;";
        document.body.appendChild(n);
      }
      n.textContent = m;
      n.style.display = "block";
      window.clearTimeout(n._t);
      n._t = window.setTimeout(function () { n.style.display = "none"; }, 4200);
    } catch (e) {}
  }
  function screenWatching() {
    try {
      var b = document.querySelector('button[aria-label="Stop Watching Screen"]');
      return !!(b && b.isConnected);
    } catch (e) { return false; }
  }
  function videoFileWatching() {
    try {
      var b = document.querySelector('button[aria-label="Stop Watching Video File"]');
      return !!(b && b.isConnected);
    } catch (e) { return false; }
  }
  function stopScreenWatch() {
    try {
      var b = document.querySelector('button[aria-label="Stop Watching Screen"]');
      if (b) b.click();
    } catch (e) {}
  }
  function grayThumb(canvas, w, h) {
    try {
      var tw = 16, th = 9;
      var t = grayThumb._c || (grayThumb._c = document.createElement("canvas"));
      t.width = tw; t.height = th;
      var cx = t.getContext("2d");
      cx.drawImage(canvas, 0, 0, tw, th);
      var d = cx.getImageData(0, 0, tw, th).data, out = new Array(tw * th);
      for (var i = 0; i < out.length; i++) out[i] = Math.round(d[i * 4] * .299 + d[i * 4 + 1] * .587 + d[i * 4 + 2] * .114);
      return out;
    } catch (e) { return null; }
  }
  function thumbDiff(a, b) {
    if (!a || !b || a.length !== b.length) return 100;
    var s = 0;
    for (var i = 0; i < a.length; i++) s += Math.abs(a[i] - b[i]);
    return s / a.length;
  }
  function camCaptureTick() {
    try {
      if (!window.__jarvisCamOn || !camVideo || camVideo.readyState < 2 || camVideo.videoWidth === 0) return;
      // Full uncropped frame for Jarvis (downscaled to ≤960 wide to keep chat
      // payloads small — the whole scene, never a cropped strip).
      var scale = Math.min(1, 960 / camVideo.videoWidth);
      var w = Math.max(1, Math.round(camVideo.videoWidth * scale));
      var h = Math.max(1, Math.round(camVideo.videoHeight * scale));
      var c = camCaptureTick._c || (camCaptureTick._c = document.createElement("canvas"));
      c.width = w; c.height = h;
      var x = c.getContext("2d");
      x.drawImage(camVideo, 0, 0, w, h);
      var url = c.toDataURL("image/jpeg", 0.8);
      var b64 = url.indexOf(",") !== -1 ? url.split(",")[1] : "";
      if (!b64) return;
      var th = grayThumb(c, w, h);
      window.__jarvisCamFrame = { t: Date.now(), b64: b64 };
      if (th) {
        if (thumbDiff(th, camLastThumb) >= 14) {
          camLastThumb = th;
          window.__jarvisCamFireT = Date.now(); // fresh interesting frame for the watch interval
        }
      }
    } catch (e) {}
  }
  function camDockSpot() {
    // The camera preview lives ONLY in Settings, directly under the Headphones
    // Audio Source block (the established injection point) — never in the
    // main chat. When the drawer is absent there is no fallback: the node
    // stays detached (capture keeps running) until Settings opens and the
    // observer re-docks it.
    try {
      var anchor = document.getElementById("jarvis-listen-source");
      if (anchor && anchor.parentElement && anchor.parentElement.parentElement) {
        return { parent: anchor.parentElement.parentElement, after: anchor.parentElement };
      }
    } catch (e) {}
    return null;
  }
  function camPreview(show) {
    try {
      if (!show) { var old = document.getElementById("jarvis-cam-preview"); if (old) old.remove(); return null; }
      var cur = document.getElementById("jarvis-cam-preview");
      if (cur && cur.isConnected) return cur.querySelector("video");
      if (cur) cur.remove();
      var p = document.createElement("div");
      p.id = "jarvis-cam-preview";
      p.setAttribute("data-jarvis-cam-preview", "1");
      p.style.cssText = "width:100%;margin-top:0.65rem;";
      var v = document.createElement("video");
      v.muted = true; v.playsInline = true; v.autoplay = true;
      v.title = "Camera preview — Jarvis can see you";
      // Full uncropped frame (contain, natural aspect) — what you see is what
      // Jarvis gets.
      v.style.cssText = "width:100%;height:auto;max-height:16rem;display:block;object-fit:contain;border-radius:6px;border:1px solid rgba(46,230,214,.25);background:#000;transform:scaleX(-1);";
      p.appendChild(v);
      placeCamPreview(p);
      if (camStream) { try { v.srcObject = camStream; v.play().catch(function () {}); } catch (e) {} }
      return v;
    } catch (e) { return null; }
  }
  function placeCamPreview(p) {
    // Dock the preview in Settings — the only home it has. Moving the node
    // keeps the video playing.
    try {
      p = p || document.getElementById("jarvis-cam-preview");
      if (!p || !window.__jarvisCamOn) return;
      var spot = camDockSpot();
      if (!spot || !spot.parent) return;
      if (spot.after && spot.after.parentElement === spot.parent) {
        if (p.previousElementSibling !== spot.after) spot.after.after(p);
      } else if (p.parentElement !== spot.parent) {
        spot.parent.appendChild(p);
      }
    } catch (e) {}
  }
  function ensureCamPreview() {
    // Drawer opens/closes and re-renders move things around — keep the
    // preview docked in Settings.
    // (No main-chat fallback: with the drawer closed the node stays detached
    // and capture keeps running.)
    try {
      if (!window.__jarvisCamOn) return;
      var cur = document.getElementById("jarvis-cam-preview");
      if (!cur || !cur.isConnected) {
        var v = camPreview(true);
        if (v && v.tagName === "VIDEO") camVideo = v;
      }
      placeCamPreview();
    } catch (e) {}
  }
  function setCamButtonState() {
    try {
      document.querySelectorAll(CAM_KEY_ON).forEach(function (b) {
        var on = !!window.__jarvisCamOn;
        b.style.color = on ? "#2EE6D6" : "";
        b.title = on ? "Stop Watching Camera" : "Watch Camera (runs with screen share — Jarvis sees your reactions too)";
        b.setAttribute("aria-label", on ? "Stop Watching Camera" : "Watch Camera");
      });
    } catch (e) {}
  }
  async function toggleCamera() {
    try {
      if (window.__jarvisCamOn) { stopCamera(); return; }
      var stream;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: "user" }, audio: false });
      } catch (e) {
        camNote("Camera unavailable: " + ((e && e.name) || "permission denied") + ". Grant camera access to let Jarvis see you.");
        return;
      }
      var v = camPreview(true);
      if (!v) { stream.getTracks().forEach(function (t) { t.stop(); }); return; }
      camStream = stream;
      camVideo = v;
      v.srcObject = stream;
      try { await v.play(); } catch (e) {}
      window.__jarvisCamOn = true;
      camLastThumb = null;
      window.__jarvisCamFireT = 0; // no instant remark on enable — Jarvis stays minimal until something happens
      window.__jarvisCamFrame = null;
      camNote("Camera on — the live preview sits in Settings, under the audio source. Jarvis sees the full frame.");
      if (camTimer) window.clearInterval(camTimer);
      camTimer = window.setInterval(camCaptureTick, 2000);
      window.setTimeout(camCaptureTick, 600);
      setCamButtonState();
    } catch (e) { stopCamera(); }
  }
  function stopCamera(silent) {
    try {
      window.__jarvisCamOn = false;
      window.__jarvisCamFrame = null;
      if (camTimer) { window.clearInterval(camTimer); camTimer = 0; }
      if (camStream) { camStream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} }); camStream = null; }
      camVideo = null;
      camLastThumb = null;
      camPreview(false);
      setCamButtonState();
    } catch (e) {}
  }
  function ensureCamButton() {
    try {
      if (document.querySelector(CAM_KEY_ON)) { setCamButtonState(); return; }
      var anchor = document.querySelector('button[aria-label="Watch Video File"]') ||
        document.querySelector('button[aria-label="Stop Watching Video File"]');
      if (!anchor || !anchor.parentElement) return;
      var b = document.createElement("button");
      b.type = "button";
      b.setAttribute("data-jarvis-cam-btn", "1");
      b.className = anchor.className;
      b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="w-4 h-4"><path d="M23 7l-7 5 7 5V7z"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>';
      b.addEventListener("click", function () { toggleCamera(); });
      anchor.after(b);
      setCamButtonState();
    } catch (e) {}
  }
  // Camera and screen share coexist now (film + reactions at once), so
  // nothing here ever stops either source. This tick just publishes which
  // sources are live for the shims (frame routing depends on the flags).
  var camYieldCheck = 0;
  function camYieldTick() {
    try {
      var now = Date.now();
      if (now - camYieldCheck < 2000) return;
      camYieldCheck = now;
      window.__jarvisScreenOn = !!(screenWatching() || videoFileWatching());
    } catch (e) {}
  }
  // ---------- app icon (self-serve): upload your own, live favicon now, $meta on save ----------
  function applyAppIcon() {
    try {
      var url = null;
      try { url = localStorage.getItem("jarvis_app_icon") || DEFAULT_ICON_URL; } catch (e) { url = DEFAULT_ICON_URL; }
      if (!url) url = DEFAULT_ICON_URL;
      var links = document.querySelectorAll('link[rel="icon"], link[rel="apple-touch-icon"]');
      if (!links.length) {
        var l = document.createElement("link");
        l.rel = "icon"; l.type = "image/png";
        document.head.appendChild(l);
        links = [l];
      }
      Array.prototype.forEach.call(links, function (l) {
        try { l.href = url; } catch (e) {}
      });
    } catch (e) {}
  }
  function ensureIconSection() {
    try {
      var anchor = document.getElementById("jarvis-listen-source");
      if (!anchor) return;
      var host = anchor.parentElement;
      if (!host || host.querySelector("[data-jarvis-iconsec]")) return;
      var sec = document.createElement("div");
      sec.setAttribute("data-jarvis-iconsec", "1");
      sec.style.cssText = "border-top:1px solid rgba(46,230,214,.1);padding-top:12px;margin-top:4px;";
      var cur = "";
      try { cur = localStorage.getItem("jarvis_app_icon") || DEFAULT_ICON_URL; } catch (e) { cur = DEFAULT_ICON_URL; }
      sec.innerHTML =
        '<div style="font-size:12px;color:#E6FBF9;font-weight:600;letter-spacing:.08em;margin-bottom:6px;">APP ICON</div>' +
        '<div style="display:flex;align-items:center;gap:10px;margin-bottom:6px;">' +
        '<img data-icon-prev src="' + cur.replace(/"/g, "") + '" style="width:40px;height:40px;border-radius:10px;border:1px solid rgba(46,230,214,.35);background:#000;" />' +
        '<label style="flex:1;display:block;background:#01070c;border:1px solid rgba(46,230,214,.25);border-radius:6px;color:#E6FBF9;font-size:12px;padding:6px 10px;cursor:pointer;text-align:center;">Choose image…<input data-icon-file type="file" accept="image/*" style="display:none;" /></label>' +
        "</div>" +
        '<div data-icon-status style="font-size:11px;color:#8DB8C4;margin-bottom:6px;">Default orb shown. Pick your own art to make it yours.</div>' +
        '<div data-icon-urlwrap style="display:none;margin-bottom:6px;"><div style="font-size:11px;color:#8DB8C4;margin-bottom:4px;">Your icon URL (for the install dialog):</div>' +
        '<input data-icon-url readonly style="width:100%;background:#01070c;border:1px solid rgba(46,230,214,.25);border-radius:6px;color:#5EEAD4;font-size:10px;padding:5px 8px;outline:none;" /></div>' +
        '<div style="font-size:10px;color:rgba(141,184,196,.75);">Choosing applies it to this tab instantly. For the install dialog + listing: copy the URL into main.pjs as <span style="color:#E6FBF9;">icon = …</span>, then press Save. <a data-icon-reset href="#" style="color:#5EEAD4;">Restore default orb</a></div>';
      host.appendChild(sec);
      var file = sec.querySelector("[data-icon-file]");
      var status = sec.querySelector("[data-icon-status]");
      var prev = sec.querySelector("[data-icon-prev]");
      var urlwrap = sec.querySelector("[data-icon-urlwrap]");
      var urlinput = sec.querySelector("[data-icon-url]");
      function showUrl(u) {
        try {
          urlinput.value = u;
          urlwrap.style.display = "block";
          status.textContent = "Uploaded. Live in this tab now — paste the URL into main.pjs (icon = …) + Save for install/listing.";
        } catch (e) {}
      }
      try {
        var stored = null;
        try { stored = localStorage.getItem("jarvis_app_icon"); } catch (e) {}
        if (stored) showUrl(stored);
      } catch (e) {}
      file.addEventListener("change", function () {
        try {
          var f = file.files && file.files[0];
          if (!f) return;
          if (f.size > 4 * 1024 * 1024) { status.textContent = "That file is over 4 MiB — pick a smaller image."; return; }
          status.textContent = "Uploading…";
          var rt = null;
          try { rt = (window.__jarvisCore && window.__jarvisCore.root && window.__jarvisCore.root()) || null; } catch (e) {}
          var up = rt && rt.uploadPlugin ? rt.uploadPlugin(f) : Promise.reject(new Error("upload unavailable"));
          up.then(function (r) {
            if (!r || !r.url) throw new Error((r && r.error) || "upload failed");
            try { localStorage.setItem("jarvis_app_icon", r.url); } catch (e) {}
            applyAppIcon();
            try { prev.src = r.url; } catch (e) {}
            showUrl(r.url);
          }).catch(function (e) {
            status.textContent = "Upload failed: " + String((e && e.message) || e).slice(0, 120);
          });
        } catch (e) {
          status.textContent = "Upload failed.";
        }
      });
      var reset = sec.querySelector("[data-icon-reset]");
      reset.addEventListener("click", function (e) {
        try {
          e.preventDefault();
          localStorage.removeItem("jarvis_app_icon");
          applyAppIcon();
          prev.src = DEFAULT_ICON_URL;
          urlwrap.style.display = "none";
          status.textContent = "Default orb restored. main.pjs still points at your old URL until you change it back + Save.";
        } catch (err) {}
      });
    } catch (e) {}
  }
  applyAppIcon();
  window.addEventListener("load", function () { window.setTimeout(function () { applyAppIcon(); setCamButtonState(); }, 800); });
  // ---------- snooze: "don't remind me of the secondary vocals for 2hrs" ----------
  var snoozeDoneFor = "";
  function checkSnooze() {
    try {
      var t = lastUserText();
      if (!t || t === snoozeDoneFor) return;
      if (!/snooze|don't remind|do not remind|stop remind|pause .*remind|no more .*remind|mute .*remind|hold .*offer|don't offer|stop offering|quiet about.*(vocal|secondary|processor|matrix|matrices|synth|voice|speech|remind|offer)|shut .*about.*(vocal|secondary|processor|matrix|matrices|synth|voice|speech)|don't mention.*(vocal|secondary|processor|matrix|matrices|synth|voice|speech)|do not mention.*(vocal|secondary|processor|matrix|matrices|synth|voice|speech)|stop mentioning.*(vocal|secondary|processor|matrix|matrices|synth|voice|speech)/i.test(t)) return;
      var mins = 120, m = t.match(/(\d+)\s*(hour|hr|minute|min)/i);
      if (m) {
        var n = parseInt(m[1], 10) || 0;
        mins = /hour|hr/i.test(m[2]) ? n * 60 : n;
        mins = Math.max(0, Math.min(43200, mins));
      }
      snoozeDoneFor = t;
      localStorage.setItem("jarvis_snooze_until", String(mins > 0 ? Date.now() + mins * 60000 : 0));
    } catch (e) {}
  }

  // ---------- listening model: ONE manual picker (Build 6.2) ----------
  // Automatic (default): the sticky failover holds the last working model
  // indefinitely. Or pin ONE model as the listener; switching back to
  // Automatic restarts from the default top (3.5-flash).
  var audioPickBuiltFor = null;
  function shortAudioId(id) {
    return String(id || "").replace(/^gemini-/, "");
  }
  function refreshAudioPick(sec) {
    try {
      var C = window.__jarvisCore;
      if (!C) return;
      var el = sec.querySelector("[data-jarvis-audio-current]");
      if (!el) return;
      var pin = C.audioPinned ? C.audioPinned() : "";
      var act = C.audioModelActive ? C.audioModelActive() : "";
      var txt = "In use: " + (shortAudioId(act) || "—") + (pin ? "  (pinned: " + shortAudioId(pin) + ")" : "  (automatic)");
      if (el.textContent !== txt) el.textContent = txt;
    } catch (e) {}
  }
  function ensureAudioPicker() {
    try {
      var C = window.__jarvisCore;
      if (!C || !C.audioModelIds || !C.audioPinned || !C.setAudioPinned) return;
      var anchor = document.getElementById("jarvis-listen-source");
      if (!anchor) { audioPickBuiltFor = null; return; }
      var body = null, n = anchor;
      while (n && n !== document.body) {
        n = n.parentElement;
        if (n && typeof n.className === "string" && n.className.indexOf("overflow-y-auto") !== -1) { body = n; break; }
      }
      if (!body) { audioPickBuiltFor = null; return; }
      var existing = body.querySelector("[data-jarvis-audio-pick]");
      if (existing) {
        audioPickBuiltFor = body;
        refreshAudioPick(existing);
        return;
      }
      audioPickBuiltFor = body;
      var ids = C.audioModelIds();
      var pin = C.audioPinned();
      var sec = document.createElement("div");
      sec.setAttribute("data-jarvis-audio-pick", "1");
      sec.style.cssText = "padding:12px 20px 4px;";
      var html = '<div style="font-size:10px;letter-spacing:.18em;color:#2EE6D6;margin-bottom:4px;">LISTENING MODEL</div>' +
        '<div style="font-size:10px;color:rgba(141,184,196,.75);margin-bottom:8px;">Automatic holds the last working model. Pin one to force it; Automatic restarts from the default.</div>' +
        '<select data-jarvis-audio-sel aria-label="Listening model" style="width:100%;background:#01070c;border:1px solid rgba(46,230,214,.25);border-radius:6px;color:#E6FBF9;font-size:11px;padding:5px 8px;outline:none;">' +
        '<option value=""' + (!pin ? " selected" : "") + '>Automatic (sticky failover)</option>' +
        ids.map(function (id) {
          return '<option value="' + id + '"' + (id === pin ? " selected" : "") + ">" + shortAudioId(id) + "</option>";
        }).join("") + "</select>";
      html += '<div data-jarvis-audio-current style="font-size:11px;color:#2EE6D6;margin:8px 0 12px;">In use: —</div>';
      sec.innerHTML = html;
      var look = body.querySelector("[data-jarvis-look]");
      if (look) body.insertBefore(sec, look);
      else body.appendChild(sec);
      refreshAudioPick(sec);
      sec.querySelector("[data-jarvis-audio-sel]").addEventListener("change", function (e) {
        try {
          C.setAudioPinned(e.target.value || "");
          refreshAudioPick(sec);
        } catch (err) {}
      });
    } catch (e) {}
  }

  // ---------- interface sounds (Build 6.3.1) ----------
  // Synthesized UI sounds: boot swell (timed to the orb wake-up), short
  // hover/press blips, a subtle letter tick, and the sent swoosh. Nothing
  // plays when Jarvis replies — received-message/TTS paths are untouched.
  // The ambient drone row stays hidden until Jarvis himself unlocks it with
  // the rare in-character mention (droneUnlock tag starts the hum).
  var soundsBuiltFor = null;
  function sfxFlag(k, dflt) {
    try {
      var v = localStorage.getItem(k);
      if (v === null) return dflt;
      return v === "1";
    } catch (e) { return dflt; }
  }
  function ensureSoundsSection() {
    try {
      var anchor = document.getElementById("jarvis-listen-source");
      if (!anchor) { soundsBuiltFor = null; return; }
      var body = null, n = anchor;
      while (n && n !== document.body) {
        n = n.parentElement;
        if (n && typeof n.className === "string" && n.className.indexOf("overflow-y-auto") !== -1) { body = n; break; }
      }
      if (!body) { soundsBuiltFor = null; return; }
      var on = sfxFlag("jarvis_sfx_on", true);
      var unlocked = sfxFlag("jarvis_drone_unlocked", false);
      var drone = sfxFlag("jarvis_drone_on", false);
      var vol = 100;
      try {
        var vv = parseInt(localStorage.getItem("jarvis_sfx_vol") || "100", 10);
        if (isFinite(vv)) vol = Math.max(0, Math.min(100, vv));
      } catch (e) {}
      var sec = body.querySelector("[data-jarvis-sounds]");
      if (sec) {
        soundsBuiltFor = body;
        try {
          var m = sec.querySelector("[data-sfx-master]");
          if (m && m.checked !== on) m.checked = on;
          var vs = sec.querySelector("[data-sfx-vol]");
          if (vs && String(vs.value) !== String(vol)) vs.value = String(vol);
          var vlab = sec.querySelector("[data-sfx-volval]");
          if (vlab) vlab.textContent = vol + "%";
          var row = sec.querySelector("[data-sfx-dronerow]");
          if (row) row.style.display = unlocked ? "" : "none";
          var d = sec.querySelector("[data-sfx-drone]");
          if (d && d.checked !== drone) d.checked = drone;
        } catch (e) {}
        // Keep the section just above SAVED LOOK as the drawer re-renders.
        try {
          var look = body.querySelector("[data-jarvis-look]");
          if (look && sec.nextSibling !== look) body.insertBefore(sec, look);
        } catch (e2) {}
        return;
      }
      soundsBuiltFor = body;
      sec = document.createElement("div");
      sec.setAttribute("data-jarvis-sounds", "1");
      sec.style.cssText = "padding:12px 20px 4px;";
      sec.innerHTML =
        '<div style="font-size:10px;letter-spacing:.18em;color:#2EE6D6;margin-bottom:4px;">INTERFACE SOUNDS</div>' +
        '<div style="font-size:10px;color:rgba(141,184,196,.75);margin-bottom:8px;">Your recordings — orb boot, chat wipe-up, hover, press, letter tick, sent. Nothing plays when Jarvis replies.</div>' +
        '<label style="display:flex;align-items:center;gap:8px;font-size:12px;color:#E6FBF9;cursor:pointer;margin-bottom:8px;">' +
        '<input type="checkbox" data-sfx-master' + (on ? " checked" : "") + ' style="accent-color:#2EE6D6;" /> Interface sounds</label>' +
        '<label style="display:flex;align-items:center;gap:8px;font-size:12px;color:#E6FBF9;margin-bottom:8px;">' +
        'UI volume <input type="range" min="0" max="100" step="1" value="' + vol + '" data-sfx-vol style="width:120px;accent-color:#2EE6D6;" /> <span data-sfx-volval>' + vol + '%</span></label>' +
        '<label data-sfx-dronerow style="display:' + (unlocked ? "flex" : "none") + ';align-items:center;gap:8px;font-size:12px;color:#E6FBF9;cursor:pointer;margin-bottom:12px;">' +
        '<input type="checkbox" data-sfx-drone' + (drone ? " checked" : "") + ' style="accent-color:#2EE6D6;" /> Ambient station drone</label>';
      var look2 = body.querySelector("[data-jarvis-look]");
      if (look2) body.insertBefore(sec, look2);
      else {
        var ap = body.querySelector("[data-jarvis-audio-pick]");
        if (ap && ap.nextSibling) body.insertBefore(sec, ap.nextSibling);
        else body.appendChild(sec);
      }
      sec.querySelector("[data-sfx-master]").addEventListener("change", function (e) {
        try {
          var v = !!e.target.checked;
          try { localStorage.setItem("jarvis_sfx_on", v ? "1" : "0"); } catch (err) {}
          try { if (window.__jarvisSfx) window.__jarvisSfx.setOn(v); } catch (err2) {}
        } catch (err3) {}
      });
      sec.querySelector("[data-sfx-vol]").addEventListener("input", function (e) {
        try {
          var v = Math.max(0, Math.min(100, Math.round(Number(e.target.value) || 0)));
          try { if (window.__jarvisSfx) window.__jarvisSfx.setVol(v); }
          catch (err) { try { localStorage.setItem("jarvis_sfx_vol", String(v)); } catch (err2) {} }
          var lab = sec.querySelector("[data-sfx-volval]");
          if (lab) lab.textContent = v + "%";
        } catch (err3) {}
      });
      sec.querySelector("[data-sfx-drone]").addEventListener("change", function (e) {
        try {
          var v = !!e.target.checked;
          try { if (window.__jarvisSfx) window.__jarvisSfx.setDroneOn(v); }
          catch (err) { try { localStorage.setItem("jarvis_drone_on", v ? "1" : "0"); } catch (err2) {} }
        } catch (err3) {}
      });
    } catch (e) {}
  }
  window.__jarvisSoundsRefresh = function () {
    try { soundsBuiltFor = null; ensureSoundsSection(); } catch (e) {}
  };
  try {
    window.addEventListener("jarvis-drone-unlocked", function () {
      try { soundsBuiltFor = null; ensureSoundsSection(); } catch (e) {}
    });
  } catch (e) {}
  // ---------- saved look (bottom of Settings): snapshot, restore, factory ----------
  // ---------- factory behavior reset fallback (guaranteed, never offered) ----------
  // Jarvis himself never suggests a factory reset, but when the USER explicitly
  // asks for one the reset must always happen — even if the model fumbles its
  // UI_ACTION tag. Applied directly here (idempotent with the model's tag).
  var factoryDoneFor = "";
  function checkFactoryReset() {
    try {
      var t = lastUserText();
      if (!t || t === factoryDoneFor) return;
      var low = t.toLowerCase();
      var i = low.search(/factory reset|reset (?:your|my|the|all|your own)? ?(?:behavior|behaviour|programming|rules|tweaks|changes|customi[sz]ations|preferences|overrides)/);
      if (i === -1) return;
      var before = low.slice(Math.max(0, i - 24), i);
      if (/do not|don't|never|not now|cancel/.test(before)) return; // "don't reset" — not a request
      var segStart = Math.max(0, low.lastIndexOf(".", i), low.lastIndexOf("?", i), low.lastIndexOf("!", i));
      var seg = low.slice(segStart, i + 120).trim();
      if (/^(what|how|when|why|does|do|is|are|can|could|should|will|would|have|has)\b/.test(seg)) return; // a question, not a request
      var except = [];
      var m = t.match(/except ([^.?!;]+)/i);
      if (m) {
        except = m[1].split(/,|\band\b|\bor\b|\bplus\b|\+/i).map(function (x) { return x.trim().replace(/^["'“”]+|["'“”.,]+$/g, ""); }).filter(function (x) { return x.length >= 3 && x.length <= 60; }).slice(0, 10);
      }
      factoryDoneFor = t;
      try {
        var Cx = (window.__jarvisCore && window.__jarvisCore.factoryResetBehavior) ? window.__jarvisCore : null;
        if (Cx) Cx.factoryResetBehavior(except);
        else { localStorage.removeItem("jarvis_user_overrides_v1"); try { localStorage.setItem("jarvis_snooze_until", "0"); } catch (e2) {} }
      } catch (e) {}
    } catch (e) {}
  }
  var lookBuiltFor = null;
  var SNAP_KEYS = [
    "jarvis_ui_prefs_v1", "jarvis_theme_hue",
    "jarvis_primary_volume_v1", "jarvis_secondary_volume_v1",
    "jarvis_voice_provider_v1",
    "jarvis_provider", "jarvis_model", "jarvis_volume", "jarvis_muted",
    "jarvis_voice_mode", "jarvis_transcribe", "jarvis_listen_mic",
    "jarvis_call_mic", "jarvis_fish_voice", "jarvis_eleven_voice",
    "jarvis_fish_model", "jarvis_eleven_model", "jarvis_app_icon",
    "jarvis_sfx_on", "jarvis_sfx_vol", "jarvis_drone_on", "jarvis_drone_unlocked",
    "resonance_fish_jarvis_default_v1",
  ];
  var SNAP_SLOT = "jarvis_ui_snapshot_v1";
  function readSnap() {
    try {
      var raw = localStorage.getItem(SNAP_SLOT);
      if (!raw) return null;
      var o = JSON.parse(raw);
      if (!o || typeof o !== "object" || !o.keys) return null;
      return o;
    } catch (e) { return null; }
  }
  function ensureLookSaver() {
    try {
      var anchor = document.getElementById("jarvis-listen-source");
      if (!anchor) { lookBuiltFor = null; return; }
      var body = null, n = anchor;
      while (n && n !== document.body) {
        n = n.parentElement;
        if (n && typeof n.className === "string" && n.className.indexOf("overflow-y-auto") !== -1) { body = n; break; }
      }
      if (!body || lookBuiltFor === body) return;
      if (body.querySelector("[data-jarvis-look]")) { lookBuiltFor = body; return; }
      lookBuiltFor = body;
      var sec = document.createElement("div");
      sec.setAttribute("data-jarvis-look", "1");
      sec.style.cssText = "padding:12px 20px 20px;border-top:1px solid rgba(46,230,214,.15);";
      sec.innerHTML =
        '<div style="font-size:10px;letter-spacing:.18em;color:#2EE6D6;margin-bottom:8px;">SAVED LOOK</div>' +
        '<div style="display:flex;gap:8px;margin-bottom:8px;">' +
        '<button data-l-save style="flex:1;padding:8px;font-size:12px;background:rgba(46,230,214,.12);color:#2EE6D6;border:1px solid rgba(46,230,214,.4);border-radius:6px;cursor:pointer;">Save current look</button>' +
        '<button data-l-restore style="flex:1;padding:8px;font-size:12px;background:transparent;color:#8DB8C4;border:1px solid rgba(141,184,196,.35);border-radius:6px;cursor:pointer;">Restore saved</button>' +
        "</div>" +
        '<button data-l-factory style="width:100%;padding:8px;font-size:12px;background:transparent;color:#8DB8C4;border:1px solid rgba(141,184,196,.25);border-radius:6px;cursor:pointer;">Factory defaults</button>' +
        '<div data-l-status style="font-size:11px;color:#8DB8C4;margin-top:8px;min-height:14px;"></div>';
      body.appendChild(sec);
      var st = sec.querySelector("[data-l-status]");
      function status(m) { try { st.textContent = m; } catch (e) {} }
      function fmtTime(t) {
        try { return new Date(t).toLocaleString(); } catch (e) { return ""; }
      }
      var cur = readSnap();
      if (cur && cur.savedAt) status("Snapshot from " + fmtTime(cur.savedAt) + " ready.");
      sec.querySelector("[data-l-save]").addEventListener("click", function () {
        try {
          var keys = {};
          SNAP_KEYS.forEach(function (k) {
            try {
              var v = localStorage.getItem(k);
              if (v !== null) keys[k] = v;
            } catch (e) {}
          });
          localStorage.setItem(SNAP_SLOT, JSON.stringify({ savedAt: Date.now(), keys: keys }));
          status("Look saved (" + fmtTime(Date.now()) + "). Restore brings it all back.");
        } catch (e) { status("Save failed: storage unavailable."); }
      });
      sec.querySelector("[data-l-restore]").addEventListener("click", function () {
        var snap = readSnap();
        if (!snap) { status("No saved look yet — save one first."); return; }
        try {
          Object.keys(snap.keys).forEach(function (k) {
            if (SNAP_KEYS.indexOf(k) === -1) return;
            try { localStorage.setItem(k, snap.keys[k]); } catch (e) {}
          });
          try { applyTheme(); } catch (e) {}
          status("Saved look restored — reloading…");
          setTimeout(function () { try { location.reload(); } catch (e) {} }, 700);
        } catch (e) { status("Restore failed."); }
      });
      sec.querySelector("[data-l-factory]").addEventListener("click", function () {
        try {
          ["jarvis_ui_prefs_v1", "jarvis_theme_hue"].forEach(function (k) {
            try { localStorage.removeItem(k); } catch (e) {}
          });
          ["jarvis_primary_volume_v1", "jarvis_secondary_volume_v1"].forEach(function (k) {
            try { localStorage.setItem(k, "100"); } catch (e) {}
          });
          try { applyTheme(); } catch (e) {}
          status("Factory look restored — reloading…");
          setTimeout(function () { try { location.reload(); } catch (e) {} }, 700);
        } catch (e) { status("Reset failed."); }
      });
    } catch (e) {}
  }
  // ---------- autogrowing chat input (up to the orb label, then scrolls) ----------
  function orbLabelBottom() {    try {
      var h = document.querySelector("main h1.font-display");
      if (h) return h.getBoundingClientRect().bottom;
    } catch (e) {}
    return null;
  }
  function maxInputHeight(ta) {
    try {
      var bottom = ta.getBoundingClientRect().bottom;
      var lb = orbLabelBottom();
      var cap = window.innerHeight * 0.45;
      if (lb === null) return cap;
      return Math.max(56, Math.min(cap, bottom - lb - 14));
    } catch (e) { return 220; }
  }
  function fitInput(ta) {
    try {
      if (!ta || !ta.isConnected) return;
      ta.style.overflowY = "hidden";
      ta.style.height = "auto";
      var max = maxInputHeight(ta);
      var h = Math.min(ta.scrollHeight, max);
      ta.style.height = h + "px";
      ta.style.overflowY = ta.scrollHeight > max + 2 ? "auto" : "hidden";
    } catch (e) {}
  }
  function fitAllInputs() {
    try {
      document.querySelectorAll("main textarea.jarvis-chat-input").forEach(fitInput);
    } catch (e) {}
  }
  // Typing/paste (delegated — survives React re-renders).
  document.addEventListener("input", function (e) {
    try {
      var t = e.target;
      if (t && t.className && typeof t.className === "string" && t.className.indexOf("jarvis-chat-input") !== -1) fitInput(t);
    } catch (err) {}
  }, { passive: true, capture: true });
  // Send (button or Enter): shrink back once the message clears.
  document.addEventListener("click", function (e) {
    try {
      var b = e.target && e.target.closest ? e.target.closest('button[aria-label="Send message"]') : null;
      if (b) setTimeout(fitAllInputs, 60);
    } catch (err) {}
  }, { passive: true, capture: true });
  document.addEventListener("keydown", function (e) {
    try {
      if (e.key === "Enter" && !e.shiftKey && e.target && e.target.className &&
          typeof e.target.className === "string" && e.target.className.indexOf("jarvis-chat-input") !== -1) {
        setTimeout(fitAllInputs, 60);
      }
    } catch (err) {}
  }, { passive: true, capture: true });
  try { window.addEventListener("resize", fitAllInputs); } catch (e) {}

  // ---------- retired silent standby: one-time migration ----------
  // Build 7.0 removed silent watch entirely (monitoring = heightened
  // attention, never silence). Clear any legacy standby key so an old watch
  // can never stick, and leave empty-response banners visible (real errors).
  try { localStorage.removeItem("jarvis_standby_v1"); } catch (e) {}
  function hideStandbyHoldErrors() {}

  // ---------- call transcript fade + call text input (Build 7.11) ----------
  // Normal chat fades Jarvis's words word-by-word (SpeechRevealText, tied to
  // TTS playback); the call transcript renders plain text, so the 7.8
  // whole-bubble wipe restarted on EVERY streamed chunk — perpetual flicker
  // that never settled. This instead fades each turn ONCE on mount (both
  // roles, same 550ms wipe timing) and never restarts while it streams. It
  // also covers the homepage inline live turns (plain .jarvis-chat-text while
  // a call is live) so chat keeps the same fade in call mode. Played chat
  // (word spans) is never touched.
  // Second gap: the call UI footer is Mute/Speaker/Watch/End only — nothing
  // typed can be seen in call mode. When a call UI root exists without an
  // input, a small HUD-styled input bar is appended (main document and/or the
  // same-origin Document-PiP window) that sends {type:"text"} through the
  // captured live bridge; shim-live echoes it as a "You" turn so it renders
  // with the same fade. Text-only touches + one appended bar; React owns the
  // rest, and the bar re-injects if a re-render ever eats it.
  function callDocs() {
    var docs = [];
    try { if (typeof document !== "undefined" && document) docs.push(document); } catch (e) {}
    // Document-PiP call window (same origin): the full call transcript lives
    // there when the user pops the call out. Guard everything — it may be
    // absent, closed, or unreachable.
    try {
      var pip = window.documentPictureInPicture;
      var w = pip && pip.window;
      if (w && w !== window && w.document && !w.closed) docs.push(w.document);
    } catch (e2) {}
    return docs;
  }
  function markCallFade(el) {
    try {
      if (!el || el.nodeType !== 1) return;
      if (el.getAttribute("data-jarvis-call-faded") === "1") return;
      el.setAttribute("data-jarvis-call-faded", "1");
      el.classList.remove("jarvis-call-text-in");
      void el.offsetWidth;
      el.classList.add("jarvis-call-text-in");
    } catch (e) {}
  }
  function fadeCallTurns(doc) {
    try {
      // (i) Dedicated call transcript ("Live Voice Transcript" header).
      var spans = doc.querySelectorAll("span"), i, box = null;
      for (i = 0; i < spans.length; i++) {
        if (spans[i].textContent === "Live Voice Transcript") {
          var head = spans[i].parentElement;
          if (head && head.nextElementSibling) box = head.nextElementSibling;
          break;
        }
      }
      if (box) {
        var turns = box.querySelectorAll(":scope > div"), k;
        for (k = 0; k < turns.length; k++) {
          var turn = turns[k], label = turn.firstElementChild;
          if (!label || !label.nextElementSibling) continue;
          markCallFade(label.nextElementSibling);
        }
      }
      // (ii) Plain chat text while a call is live (homepage inline live turns
      // included): .jarvis-chat-text with NO .jarvis-word spans. Played chat
      // owns word spans — never touch those. Mount-once fade, same effect.
      var live = false;
      try { live = !!window.__jarvisCallLive; } catch (e3) { live = false; }
      if (live) {
        var texts = doc.querySelectorAll(".jarvis-chat-text"), t;
        for (t = 0; t < texts.length; t++) {
          var tx = texts[t];
          try { if (tx.querySelector && tx.querySelector(".jarvis-word")) continue; }
          catch (e4) { continue; }
          markCallFade(tx);
        }
      }
    } catch (e5) {}
  }
  function latestLiveBridge() {
    try {
      var arr = window.__jarvisLiveBridges || [];
      for (var i = arr.length - 1; i >= 0; i--) {
        var b = arr[i];
        if (b && b.readyState === 1) return b;
      }
    } catch (e) {}
    return null;
  }
  function ensureCallInput(doc) {
    try {
      // Call UI root = the card holding the "End Call" button.
      var btns = doc.querySelectorAll("button"), endBtn = null, i;
      for (i = 0; i < btns.length; i++) {
        if (((btns[i].textContent || "").trim()) === "End Call") { endBtn = btns[i]; break; }
      }
      if (!endBtn) return;
      var root = endBtn, d;
      for (d = 0; d < 6 && root; d++) {
        root = root.parentElement;
        if (!root) break;
        try { if (String(root.className || "").indexOf("hud-brackets") !== -1) break; }
        catch (e2) {}
      }
      if (!root || !root.appendChild) return;
      if (root.querySelector("[data-jarvis-call-input]")) return; // already injected
      if (root.querySelector("input[type=text], textarea")) return; // bundle has one — never double
      var bar = doc.createElement("div");
      bar.setAttribute("data-jarvis-call-input", "1");
      bar.style.cssText = "display:flex;gap:8px;align-items:center;padding:8px 12px;border-top:1px solid rgba(46,230,214,.15);background:#02080D;";
      var inp = doc.createElement("input");
      inp.type = "text";
      inp.placeholder = "Type to Jarvis in this call\u2026 (Enter to send)";
      inp.setAttribute("aria-label", "Type a message in this call");
      inp.style.cssText = "flex:1;min-width:0;background:#01070c;border:1px solid rgba(46,230,214,.25);border-radius:6px;color:#E6FBF9;font-size:13px;padding:8px 10px;outline:none;";
      var send = doc.createElement("button");
      send.type = "button";
      send.textContent = "Send";
      send.style.cssText = "padding:8px 14px;font-size:13px;border-radius:6px;border:1px solid rgba(46,230,214,.4);background:rgba(46,230,214,.12);color:#E6FBF9;cursor:pointer;white-space:nowrap;flex-shrink:0;";
      var trap = function () { try { inp.focus(); } catch (e3) {} };
      inp.addEventListener("focus", function () {
        try { inp.style.borderColor = "rgba(46,230,214,.6)"; } catch (e4) {}
      });
      inp.addEventListener("blur", function () {
        try { inp.style.borderColor = "rgba(46,230,214,.25)"; } catch (e5) {}
      });
      var doSend = function () {
        var v = "";
        try { v = (inp.value || "").trim(); } catch (e6) { v = ""; }
        if (!v) { trap(); return; }
        var br = latestLiveBridge();
        if (!br) return;
        try { inp.value = ""; } catch (e7) {}
        try { br.send(JSON.stringify({ type: "text", text: v })); } catch (e8) {}
        trap();
      };
      send.addEventListener("click", doSend);
      inp.addEventListener("keydown", function (ev) {
        try {
          if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); ev.stopPropagation(); doSend(); }
          else ev.stopPropagation();
        } catch (e9) {}
      });
      bar.appendChild(inp);
      bar.appendChild(send);
      root.appendChild(bar);
    } catch (e10) {}
  }
  function ensureCallFade() {
    var docs = callDocs();
    for (var i = 0; i < docs.length; i++) {
      fadeCallTurns(docs[i]);
      ensureCallInput(docs[i]);
    }
  }

  // ---------- drive everything off DOM changes (throttled — perf) ----------
  // Chat streaming fires dozens of mutations per second; running 8 DOM scans
  // per mutation tanks the page. Throttle to at most one drive per 1.2s
  // (trailing edge), so injections still land quickly without per-delta cost.
  var lastCount = -1, driveLast = 0, driveTimer = 0;
  function driveAll() {
    try {
      driveLast = Date.now();
      ensureCallMic();
      ensureModelPickers();
      ensureCamButton();
      ensureCamPreview();
      camYieldTick();
      ensureIconSection();
      ensureLookSaver();
      ensureAudioPicker();
      ensureSoundsSection();
      ensureCallFade();
      killPopoutButtons();
      hideStandbyHoldErrors();
      var n = userMessages().length;
      if (n !== lastCount) {
        lastCount = n;
        checkSnooze();
        checkFactoryReset();
      }
    } catch (e) {}
  }
  // ---------- popout removed (user request) ----------
  // The popout path errors, so it is gone entirely: the button stays visible
  // but greyed with "Pop-out not available yet" on hover, and any click (or
  // keyboard activation) on a Popout control is swallowed here at capture
  // phase before React ever sees it. Re-applied every drive in case a
  // re-render restores the button's look.
  function killPopoutButtons() {
    try {
      var btns = document.querySelectorAll('button[aria-label*="Popout"], button[aria-label*="popout"]'), i;
      for (i = 0; i < btns.length; i++) {
        var b = btns[i];
        try {
          b.setAttribute("title", "Pop-out not available yet");
          b.setAttribute("aria-disabled", "true");
          var st = b.style;
          st.opacity = "0.35";
          st.cursor = "not-allowed";
          st.filter = "grayscale(1)";
        } catch (e) {}
      }
    } catch (e2) {}
  }
  try {
    document.addEventListener("click", function (ev) {
      try {
        var t = ev.target;
        var b = (t && t.closest) ? t.closest('button[aria-label*="Popout"], button[aria-label*="popout"]') : null;
        if (b) { ev.preventDefault(); ev.stopPropagation(); }
      } catch (e3) {}
    }, true);
  } catch (e4) {}
  new MutationObserver(function () {
    try {
      var now = Date.now();
      if (now - driveLast >= 1200) { driveAll(); return; }
      if (!driveTimer) {
        driveTimer = setTimeout(function () { driveTimer = 0; driveAll(); }, 1200 - (now - driveLast));
      }
    } catch (e) {}
  }).observe(document.documentElement, { childList: true, subtree: true });
  try { driveAll(); } catch (e) {}
})();
