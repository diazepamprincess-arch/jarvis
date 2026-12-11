// Call + listen stability (mobile + desktop). Patches only globals the bundle
// calls at click-time (getUserMedia, AudioContext, WebSocket), so load order
// relative to the bundle does not matter.
(function () {
  "use strict";

  // 1. getUserMedia: constrained requests (exact deviceId, channelCount) fail
  // on several mobile browsers even when a mic is available — fall back to a
  // plain audio request instead of surfacing an error.
  // Call-mode mic choice: if a microphone was picked for calls
  // (jarvis_call_mic), inject it into the call's mic request. The call path
  // is identifiable: audio-only constraints with autoGainControl and no
  // deviceId (listen/snippet paths never set autoGainControl).
  function callMicId() {
    try {
      var v = (localStorage.getItem("jarvis_call_mic") || "").trim();
      if (v && v !== "default") return v;
    } catch (e) {}
    return "";
  }
  try {
    var md = navigator.mediaDevices;
    if (md && typeof md.getUserMedia === "function" && !md.getUserMedia.__jarvisStable) {
      var origGUM = md.getUserMedia.bind(md);
      var stableGUM = function (constraints) {
        var req = constraints;
        try {
          var a = constraints && constraints.audio;
          if (a && typeof a === "object" && !a.deviceId && a.autoGainControl) {
            var id = callMicId();
            if (id) {
              req = { audio: {} };
              for (var k in a) req.audio[k] = a[k];
              req.audio.deviceId = { exact: id };
            }
          }
        } catch (e) { req = constraints; }
        return origGUM(req).catch(function (err) {
          var name = (err && err.name) || "";
          if (name === "OverconstrainedError" || name === "NotFoundError") {
            // Retry without the injected device (it may be unplugged),
            // then fall back to a plain mic request.
            if (req !== constraints) {
              return origGUM(constraints).catch(function () { return origGUM({ audio: true }); });
            }
            return origGUM({ audio: true });
          }
          throw err;
        });
      };
      stableGUM.__jarvisStable = true;
      md.getUserMedia = stableGUM;
    }
  } catch (e) {}

  // 2. AudioContext: old mobile webkit builds reject the {sampleRate} option —
  // retry without options instead of throwing during call setup.
  try {
    ["AudioContext", "webkitAudioContext"].forEach(function (k) {
      var Ctor = window[k];
      if (typeof Ctor !== "function" || Ctor.__jarvisStable) return;
      var Wrapped = function (opts) {
        try { return Reflect.construct(Ctor, opts ? [opts] : []); }
        catch (e) { return Reflect.construct(Ctor, []); }
      };
      Wrapped.__jarvisStable = true;
      try { Wrapped.prototype = Ctor.prototype; } catch (e2) {}
      window[k] = Wrapped;
    });
  } catch (e) {}

  // 3. Keep contexts running: resume the shared shim context on any touch or
  // when the tab becomes visible again (mobile Safari suspends aggressively).
  function resumeAll() {
    try {
      var C = window.__jarvisCore;
      if (C && C.audioCtx) {
        var c = C.audioCtx();
        if (c && c.state === "suspended") c.resume().catch(function () {});
      }
    } catch (e) {}
  }
  ["touchend", "click"].forEach(function (ev) {
    try { document.addEventListener(ev, resumeAll, { passive: true }); } catch (e) {}
  });
  try {
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) { resumeAll(); requestWake(); }
    });
  } catch (e) {}

  // 4. Wake lock while a live call is up (prevents screen-lock killing the
  // call's audio pipeline on mobile). Best-effort: failures stay silent.
  var wakeLock = null;
  function requestWake() {
    try {
      if (document.hidden || wakeLock) return;
      if (navigator.wakeLock && navigator.wakeLock.request) {
        navigator.wakeLock.request("screen").then(function (w) {
          wakeLock = w;
          try {
            wakeLock.addEventListener("release", function () { wakeLock = null; });
          } catch (e) {}
        }).catch(function () {});
      }
    } catch (e) {}
  }
  function releaseWake() {
    try {
      if (wakeLock) { wakeLock.release().catch(function () {}); wakeLock = null; }
    } catch (e) { wakeLock = null; }
  }

  // Hook the live socket (installed by shim-live as window.WebSocket): watch
  // for a call-mode start to hold the wake lock, release it on hangup.
  // Observer (listen) sockets are untouched, so call + listen coexist.
  try {
    var PrevWS = window.WebSocket;
    if (typeof PrevWS === "function" && !PrevWS.__jarvisStable) {
      var StableWS = function (url, protocols) {
        var ws = (protocols !== undefined)
          ? new PrevWS(url, protocols)
          : new PrevWS(url);
        try {
          if (typeof url === "string" && url.indexOf("/live") !== -1 && ws && typeof ws.send === "function") {
            var callSeen = false;
            var origSend = ws.send.bind(ws);
            ws.send = function (raw) {
              try {
                var m = JSON.parse(raw);
                if (m && m.type === "start" && m.mode !== "audio_observer") {
                  if (!callSeen) { callSeen = true; requestWake(); }
                }
              } catch (e) {}
              return origSend(raw);
            };
            var origClose = ws.close.bind(ws);
            ws.close = function () {
              try {
                if (callSeen) { callSeen = false; releaseWake(); }
              } catch (e) {}
              return origClose();
            };
          }
        } catch (e) {}
        return ws;
      };
      StableWS.__jarvisStable = true;
      StableWS.OPEN = 1; StableWS.CONNECTING = 0; StableWS.CLOSING = 2; StableWS.CLOSED = 3;
      window.WebSocket = StableWS;
    }
  } catch (e) {}
})();
