// In-page /live voice bridge — mirrors the server WebSocket bridge without a server.
// Observer mode: live PCM in → whisper windows out as externalTranscript.
// Call mode: turn-based chat (onboard text engine) + primary/secondary/spare TTS,
// streamed back as 24k PCM audio + transcripts in the server's exact shapes.
(function () {
  "use strict";
  var C = window.__jarvisCore;
  var RealWS = window.WebSocket;

  // ---- Build identity (mirrors shim-chat; single source of truth) ----
  var BUILD_V = "7.15";
  var BUILD_NOTES = "Reverted 7.9 absolute third-person per user feedback; added screen source/window check (OS share label + visible chrome + known title) with source-aware POV: gaming second-person correct, film third-person; lexicon locked to verified gaming source (prompt-only, zero extra calls). Call text turns echo as visible You turns; bridges captured for call text input. Call replies stream with early first-sentence voice + parallel sentence synthesis (as fast as possible, same rules); 1.8s endpointing kept. ONE-SIR CAP (1-2 sentence replies carry sir at most once). Call transcript words fade-appear like chat. Absolute first-ever visit greeting is now the fixed classic introduction (once only, never repeated); existing sessions unchanged. Cast-constrained visual ID — prompt-only, zero extra calls.";
  var ID_RE = /^[a-zA-Z0-9_-]{4,128}$/;
  var FISH_MODELS = { "s2.1-pro-free": 1, "s3-pro": 1, "s2.1-pro": 1, s1: 1, "speech-1.6": 1, "speech-1.5": 1 };
  var ELEVEN_MODELS = { eleven_v3: 1, eleven_multilingual_v2: 1, eleven_turbo_v2_5: 1, eleven_flash_v2_5: 1 };
  function storedModel(key, table) {
    try {
      var v = (localStorage.getItem(key) || "").trim();
      return v && table[v] ? v : "";
    } catch (e) { return ""; }
  }
  function parseFish(id, pre) {
    if (!id || id.indexOf("fish:") !== 0) return null;
    var r = id.slice(5).split(":");
    var ref = r.length > 1 ? r[1] : r[0];
    if (!ID_RE.test(ref)) return null;
    var raw = r.length > 1 ? r[0] : pre;
    var picked = storedModel("jarvis_fish_model", FISH_MODELS);
    return { provider: "fish_audio", referenceId: ref, model: picked || (raw && FISH_MODELS[raw] ? raw : "s2.1-pro-free") };
  }
  function parseEleven(id, pre) {
    if (id && id.indexOf("eleven:") === 0) {
      var r = id.slice(7).split(":");
      var vid = (r.length > 1 ? r[1] : r[0]) || "zokyVsfZ76Z3XVekrB73";
      if (!ID_RE.test(vid)) return null;
      var picked = storedModel("jarvis_eleven_model", ELEVEN_MODELS);
      var mid = picked || (r.length > 1 ? r[0] : pre) || "eleven_turbo_v2_5";
      if (!picked && mid.indexOf("eleven_flash") === 0) mid = "eleven_turbo_v2_5"; // legacy bundle default: flash artifacts — use full-quality turbo
      return { provider: "elevenlabs", voiceId: vid, modelId: mid };
    }
    return null;
  }
  function clockLine(tz) {
    try {
      var z = tz || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      try { new Intl.DateTimeFormat("en-US", { timeZone: z }); } catch (e) { z = "UTC"; }
      return new Intl.DateTimeFormat("en-US", { timeZone: z, weekday: "long", year: "numeric", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true, timeZoneName: "short" }).format(new Date()) + " (IANA Timezone: " + z + ")";
    } catch (e) { return new Date().toUTCString(); }
  }
  function b64ToPcm16(b64) {
    var bin = atob(b64);
    var out = new Int16Array(bin.length >> 1);
    for (var i = 0; i < out.length; i++) out[i] = bin.charCodeAt(i * 2) | (bin.charCodeAt(i * 2 + 1) << 8);
    return out;
  }
  function floatTo16(samples) {
    var out = new Int16Array(samples.length);
    for (var i = 0; i < samples.length; i++) {
      var v = Math.max(-1, Math.min(1, samples[i]));
      out[i] = v < 0 ? v * 32768 : v * 32767;
    }
    return out;
  }
  function pcm16ToB64(int16) {
    var bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
    return C.bytesToB64(bytes);
  }
  async function mp3ToPcm24k(arrayBuf) {
    var ctx = C.audioCtx();
    try { if (ctx.state === "suspended") await ctx.resume(); } catch (e) {}
    var dec = await ctx.decodeAudioData(arrayBuf.slice(0));
    var dur = Math.min(dec.duration, 120);
    var off = new OfflineAudioContext(1, Math.max(1, Math.floor(dur * 24000)), 24000);
    var src = off.createBufferSource(); src.buffer = dec; src.connect(off.destination); src.start(0);
    var ren = await off.startRendering();
    return floatTo16(ren.getChannelData(0));
  }

  function Bridge(url) {
    var self = this;
    var handlers = {};
    var open = true;
    this.readyState = 0;
    Object.defineProperty(this, "OPEN", { value: 1 });
    ["onopen", "onmessage", "onerror", "onclose"].forEach(function (k) {
      Object.defineProperty(self, k, {
        get: function () { return handlers[k] || null; },
        set: function (fn) { if (fn) handlers[k] = fn; else delete handlers[k]; },
      });
    });
    this.addEventListener = function (t, fn) { handlers["on" + t] = fn; };
    this.removeEventListener = function (t) { delete handlers["on" + t]; };
    this.close = function () {
      if (!open) return;
      open = false; self.readyState = 3;
      try { window.__jarvisCallLive = false; } catch (e) {}
      try { session && session.destroy(); } catch (e) {}
      if (handlers.onclose) handlers.onclose({});
    };
    function sendJson(o) {
      if (!open || self.readyState !== 1) return;
      try { handlers.onmessage && handlers.onmessage({ data: JSON.stringify(o) }); } catch (e) {}
    }
    this.send = function (raw) { try { session && session.onClient(JSON.parse(raw)); } catch (e) {} };

    var session = null;
    setTimeout(function () {
      self.readyState = 1;
      if (handlers.onopen) handlers.onopen({});
    }, 30);

    // ---------- session state ----------
    function newSession() {
      return {
        observer: false, spec: null, native: false,
        persona: "", acoustic: "", voiceName: "Assistant", memory: "", remembered: [],
        clock: null, uiState: null,
        pcm: [], // int16 samples @16k pending transcription
        lastTx: 0, pendingText: "", flushTimer: null, lastVoiceAt: 0, silTimer: null,
        history: [], speaking: false, abort: null, turnRunning: false,
        frame: null, frameAt: 0, heard: "",
        destroyed: false,
        destroy: function () { this.destroyed = true; try { clearTimeout(this.flushTimer); } catch (e) {} try { clearTimeout(this.silTimer); } catch (e2) {} try { this.abort && this.abort.abort(); } catch (e3) {} },
        onClient: function (msg) { route(msg); },
      };
      async function route(msg) { /* replaced below */ }
    }

    function emitTranscript(seg) {
      if (session.observer) sendJson({ type: "externalTranscript", text: seg });
      else sendJson({ type: "inputTranscript", text: " " + seg });
    }

    // ---------- off-thread whisper (Build 5.6) ----------
    // Observer/call transcription ran whisper-tiny on the MAIN thread: seconds
    // of wasm per window, chopping the orb and the whole page while listening.
    // A module worker runs the SAME pipeline off-thread; any worker failure
    // falls back to the in-page pipe, so transcription never breaks.
    var wTx = { worker: null, ready: false, failed: false, seq: 0, pending: {} };
    var WORKER_SRC = [
      "let pipe = null;",
      "onmessage = async (ev) => {",
      "  const m = (ev && ev.data) || {};",
      "  try {",
      "    if (m.type === 'init') {",
      "      const T = await import('https://esm.sh/@huggingface/transformers');",
      "      try { pipe = await T.pipeline('automatic-speech-recognition', 'Xenova/whisper-tiny.en', { dtype: 'q8', device: 'wasm' }); }",
      "      catch (e) { pipe = await T.pipeline('automatic-speech-recognition', 'Xenova/whisper-tiny.en'); }",
      "      postMessage({ type: 'ready' });",
      "    } else if (m.type === 'tx') {",
      "      if (!pipe) { postMessage({ type: 'result', id: m.id, text: '' }); }",
      "      else { const out = await pipe(m.pcm); postMessage({ type: 'result', id: m.id, text: (out && out.text) || '' }); }",
      "    }",
      "  } catch (e) {",
      "    if (m.type === 'init') { try { postMessage({ type: 'fatal' }); } catch (e2) {} }",
      "    else { try { postMessage({ type: 'result', id: m.id, text: '' }); } catch (e3) {} }",
      "  }",
      "};",
    ].join("\n");
    function workerFail() {
      wTx.failed = true;
      try { if (wTx.worker) wTx.worker.terminate(); } catch (e) {}
      wTx.worker = null;
      var ps = wTx.pending; wTx.pending = {};
      Object.keys(ps).forEach(function (k) { try { ps[k].resolve(null); } catch (e) {} });
    }
    function workerPrimed() {
      if (wTx.ready) return true;
      if (wTx.failed || typeof Worker === "undefined" || typeof Blob === "undefined") return false;
      if (wTx.worker) return false; // still initializing — caller uses the main pipe meanwhile
      try {
        var w = new Worker(URL.createObjectURL(new Blob([WORKER_SRC], { type: "text/javascript" })), { type: "module" });
        wTx.worker = w;
        w.onmessage = function (ev) {
          var m = (ev && ev.data) || {};
          if (m.type === "ready") { wTx.ready = true; return; }
          if (m.type === "fatal") { workerFail(); return; }
          if (m.type === "result") {
            var p = wTx.pending[m.id];
            if (p) { delete wTx.pending[m.id]; try { p.resolve(m.text || ""); } catch (e) {} }
          }
        };
        w.onerror = function () { workerFail(); };
        try { w.postMessage({ type: "init" }); }
        catch (e) { workerFail(); return false; }
        // Init (first model load) must never hang transcription: give up and
        // stay on the main-thread pipe if the worker never becomes ready.
        setTimeout(function () { if (!wTx.ready && wTx.worker) workerFail(); }, 120000);
      } catch (e) { workerFail(); return false; }
      return false;
    }
    function workerTranscribe(f32) {
      return new Promise(function (resolve) {
        if (!wTx.ready || !wTx.worker) { resolve(null); return; }
        var id = ++wTx.seq;
        wTx.pending[id] = { resolve: resolve };
        setTimeout(function () {
          if (wTx.pending[id]) { delete wTx.pending[id]; workerFail(); resolve(null); }
        }, 90000);
        try { wTx.worker.postMessage({ type: "tx", id: id, pcm: f32 }); }
        catch (e) { delete wTx.pending[id]; resolve(null); }
      });
    }
    function whisperUnavailable(s) {
      if (!transcribeWindow._warned) {
        transcribeWindow._warned = true;
        sendJson({ type: "error", message: "On-device transcription is unavailable in this browser — live listening needs it." });
      }
      s.pcm = [];
    }

    async function transcribeWindow() {
      var s = session;
      if (!s || s.destroyed) return;
      if (!s.pcm.length) return;
      // Never stack inferences: one at a time (worker or main thread).
      if (transcribeWindow._busy) return;
      transcribeWindow._busy = true;
      try {
        // Observer (watch/listen) only needs the fresh tail for enrichment —
        // last ~10s. Calls keep ~20s so a slow barge-in sentence survives.
        var take = s.pcm.slice(s.observer ? -160000 : -320000);
        s.pcm = [];
        // Energy pre-check (calls): silence/noise windows never reach
        // whisper — they are what hallucinate ("Elvis Akkati Particati ...").
        // Needs ~94ms of hot mic in the window to bother transcribing.
        if (!s.observer) {
          var hotN = 0;
          for (var hi = 0; hi < take.length; hi += 2) {
            var hv = take[hi];
            if (hv > 2500 || hv < -2500) { if (++hotN >= 1500) break; }
          }
          if (hotN < 1500) return;
        }
        var f = new Float32Array(take.length);
        for (var i = 0; i < take.length; i++) f[i] = take[i] / 32768;
        var text = "";
        if (workerPrimed()) {
          // Off-thread whisper: the page (orb included) stays smooth while
          // the worker crunches. Null = worker failed mid-flight → main pipe.
          var wt = await workerTranscribe(f);
          if (wt === null) {
            var pipeW = await C.whisper();
            if (!pipeW) { whisperUnavailable(s); return; }
            var outW = await pipeW(f);
            text = (outW && outW.text ? outW.text : "").trim();
          } else text = String(wt || "").trim();
        } else {
          var pipe = await C.whisper();
          if (!pipe) {
            whisperUnavailable(s);
            return;
          }
          var out = await pipe(f);
          text = (out && out.text ? out.text : "").trim();
        }
        var low = text.toLowerCase().replace(/[.\s…]+$/g, "");
        var junk = !text || text.length <= 3 || ["you", "thank you", "thanks", "[music]", "[silence]", "[blank_audio]"].indexOf(low) !== -1;
        if (!junk) {
          // Repetition hallucination: whisper loops one token on noise
          // ("Particati Particati Particati"). Any token 3+ times, or the
          // same token 3x in a row, means noise — drop the window.
          try {
            var toks = low.split(/\s+/).filter(Boolean), freq = {}, ri;
            for (ri = 0; ri < toks.length; ri++) {
              var tk = toks[ri];
              freq[tk] = (freq[tk] || 0) + 1;
              if (freq[tk] >= 3) { junk = true; break; }
            }
            if (!junk && /(^|\s)(\S+)(?:\s+\2){2,}(\s|$)/.test(low)) junk = true;
          } catch (e) {}
        }
        if (!junk) {
          // Domain fix: whisper hears the user's "billy" (device) as
          // "belief"/"billie". Only inside a "protocol" utterance, so real
          // talk about beliefs is never rewritten.
          try {
            if (/protocol/i.test(text)) {
              text = text.replace(/pre[\s\-–—_]+belief/gi, "pre billy").replace(/\bbillie(?=\s+protocol)/gi, "billy").replace(/\bbelief(?=\s+protocol)/gi, "billy");
              low = text.toLowerCase().replace(/[.\s…]+$/g, "");
            }
          } catch (e) {}
          if (s.speaking && !s.observer) interruptTurn();
          s.pendingText = s.pendingText ? s.pendingText + " " + text : text;
          emitTranscript(text);
          if (!s.observer) scheduleFlush(600);
        }
      } catch (e) { /* a bad window stays silent */ }
      finally { transcribeWindow._busy = false; }
    }

    // Endpointing (call mode): the turn fires only after 1.8s of silence
    // after the user's last word (user rule). The old fixed 650ms flush
    // split slow utterances ("Activate ..." then "pre billy protocol")
    // because the first transcribed window flushed while the user was still
    // speaking. Now the flush is silence-gated on lastVoiceAt (stamped per
    // hot mic chunk): voice within the last 1800ms reschedules,
    // untranscribed audio forces a transcribe-then-recheck, and a busy
    // transcriber reschedules — so a full sentence arrives as ONE turn.
    // A silence-triggered transcribe (~900ms after speech stops) covers the
    // tail without waiting for the 4s poll tick. Costs nothing extra (fewer
    // split turns = fewer server generations; silence windows skip whisper
    // entirely via the energy pre-check below).
    var ENDPOINT_SILENCE_MS = 1800;
    function scheduleFlush(ms) {
      var s = session;
      if (!s || s.observer) return;
      try { clearTimeout(s.flushTimer); } catch (e) {}
      s.flushTimer = setTimeout(function () {
        s.flushTimer = null;
        if (!s || s.destroyed || s.observer) return;
        // Still speaking (or only a brief pause): wait for 1.8s of silence.
        if (s.lastVoiceAt && Date.now() - s.lastVoiceAt < ENDPOINT_SILENCE_MS) { scheduleFlush(500); return; }
        // Speech arrived but hasn't been transcribed yet: transcribe first.
        if (s.pcm.length > 8000) {
          try { transcribeWindow(); } catch (e) {}
          scheduleFlush(900);
          return;
        }
        // Transcriber mid-flight: its completion re-schedules the flush.
        if (transcribeWindow._busy) { scheduleFlush(500); return; }
        var t = s.pendingText.trim();
        s.pendingText = "";
        if (t) runTurn(t).catch(function () {});
      }, ms);
    }

    function interruptTurn() {
      var s = session;
      if (!s) return;
      try { s.abort && s.abort.abort(); } catch (e) {}
      s.abort = null; s.turnRunning = false; s.speaking = false;
      sendJson({ type: "interrupted" });
    }

    function splitSentences(text) {
      var out = [];
      var rest = String(text || "");
      var m;
      var re = /([\s\S]*?[.!?](?:\s+|$))/g;
      var last = 0;
      while ((m = re.exec(rest)) !== null) {
        var s = m[1].trim();
        if (s.length >= 8) { out.push(s); last = re.lastIndex; }
        if (out.length >= 12) break;
      }
      var tail = rest.slice(last).trim();
      if (tail && out.length < 12) out.push(tail);
      return out.length ? out : [rest.trim()].filter(Boolean);
    }

    async function ttsToPcm24k(sentence, spec, signal, skipTranscript) {
      var clean = sentence.replace(/[*_`#>-]/g, "").replace(/\s+/g, " ").trim();
      if (!clean) return null;
      if (!skipTranscript) sendJson({ type: "outputTranscript", text: clean + " " });
      // Pronunciation-only fix: the voice says "Olof", the transcript keeps Olaf.
      var speak = C.sayOlof ? C.sayOlof(clean) : clean;
      var started = Date.now();
      var buf = null;
      if (spec.provider === "elevenlabs") {
        var up = await window.__jarvisElevenTTS(speak, spec.voiceId, spec.modelId, "pcm_24000", 60000);
        buf = await up.arrayBuffer();
        var pcm = new Int16Array(buf);
        return { pcm: pcm, ms: Date.now() - started };
      }
      var fr = await window.__jarvisFishTTS(speak, spec.referenceId, spec.model || "s2.1-pro-free", 60000);
      var mp3 = await fr.arrayBuffer();
      var pcm2 = await mp3ToPcm24k(mp3);
      return { pcm: pcm2, ms: Date.now() - started };
    }

    function emitPcm24k(pcm) {
      var CH = 6000; // ~0.25s per message
      for (var i = 0; i < pcm.length; i += CH) {
        var slice = pcm.subarray(i, Math.min(pcm.length, i + CH));
        var bytes = new Uint8Array(slice.buffer, slice.byteOffset, slice.byteLength);
        sendJson({ type: "audio", audio: C.bytesToB64(bytes) });
      }
    }

    async function runTurn(userText) {
      var s = session;
      if (!s || s.destroyed || !userText.trim()) return;
      if (!/[a-zA-Z0-9]/.test(userText)) return;
      // Visual-ID questions in calls ("who is on screen", "what film is
      // this", "I love this actor", "do you know who that is", "are you
      // sure?"): same discipline as chat — FILM-LOCKED CAST, never invent,
      // never face-match, correction discards prior guess — plus low
      // temperature and the fresh frame even on the primary-voice path
      // (which otherwise answers blind).
      var wantIdLive = (function () {
        try {
          var t = String(userText || "");
          if (/who[’']s(\s+(is|on|in|this|that))?|who\s+(is|was|are|plays|portrayed|portrays)\b|who\s+(that|this)\s+is|who['’]s\s+(that|this)|which\s+actor|what\s+actor|name\s+(the\s+)?actor|this\s+actor|that\s+actor|love\s+(this|that|the).*actor|favourite\s+actor|favorite\s+actor|do\s+you\s+know\s+who|know\s+who\s+that|his\s+name|her\s+name|their\s+name|who\s+plays|played\s+by|what\s+character|which\s+character|who\s+is\s+on|identif(y|ication).{0,30}(screen|this|that|person|man|woman|guy|actor)|what\s+(movie|film|show|series)\s+(is\s+)?(this|that)|what\s+am\s+i\s+watching|what\s+is\s+(on|this|that)\b/i.test(t)) return true;
          var ch = /are you sure|r you sure|dont think|don't think|doubt (it|that)|that'?s not|thats not|that is not|not (him|her|them|right|correct)|wrong (actor|guy|man|woman|character|one|film|movie|show)/i.test(t);
          if (!ch) return false;
          if (/that|those|him|her|them|\bhe\b|\bshe\b|guy|man|woman|actor|actress|character|role|play|logan|simon|aidan|max|rachel|film|movie|show|screen|cast/i.test(t)) return true;
          return String(t).trim().length < 25;
        } catch (e) { return false; }
      })();
      var idLineLive = wantIdLive
        ? "VISUAL IDENTIFICATION DISCIPLINE — an ID question or correction was asked (\"I love this actor\", \"do you know who that is?\", \"are you sure?\" all count). LOCK THE FILM from on-screen text first, then the actor MUST be from THAT film's credited cast — never invent, never import from another film (The Ring Two 2005: Naomi Watts/Rachel, Simon Baker/Max Rourke, David Dorfman/Aidan boy ~10 — an adult man opposite Rachel is Max/Simon). ELIMINATION: age/gender must match. CORRECTION: discard prior character AND actor entirely, re-derive. Give character AND actor labelled + one visual anchor. Praise-only with no names is FORBIDDEN. If uncertain, describe + mark uncertain."
        : "";
      var idFrameLive = null;
      try {
        if (wantIdLive && s.frame && Date.now() - s.frameAt < 15000 && C.b64ToBlob) idFrameLive = C.b64ToBlob(s.frame, "image/jpeg");
      } catch (e) { idFrameLive = null; }
      try { s.abort && s.abort.abort(); } catch (e) {}
      var ctl = new AbortController();
      s.abort = ctl; s.turnRunning = true;
      s.history.push({ role: "user", parts: [{ text: userText.trim() }] });
      try {
        var recent = s.history.slice(-24).map(function (item, idx, arr) {
          var isLast = idx === arr.length - 1 && item.role === "user";
          var fresh = s.frame && Date.now() - s.frameAt < 15000;
          if (isLast && fresh) {
            return { role: item.role, parts: item.parts.concat([{ inlineData: { mimeType: "image/jpeg", data: s.frame } }]) };
          }
          // Rewrite stale build numbers so call memory can't override identity.
          try {
            return {
              role: item.role,
              parts: item.parts.map(function (p) {
                if (p && p.inlineData) return p;
                  return { text: String((p && p.text) || "").replace(/(build)(\s*)\d+\.\d+(\.\d+)?/gi, function (m, p1, p2) { return p1 + p2 + BUILD_V; }) };
              }),
            };
          } catch (e) { return item; }
        });
        // Prefix-cache-friendly: frozen session instruction first, then the
        // append-only recent turns, then the fast-changing heard-audio tail.
        var sysStatic = [
          "AUTHORITATIVE LIVE USER CLOCK: " + clockLine(s.clock && s.clock.timeZone) + ". Whenever asked the time, day, or date, use this exact clock.",
          s.voiceInstruction || "",
        ].filter(Boolean).join("\n\n");
        var recentText = recent.map(function (m) { return (m.role === "model" ? "JARVIS: " : "User: ") + m.parts.map(function (p) { return p.text || ""; }).join(" "); }).join("\n\n");
        var heardLine = s.heard ? 'Recent external audio playing:\n"""' + s.heard.slice(-1500) + '"""' : "";
        var sys = sysStatic + (recentText ? "\n\n" + recentText : "") + (heardLine ? "\n\n" + heardLine : "");
        var rt = C.root();
        var full = "";
        if (s.spec) {
          var idInstrLive = sys + (idLineLive ? "\n\n" + idLineLive : "") + "\n\nReply as JARVIS now, one or two short spoken sentences.";
          // Fast first audio: stream the reply and start sentence-1 voice
          // synthesis the moment its boundary streams in, while the rest
          // still generates. The early audio only ever plays after the final
          // text confirms it — a mismatch falls back to a fresh synth, and
          // no-chunk engines behave exactly as before (no early start).
          var streamBuf = "", earlySent = "", earlyPromise = null;
          var reply = await rt.generateText({
            instruction: idFrameLive ? [idInstrLive, idFrameLive] : idInstrLive,
            onChunk: function (d) {
              try {
                if (earlySent || ctl.signal.aborted || (s && s.destroyed)) return;
                var hasFull = d && d.fullTextSoFar !== undefined && d.fullTextSoFar !== null;
                var piece = hasFull ? String(d.fullTextSoFar) : String((d && (d.textChunk || d.delta)) || "");
                if (!piece) return;
                streamBuf = hasFull ? piece : streamBuf + piece;
                var m = streamBuf.match(/^([\s\S]*?[.!?](?:\s+|$))/);
                if (m && m[1].trim().length >= 16) {
                  earlySent = C.polishReply ? C.polishReply(m[1]) : m[1];
                  try {
                    earlyPromise = ttsToPcm24k(earlySent, s.spec, ctl.signal, true);
                    earlyPromise.catch(function () {});
                  } catch (e) { earlyPromise = null; }
                }
              } catch (e2) {}
            },
          });
          full = (reply && reply.text ? reply.text : String(reply || "")).trim();
        } else {
          // Spare-voice path: direct chat + TTS per sentence. The audio call
          // is attempted EVERY turn (6.2) — failures walk the chain and hold
          // the winner, so hearing recovers the moment quota returns. Only a
          // whole-chain quota refusal falls back to conversation + transcript
          // via the text engine, so the call still gets a reply.
          var parts = recent[recent.length - 1].parts.concat([]);
          var spareQuota = false;
          try {
            full = await C.geminiGenerate({ systemInstruction: sys + (idLineLive ? "\n\n" + idLineLive : ""), parts: parts, temperature: (wantIdLive ? 0.2 : 0.7), maxTokens: 300, audioPriority: "high" });
          } catch (eSpare) {
            if (eSpare && eSpare.isQuota) spareQuota = true;
            else throw eSpare;
          }
          if (spareQuota) {
            try { console.warn("[jarvis] live audio chain all-quota (text fallback)"); } catch (eW) {}
            try {
              var rtLive = C.root();
              if (rtLive && rtLive.generateText) {
                var rLive = await rtLive.generateText({ instruction: idFrameLive ? [sys + (idLineLive ? "\n\n" + idLineLive : "") + "\n\nReply as JARVIS now, one or two short spoken sentences. SYSTEM NOTE: live audio hearing is temporarily unavailable — answer from the conversation and transcript only, never claim to have just listened.", idFrameLive] : (sys + (idLineLive ? "\n\n" + idLineLive : "") + "\n\nReply as JARVIS now, one or two short spoken sentences. SYSTEM NOTE: live audio hearing is temporarily unavailable — answer from the conversation and transcript only, never claim to have just listened.") });
                full = (rLive && rLive.text ? rLive.text : String(rLive || "")).trim();
              }
            } catch (eFall) {}
            if (!full) {
              sendJson({ type: "outputTranscript", text: "Give my ears a moment, sir — try that again shortly. " });
              sendJson({ type: "turnComplete" });
              return;
            }
          }
        }
        var cl = C.extractUiActions(full);
        full = cl.cleanedText;
        try { if (C.polishReply) full = C.polishReply(full); else if (C.scrubTic) full = C.scrubTic(full); } catch (eTic) {}
        try { if (C.applyLocalBehaviorActions) C.applyLocalBehaviorActions(cl.uiActions); } catch (e) {}
        var sents = splitSentences(full);
        var maxMs = 0;
        if (!s.spec) {
          // Native spare-voice path (no configured voice): sequential, as
          // before — each sentence carries its own transcript + audio.
          for (var ni = 0; ni < sents.length; ni++) {
            if (ctl.signal.aborted || s.destroyed) break;
            s.speaking = true;
            try { await geminiSpeak(sents[ni]); }
            catch (e) { if (ctl.signal.aborted) break; }
          }
        } else {
        // Transcript first, in order (cheap — keeps words ahead of audio
        // without ever scrambling sentence order, exactly as before).
        var ti;
        for (ti = 0; ti < sents.length; ti++) {
          if (ctl.signal.aborted || s.destroyed) break;
          sendJson({ type: "outputTranscript", text: sents[ti].trim() + " " });
        }
        // Sentence audios synthesize in parallel (network-bound), but ALWAYS
        // play strictly in order. Sentence 1 usually started during
        // streaming, so first audio lands as early as physically possible.
        var useEarly = !!(earlySent && earlyPromise && sents.length && sents[0].trim() === earlySent.trim());
        var jobs = sents.map(function (sn, idx) {
          if (idx === 0 && useEarly) return earlyPromise;
          if (ctl.signal.aborted || (s && s.destroyed)) return Promise.resolve(null);
          try { return ttsToPcm24k(sn, s.spec, ctl.signal, true).catch(function () { return null; }); }
          catch (e) { return Promise.resolve(null); }
        });
        for (var i = 0; i < jobs.length; i++) {
          if (ctl.signal.aborted || s.destroyed) break;
          var rj = null;
          try { rj = await jobs[i]; } catch (e) { rj = null; }
          if (!rj) continue;
          maxMs = Math.max(maxMs, rj.ms);
          s.speaking = true;
          emitPcm24k(rj.pcm);
          await C.sleep(60);
        }
        }
        s.speaking = false;
        if (!ctl.signal.aborted && !s.destroyed) {
          if (full) s.history.push({ role: "model", parts: [{ text: full }] });
          if (s.history.length > 60) s.history = s.history.slice(-60); // cap long calls
          sendJson({ type: "turnComplete" });
          if (s.spec && s.spec.provider === "fish_audio" && maxMs > 8000) sendJson({ type: "fishCongested", latencyMs: maxMs });
        }
      } catch (e) {
        if (!ctl.signal.aborted && !s.destroyed) {
          if (e && e.isQuota) {
            // Backend-handled quota: one graceful spoken line + clean turn
            // end, never an error in the call.
            try { console.warn("[jarvis] live audio quota (handled gracefully)"); } catch (e2) {}
            sendJson({ type: "outputTranscript", text: "Give my ears a moment, sir — try that again shortly. " });
            sendJson({ type: "turnComplete" });
          } else sendJson({ type: "error", message: String((e && e.message) || e).slice(0, 240) });
        }
      } finally {
        if (s.abort === ctl) { s.abort = null; s.turnRunning = false; }
        s.speaking = false;
      }
    }

    async function geminiSpeak(sentence) {
      var clean = sentence.replace(/[*_`#>-]/g, "").replace(/\s+/g, " ").trim();
      if (!clean) return;
      sendJson({ type: "outputTranscript", text: clean + " " });
      // Pronunciation-only fix: the voice says "Olof", the transcript keeps Olaf.
      var speak = C.sayOlof ? C.sayOlof(clean) : clean;
      var b64 = null;
      try {
        if (C.geminiTts) {
          b64 = await C.geminiTts({ text: speak, voiceName: "Kore" });
        } else {
          var key = C.googleKey();
          var r = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=" + encodeURIComponent(key), {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: speak }] }], generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } } } } }),
          });
          var j = await r.json().catch(function () { return null; });
          b64 = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts && j.candidates[0].content.parts[0] && j.candidates[0].content.parts[0].inlineData && j.candidates[0].content.parts[0].inlineData.data;
        }
      } catch (e) { b64 = null; }
      if (!b64) return;
      var raw = C.b64ToBytes(b64);
      var pcm = await mp3ToPcm24k(raw.buffer);
      emitPcm24k(pcm);
      await C.sleep(60);
    }

    async function route(msg) {
      var s = session;
      if (!s) return;
      try {
        if (msg.type === "start") {
          try { s.abort && s.abort.abort(); } catch (e) {}
          try { clearTimeout(s.flushTimer); } catch (e) {}
          try { clearTimeout(s.silTimer); s.silTimer = null; } catch (e2) {}
          s.pendingText = ""; s.history = []; s.pcm = []; s.lastVoiceAt = 0;
          s.clock = msg.clientTime || null; s.uiState = msg.uiState || null;
          if (msg.mode === "audio_observer") {
            s.observer = true; s.spec = null;
            sendJson({ type: "connected" });
            sendJson({ type: "ready" });
            return;
          }
          try { window.__jarvisCallLive = true; } catch (e) {}
          s.observer = false;
          var eleven = parseEleven(msg.geminiVoiceId, msg.prebuiltVoiceId) || (msg.cloningMode === "elevenlabs" ? { provider: "elevenlabs", voiceId: "zokyVsfZ76Z3XVekrB73", modelId: "eleven_turbo_v2_5" } : null);
          var fish = parseFish(msg.geminiVoiceId, msg.prebuiltVoiceId);
          if (msg.cloningMode === "elevenlabs" || eleven) {
            s.spec = eleven;
          } else if (msg.cloningMode === "fish_audio" || fish) {
            if (!fish) { sendJson({ type: "error", message: "Invalid primary voice configuration." }); return; }
            s.spec = fish;
          } else {
            s.spec = null; s.native = true;
          }
          s.voiceName = msg.voiceName || "Assistant";
          s.persona = msg.personaPrompt || "";
          s.acoustic = msg.acousticSummary || "";
          s.memory = msg.crossConversationMemory || "";
          s.remembered = Array.isArray(msg.rememberedImages) ? msg.rememberedImages : [];
          var imgMem = s.remembered.length ? "REMEMBERED IMAGES:\n" + s.remembered.slice(0, 20).map(function (x) { return "- " + x.label + ": " + x.visualSummary; }).join("\n") : "";
          var ovShort = "";
          try { ovShort = (C.overridesBlock ? C.overridesBlock("short") : ""); } catch (e2) {}
          s.voiceInstruction = [
            "You are " + s.voiceName + " on a live real-time voice call.",
            ovShort,
            "FORM OF ADDRESS & ETIQUETTE (CRITICAL): Never assume the user is Tony, Stark, Moose, or anyone else — virtually never refer to them as anything other than \"sir\". Use \"sir\" naturally, roughly once every 2nd to 4th sentence. Mostly sentence-final. ONE-'SIR' CAP: 1-2 sentence replies carry \"sir\" at most ONCE total — never in consecutive sentences; a second \"sir\" only ever fits longer (3+ sentences), urgent, important, or bad-news moments, and only when natural. Judge by length, activity, and importance; when in doubt, leave it out. DICTION: vary your openers and sentence shapes every turn — never lean on an 'A rather ...' / 'Rather ...' formula or any stock opener. Never open two consecutive turns with the same first three words. FACE DISCIPLINE: remark on the user's face/expression only on a visible change or direct relevance, never twice running; answer content, never substitute a face remark for an answer.",
            "CURRENT BUILD " + BUILD_V + " (" + BUILD_NOTES + "). AUTHORITATIVE: this build line is the single source of truth — if memory or earlier messages mention a different build, this line wins; never repeat a stale build from memory. State the build as the version number only (Build " + BUILD_V + ") — never the date.",
            s.persona ? "Persona: " + s.persona : "",
            s.acoustic ? "Voice character: " + s.acoustic : "",
            s.memory ? "MEMORY OF PREVIOUS CONVERSATIONS:\n" + s.memory.slice(0, 6000) : "",
            imgMem,
            "Respond naturally, concisely, and in plain spoken sentences (no markdown or bullet lists) suitable for immediate voice playback.",
          ].filter(Boolean).join("\n");
          sendJson({ type: "connected" });
          sendJson({ type: "ready" });
          return;
        }
        if (msg.type === "audio" && msg.audio) {
          var pcm = b64ToPcm16(msg.audio);
          var hot = false;
          for (var i = 0; i < pcm.length; i += 8) { if (pcm[i] > 2500 || pcm[i] < -2500) { hot = true; break; } }
          if (hot && !s.observer) {
            try { s.lastVoiceAt = Date.now(); } catch (e) {}
            // Fresh speech cancels any pending silence-triggered transcribe.
            try { if (s.silTimer) { clearTimeout(s.silTimer); s.silTimer = null; } } catch (e2) {}
          }
          if (s.speaking && hot && !s.observer) interruptTurn();
          for (var k = 0; k < pcm.length; k++) s.pcm.push(pcm[k]);
          var now = Date.now();
          // Observer (watch/listen) enriches on a slower cadence — 8s of
          // transcript context is plenty for vibe tracking, and halves the
          // wasm bill. Calls keep 4s so barge-in stays responsive.
          var txGap = s.observer ? 8000 : 4000;
          if (now - s.lastTx > txGap && s.pcm.length > 16000) { s.lastTx = now; transcribeWindow(); }
          // Silence-triggered transcribe (calls): ~900ms after the last hot
          // chunk, pull the tail in without waiting for the 4s poll tick —
          // otherwise a short command sits untranscribed for seconds. The
          // 1.8s flush gate still decides when the turn actually sends.
          if (!s.observer && !hot && s.lastVoiceAt && !s.silTimer && s.pcm.length > 8000 && !transcribeWindow._busy) {
            try {
              s.silTimer = setTimeout(function () {
                s.silTimer = null;
                if (!s || s.destroyed || s.observer) return;
                if (!s.lastVoiceAt || Date.now() - s.lastVoiceAt < 900) return;
                if (transcribeWindow._busy || !s.pcm.length) return;
                s.lastTx = Date.now();
                try { transcribeWindow(); } catch (e3) {}
              }, 900);
            } catch (e4) {}
          }
          return;
        }
        if (msg.type === "context_note" && typeof msg.text === "string") {
          s.heard = msg.text.trim().slice(-2400);
          if (msg.uiState) s.uiState = msg.uiState;
          return;
        }
        if (msg.type === "video" && typeof msg.image === "string" && msg.image.length > 0 && msg.image.length < 4000000) {
          if (!s.observer) { s.frame = msg.image; s.frameAt = Date.now(); }
          return;
        }
        if (msg.type === "text" && msg.text) {
          if (s.observer) return;
          try { sendJson({ type: "inputTranscript", text: String(msg.text).slice(0, 2000) }); } catch (e) {}
          s.pendingText = "";
          try { clearTimeout(s.flushTimer); } catch (e2) {}
          runTurn(msg.text).catch(function () {});
          return;
        }
        if (msg.type === "speak_reaction" && msg.text) {
          if (s.observer) return;
          var t = msg.text.trim();
          if (!t || s.turnRunning || s.pendingText.trim()) return;
          runTurn(t).catch(function () {});
          return;
        }
      } catch (e) { /* malformed client message: ignore */ }
    }

    session = newSession();
    // bind route into session closure
    var liveRoute = route;
    session.onClient = function (msg) { liveRoute(msg); };
  }

  function LiveWS(url, protocols) {
    if (typeof url === "string" && url.indexOf("/live") !== -1) {
      var b = new Bridge(url);
      try {
        window.__jarvisLiveBridges = window.__jarvisLiveBridges || [];
        window.__jarvisLiveBridges.push(b);
        if (window.__jarvisLiveBridges.length > 4) window.__jarvisLiveBridges.splice(0, window.__jarvisLiveBridges.length - 4);
      } catch (e) {}
      return b;
    }
    if (protocols !== undefined) return new RealWS(url, protocols);
    return new RealWS(url);
  }
  LiveWS.OPEN = 1;
  LiveWS.CONNECTING = 0;
  LiveWS.CLOSING = 2;
  LiveWS.CLOSED = 3;
  window.WebSocket = LiveWS;
})();
