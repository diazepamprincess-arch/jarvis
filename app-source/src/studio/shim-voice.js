// Voice routes — our primary/secondary TTS + local whisper STT, served in the
// studio server's exact request/response shapes.
(function () {
  "use strict";
  var C = window.__jarvisCore;
  var R = window.__jarvisRoutes;

  var DEFAULT_FISH_VOICE = "14129c3e320149449d6bada6862f7338";
  var DEFAULT_ELEVEN_VOICE = "zokyVsfZ76Z3XVekrB73";
  var FISH_MODELS = { "s2.1-pro-free": 1, "s3-pro": 1, "s2.1-pro": 1, s1: 1, "speech-1.6": 1, "speech-1.5": 1 };
  var ELEVEN_MODELS = { eleven_v3: 1, eleven_multilingual_v2: 1, eleven_turbo_v2_5: 1, eleven_flash_v2_5: 1 };
  var ID_RE = /^[a-zA-Z0-9_-]{4,128}$/;

  // Per-processor model picks from Settings (vocal processor dropdowns).
  function storedModel(key, table) {
    try {
      var v = (localStorage.getItem(key) || "").trim();
      return v && table[v] ? v : "";
    } catch (e) { return ""; }
  }

  function parseFish(geminiVoiceId, prebuiltVoiceId) {
    if (!geminiVoiceId || geminiVoiceId.indexOf("fish:") !== 0) return null;
    var rest = geminiVoiceId.slice(5).split(":");
    var ref = rest.length > 1 ? rest[1] : rest[0];
    var rawModel = rest.length > 1 ? rest[0] : (prebuiltVoiceId || "s2.1-pro-free");
    if (!ID_RE.test(ref)) return null;
    var picked = storedModel("jarvis_fish_model", FISH_MODELS);
    return { referenceId: ref, model: picked || (FISH_MODELS[rawModel] ? rawModel : "s2.1-pro-free") };
  }
  function parseEleven(geminiVoiceId, prebuiltVoiceId) {
    if (geminiVoiceId && geminiVoiceId.indexOf("eleven:") === 0) {
      var rest = geminiVoiceId.slice(7).split(":");
      var vid = (rest.length > 1 ? rest[1] : rest[0]) || DEFAULT_ELEVEN_VOICE;
      var picked = storedModel("jarvis_eleven_model", ELEVEN_MODELS);
      var mid = picked || (rest.length > 1 ? rest[0] : prebuiltVoiceId) || "eleven_turbo_v2_5";
      // No explicit pick: the bundle still sends the old flash default, which
      // renders audible artifacts on some voices — upgrade to full turbo.
      if (!picked && mid.indexOf("eleven_flash") === 0) mid = "eleven_turbo_v2_5";
      if (!ID_RE.test(vid)) return null;
      return { voiceId: vid, modelId: mid };
    }
    return null;
  }

  async function fishTTS(text, ref, model, ms) {
    var key = C.fishKey();
    async function call(modelName) {
      return fetch("https://api.fish.audio/v1/tts", {
        method: "POST",
        headers: { Authorization: "Bearer " + key, "Content-Type": "application/json", model: modelName },
        body: JSON.stringify({ text: text, reference_id: ref, format: "mp3", sample_rate: 44100 }),
        signal: AbortSignal.timeout(ms || 45000),
      });
    }
    var up = await call(model);
    if (!up.ok) {
      var t = await up.text().catch(function () { return ""; });
      var err = new Error("Primary voice error (" + up.status + "): " + (t.slice(0, 240) || up.statusText));
      err.statusCode = up.status;
      throw err;
    }
    return up;
  }

  async function elevenTTS(text, voiceId, modelId, format, ms) {
    var key = C.elevenKey();
    // Model choice lives in Settings (per-processor dropdown); parseEleven
    // resolves it, defaulting the legacy flash pick up to full-quality turbo.
    // The model arrives pre-resolved by parseEleven — honor explicit picks as-is.
    if (!modelId) modelId = "eleven_turbo_v2_5";
    var fmt = format || "mp3_44100_128";
    var up = await fetch("https://api.elevenlabs.io/v1/text-to-speech/" + encodeURIComponent(voiceId) + "/stream?output_format=" + fmt, {
      method: "POST",
      headers: { "xi-api-key": key, "Content-Type": "application/json", Accept: fmt === "pcm_24000" ? "application/octet-stream" : "audio/mpeg" },
      body: JSON.stringify({ text: text, model_id: modelId || "eleven_turbo_v2_5",
        voice_settings: { stability: 0.5, similarity_boost: 0.75, style: 0.2, use_speaker_boost: true } }),
      signal: AbortSignal.timeout(ms || 25000),
    });
    if (!up.ok) {
      var t = await up.text().catch(function () { return ""; });
      var err = new Error("Secondary voice error (" + up.status + "): " + (t.slice(0, 240) || up.statusText));
      err.statusCode = up.status;
      throw err;
    }
    return up;
  }

  function cleanSpeak(s) { return C.sayOlof(String(s || "").replace(/[*_`#>-]/g, "").replace(/\s+/g, " ").trim()); }

  R.POST["/api/tts"] = async function (input, init) {
    var body = {};
    try { body = JSON.parse(init.body || "{}"); } catch (e) { return C.json({ error: "Bad TTS request." }, 400); }
    var text = cleanSpeak(body.text);
    if (!text) return C.json({ error: "No text to speak." }, 400);
    var cloningMode = body.cloningMode || "";
    var geminiVoiceId = body.geminiVoiceId || "";
    var prebuiltVoiceId = body.prebuiltVoiceId || "";

    // Secondary path (mirror server).
    var elevenSpec = parseEleven(geminiVoiceId, prebuiltVoiceId) ||
      (cloningMode === "elevenlabs" ? { voiceId: DEFAULT_ELEVEN_VOICE, modelId: "eleven_turbo_v2_5" } : null);
    if (cloningMode === "elevenlabs" || elevenSpec) {
      var startedAt = Date.now();
      try {
        var er = await elevenTTS(text, elevenSpec.voiceId, elevenSpec.modelId, "mp3_44100_128", 25000);
        var ebuf = new Uint8Array(await er.arrayBuffer());
        return C.json({ audioBase64: C.bytesToB64(ebuf), mimeType: "audio/mpeg", provider: "elevenlabs", latencyMs: Date.now() - startedAt });
      } catch (e) {
        var st = (e && (e.statusCode === 401 || e.statusCode === 403)) ? 422 : ((e && e.statusCode) || 502);
        return C.json({ error: String((e && e.message) || e).slice(0, 300) }, st);
      }
    }

    // Primary path (mirror server).
    var fishSpec = parseFish(geminiVoiceId, prebuiltVoiceId);
    if (cloningMode === "fish_audio" || fishSpec) {
      if (!fishSpec) return C.json({ error: "Invalid primary voice configuration." }, 400);
      var fStarted = Date.now();
      try {
        var fr = await fishTTS(text, fishSpec.referenceId, fishSpec.model, 45000);
        var fbuf = new Uint8Array(await fr.arrayBuffer());
        return C.json({ audioBase64: C.bytesToB64(fbuf), mimeType: "audio/mpeg", provider: "fish_audio", latencyMs: Date.now() - fStarted });
      } catch (e) {
        var st2 = (e && (e.statusCode === 401 || e.statusCode === 403)) ? 422 : ((e && e.statusCode) || 502);
        return C.json({ error: String((e && e.message) || e).slice(0, 300) }, st2);
      }
    }

    // Spare-voice TTS fallback (replicated/catalog voices).
    // Uses the shared C.geminiTts helper (preview-tts → stable-tts fallback)
    // so a Google-side model rename can't silently kill spare-voice speech.
    try {
      var useCustom = typeof geminiVoiceId === "string" && (geminiVoiceId.indexOf("voice_") === 0 || geminiVoiceId.indexOf("voicekey_") === 0);
      var b64 = null;
      if (C.geminiTts) {
        b64 = await C.geminiTts({ text: text, voiceName: prebuiltVoiceId || "Kore", customVoice: useCustom ? geminiVoiceId : null });
      } else {
        var key = C.googleKey();
        var resp = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent?key=" + encodeURIComponent(key), {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: text }] }],
            generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: useCustom ? { voice: geminiVoiceId } : { prebuiltVoiceConfig: { voiceName: prebuiltVoiceId || "Kore" } } } },
          }),
        });
        var j = await resp.json().catch(function () { return null; });
        b64 = j && j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts && j.candidates[0].content.parts[0] && j.candidates[0].content.parts[0].inlineData && j.candidates[0].content.parts[0].inlineData.data;
        if (!resp.ok || !b64) return C.json({ error: "No audio data returned by the voice service." }, 502);
      }
      if (!b64) return C.json({ error: "No audio data returned by the voice service." }, 502);
      return C.json({ audioBase64: b64, mimeType: "audio/wav" });
    } catch (e) {
      return C.json({ error: String((e && e.message) || e).slice(0, 300) }, 502);
    }
  };

    // Primary speed probe (mirror server 1b-2).
  R.POST["/api/integrations/fish/probe"] = async function () {
    // Silenced secondary-vocal reminders (snooze or behavior override):
    // report fast:false + silenced:true so the bundle's recovery watch stays
    // quiet — a fake fast:true would read as "primary recovered" and trigger
    // exactly the offer the user asked not to hear.
    try { if (Date.now() < (+localStorage.getItem("jarvis_snooze_until") || 0)) return C.json({ ok: true, fast: false, silenced: true, latencyMs: 1 }); } catch (e) {}
    // Active user override silencing the secondary vocals: same silenced
    // treatment, and mirror the override's expiry into the snooze flag (max
    // wins) so the bundle's own reminder/offer gates stay quiet as long.
    try {
      if (C.overridesSilenceSecondary && C.overridesSilenceSecondary()) {
        try {
          var exp = 0;
          (C.getOverrides ? C.getOverrides() : []).forEach(function (o) {
            if (o.expiresAt && o.expiresAt > exp) exp = o.expiresAt;
          });
          if (exp) {
            var cur = +localStorage.getItem("jarvis_snooze_until") || 0;
            if (exp > cur) localStorage.setItem("jarvis_snooze_until", String(exp));
          }
        } catch (e2) {}
        return C.json({ ok: true, fast: false, silenced: true, latencyMs: 1 });
      }
    } catch (e) {}
    var t0 = Date.now();
    try {
      var up = await fishTTS("Ready.", DEFAULT_FISH_VOICE, "s2.1-pro-free", 4500);
      await up.arrayBuffer();
      var ms = Date.now() - t0;
      return C.json({ ok: true, fast: ms < 3500, latencyMs: ms });
    } catch (e) {
      return C.json({ ok: false, fast: false, latencyMs: Date.now() - t0 });
    }
  };

  // Transcription (our local whisper-tiny — stays on-device).
  // Latest-wins single-flight: while listening, the bundle fires transcribe
  // windows continuously, and overlapping windows used to stack wasm
  // inferences on the main thread (orb chop). Now one runs at a time with at
  // most ONE queued — always the newest window, so the rolling transcript the
  // listen path reasons over stays fresh instead of starving, and main-thread
  // load stays bounded. A superseded window resolves empty immediately.
  var JUNK = { "": 1, you: 1, "thank you": 1, thanks: 1, "thanks for watching": 1, "[music]": 1, "[silence]": 1, "[blank_audio]": 1 };
  var transcribeBusy = false, transcribeNext = null;
  async function runTranscribe(b64, mime) {
    try {
      var pipe = await C.whisper();
      if (!pipe) return C.json({ error: "On-device transcription unavailable in this browser." }, 503);
      var blob = C.b64ToBlob(b64, mime.split(";")[0]);
      var wav = await C.decodeTo16k(blob);
      if (!wav || wav.length < 16000) return C.json({ text: "" });
      var out = await pipe(wav);
      var text = (out && out.text ? out.text : "").trim();
      var low = text.toLowerCase().replace(/[.\s…]+$/g, "");
      if (text.length <= 3 || JUNK[low]) return C.json({ text: "" });
      return C.json({ text: text.slice(0, 500) });
    } catch (e) {
      return C.json({ error: String((e && e.message) || e).slice(0, 200) }, 500);
    }
  }
  function drainTranscribe() {
    var nxt = transcribeNext; transcribeNext = null;
    if (!nxt) { transcribeBusy = false; return Promise.resolve(); }
    return runTranscribe(nxt.b64, nxt.mime).then(function (resp) {
      try { nxt.res(resp); } catch (e) {}
      return drainTranscribe();
    });
  }
  R.POST["/api/transcribe"] = function (input, init) {
    var body = {};
    try { body = JSON.parse(init.body || "{}"); } catch (e) { return C.json({ error: "Bad transcribe request." }, 400); }
    var b64 = body.audioBase64 || "";
    var mime = body.mimeType || "audio/webm";
    if (!b64) return C.json({ error: "No audio provided." }, 400);
    if (transcribeBusy) {
      try { if (transcribeNext && transcribeNext.res) transcribeNext.res(C.json({ text: "" })); } catch (e) {}
      return new Promise(function (res) { transcribeNext = { b64: b64, mime: mime, res: res }; });
    }
    transcribeBusy = true;
    return runTranscribe(b64, mime).then(function (resp) {
      return drainTranscribe().then(function () { return resp; });
    });
  };

  window.__jarvisFishTTS = fishTTS;
  window.__jarvisElevenTTS = elevenTTS;
})();
