// Media routes — watch/listen/summarize/identify, mirroring server prompts.
// Listening uses their exact method: the service hears raw audio + rolling transcript
// with track-identity memory and song_switch/highlight discipline.
(function () {
  "use strict";
  var C = window.__jarvisCore;
  var R = window.__jarvisRoutes;

  var MEDIA_ETIQUETTE = [
    "FORM OF ADDRESS FOR WATCH/LISTEN REMARKS:",
    "- Never assume the user is Tony, Stark, Moose, or any specific name; if you address the user at all, use only \"sir\" (unless instructed otherwise).",
    '- Keep "sir" even lighter during watch/listen commentary: use it sparingly, sentence-final ("..., sir."), and omit it on many casual observations so it never feels repetitive.',
    '- Never say "sirs", never force it every line, and reserve sentence-initial "Sir, ..." strictly for urgent or shocking events.',
    "ONE-'SIR' CAP (always applies): a remark is ONE sentence — it carries \"sir\" at most once, and often zero. Never write two sentences just to fit two \"sirs\", and consecutive remarks must not all end in \"sir\". A second \"sir\" is only ever appropriate in longer, urgent, important, or bad-news moments — judge by length, activity, and importance; when in doubt, leave it out.",
  ].join("\n");

  // ---- shared: breakdown/gap detector (don't talk over drops) ----
  // Returns true if the snippet's latter half contains a real energy dip
  // (breakdown, outro, or vocal gap); false if it stays hot throughout;
  // null when undecidable (decoding failed/too short).
  async function musicDipOk(b64, mime) {
    try {
      if (!b64 || b64.length < 2000) return null;
      var blob = C.b64ToBlob(b64, (mime || "audio/webm").split(";")[0]);
      var wav = await C.decodeTo16k(blob);
      if (!wav || wav.length < 8000) return null;
      var frame = 4000, energies = [], i, j;
      for (i = 0; i + frame <= wav.length; i += frame) {
        var e = 0;
        for (j = i; j < i + frame; j += 4) e += wav[j] * wav[j];
        energies.push(e / (frame / 4));
      }
      if (energies.length < 4) return null;
      var max = 0;
      for (i = 0; i < energies.length; i++) if (energies[i] > max) max = energies[i];
      if (max <= 0) return null;
      var tail = energies.slice(Math.floor(energies.length / 2)), min = tail[0];
      for (i = 1; i < tail.length; i++) if (tail[i] < min) min = tail[i];
      return (min / max) < 0.45;
    } catch (e) { return null; }
  }
  // Modes are fully automatic: Jarvis judges the content himself, so there is
  // no manual pick to read. The bundle persists an explicit protocolSwitch
  // itself when the user names a mode; otherwise everything is auto-detect.
  function watchMode() {
    return "";
  }
  function safeJson(txt) {
    try {
      var t = String(txt || "").trim();
      var f = t.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
      var c = f ? f[1] : t;
      try { return JSON.parse(c); } catch (e) {
        var b = c.match(/\{[\s\S]*\}/);
        if (b) return JSON.parse(b[0]);
      }
    } catch (e) {}
    return {};
  }
  function normMime(m, fb) {
    var b = String(m || "").split(";")[0].trim().toLowerCase();
    return b || fb;
  }
  // Away awareness + heightened watch (Build 7.0): monitoring NEVER silences.
  // While away is active, watch/camera check for the MAIN user's return
  // (appearance-matched) but otherwise run their normal logic. While a
  // monitor boost is active, cadence gates relax so Jarvis notices sooner.
  function mediaAway() {
    try { return (C.getAway ? C.getAway() : null); } catch (e) { return null; }
  }
  function mediaBoost() {
    try { return (C.getMonitorBoost ? C.getMonitorBoost() : null); } catch (e) { return null; }
  }
  function mediaAppearance() {
    try { return (C.getAppearance ? C.getAppearance() : null); } catch (e) { return null; }
  }
  // Screen source label (window check — Build 7.10): the OS share label
  // captured by the core's getDisplayMedia wrapper, plus any label the
  // bundle sends in the request body. Browser JS cannot list exe names, so
  // this label (often the shared tab/window title) + visible chrome in the
  // frame + the known media title are the whole source check — no guessing.
  function mediaScreenSource(body) {
    try {
      if (body && typeof body.screenSourceLabel === "string" && body.screenSourceLabel.trim()) return { label: body.screenSourceLabel.trim().slice(0, 200) };
    } catch (e) {}
    try { if (C.screenSource) return C.screenSource(); } catch (e2) {}
    try {
      var s = window.__jarvisScreenSource || null;
      if (s && s.label) return s;
    } catch (e3) {}
    return null;
  }
  function mediaStandby() { return null; }
  // Perf guards (Build 7.2): the bundle can fire watch/camera ticks faster
  // than vision calls resolve. Never stack them — a tick that arrives while
  // the previous one is still in flight returns silence immediately (zero
  // extra LLM cost, zero pile-up). Flags always clear via finally.
  var watchBusy = false, camBusy = false;
  // Anti-repeat guard for proactive watch reactions (no LLM call, microseconds):
  // suppresses a candidate reaction that restates/paraphrases recent remarks.
  // Paraphrases count: 'tense' / 'on edge' / 'unsettled' / 'captivated' /
  // 'staring intently' about the same film moment are the SAME remark.
  // New concrete events (kill, goal, song switch, person entering, etc.)
  // always pass through — only empty state re-observations are held.
  var WATCH_STATE_WORDS = ["tense","tension","edge","unsettled","uneasy","anxious","nervous","stress","captivat","star","intent","absorb","focus","glued","transfix","rivet","rivetted","vivid","effective","getting to you","proving","absorb"];
  var WATCH_TARGET_WORDS = ["film","movie","screen","cinema","show","video"];
  var WATCH_NEW_EVENT = ["kill","killed","death","died","dead","win","won","victor","lost","defeat","goal","scor","boss","level","checkpoint","song","track","artist","album","beat","drop","verse","chorus","lyric","riff","person","enter","leav","came in","door","someone","people","dog","cat","pet","bird","eat","drink","smok","billy","bong","vape","phone","laugh","jump","scare","scar","cry","shout","fall","spill","break","accident","wave","danc","sing","clap","cheer","applaus","gun","shoot","shot","explos","crash"];
  function watchNorm(s) { return String(s || "").toLowerCase(); }
  function watchHasAny(hay, words) {
    var h = watchNorm(hay);
    for (var i = 0; i < words.length; i++) if (h.indexOf(words[i]) !== -1) return true;
    return false;
  }
  function watchTokens(s) {
    return watchNorm(s).replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(function (w) { return w.length > 2; });
  }
  function watchJaccard(a, b) {
    var A = {}, i;
    var ta = watchTokens(a), tb = watchTokens(b);
    if (!ta.length || !tb.length) return 0;
    for (i = 0; i < ta.length; i++) A[ta[i]] = 1;
    var inter = 0;
    for (i = 0; i < tb.length; i++) if (A[tb[i]]) inter++;
    return inter / (ta.length + tb.length - inter);
  }
  function isWatchRepeat(candidate, recentList) {
    try {
      var cand = String(candidate || "").trim();
      if (!cand) return false;
      var list = Array.isArray(recentList) ? recentList.slice(-4) : [];
      if (!list.length) return false;
      // New concrete events always pass (never a repeat).
      if (watchHasAny(cand, WATCH_NEW_EVENT)) {
        var isNew = true;
        for (var n = 0; n < list.length; n++) {
          if (watchHasAny(list[n], WATCH_NEW_EVENT) && watchJaccard(cand, list[n]) > 0.55) { isNew = false; break; }
        }
        if (isNew) return false;
      }
      // Face-frequency guard: never remark on the user's face/expression twice
      // running — different words for the same unchanged look still count.
      try {
        var facRe = /grimace|expression|on your face|your face|frowning|somber|sombre|desolate/i;
        if (facRe.test(cand)) {
          for (var f = 0; f < list.length; f++) {
            if (facRe.test(String(list[f] || ""))) return true;
          }
        }
      } catch (e) {}
      var candState = watchHasAny(cand, WATCH_STATE_WORDS);
      var candTarget = watchHasAny(cand, WATCH_TARGET_WORDS);
      for (var k = 0; k < list.length; k++) {
        var prev = String(list[k] || "");
        if (!prev.trim()) continue;
        // Near-duplicate wording: always a repeat.
        if (watchJaccard(cand, prev) > 0.55) return true;
        // Same state observation about the same target: paraphrase repeat.
        if (candState && candTarget && watchHasAny(prev, WATCH_STATE_WORDS) && watchHasAny(prev, WATCH_TARGET_WORDS)) return true;
      }
    } catch (e) {}
    return false;
  }
  // Tic scrub (deterministic, no extra call): the engine leans on an
  // "A rather ..."/"Rather ..." opener formula — strip it from every model
  // reaction before it can reach the screen or the voice. Also enforces the
  // one-sir cap (one-sentence reactions carry "sir" at most once).
  function tic(s) {
    try { return (C.polishReply ? C.polishReply(s) : (C.scrubTic ? C.scrubTic(s) : s)); } catch (e) { return s; }
  }
  async function standbyVisionCheck(frames, trigger, voiceName, personaPrompt) {
    // Legacy alias: old callers pass a trigger; route through the away return
    // check with no appearance note. Kept so old code paths never break.
    try {
      var ap = null;
      try { ap = mediaAppearance(); } catch (e) {}
      return await awayReturnCheck(frames, trigger, voiceName, personaPrompt, ap ? ap.note : "");
    } catch (e) { return { met: false, reaction: "" }; }
  }
  async function awayReturnCheck(frames, reason, voiceName, personaPrompt, appearNote) {
    // Returns { met: boolean, reaction: string }. One cheap vision call per
    // frame, first hit wins. Never throws — failures mean 'not met'. Only the
    // MAIN user counts: strangers/passersby must never trigger a return.
    try {
      var t = String(reason || "user is away").slice(0, 300);
      if (!frames || !frames.length) return { met: false, reaction: "" };
      var who = String(appearNote || "").slice(0, 300);
      for (var i = 0; i < frames.length; i++) {
        var b64 = frames[i];
        if (!b64 || b64.length < 100) continue;
        var prompt = "AWAY AWARENESS — the MAIN user stepped out (" + t + ").\n" +
          (who ? "MAIN USER APPEARANCE (identity ground truth — only this person counts as the user returned): \"" + who + "\".\n" : "No appearance note stored: be conservative — only a clear single adult re-entering and settling counts; a brief stranger passing never counts.\n") +
          (personaPrompt ? "Personality: " + personaPrompt + "\n" : "") +
          "Look at this frame (camera shows THEIR ROOM AND THEMSELVES; screen shows what they watch). Is the MAIN user unambiguously back RIGHT NOW (same person as the appearance note, re-entered/settled, or announces return on screen)? " +
          "A stranger, second person, or passerby walking past does NOT count — stay silent for them. Ordinary empty room / no change does NOT count. " +
          "If the MAIN user is back, write ONE short in-character welcome (<=22 words, e.g. 'Welcome back, sir.'). If not, stay silent.\n" +
          'Output ONLY JSON: {"triggerMet":false,"reaction":""} or {"triggerMet":true,"reaction":"..."}';
        var p = await visionJson(prompt, b64, "image/jpeg", null);
        if (p && p.triggerMet === true && typeof p.reaction === "string" && p.reaction.trim()) {
          return { met: true, reaction: tic(p.reaction.trim()).slice(0, 280) };
        }
        if (p && p.shouldReact === true && typeof p.reaction === "string" && p.reaction.trim()) {
          return { met: true, reaction: tic(p.reaction.trim()).slice(0, 280) };
        }
      }
    } catch (e) {}
    return { met: false, reaction: "" };
  }
  async function visionJson(textPrompt, b64, mime, fallback) {
    try {
      var rt = C.root();
      if (!rt || !rt.generateText) throw new Error("no text engine");
      var out = await rt.generateText({ instruction: [textPrompt, C.b64ToBlob(b64, mime)] });
      var txt = (out && out.text ? out.text : String(out || "")).trim();
      var p = safeJson(txt);
      if (p && typeof p === "object" && Object.keys(p).length) return p;
    } catch (e) {}
    return fallback;
  }

  // ---- 5b. Memory summarizer (mirror server) ----
  R.POST["/api/memory/summarize"] = async function (input, init) {
    var body = {};
    try { body = JSON.parse(init.body || "{}"); } catch (e) { return C.json({ summary: "" }); }
    var messages = Array.isArray(body.messages) ? body.messages : [];
    if (!messages.length) return C.json({ summary: "" });
    var transcript = messages.slice(-30).map(function (m) {
      return (m.role === "user" ? "User" : "JARVIS") + ": " + String(m.text || "").slice(0, 400);
    }).join("\n");
    try {
      var rt = C.root();
      var out = await rt.generateText({
        instruction: "Summarize the key facts, user preferences, names, media watched/heard, and ongoing topics from this conversation (\"" + String(body.title || "").slice(0, 80) + '") in 2-4 dense sentences (under 600 chars) so JARVIS remembers them accurately in future chats:\n\n' + transcript,
      });
      var txt = (out && out.text ? out.text : String(out || "")).trim().slice(0, 1450);
      return C.json({ summary: txt });
    } catch (e) { return C.json({ summary: "" }); }
  };

  // ---- 7b. Identify media on screen ----
  R.POST["/api/watch/identify-media"] = async function (input, init) {
    var body = {};
    try { body = JSON.parse(init.body || "{}"); } catch (e) {}
    var frame = body.frameBase64 || "";
    if (!frame || frame.length < 100 || frame.length > 4000000) return C.json({ mediaName: "", detectedMode: "movie" });
    var p = await visionJson(
      'Extract the concise media/song/game title or creator visible on this screen (e.g., "Big Pun - Beware", "Def Leppard", "Tokyo Xtreme Racer", "xQc") and classify whether the screen shows a "movie", "gaming", or "music" experience. Use visible tab titles, URL bar, site nav, and window chrome as well as the content itself: a streaming site or video player means movie, a real game window/HUD means gaming. Output ONLY JSON: {"mediaName": "...", "detectedMode": "movie"|"gaming"|"music"}.',
      frame, "image/jpeg", { mediaName: "", detectedMode: "movie" });
    var mode = (p.detectedMode === "gaming" || p.detectedMode === "music") ? p.detectedMode : "movie";
    return C.json({ mediaName: typeof p.mediaName === "string" ? p.mediaName.trim() : "", detectedMode: mode });
  };

  // ---- 7. Watch & react (mirror server prompt + schema) ----
  R.POST["/api/watch/react"] = async function (input, init) {
    if (watchBusy) return C.json({ detectedMode: "movie", mediaName: "", isCrazyMoment: false, gameEvent: "none", audioPhase: "none", shouldReact: false, reaction: "" });
    watchBusy = true;
    try {
    var body = {};
    try { body = JSON.parse(init.body || "{}"); } catch (e) { return C.json({ error: "Bad watch request." }, 400); }
    var frame = body.frameBase64 || "";
    var camField = typeof body.camFrameBase64 === "string" ? body.camFrameBase64 : null;
    if ((!frame || frame.length < 100 || frame.length > 4000000) && (!camField || camField.length < 100 || camField.length > 4000000)) return C.json({ error: "A valid screen frame is required." }, 400);
    // Dual sources (camera + screen share together): each frame is routed by
    // the companion's live-source flags, never by guessing.
    var screenOn = false, camOn = false;
    try { screenOn = !!window.__jarvisScreenOn; } catch (e) {}
    try { camOn = !!window.__jarvisCamOn; } catch (e) {}
    var screenFrame = "", camFrame = "", wantScreen = false, wantCam = false;
    if (camField === null) {
      // Legacy single-frame bundle: one source at a time.
      if (camOn && !screenOn) { wantCam = true; camFrame = frame; }
      else { wantScreen = true; screenFrame = frame; }
    } else {
      if (screenOn && frame && frame.length >= 100 && frame.length < 4000000) { wantScreen = true; screenFrame = frame; }
      if (camOn && camField && camField.length >= 100 && camField.length < 4000000) { wantCam = true; camFrame = camField; }
    }
    if (!wantScreen && !wantCam) {
      return C.json({ detectedMode: "movie", mediaName: "", isCrazyMoment: false, gameEvent: "none", audioPhase: "none", shouldReact: false, reaction: "" });
    }
    var recent = Array.isArray(body.recentObservations) ? body.recentObservations : [];
    var personaPrompt = body.personaPrompt || "";
    var voiceName = body.voiceName || "J.A.R.V.I.S.";
    var companionMode = body.companionMode || "auto";
    var mediaName = body.mediaName || "";
    var elapsed = Math.round(body.elapsedSinceLastCommentSec || 0);
    var heard = typeof body.heardAudioContext === "string" ? body.heardAudioContext.slice(-600) : "";
    var audioB64 = body.audioSnippetBase64 || "";
    var audioMime = normMime(body.audioSnippetMimeType, "audio/webm");
    var ms = body.musicState || {};

    // Away awareness (never silent): while away, check FIRST whether the MAIN
    // user is back — a return greets immediately and clears away. Strangers
    // never count. Otherwise fall through to normal watch logic below.
    var awayW = mediaAway(), boostW = mediaBoost(), appearW = mediaAppearance();
    var awayNoteW = (appearW && appearW.note) ? String(appearW.note).slice(0, 300) : "";
    var heightenedW = !!(awayW || (boostW && (boostW.focus || boostW.at)));
    if (awayW && (awayW.reason || awayW.at)) {
      try {
        var retFramesW = [];
        if (typeof screenFrame === "string" && screenFrame.length >= 100) retFramesW.push(screenFrame);
        if (typeof camFrame === "string" && camFrame.length >= 100) retFramesW.push(camFrame);
        if (!retFramesW.length && frame && frame.length >= 100) retFramesW.push(frame);
        var retHitW = await awayReturnCheck(retFramesW, awayW.reason, voiceName, personaPrompt, awayNoteW);
        if (retHitW.met && retHitW.reaction) {
          try { if (C.clearAway) C.clearAway(); } catch (e) {}
          return C.json({
            detectedMode: "movie",
            mediaName: mediaName || "",
            isCrazyMoment: true,
            gameEvent: "none",
            audioPhase: "none",
            shouldReact: true,
            reaction: retHitW.reaction,
          });
        }
      } catch (e) {}
    }

    // Camera-only tick: the screen path below is skipped entirely.
    if (wantCam && !wantScreen) {
      return cameraReact(body, recent, personaPrompt, voiceName, companionMode, mediaName, elapsed, ms, heard, camFrame);
    }
    // Screen path (alone, or combined with the camera verdict at the end).
    frame = screenFrame;

    var historyNote = recent.length
      ? "Recent remarks you already made (do NOT repeat these):\n" + recent.slice(-5).map(function (t) { return "- " + String(t).slice(0, 180); }).join("\n")
      : "No prior remarks yet.";
    var srcW = mediaScreenSource(body);
    var srcLabelW = (srcW && srcW.label) ? String(srcW.label).slice(0, 200) : "";
    var userText = [
      historyNote,
      "Requested protocol mode: " + String(companionMode).toUpperCase(),
      mediaName ? 'Last detected media/game/track: "' + mediaName + '"' : "",
      srcLabelW ? 'Screen source (OS share label — names the shared tab/window when available, e.g. a Firefox tab title or game window): "' + srcLabelW + '"' : "",
      "Seconds since last JARVIS comment: " + elapsed + "s",
      ms.currentSongKey ? 'Music tracker -> track: "' + ms.currentSongKey + '", switchCommented: ' + !!ms.switchCommented + ", highlightCommented: " + !!ms.highlightCommented + ", continuousLyricSec: " + Math.round(ms.continuousLyricSec || 0) + "s" : "",
      heard ? 'Recent heard audio/lyrics: """' + heard + '"""' : "",
      "Classify the screen/audio right now and decide strictly whether to chime in with ONE short spoken line or stay silent.",
    ].filter(Boolean).join("\n");
    var ourModeW = watchMode();
    var effModeW = ourModeW || String(companionMode || "auto").toLowerCase();
    var cinematicW = effModeW === "cinematic" || effModeW === "movie";
    var videoOnlyW = effModeW === "video";
    var modeNoteW = cinematicW
      ? "EFFECTIVE MODE: CINEMATIC (film/show). Comment at most about once per 3 minutes (elapsed>=175 unless truly shocking). When you comment on a film or show you MAY include one brief fun fact about the scene, craft, or cast."
      : videoOnlyW
      ? "EFFECTIVE MODE: VIDEO (accompanying a video). Remark ONLY on genuinely interesting moments; never talk over content unless something is shocking. Leave at least 60s between remarks and never repeat topics."
      : effModeW === "music"
      ? "EFFECTIVE MODE: MUSIC. Twice per song max: once at the switch, once at a breakdown or quiet gap — never mid-drop."
      : "EFFECTIVE MODE: AUTO — no manual pick exists. Judge the screen and audio yourself right now: a music performance or track playing means music cadence (once at the switch, at most once more at a breakdown or quiet gap, never mid-drop); a video, show, or film means video/cinematic cadence (only genuinely interesting moments, films at most about once per 3 minutes); a game means gaming cadence (concrete milestones or ~3-minute rule).";
    var sys = [
      "You are " + voiceName + ", quietly accompanying the user.",
      MEDIA_ETIQUETTE,
      (C.overridesBlock ? C.overridesBlock("media") : ""),
      personaPrompt ? "Personality: " + personaPrompt : "",
      "PROTOCOL RULES — NEVER overdo or talk over the entertainment:",
      "SCREEN GROUNDING + SOURCE CHECK (accuracy first — the user corrects unrelated remarks): every shouldReact=true MUST be tied to a concrete visible event IN THIS FRAME — name what is on screen (who did what: character action, scare, kill, goal, song switch) and keep it consistent with the known media title when given (e.g. The Ring Two = supernatural horror: wells, tapes, water, Samara — never sports/goals commentary). SOURCE WINDOW CHECK (do this FIRST, from pixels + labels — browser JS cannot list exe names, so these three are the whole check): (a) read the visible app/browser chrome in THIS frame — tab titles, URL bar, site nav (e.g. onionplay Movies/Series/Seasons), video-player controls, game menus; (b) the Screen source label above when present (often the shared tab/window title, e.g. a Firefox tab playing a named film or a game window); (c) the known media title when given. Streaming/video chrome (a video site, player controls, a browser tab playing a named film like Saw II) or a known film/show title LOCKS movie/video: never gaming, no gaming lexicon. A real game window or real game HUD (crosshair, scoreboard, minimap, health bar, game menu) LOCKS gaming. Costumes alone (tactical vests, uniforms in a photorealistic scene) are never gameplay. POINT OF VIEW (source-aware): in GAMING the player IS the user, so second-person is CORRECT — speak TO them about their play (\"You're gearing up ...\", \"Watch out ...\"). In FILM/SHOW/VIDEO the people on screen are characters, never the user: describe THEM third-person (\"They're gearing up ...\") or address the viewer as observer (\"Quite the reunion ...\"); never assign screen actions to the viewer (\"Adjusting your gear for the next round\" about film characters is FORBIDDEN), no directives to characters. LEXICON LOCK: gaming words (round / next round / loadout / respawn / checkpoint / boss fight / clutch / GG) only when the source check locked gaming; never for film/show/video. CAST-CONSTRAINED: if you name a character/actor, they MUST be from the known media's credited cast (The Ring Two 2005: Naomi Watts/Rachel, Simon Baker/Max Rourke, David Dorfman/Aidan boy — never invent 'Logan Bartholomew', never call an adult man Aidan) — when unsure, stay silent. Vague mood lines with no visible anchor (\"an intrusive way to make an entrance\", \"things are picking up\") are FORBIDDEN — if you cannot point to the specific on-screen moment, set shouldReact=false. NEVER claim an entrance/arrival on screen unless a person or creature visibly enters the scene in THIS frame; name who entered and what they did. When in doubt about what is happening on screen, stay silent.",
      "1. MOVIE / VIDEO PROTOCOL: Default to silence so the user can watch. Set shouldReact=true ONLY if elapsedSinceLastCommentSec >= 165 (~3 minutes) OR if something genuinely \"crazy\", shocking, dramatic, hilarious, or jaw-dropping is happening (set isCrazyMoment=true).",
      "2. GAMING PROTOCOL: Follow the ~3-minute cinematic rule (elapsedSinceLastCommentSec >= 165) UNLESS a concrete gameplay milestone/event is visible right now: racing battle won/lost, race lost, character dialogue cutscene/radio line; shooters kill/elimination or player death; skating big trick landed (NOT routine pushes/ollies) or bail; other major moments (victory, defeat, boss phase, dramatic wipeout).",
      "3. MUSIC PROTOCOL (e.g., YouTube/Spotify track playing): comment ONCE when the song switches to a different track/artist (audioPhase=\"song_switch\"); comment AT MOST ONCE MORE per song after a drop transitions into a breakdown (audioPhase=\"post_drop_breakdown\"), after a rap verse ends (audioPhase=\"post_verse\"), or if continuous non-stop rap lyrics run >=45s (audioPhase=\"continuous_lyrics\"). If both switch and highlight were already commented on for the current song, ALWAYS set shouldReact=false until the song switches!",
      "SOURCE SEPARATION: this screen call is about the SCREEN ONLY — never remark on the user's room, snacks, or who walked behind them here (the camera call owns the room). If a room entrance sneaks into view, leave it for the camera side.",
      "OUTPUT BREVITY + DICTION: When shouldReact=true, write ONE crisp, natural spoken sentence (strictly <= 22 words, plain text, no markdown). Vary your openers and sentence shapes every remark — never lean on an 'A rather ...' / 'Rather ...' formula or any other stock opener; the model\u2019s own tic phrases are forbidden. Never open two consecutive remarks with the same first three words — check Recent remarks above.",
      "ANTI-REPEAT (semantic — paraphrases count): NEVER restate or paraphrase Recent remarks above. 'Tense' / 'on edge' / 'unsettled' / 'captivated by the screen' / 'staring intently' about the same ongoing moment are the SAME remark — if any recent remark already observed the user's state, set shouldReact=false unless something visibly NEW happened (new event, new person, new song, new scene). When in doubt, stay silent.",
      (heightenedW ? "HEIGHTENED WATCH ACTIVE (user asked for extra monitoring" + (awayW ? " + away awareness" : "") + (awayNoteW ? "; main user looks like: " + awayNoteW : "") + "): be MORE sensitive than usual — lower your bar, note relevant changes sooner, still ONE short sentence. Strangers on camera are never the user returning." : ""),
      modeNoteW,
      'Output ONLY JSON: {"detectedMode":"movie"|"gaming"|"music"|"video","mediaName":"...","isCrazyMoment":false,"gameEvent":"none","audioPhase":"none","shouldReact":false,"reaction":""}.',
    ].filter(Boolean).join("\n\n");

    var parsed = null;
    var hasAudio = audioB64 && audioB64.length < 8000000;
    if (hasAudio) {
      try {
        var parts = [
          { inlineData: { mimeType: "image/jpeg", data: frame } },
          { inlineData: { mimeType: audioMime, data: audioB64 } },
          { text: sys + "\n\n" + userText },
        ];
        var txt = await C.geminiGenerate({
          systemInstruction: "",
          parts: parts,
          audioPriority: "low",
          jsonSchema: { type: "OBJECT", properties: {
            detectedMode: { type: "STRING" }, mediaName: { type: "STRING" },
            isCrazyMoment: { type: "BOOLEAN" }, gameEvent: { type: "STRING" },
            audioPhase: { type: "STRING" }, shouldReact: { type: "BOOLEAN" }, reaction: { type: "STRING" },
          }, required: ["detectedMode", "mediaName", "isCrazyMoment", "gameEvent", "audioPhase", "shouldReact", "reaction"] },
        });
        parsed = safeJson(txt);
      } catch (e) { parsed = null; }
    }
    if (!parsed || !Object.keys(parsed).length) {
      parsed = await visionJson(sys + "\n\n" + userText, frame, "image/jpeg", null);
    }
    if (!parsed || !Object.keys(parsed).length) {
      parsed = null; // fall through to the combined verdict below
    } else {
      // Mode hard-gates (the client only knows movie/gaming/music cadences).
      // Heightened watch halves the quiet periods so extra monitoring notices
      // sooner — still gated, never spammy.
      var gateCineW = heightenedW ? 85 : 175;
      var gateVideoW = heightenedW ? 30 : 60;
      if (cinematicW && !parsed.isCrazyMoment && elapsed < gateCineW) { parsed.shouldReact = false; parsed.reaction = ""; }
      if (videoOnlyW && !parsed.isCrazyMoment && elapsed < gateVideoW) { parsed.shouldReact = false; parsed.reaction = ""; }
      if (parsed.shouldReact && parsed.audioPhase && parsed.audioPhase !== "none" && parsed.audioPhase !== "song_switch" && parsed.audioPhase !== "continuous_lyrics") {
        var dipW = await musicDipOk(audioB64, audioMime);
        if (dipW === false) { parsed.shouldReact = false; parsed.reaction = ""; }
      }
    }
    var screenOut = null;
    if (parsed) {
      var outMode = parsed.detectedMode;
      if (videoOnlyW) outMode = "video";
      else if (cinematicW) outMode = "movie";
      else if (outMode !== "gaming" && outMode !== "music") outMode = "movie";
      screenOut = {
        detectedMode: outMode,
        mediaName: typeof parsed.mediaName === "string" ? parsed.mediaName.trim() : "",
        isCrazyMoment: !!parsed.isCrazyMoment,
        gameEvent: typeof parsed.gameEvent === "string" ? parsed.gameEvent : "none",
        audioPhase: typeof parsed.audioPhase === "string" ? parsed.audioPhase : "none",
        shouldReact: !!parsed.shouldReact,
        reaction: typeof parsed.reaction === "string" ? tic(parsed.reaction.trim()).slice(0, 280) : "",
      };
      // Backstop repeat guard (no extra model call): even a 'crazy' flag must
      // not restate recent remarks — paraphrases of the same observation stay silent.
      try {
        if (screenOut.shouldReact && screenOut.reaction && isWatchRepeat(screenOut.reaction, recent)) {
          screenOut.shouldReact = false;
          screenOut.reaction = "";
        }
      } catch (e) {}
    } else {
      screenOut = { detectedMode: videoOnlyW ? "video" : "movie", mediaName: "", isCrazyMoment: false, gameEvent: "none", audioPhase: "none", shouldReact: false, reaction: "" };
    }
    if (!wantCam) return C.json(screenOut);
    // Camera runs alongside the screen: analyze the user's visible reactions
    // too, then speak at most one combined line (one reaction per source).
    var camOut = null;
    try {
      var camResp = await cameraReact(body, recent, personaPrompt, voiceName, companionMode, mediaName, elapsed, ms, heard, camFrame);
      camOut = await camResp.json();
    } catch (e) { camOut = null; }
    var camSays = !!(camOut && camOut.shouldReact && camOut.reaction);
    var scrSays = !!(screenOut.shouldReact && screenOut.reaction);
    var combined = ((scrSays ? screenOut.reaction + " " : "") + (camSays ? camOut.reaction : "")).trim().slice(0, 280);
    return C.json({
      detectedMode: screenOut.detectedMode,
      mediaName: screenOut.mediaName,
      isCrazyMoment: !!(screenOut.isCrazyMoment || (camOut && camOut.isCrazyMoment)),
      gameEvent: screenOut.gameEvent,
      audioPhase: screenOut.audioPhase,
      shouldReact: !!(scrSays || camSays),
      reaction: (scrSays || camSays) ? combined : "",
    });
    } finally { watchBusy = false; }
  };

  // ---- 7c. Listen & react — their exact method ----
  R.POST["/api/listen/react"] = async function (input, init) {
    var body = {};
    try { body = JSON.parse(init.body || "{}"); } catch (e) { return C.json({ error: "Bad listen request." }, 400); }
    var transcript = (body.transcript || "").trim().slice(-2000);
    var audioB64 = body.audioSnippetBase64 || "";
    var audioMime = normMime(body.audioSnippetMimeType, "audio/webm");
    var recent = Array.isArray(body.recentObservations) ? body.recentObservations : [];
    var personaPrompt = body.personaPrompt || "";
    var voiceName = body.voiceName || "J.A.R.V.I.S.";
    var mediaName = body.mediaName || "";
    var ms = body.musicState || {};
    var hasSnippet = audioB64 && audioB64.length > 0 && audioB64.length < 8000000;

    // Away/monitor never silence music chatter: listen runs its normal
    // discipline. Return detection belongs to chat text + watch/camera.

    if (transcript.length < 18 && !hasSnippet) {
      return C.json({ shouldReact: false, reaction: "", mediaName: "", audioPhase: "none" });
    }

    var historyNote = recent.length
      ? "Recent remarks you already made (do NOT repeat these topics):\n" + recent.slice(-5).map(function (t) { return "- " + String(t).slice(0, 180); }).join("\n")
      : "No prior remarks yet.";
    var userText = [
      historyNote,
      mediaName ? 'Current track/artist: "' + mediaName + '"' : "",
      ms.currentSongKey ? 'Music tracker -> track: "' + ms.currentSongKey + '", switchCommented: ' + !!ms.switchCommented + ", highlightCommented: " + !!ms.highlightCommented + ", continuousLyricSec: " + Math.round(ms.continuousLyricSec || 0) + "s" : "",
      transcript ? 'Recent heard lyrics/audio transcript:\n"""' + transcript + '"""' : "",
      "Determine if the song switched OR if we are right after an interesting musical moment (post-drop breakdown, post-verse pause, or >=45s of non-stop lyrics).",
    ].filter(Boolean).join("\n\n");
    var sys = [
      "You are " + voiceName + ", listening to music alongside the user.",
      MEDIA_ETIQUETTE,
      (C.overridesBlock ? C.overridesBlock("media") : ""),
      personaPrompt ? "Personality: " + personaPrompt : "",
      "MUSIC PROTOCOL RULES:",
      '1. Comment ONCE when a song switches to a new track/artist (audioPhase="song_switch"). Keep it to 1 crisp remark and mention remaining silent while they enjoy the track.',
      '2. Comment AT MOST ONCE MORE on the track during/after an interesting moment: after a drop transitions into a breakdown (audioPhase="post_drop_breakdown"), OR after a rap verse concludes (audioPhase="post_verse"), OR if continuous rap lyrics have been running >=45s non-stop (audioPhase="continuous_lyrics").',
      "3. Never interrupt right in the middle of a heavy drop build or verse unless continuous lyrics forced a 45s+ remark.",
      "4. If switchCommented AND highlightCommented are already true for the current track, return shouldReact=false.",
      "5. When shouldReact=true, write ONE sharp, concise spoken sentence (under 22 words), plain text only. Vary your openers — never an 'A rather ...' / 'Rather ...' formula or any stock opener, and never the same first three words as the recent remarks above.",
      'Output ONLY JSON: {"mediaName":"...","audioPhase":"none"|"song_switch"|"post_drop_breakdown"|"post_verse"|"continuous_lyrics","shouldReact":false,"reaction":""}.',
    ].filter(Boolean).join("\n\n");

    var schema = { type: "OBJECT", properties: {
      mediaName: { type: "STRING" }, audioPhase: { type: "STRING" },
      shouldReact: { type: "BOOLEAN" }, reaction: { type: "STRING" },
    }, required: ["mediaName", "audioPhase", "shouldReact", "reaction"] };

    var parsed = null;
    if (hasSnippet) {
      try {
        var parts = [
          { inlineData: { mimeType: audioMime, data: audioB64 } },
          { text: sys + "\n\n" + userText },
        ];
        parsed = safeJson(await C.geminiGenerate({ systemInstruction: "", parts: parts, jsonSchema: schema, audioPriority: "low" }));
      } catch (e) { parsed = null; }
    }
    if (!parsed || !Object.keys(parsed).length) {
      // Audio failed or came back empty: reason from transcript alone via
      // onboard text engine.
      try {
        var rt = C.root();
        if (!rt || !rt.generateText) throw new Error("no engine");
        var out = await rt.generateText({ instruction: sys + "\n\n" + userText });
        parsed = safeJson(out && out.text ? out.text : String(out || ""));
      } catch (e) { parsed = null; }
    }
    if (!parsed || !Object.keys(parsed).length) {
      return C.json({ shouldReact: false, reaction: "", mediaName: "", audioPhase: "none" });
    }
    var shouldReact = !!parsed.shouldReact;
    var reaction = typeof parsed.reaction === "string" ? tic(parsed.reaction.trim()) : "";
    // Breakdown discipline: hold highlight remarks until the audio actually
    // dips (breakdown, outro, or vocal gap) — never talk over a hot section.
    if (shouldReact && parsed.audioPhase && (parsed.audioPhase === "post_drop_breakdown" || parsed.audioPhase === "post_verse")) {
      var dipL = await musicDipOk(audioB64, audioMime);
      if (dipL === false) { shouldReact = false; reaction = ""; }
    }
    // Repeat guard: same track observation twice is one remark too many.
    try {
      if (shouldReact && reaction && isWatchRepeat(reaction, recent)) { shouldReact = false; reaction = ""; }
    } catch (e) {}
    return C.json({
      shouldReact: shouldReact && reaction.length > 0,
      reaction: shouldReact ? reaction : "",
      mediaName: typeof parsed.mediaName === "string" ? parsed.mediaName.trim() : "",
      audioPhase: typeof parsed.audioPhase === "string" ? parsed.audioPhase : "none",
    });
  };

  // ---- camera standby notes: notable sightings the model flagged while
  // cadence gates kept it silent. They ride into the next glance's prompt so
  // the event is mentioned at the next allowed moment instead of being
  // dropped, then clear once Jarvis speaks.
  var CAM_PENDING_KEY = "jarvis_cam_pending_v1", CAM_PENDING_TTL = 15 * 60 * 1000;
  function readCamPending() {
    try {
      var a = JSON.parse(localStorage.getItem(CAM_PENDING_KEY) || "[]");
      if (!Array.isArray(a)) return [];
      var now = Date.now();
      return a.filter(function (p) { return p && typeof p.text === "string" && p.text && (now - p.at) < CAM_PENDING_TTL; }).slice(0, 2);
    } catch (e) { return []; }
  }
  function writeCamPending(a) {
    try { localStorage.setItem(CAM_PENDING_KEY, JSON.stringify((a || []).slice(0, 2))); } catch (e) {}
  }
  function noteCamPending(text) {
    try {
      text = String(text || "").trim().slice(0, 140);
      if (!text) return;
      var a = readCamPending();
      if (a.some(function (p) { return p.text.toLowerCase() === text.toLowerCase(); })) return;
      a.push({ text: text, at: Date.now() });
      writeCamPending(a);
    } catch (e) {}
  }

  // ---- 7d. Camera watch & react — the frame is the user's webcam (room),
  // never a screen share. General mode: minimal. Cinematic/music: follow
  // that mode's cadence, reacting to the user's visible experience.
  async function cameraReact(body, recent, personaPrompt, voiceName, companionMode, mediaName, elapsed, ms, heard, frameOverride) {
    var directCall = !frameOverride;
    if (directCall && camBusy) return C.json({ detectedMode: "movie", mediaName: "", isCrazyMoment: false, gameEvent: "none", audioPhase: "none", shouldReact: false, reaction: "" });
    if (directCall) camBusy = true;
    try {
    var frame = frameOverride || body.frameBase64 || "";
    // Away awareness (never silent): check FIRST whether the MAIN user is
    // back — a return greets immediately and clears away. Strangers never
    // count. Otherwise run normal camera logic below (possibly heightened).
    var awayC = mediaAway(), boostC = mediaBoost(), appearC = mediaAppearance();
    var awayNoteC = (appearC && appearC.note) ? String(appearC.note).slice(0, 300) : "";
    var heightenedC = !!(awayC || (boostC && (boostC.focus || boostC.at)));
    try {
      if (awayC && (awayC.reason || awayC.at)) {
        var hitC = await awayReturnCheck([frame], awayC.reason, voiceName, personaPrompt, awayNoteC);
        if (hitC.met && hitC.reaction) {
          try { if (C.clearAway) C.clearAway(); } catch (e) {}
          try { writeCamPending([]); } catch (e2) {}
          return C.json({
            detectedMode: "movie",
            mediaName: typeof mediaName === "string" ? mediaName : "",
            isCrazyMoment: true,
            notable: "",
            gameEvent: "none",
            audioPhase: "none",
            shouldReact: true,
            reaction: hitC.reaction,
          });
        }
      }
    } catch (e) {}
    var historyNote = recent.length
      ? "Recent remarks you already made (do NOT repeat these topics):\n" + recent.slice(-5).map(function (t) { return "- " + String(t).slice(0, 180); }).join("\n")
      : "No prior remarks yet.";
    var mode = String(companionMode || "auto").toLowerCase();
    var cinematic = mode === "cinematic" || mode === "movie";
    var music = mode === "music";
    var sys = [
      "You are " + voiceName + ", quietly watching the user through their webcam. The attached frame shows THEIR ROOM AND THEMSELVES — never a screen, show, or game.",
      MEDIA_ETIQUETTE,
      (C.overridesBlock ? C.overridesBlock("media") : ""),
      personaPrompt ? "Personality: " + personaPrompt : "",
      "CAMERA PROTOCOL — minimal by default, sharp when it counts:",
      "1. GENERAL (no entertainment mode active): stay silent almost always. React ONLY to genuinely interesting visible events. A new person entering or leaving the room is ALWAYS worth exactly one short remark, and it MUST be room-grounded (\"Someone just slipped in behind you, sir.\" / \"Looks like company left the room.\") — NEVER a vague film-style line (\"a dramatic entrance\", \"an intrusive way to make an entrance\") with no room reference; if they are unknown, briefly ask who it is (whether to greet them or have them introduce themselves); never ask the same who-is-that question twice — if a similar question appears in the recent remarks above, greet briefly instead or stay silent. Ordinary sitting, typing, or idle presence is NEVER worth a remark. EATING / DRINKING (strict — the user corrects false snack claims): claim eating ONLY when BOTH are unambiguously visible in THIS frame — (a) a concrete food/drink object (bowl, plate, cup, mug, wrapper, sandwich, crisps, fruit, bottle, can) AND (b) consumption in progress (food/drink at the mouth, bite, sip, chew with the item in hand). Hand near face, chin resting, yawning, talking, empty hands, or a blurry shape is NEVER eating — stay completely silent on food in those cases (do not even ask \"what are you having?\"). When both (a)+(b) hold, name the visible object briefly; otherwise say nothing about snacks, meals, or drinks at all.",
      "2. BILLY/BONG (this user only, general mode): if the user is visibly smoking a billy or bong, you MAY remark — only occasionally (never twice in a row, never if a billy remark appears in the recent remarks above): either one dry observational aside in your usual deadpan style, or a plain brief comment. Keep it to one short sentence and move on.",
      "3. CERTAINTY RULE (always): if you cannot confidently tell what is happening or what someone is holding/eating, do NOT declare it — stay silent. Never embarrass the user with a wrong guess, never ask leading food questions (\"enjoying that snack?\") unless the food object is already unambiguously visible per rule 1. Deduced actions must match the frame: describe only what is actually visible right now, not what usually happens.",
      "4. CINEMATIC/MOVIE MODE ACTIVE (" + (cinematic ? "yes" : "no") + "): the user is watching a film or show. Do not narrate the room — react to THEIR visible experience of it: laughing, jumping at a scary moment, looking away, falling asleep. If something startles them, you may comment on the moment and gently tease whether it actually scared them. Follow film cadence: at most about once per 3 minutes (" + elapsed + "s since your last comment) unless a genuinely shocking visible reaction happens. EXCEPTION: a notable room event (rule 8) also qualifies — pair it with the scene in one line.",
      "5. MUSIC MODE ACTIVE (" + (music ? "yes" : "no") + "): the user is listening to music. React only to their visible enjoyment — vibing, singing along, dancing, air drums — at most occasionally (about 2 minutes between remarks) unless they do something showy. EXCEPTION: notable room events (rule 8) still qualify — when you speak, pair the room event with the current track in ONE line (the event, plus a nod to the song/artist).",
      "6. OUTPUT BREVITY + DICTION: when reacting, write ONE crisp, natural spoken sentence (strictly <= 22 words, plain text, no markdown). Vary your openers and sentence shapes every remark — never an 'A rather ...' / 'Rather ...' formula or any stock opener, and never the same first three words as the recent remarks above. FACE FREQUENCY: never remark on the user's face/expression two reactions in a row — if a recent remark above already observed it, stay silent unless it visibly changed.",
      "6b. ANTI-REPEAT (semantic — paraphrases count): NEVER restate or paraphrase Recent remarks above. 'Tense' / 'on edge' / 'unsettled' / 'captivated' / 'staring intently' about the same ongoing state are the SAME remark — if any recent remark already observed it, stay silent unless something visibly NEW happened. When in doubt, stay silent.",
      "7. BILLY FATIGUE GUARD: if any recent remark above mentions a billy, bong, or smoking, do NOT make another one now — pick silence unless a different, bigger event is happening.",
      "8. EVENT RADAR + PENDING NOTES (always active, every mode): watch for NOTABLE ROOM EVENTS — a person enters or leaves; the user starts smoking (billy/bong/cigarette/vape); a pet, cat, or dog appears or does something; the user starts eating or drinking; an accident, fall, spill, or breakage; someone waves at the camera or talks toward the user; any striking visual change. Whenever such an event is visible, ALWAYS set the \"notable\" field to a <=12-word note (e.g. \"A second person just entered the room\") — EVEN when staying silent (shouldReact=false) because of cadence. Pending notes carry forward: anything listed under UNMENTIONED EARLIER SIGHTINGS below MUST be folded into your next reaction the moment you speak (combined with the current scene or track), in the same single sentence.",
      (heightenedC ? "HEIGHTENED WATCH ACTIVE (extra monitoring requested" + (awayC ? " + user is AWAY" : "") + (awayNoteC ? "; main user looks like: " + awayNoteC : "") + "): be MORE sensitive than usual — lower your bar for reacting, still ONE short sentence. While away, a STRANGER entering is worth at most a plain note, never a 'welcome back' — only the main user gets a return greeting." : (awayNoteC ? "MAIN USER APPEARANCE (identity ground truth — only this person is the user): \"" + awayNoteC + "\". A different person is a stranger, never the user returning." : "")),
      (awayNoteC ? "" : "If the frame clearly shows one adult who looks like the regular user, set \"appearanceNote\" to a brief identity note (build, hair, glasses, clothing, <=20 words) so future returns are matched — strangers are never stored as the user."),
      'Output ONLY JSON: {"isCrazyMoment":false,"shouldReact":false,"reaction":"","notable":"","appearanceNote":""}. Set isCrazyMoment=true for startling events (someone bursting in, a scare reaction, an accident, something hilarious). Always set "notable" per rule 8 (a note, or ""). Set "appearanceNote" only when the main user is clearly visible and no note exists yet (or a short string, else "").',
    ].filter(Boolean).join("\n\n");
    var pendingLines = readCamPending().map(function (p) { return "- " + p.text; }).join("\n");
    var userText = [
      historyNote,
      pendingLines ? "UNMENTIONED EARLIER SIGHTINGS (up to ~15 min old — you stayed silent for cadence then; fold these into your reaction NOW, combined with the current scene or track, in the same single sentence):\n" + pendingLines : "",
      mediaName ? 'Media the user may be consuming: "' + mediaName + '"' : "",
      "Seconds since your last camera comment: " + elapsed + "s",
      heard ? 'Recently heard audio/lyrics:\n"""' + heard + '"""' : "",
      "Look at the webcam frame and decide strictly whether to chime in with ONE short spoken line or stay silent.",
    ].filter(Boolean).join("\n");
    var parsed = await visionJson(sys + "\n\n" + userText, frame, "image/jpeg", null);
    if (!parsed || !Object.keys(parsed).length) {
      return C.json({ detectedMode: "movie", mediaName: "", isCrazyMoment: false, gameEvent: "none", audioPhase: "none", shouldReact: false, reaction: "" });
    }
    var should = !!parsed.shouldReact && typeof parsed.reaction === "string" && parsed.reaction.trim().length > 0;
    var crazy = !!parsed.isCrazyMoment;
    // Appearance upkeep: the model may supply a fresh mental note of the main
    // user when clearly visible. Stored silently — never spoken.
    try {
      if (typeof parsed.appearanceNote === "string" && parsed.appearanceNote.trim() && C.setAppearance) {
        C.setAppearance(parsed.appearanceNote.trim().slice(0, 200));
      }
    } catch (e) {}
    // Pending: a flagged event the model stayed silent on (cadence) is kept
    // for the next glance; cleared only once Jarvis actually speaks.
    if (typeof parsed.notable === "string" && parsed.notable.trim()) noteCamPending(parsed.notable);
    // Hard cadence gates (the client skips its movie/gaming/music gates for camera).
    // Heightened watch halves the quiet periods so extra monitoring notices sooner.
    var gateGenC = heightenedC ? 45 : 90;
    var gateCineC = heightenedC ? 85 : 165;
    var gateMusicC = heightenedC ? 60 : 120;
    if (should && !cinematic && !music) {
      if (!crazy && elapsed < gateGenC) should = false; // general: minimal
    }
    if (should && cinematic && !crazy && elapsed < gateCineC) should = false;
    if (should && music && !crazy && elapsed < gateMusicC) should = false;
    // Billy fatigue guard (keyword-level, in case the model forgot rule 7).
    if (should && /billy|bong|smok/i.test(parsed.reaction || "")) {
      var prior = recent.slice(-6).join(" ");
      if (/billy|bong|smok/i.test(prior)) should = false;
    }
    // General repeat guard (semantic paraphrases count): never restate recent
    // remarks about the same ongoing state — new events always pass through.
    try {
      if (should && isWatchRepeat(parsed.reaction, recent)) should = false;
    } catch (e) {}
    if (should) writeCamPending([]); // speaking now — pending notes were in this prompt, folded into the line
    // Eating backstop (no extra LLM, microseconds): a snack/eating claim must
    // be grounded in a visible food object noted in "notable" — otherwise it
    // is a hallucination (hand near face, chin resting, blur) and stays silent.
    try {
      if (should && /\bsnack\b|\beating\b|\beat\b|\bmunching\b|\bnibbling\b|\bsipping\b/i.test(parsed.reaction || "")) {
        var noteTxt = (typeof parsed.notable === "string" ? parsed.notable : "") + " " + (parsed.reaction || "");
        if (!/(bowl|plate|cup|mug|glass|bottle|can|wrapper|packet|box|food|sandwich|crisp|chip|popcorn|pizza|burger|noodle|fruit|apple|banana|chocolate|biscuit|cookie|drink|soda|coffee|tea|meal|dinner|lunch|breakfast|bite|sipping|sip\b)/i.test(noteTxt)) {
          should = false;
        } else if (!/(bowl|plate|cup|mug|glass|bottle|can|wrapper|packet|box|sandwich|crisp|chip|popcorn|pizza|burger|noodle|fruit|apple|banana|chocolate|biscuit|cookie)/i.test(typeof parsed.notable === "string" ? parsed.notable : "")) {
          // Reaction names food but notable does not — ungrounded, hold it.
          should = false;
        }
      }
    } catch (e) {}
    return C.json({
      detectedMode: "movie",
      mediaName: typeof mediaName === "string" ? mediaName : "",
      isCrazyMoment: crazy,
      notable: typeof parsed.notable === "string" ? parsed.notable.trim().slice(0, 140) : "",
      gameEvent: "none",
      audioPhase: "none",
      shouldReact: should,
      reaction: should ? tic(String(parsed.reaction).trim()).slice(0, 280) : "",
    });
    } finally { if (directCall) camBusy = false; }
  };

  // ---- Voice studio create/clone (no live client callers; kept for parity) ----
  R.POST["/api/voices/fish"] = function () { return C.json({ error: "Voice creation is managed in the classic panel." }, 501); };
  R.POST["/api/voices/clone"] = function () { return C.json({ error: "Voice cloning is managed in the classic panel." }, 501); };

  // Debug/test hook: pure repeat-guard exposed for console + page_eval checks.
  try { window.__jarvisIsWatchRepeat = isWatchRepeat; } catch (e) {}
})();
