// JARVIS interface sounds (Build 6.7) — the user's OWN samples, no synthesis.
//
// src/studio/sounds/*.wav are the user's own recordings: boot = orb boot-up
// (plays as the core zooms in); wipe = chat wipe-up (plays as the orb glides
// up and the lower column wipe-fades in); click = 2.96kHz ping; hover/key =
// the two 4.39kHz single ticks; send = 4.38kHz double-tick.
// drone_start = the secret-drone activation sting (plays ONCE per unlock,
// only after Jarvis finishes speaking); drone_loop = 24s ambient section
// crossfaded with itself for a seamless loop. Slices play exactly as shipped
// (tiny edge fades only) through a quiet master (0.27, slider-scaled) + gentle compressor.
// Per-sound trims: key 0.8 (40% of old level), boot 1.2 + wipe 1.2 (60%), rest unity.
// The reminder alarm (sounds/alarm.wav) is a separate path in companion.js.
// Message-received and TTS paths are never touched.
(function () {
  "use strict";
  var SFX_ON_KEY = "jarvis_sfx_on";
  var SFX_VOL_KEY = "jarvis_sfx_vol";
  var DRONE_UNLOCKED_KEY = "jarvis_drone_unlocked";
  var DRONE_ON_KEY = "jarvis_drone_on";
  var BASE_MASTER = 0.27; // 6.6: 0.45 lowered ~40% — single slider scales from here

  var SOUND_FILES = {
    boot: "src/studio/sounds/boot.wav",
    wipe: "src/studio/sounds/wipe.wav",
    hover: "src/studio/sounds/hover.wav",
    click: "src/studio/sounds/click.wav",
    key: "src/studio/sounds/key.wav",
    send: "src/studio/sounds/send.wav",
    drone_start: "src/studio/sounds/drone_start.wav",
    drone_loop: "src/studio/sounds/drone_loop.wav",
  };
  // Per-sound trims (relative; master 0.27 = 0.45 lowered ~40%; key cut another 57% per user).
  var SOUND_GAIN = { boot: 1.2, wipe: 1.2, hover: 1.0, click: 1.0, key: 0.34, send: 1.0 };
  // Typing tick sits slightly below hover: slower rate drops pitch, lowpass
  // shaves the top so the two ticks never confuse (hover stays bright).
  var SOUND_RATE = { key: 0.88 };
  var SOUND_LOWPASS = { key: 3400 };
  var STING_GAIN = 2.0;   // drone activation sting (sample peak 0.169)
  var LOOP_GAIN = 2.5;    // ambient loop level (sample rms 0.019)
  var LOOP_SEC = 24, XFADE_SEC = 3, LOOP_PERIOD = 21; // seamless self-crossfade

  var ctx = null, master = null, comp = null, bootPlayed = false, wipePlayed = false, wipePending = false, wipeSeenHidden = false, wipeObserver = null;
  var buffers = {};   // name -> AudioBuffer (shared across contexts)
  var loading = {};   // name -> in-flight Promise
  var lastHover = 0, lastKey = 0, lastSend = 0, lastClick = 0;
  var hoverRoot = null; // one blip per hover-on: re-fire only on a new target

  // Secret-drone activation state.
  var dronePending = false, droneUnlockT = 0, speechSeen = false, quietSince = 0;
  var droneCheckTimer = null, lastStingAt = 0, stingOwed = false;
  // Seamless loop state.
  var wantLoop = false, droneTimer = null, droneNextT = 0;
  var droneBus = null, droneVoices = [];

  function sfxOn() {
    try { return localStorage.getItem(SFX_ON_KEY) !== "0"; } catch (e) { return true; }
  }
  // Single UI volume 0..100 (default 100 = the lowered baseline). Applied to
  // the master so boot/wipe/hover/click/key/send + drone sting/loop all follow.
  function sfxVol() {
    try {
      var v = parseInt(localStorage.getItem(SFX_VOL_KEY) || "100", 10);
      if (!isFinite(v)) return 100;
      return Math.max(0, Math.min(100, v));
    } catch (e) { return 100; }
  }
  function applyVol() {
    try { if (master) master.gain.value = BASE_MASTER * (sfxVol() / 100); } catch (e) {}
  }
  function setVol(v) {
    try {
      v = Math.max(0, Math.min(100, Math.round(Number(v) || 0)));
      localStorage.setItem(SFX_VOL_KEY, String(v));
    } catch (e) {}
    applyVol();
  }
  function droneUnlocked() {
    try { return localStorage.getItem(DRONE_UNLOCKED_KEY) === "1"; } catch (e) { return false; }
  }
  function droneOn() {
    try { return localStorage.getItem(DRONE_ON_KEY) === "1"; } catch (e) { return false; }
  }
  function ensure() {
    try {
      if (!ctx) {
        var AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        ctx = new AC();
      }
      if (ctx.state === "suspended") ctx.resume().catch(function () {});
      if (!master) {
        comp = ctx.createDynamicsCompressor();
        try {
          comp.threshold.value = -18; comp.knee.value = 18;
          comp.ratio.value = 4; comp.attack.value = 0.003; comp.release.value = 0.24;
        } catch (e) {}
        try { comp.connect(ctx.destination); } catch (e) {}
        master = ctx.createGain();
        master.gain.value = BASE_MASTER * (sfxVol() / 100);
        try { master.connect(comp); } catch (e) {}
      }
      return ctx;
    } catch (e) { return null; }
  }
  // Fetch + decode one slice. Never throws; resolves null on failure.
  function loadSample(name) {
    if (buffers[name]) return Promise.resolve(buffers[name]);
    if (loading[name]) return loading[name];
    var url = SOUND_FILES[name];
    if (!url) return Promise.resolve(null);
    loading[name] = fetch(url).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.arrayBuffer();
    }).then(function (ab) {
      var c = ensure();
      if (!c) throw new Error("no ctx");
      return c.decodeAudioData(ab);
    }).then(function (buf) {
      buffers[name] = buf;
      loading[name] = null;
      try { updateLoop(); } catch (e) {}
      try { if (name === "wipe" && wipePending) wipe(); } catch (e) {}
      return buf;
    }).catch(function () {
      loading[name] = null;
      return null;
    });
    return loading[name];
  }
  function preloadAll() {
    try {
      for (var k in SOUND_FILES) loadSample(k);
    } catch (e) {}
  }
  // Play a slice exactly as shipped: BufferSource -> [lowpass] -> trim -> master.
  // Key (typing) runs slightly slower + lowpassed so it sits under hover.
  function playSample(name) {
    if (!sfxOn()) return;
    var c = ensure();
    if (!c || c.state === "suspended") return; // autoplay policy: next sound plays
    var buf = buffers[name];
    if (!buf) { loadSample(name); return; } // not decoded yet — warm it, skip this one
    try {
      var src = c.createBufferSource();
      src.buffer = buf;
      try { if (SOUND_RATE[name]) src.playbackRate.value = SOUND_RATE[name]; } catch (e) {}
      var head = src;
      try {
        if (SOUND_LOWPASS[name]) {
          var f = c.createBiquadFilter();
          f.type = "lowpass"; f.frequency.value = SOUND_LOWPASS[name]; f.Q.value = 0.7;
          src.connect(f); head = f;
        }
      } catch (e) { head = src; }
      var g = c.createGain();
      g.gain.value = (SOUND_GAIN[name] == null ? 1 : SOUND_GAIN[name]);
      head.connect(g); g.connect(master);
      src.start(c.currentTime);
    } catch (e) {}
  }
  function hover() {
    var n = Date.now();
    if (n - lastHover < 70) return;
    lastHover = n;
    playSample("hover");
  }
  function click() {
    var n = Date.now();
    if (n - lastClick < 80) return;
    lastClick = n;
    playSample("click");
  }
  function key() {
    var n = Date.now();
    if (n - lastKey < 34) return;
    lastKey = n;
    playSample("key");
  }
  function send() {
    var n = Date.now();
    if (n - lastSend < 320) return; // Enter + button can both fire — one sound
    lastSend = n;
    playSample("send");
  }
  function boot() {
    if (bootPlayed || !sfxOn()) return;
    var c = ensure();
    if (!c || c.state === "suspended") return; // retry on first gesture
    if (!buffers.boot) { loadSample("boot"); return; } // still decoding — gesture retries
    bootPlayed = true;
    playSample("boot");
  }
  // Wipe = the chat column wipe-up (introStage 0->1: orb glides up, lower
  // column wipe-fades in ~1560ms after mount). Fired by watching the actual
  // wipe classes — never by timer — so sound and motion stay locked even if
  // mount is slow. Skipped under reduced-motion (no wipe animation there).
  function wipe() {
    if (wipePlayed || !sfxOn()) return;
    var c = ensure();
    if (!c || c.state === "suspended") { wipePending = true; return; } // gesture retries
    if (!buffers.wipe) { loadSample("wipe"); wipePending = true; return; } // still decoding — retry lands it
    wipePlayed = true; wipePending = false;
    playSample("wipe");
    try { if (wipeObserver) wipeObserver.disconnect(); } catch (e) {}
  }
  function noteWipeVisual() {
    if (wipePlayed) return;
    wipePending = true;
    wipe();
  }
  function startWipeWatch() {
    try {
      if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    } catch (e) {}
    function scan() {
      if (wipePlayed || wipePending) return;
      try {
        if (document.querySelector(".jarvis-wipe-hidden")) wipeSeenHidden = true;
        else if (wipeSeenHidden && document.querySelector(".jarvis-wipe-visible")) noteWipeVisual();
      } catch (e) {}
    }
    try {
      wipeObserver = new MutationObserver(function () { scan(); });
      wipeObserver.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    } catch (e) { wipeObserver = null; }
    var n = 0;
    try {
      var iv = setInterval(function () {
        scan();
        if (wipePlayed || wipePending || ++n > 48) clearInterval(iv);
      }, 250);
    } catch (e) {}
    scan();
  }

  // ---- secret drone: sting-once-after-speech + seamless ambient loop ----
  // Speech tracking: wrap <audio> playback (covers chat TTS + reminder alarm
  // elements, attached or detached) so the sting fires only after Jarvis
  // finishes speaking. Fallbacks (6s quiet grace, 20s hard cap) cover
  // text-only replies and non-element speech paths.
  var playingEls = null;
  try { playingEls = new Set(); } catch (e) { playingEls = null; }
  var playingCount = 0;
  function trackEl(el) {
    var done = function () {
      try {
        if (playingEls) { playingEls.delete(el); }
        else { playingCount = Math.max(0, playingCount - 1); }
      } catch (e) {}
    };
    try { el.addEventListener("ended", done); } catch (e) {}
    try { el.addEventListener("error", done); } catch (e) {}
    try { el.addEventListener("emptied", done); } catch (e) {}
    try { el.addEventListener("pause", done); } catch (e) {}
  }
  try {
    if (window.HTMLAudioElement && HTMLAudioElement.prototype) {
      var _play = HTMLAudioElement.prototype.play;
      HTMLAudioElement.prototype.play = function () {
        try {
          if (playingEls) {
            if (!playingEls.has(this)) { playingEls.add(this); trackEl(this); }
          } else { playingCount++; trackEl(this); }
          if (dronePending) speechSeen = true;
        } catch (e) {}
        return _play.apply(this, arguments);
      };
    }
  } catch (e) {}
  function mediaPlaying() {
    try { return playingEls ? playingEls.size : playingCount; } catch (e) { return 0; }
  }
  function droneCheck() {
    if (!dronePending) return;
    var now = Date.now();
    var quiet = mediaPlaying() === 0;
    if (quiet && quietSince === 0) quietSince = now;
    if (!quiet) quietSince = 0;
    var waited = now - droneUnlockT;
    var speechDone = speechSeen && quiet && (now - quietSince) > 1200;
    if (speechDone || (!speechSeen && waited > 6000) || waited > 20000) {
      fireDroneActivation();
    }
  }
  function fireDroneActivation() {
    dronePending = false;
    try { if (droneCheckTimer) clearInterval(droneCheckTimer); } catch (e) {}
    droneCheckTimer = null;
    // Sting once (gated on the master toggle), loop starts alongside it.
    // If the context is suspended or the slice isn't decoded yet, the sting
    // is owed and plays on the first running tick instead of being dropped.
    if (sfxOn()) {
      var c = ensure();
      var buf = buffers.drone_start;
      if (c && c.state !== "suspended" && buf) {
        try {
          var src = c.createBufferSource();
          src.buffer = buf;
          var g = c.createGain();
          g.gain.value = STING_GAIN;
          src.connect(g); g.connect(master);
          src.start(c.currentTime);
          lastStingAt = Date.now();
        } catch (e) { stingOwed = true; }
      } else if (!buf) { loadSample("drone_start"); stingOwed = true; }
      else { stingOwed = true; }
    }
    droneStart();
  }
  // Seamless self-crossfading loop: voices replay the 24s section every 21s
  // with 3s linear fades, so the tail always dissolves into a fresh head.
  function scheduleVoice(t) {
    var c = ctx, buf = buffers.drone_loop;
    if (!c || !buf || !droneBus) return;
    try {
      var src = c.createBufferSource();
      src.buffer = buf;
      var g = c.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(LOOP_GAIN, t + XFADE_SEC);
      g.gain.setValueAtTime(LOOP_GAIN, t + LOOP_PERIOD);
      g.gain.linearRampToValueAtTime(0.0001, t + LOOP_SEC);
      src.connect(g); g.connect(droneBus);
      src.start(t); src.stop(t + LOOP_SEC + 0.1);
      droneVoices.push(src);
    } catch (e) {}
  }
  function updateLoop() {
    if (!wantLoop || droneTimer) return;
    var c = ensure();
    if (!c || c.state === "suspended") return; // gesture retry handles it
    if (!buffers.drone_loop) { loadSample("drone_loop"); return; }
    try {
      if (!droneBus) {
        droneBus = c.createGain();
        droneBus.gain.value = 0.0001;
        droneBus.connect(master);
      }
      var t = c.currentTime;
      droneBus.gain.cancelScheduledValues(t);
      try { droneBus.gain.setValueAtTime(Math.max(0.0002, droneBus.gain.value), t); } catch (e) {}
      droneBus.gain.exponentialRampToValueAtTime(1, t + 2);
      droneNextT = t + 0.1;
      if (stingOwed && sfxOn() && buffers.drone_start) {
        try {
          var ss = c.createBufferSource();
          ss.buffer = buffers.drone_start;
          var sg = c.createGain();
          sg.gain.value = STING_GAIN;
          ss.connect(sg); sg.connect(master);
          ss.start(t + 0.05);
          lastStingAt = Date.now();
          stingOwed = false;
        } catch (e) {}
      }
      droneTimer = setInterval(function () {
        try {
          if (!wantLoop) return;
          var now = ctx ? ctx.currentTime : 0;
          while (droneNextT < now + 1.5) {
            scheduleVoice(droneNextT);
            droneNextT += LOOP_PERIOD;
          }
          // Prune finished voices.
          try {
            droneVoices = droneVoices.filter(function (s) {
              try { return true; } catch (e) { return false; }
            }).slice(-8);
          } catch (e) {}
        } catch (e) {}
      }, 250);
    } catch (e) {}
  }
  function droneLoopStop() {
    wantLoop = false;
    try { if (droneTimer) clearInterval(droneTimer); } catch (e) {}
    droneTimer = null;
    var vs = droneVoices; droneVoices = [];
    try {
      if (ctx && droneBus) {
        var t = ctx.currentTime;
        droneBus.gain.cancelScheduledValues(t);
        try { droneBus.gain.setValueAtTime(Math.max(0.0002, droneBus.gain.value), t); } catch (e) {}
        droneBus.gain.exponentialRampToValueAtTime(0.0001, t + 1.5);
      }
    } catch (e) {}
    setTimeout(function () {
      try { vs.forEach(function (s) { try { s.stop(); } catch (e) {} }); } catch (e) {}
    }, 1800);
  }
  function droneStart() {
    var c = ensure();
    if (!c) return false;
    wantLoop = true;
    updateLoop();
    return true;
  }
  function droneStop() {
    if (!ctx && !droneTimer) return;
    droneLoopStop();
  }
  function applyDrone() {
    try {
      if (droneUnlocked() && droneOn()) droneStart();
      else droneStop();
    } catch (e) {}
  }
  function unlockDrone() {
    try { localStorage.setItem(DRONE_UNLOCKED_KEY, "1"); } catch (e) {}
    try { localStorage.setItem(DRONE_ON_KEY, "1"); } catch (e) {}
    try { ensure(); } catch (e) {}
    if (droneTimer || wantLoop) { applyDrone(); return; } // already humming: no replay
    // Easter-egg moment: sting ONCE after Jarvis finishes speaking, loop
    // starts alongside it.
    dronePending = true;
    droneUnlockT = Date.now();
    speechSeen = false; quietSince = 0;
    try { if (droneCheckTimer) clearInterval(droneCheckTimer); } catch (e) {}
    try { droneCheckTimer = setInterval(droneCheck, 500); } catch (e) {}
    try { droneCheck(); } catch (e) {}
    try { if (window.__jarvisSoundsRefresh) window.__jarvisSoundsRefresh(); } catch (e) {}
    try {
      var ev = null;
      try { ev = new Event("jarvis-drone-unlocked"); } catch (e2) {}
      if (ev) window.dispatchEvent(ev);
    } catch (e) {}
  }
  function setDroneOn(on) {
    try { localStorage.setItem(DRONE_ON_KEY, on ? "1" : "0"); } catch (e) {}
    applyDrone(); // manual toggle: loop straight on/off, no sting
  }
  function setOn(on) {
    try { localStorage.setItem(SFX_ON_KEY, on ? "1" : "0"); } catch (e) {}
  }

  var INTERACTIVE = "button, a, select, input, textarea, label, [role='button']";
  function isInteractive(el) {
    try { return !!(el && el.closest && el.closest(INTERACTIVE)); } catch (e) { return false; }
  }
  function isSendButton(el) {
    try { return !!(el && el.closest && el.closest('button[aria-label="Send message"]')); } catch (e) { return false; }
  }
  function isChatField(el) {
    try {
      if (!el || !el.closest) return false;
      var f = el.closest("textarea, input, [contenteditable='true']");
      if (!f) return false;
      var cn = (f.className && typeof f.className === "string") ? f.className : "";
      return cn.indexOf("jarvis-chat-input") !== -1 || f.tagName === "TEXTAREA" || (f.tagName === "INPUT" && (!f.type || f.type === "text" || f.type === "search"));
    } catch (e) { return false; }
  }
  // Hover: ONE blip per hover-on. Entering counts; moving across children of
  // the same element, or leaving, never replays. The double-tick is reserved
  // for sent messages.
  document.addEventListener("pointerover", function (e) {
    try {
      if (e.pointerType && e.pointerType !== "mouse") return;
      var r = (e.target && e.target.closest) ? e.target.closest(INTERACTIVE) : null;
      if (!r || r === hoverRoot) return;
      hoverRoot = r;
      hover();
    } catch (err) {}
  }, { passive: true, capture: true });
  document.addEventListener("pointerout", function (e) {
    try {
      if (hoverRoot && (!e.relatedTarget || !hoverRoot.contains(e.relatedTarget))) hoverRoot = null;
    } catch (err) {}
  }, { passive: true, capture: true });
  // Activate: clicks on interactive things. The Send button plays send().
  document.addEventListener("click", function (e) {
    try {
      if (isSendButton(e.target)) { send(); return; }
      if (isInteractive(e.target)) click();
    } catch (err) {}
  }, { passive: true, capture: true });
  // Letters: very subtle tick per typed character; Enter in chat = sent.
  document.addEventListener("keydown", function (e) {
    try {
      if (!isChatField(e.target)) return;
      if (e.key === "Enter" && !e.shiftKey) { send(); return; }
      if (e.key && e.key.length === 1) key();
    } catch (err) {}
  }, { passive: true, capture: true });
  // Soft-keyboard / IME fallback (keydown often reports Unidentified there).
  document.addEventListener("input", function (e) {
    try {
      if (!isChatField(e.target)) return;
      var d = e.data;
      if (typeof d === "string" && d.length === 1 && Date.now() - lastKey > 120) key();
    } catch (err) {}
  }, { passive: true, capture: true });
  // Boot: try on load, retry on first gesture (autoplay policy keeps the
  // context suspended until one). Preload slices immediately so the first
  // gesture has decoded audio ready.
  function bootTick() { try { boot(); } catch (e) {} }
  function gestureWake() {
    try {
      var c = ensure();
      if (c && c.state === "suspended" && c.resume) {
        c.resume().then(function () { bootTick(); try { if (wipePending) wipe(); } catch (e2) {} applyDrone(); }).catch(function () {});
      } else {
        bootTick();
        try { if (wipePending) wipe(); } catch (e2) {}
      }
      applyDrone();
    } catch (e) {}
  }
  try { preloadAll(); } catch (e) {}
  try { startWipeWatch(); } catch (e) {}
  try { window.addEventListener("load", function () { setTimeout(bootTick, 350); }); } catch (e) {}
  ["pointerdown", "keydown", "touchend"].forEach(function (ev) {
    try {
      window.addEventListener(ev, gestureWake, { passive: true });
    } catch (e) {}
  });
  // Resume a persisted drone after refresh (loop only — the sting plays once,
  // at the unlock moment, never on reload).
  try { window.addEventListener("load", function () { setTimeout(applyDrone, 900); }); } catch (e) {}

  // Self-test: fetches each shipped slice, decodes it, renders it through an
  // OfflineAudioContext at the shipped gain staging, and reports peak levels.
  // Also renders two overlapping loop voices and checks the crossfade seam
  // keeps its energy (no dip = clean loop).
  function peakOf(buf) {
    var peak = 0;
    try {
      for (var ch = 0; ch < buf.numberOfChannels; ch++) {
        var d = buf.getChannelData(ch);
        for (var i = 0; i < d.length; i += 7) {
          var a = Math.abs(d[i]);
          if (a > peak) peak = a;
        }
      }
    } catch (e) {}
    return peak;
  }
  function rmsOf(buf, t0, t1) {
    var sum = 0, n = 0;
    try {
      var d = buf.getChannelData(0), sr = buf.sampleRate;
      var a = Math.floor(t0 * sr), b = Math.min(d.length, Math.floor(t1 * sr));
      for (var i = a; i < b; i += 3) { sum += d[i] * d[i]; n++; }
    } catch (e) {}
    return n ? Math.sqrt(sum / n) : 0;
  }
  window.__jarvisSfxSelfTest = async function () {
    var out = {};
    var OC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    if (!OC) return { unsupported: true };
    var AC = window.AudioContext || window.webkitAudioContext;
    var dc = null;
    try { dc = AC ? new AC() : null; } catch (e) { dc = null; }
    if (!dc) return { noAudioContext: true };
    var names = ["hover", "click", "key", "send", "boot", "wipe", "drone_start"];
    for (var ni = 0; ni < names.length; ni++) {
      var name = names[ni];
      try {
        var r = await fetch(SOUND_FILES[name]);
        if (!r.ok) throw new Error("HTTP " + r.status);
        var ab = await r.arrayBuffer();
        var audioBuf = await dc.decodeAudioData(ab);
        var oc = new OC(1, Math.ceil((audioBuf.duration / (SOUND_RATE[name] || 1) + 0.1) * 44100), 44100);
        var src = oc.createBufferSource();
        src.buffer = audioBuf;
        try { if (SOUND_RATE[name]) src.playbackRate.value = SOUND_RATE[name]; } catch (e) {}
        var head = src;
        try {
          if (SOUND_LOWPASS[name]) {
            var ff = oc.createBiquadFilter();
            ff.type = "lowpass"; ff.frequency.value = SOUND_LOWPASS[name]; ff.Q.value = 0.7;
            src.connect(ff); head = ff;
          }
        } catch (e) { head = src; }
        var g = oc.createGain();
        g.gain.value = (name === "drone_start" ? STING_GAIN : (SOUND_GAIN[name] == null ? 1 : SOUND_GAIN[name])) * BASE_MASTER;
        head.connect(g); g.connect(oc.destination);
        src.start(0);
        var rendered = await oc.startRendering();
        out[name] = Math.round(peakOf(rendered) * 10000) / 10000;
      } catch (e) { out[name] = "ERR:" + String((e && e.message) || e).slice(0, 80); }
    }
    // Loop seam: voice at t=0 and t=21 with the shipped envelopes, 26s render.
    try {
      var rl = await fetch(SOUND_FILES.drone_loop);
      if (!rl.ok) throw new Error("HTTP " + rl.status);
      var loopBuf = await dc.decodeAudioData(await rl.arrayBuffer());
      var oc2 = new OC(1, Math.ceil(26 * 44100), 44100);
      [0, LOOP_PERIOD].forEach(function (t0) {
        var s = oc2.createBufferSource();
        s.buffer = loopBuf;
        var gg = oc2.createGain();
        gg.gain.setValueAtTime(0.0001, t0);
        gg.gain.linearRampToValueAtTime(LOOP_GAIN * BASE_MASTER, t0 + XFADE_SEC);
        gg.gain.setValueAtTime(LOOP_GAIN * BASE_MASTER, t0 + LOOP_PERIOD);
        gg.gain.linearRampToValueAtTime(0.0001, t0 + LOOP_SEC);
        s.connect(gg); gg.connect(oc2.destination);
        s.start(t0); s.stop(t0 + LOOP_SEC + 0.1);
      });
      var r2 = await oc2.startRendering();
      out.loop_peak = Math.round(peakOf(r2) * 10000) / 10000;
      var mid = rmsOf(r2, 10, 12), seam = rmsOf(r2, 20.4, 21.6);
      out.loop_seam_ratio = mid ? Math.round((seam / mid) * 100) / 100 : 0;
    } catch (e) { out.loop_peak = "ERR:" + String((e && e.message) || e).slice(0, 80); }
    try { dc.close(); } catch (e) {}
    return out;
  };

  window.__jarvisSfx = {
    boot: boot, wipe: wipe, hover: hover, click: click, key: key, send: send,
    droneStart: droneStart, droneStop: droneStop, applyDrone: applyDrone,
    unlockDrone: unlockDrone, setDroneOn: setDroneOn, setOn: setOn,
    setVol: setVol, vol: sfxVol,
    sfxOn: sfxOn, droneUnlocked: droneUnlocked, droneOn: droneOn,
    droneRunning: function () { return !!(droneTimer || wantLoop); },
    dronePending: function () { return dronePending; },
  };
  window.__jarvisDroneUnlock = unlockDrone;
  window.__jarvisSfxTest = function () {
    return {
      on: sfxOn(), vol: sfxVol(), unlocked: droneUnlocked(), drone: droneOn(),
      running: !!(droneTimer || wantLoop), pending: dronePending,
      lastStingAt: lastStingAt, ctx: ctx ? ctx.state : "none", bootPlayed: bootPlayed, wipePlayed: wipePlayed, wipePending: wipePending,
    };
  };
})();
