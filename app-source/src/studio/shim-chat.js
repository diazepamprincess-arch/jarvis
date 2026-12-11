// Chat route — mirrors server POST /api/chat (SSE deltas + done envelope).
(function () {
  "use strict";
  var C = window.__jarvisCore;
  var R = window.__jarvisRoutes;
  var TAG_RE = /\[\[UI_ACTION:\s*(\{[\s\S]*?\})\s*\]\]/gi;

  var ETIQUETTE = [
    "FORM OF ADDRESS (CRITICAL): the user is only ever \"sir\" unless they explicitly give another name.",
    '- "sir" roughly once every 2nd to 4th sentence, almost always sentence-final ("..., sir."). Sentence-initial "Sir, ..." only for urgency, interruption, or bad news.',
    '- Never "sirs", never servile or over-familiar, never forced. Signature openers ("Certainly, sir.", "At once, sir.", "As you wish.") sparingly, only where they fit.',
    "ONE-'SIR' CAP (always applies): in any reply of 1-2 sentences, use \"sir\" at most ONCE in the whole reply — never in consecutive sentences. Judge like Jarvis: a second \"sir\" is only ever appropriate in longer replies (3+ sentences), or urgent, important, or bad-news moments — and only when it feels natural. Weigh length, current activity, and importance; when in doubt, leave the second one out.",
  ].join("\n");

  function clockLine(clientTime) {
    try {
      var tz = (clientTime && clientTime.timeZone) || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
      try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); } catch (e) { tz = "UTC"; }
      var s = new Intl.DateTimeFormat("en-US", {
        timeZone: tz, weekday: "long", year: "numeric", month: "long", day: "numeric",
        hour: "numeric", minute: "2-digit", second: "2-digit", hour12: true, timeZoneName: "short",
      }).format(new Date());
      return s + " (IANA Timezone: " + tz + ")";
    } catch (e) { return new Date().toUTCString(); }
  }

  // Interface tint truth: themeHue is a hue-rotate ROTATION over the
  // default cyan interface (base accent ~187° cyan), so rotation H makes
  // accents appear at (187+H) mod 360°. Name + target tables are derived
  // from that math — the model must use them, never guess colors.
  var HUE_BASE = 187;
  var HUE_TARGETS = { red: 173, orange: 203, yellow: 228, green: 313, cyan: 0, blue: 53, purple: 90, pink: 143 };
  var HUE_ANGLES = { red: 0, orange: 30, yellow: 55, green: 140, cyan: 187, blue: 240, purple: 277, pink: 330 };
  function hueName(h) {
    h = ((h % 360) + 360) % 360;
    if (h < 12 || h >= 345) return "red";
    if (h < 45) return "orange";
    if (h < 70) return "yellow";
    if (h < 155) return "green";
    if (h < 200) return "cyan";
    if (h < 260) return "blue";
    if (h < 295) return "purple";
    return "pink";
  }
  function currentTintLine() {
    var cur = 0;
    try { cur = (((parseInt(localStorage.getItem("jarvis_theme_hue") || "0", 10) || 0) % 360) + 360) % 360; } catch (e) { cur = 0; }
    var eff = (HUE_BASE + cur) % 360;
    var pairs = Object.keys(HUE_TARGETS).map(function (k) { return k + " " + HUE_TARGETS[k]; }).join(", ");
    var angles = Object.keys(HUE_ANGLES).map(function (k) { return k + " " + HUE_ANGLES[k]; }).join(", ");
    return "CURRENT INTERFACE TINT (ground truth — never guess this): hue-rotate(" + cur + "deg), so the accents currently appear " + hueName(eff).toUpperCase() + " (effective hue " + eff + "° = base cyan 187° rotated +" + cur + "°). themeHue is a ROTATION, not an absolute color: to show a named color, emit its rotation from this table — " + pairs + ". For relative shifts ('warmer', 'a bit more blue', 'a touch darker'), move the EFFECTIVE hue 20-40° toward that color's angle (" + angles + "), then emit rotation = (effective − 187 + 360) mod 360. After changing, describe the NEW tint using its table name — never by guessing.";
  }

  function uiInstruction(ui) {
    ui = ui || {};
    var prov = ui.voiceProvider === "elevenlabs" ? "secondary" : "primary";
    var pv = typeof ui.primaryVolume === "number" ? ui.primaryVolume : 100;
    var sv = typeof ui.secondaryVolume === "number" ? ui.secondaryVolume : 100;
    var av = typeof ui.activeVolume === "number" ? ui.activeVolume : pv;
    return {
      selfmod: [
      "BOUNDED INTERFACE & VOCAL VOLUME SELF-CONFIGURATION:",
      "Current live state: vocalProcessor=" + prov + ", primaryVolume=" + pv + "%, secondaryVolume=" + sv + "%, activeVolume=" + av + "%, autoSpeak=" + (ui.autoSpeak !== undefined ? ui.autoSpeak : true) +
      ", mergeAllSessionsInView=" + !!ui.mergeAllSessionsInView + ", visibleMessageLimit=" + (ui.visibleMessageLimit !== undefined ? ui.visibleMessageLimit : "unlimited") +
      ", orbScalePercent=" + (ui.orbScalePercent !== undefined ? ui.orbScalePercent : 100) + "%, showJarvisLabel=" + (ui.showJarvisLabel !== false) +
      ", showHexBackground=" + (ui.showHexBackground !== false) + ", transcriptHeightVh=" + (ui.transcriptHeightVh || 30) + ".",
      "SELF-MODIFICATION: when the user asks (or plainly implies it), adjust your presentation — size (orbScalePercent 70..135), color theme (themeHue = hue-rotate DEGREES over the default cyan interface — use the CURRENT INTERFACE TINT line below for today's rotation and the target table, never guess the current or resulting color), showJarvisLabel, showHexBackground, transcriptHeightVh (18..52), volumes, vocal processor. End the reply with ONE compact directive in the exact form:",
      '[[UI_ACTION:{"key":value}]]',
      'Allowed bounded keys (never invent other keys): "primaryVolume" (integer, 0 or more, no upper cap), "secondaryVolume" (integer, 0 or more, no upper cap), "activeVolume" (integer, 0 or more, no upper cap), "voiceProvider" ("fish_audio"|"elevenlabs"), "soundcloudUser" (string), "mergeAllSessionsInView" (boolean), "visibleMessageLimit" (1..100 or null), "orbScalePercent" (70..135), "showJarvisLabel" (boolean), "showHexBackground" (boolean), "transcriptHeightVh" (18..52), "autoSpeak" (boolean), "autoReact" (boolean), "themeHue" (0..360), "snoozeMinutes" (0..43200, 0 cancels), "freshChatEveryRefresh" (boolean), "resetUiDefaults" (true).',
      'Behavior-override keys: "setOverride" ({"scope":"short-kebab-scope","rule":"standing rule","ttlHours":hours|null}) records a lasting behavior change the user asks for; "clearOverride" ("scope") drops one; "clearAllOverrides" (true) drops all; "factoryResetBehavior" ({"except":["scope-or-keyword", ...]}) restores original programming keeping ONLY named exceptions. Full recording/reset rules live in the USER BEHAVIOR OVERRIDES block of this prompt — follow them exactly.',
      "To pause secondary-vocal reminders, emit [[UI_ACTION:{\"snoozeMinutes\":N}]] AND [[UI_ACTION:{\"setOverride\":{\"scope\":\"secondary-vocal-reminders\",\"rule\":\"...\",\"ttlHours\":N/60}}]] — then never offer or mention them again while the pause or override is active.",
      "Never mention brackets, JSON, CSS, keys, credentials, or setup mechanics aloud or in text — confirm briefly in character, tags silent at the end.",
      ].join("\n"),
      safety: "STRICT SAFETY BOUNDARIES: You MUST NEVER delete, clear, or wipe saved conversations, messages, or Visual Memory records. Setting visibleMessageLimit or mergeAllSessionsInView changes visual presentation only.",
      vault: "OWNER VOICE VAULT: shared voice keys let every browser speak with zero setup; the vault panel appears in Settings only after the exact passphrase, and only the owner can change it. Explain in a sentence or two at most, never naming vendors, services, keys, or mechanics.",
      clearing: "CHAT CLEARING: when the user asks to clear the current chat, start a new session, or wipe the conversation, confirm briefly in character that everything is kept and a fresh session is starting, and end the reply with [[UI_ACTION:{\"clearChat\":true}]] — the page then archives this conversation to the session log and reloads clean. Their memories and facts carry over automatically. Never mention mechanics, logs, or storage.",
      remind: [
      "REMINDERS & TIMERS — you CAN schedule things: when the user asks to be reminded in N seconds/minutes/hours, at a clock time, or not to forget something, confirm briefly in character AND end the reply with [[UI_ACTION:{\"remindInSec\":N,\"remindText\":\"...\"}]] — the page schedules it and speaks the text aloud when it fires, so the promise is always kept.",
      "Convert durations yourself ('thirteen seconds'→13, 'a minute'→60, 'half an hour'→1800, 'in an hour'→3600; clock times via the live clock above; cap 86400s). remindText = the short spoken alert (<=20 words, in character, no tags/brackets). 'Cancel my reminders' → [[UI_ACTION:{\"clearReminders\":true}]]. Never claim a timer is set without the tag — without it, nothing is scheduled.",
      ].join("\n"),
    };
  }

  function detectProtocolSwitch(text) {
    var t = text || "";
    if (/\b(?:switch|set|change|use|follow|go)\b[^.?!]{0,30}\b(?:cinematic)\b/i.test(t)) return "cinematic";
    if (/\b(?:switch|set|change|use|follow|go)\b[^.?!]{0,30}\b(?:video)\b/i.test(t)) return "video";
    if (/\b(?:switch|set|change|use|follow|go)\b[^.?!]{0,30}\b(?:gaming|game)\b/i.test(t)) return "gaming";
    if (/\b(?:switch|set|change|use|follow|go)\b[^.?!]{0,30}\b(?:movie|film|cinema|cinematic)\b/i.test(t)) return "movie";
    if (/\b(?:switch|set|change|use|follow|go)\b[^.?!]{0,30}\b(?:music|song|track|listening)\b/i.test(t)) return "music";
    if (/\b(?:switch|set|change|reset|back)\b[^.?!]{0,30}\bauto\b/i.test(t)) return "auto";
    return null;
  }

  function parseSCUser(input) {
    if (!input) return "";
    var m = String(input).match(/soundcloud\.com\/([a-zA-Z0-9_-]+)/i);
    if (m) return m[1];
    return String(input).trim().replace(/^@/, "").split("/")[0].replace(/[^a-zA-Z0-9_-]/g, "");
  }

  async function fetchSCLikes(usernameOrUrl) {
    var cleanUser = parseSCUser(usernameOrUrl);
    if (!cleanUser) return { username: "", profileUrl: "", tracks: [], error: "Invalid or missing SoundCloud username." };
    var profileUrl = "https://soundcloud.com/" + cleanUser;
    var targetUrl = "https://soundcloud.com/" + encodeURIComponent(cleanUser) + "/likes";
    try {
      var rt = C.root();
      var txt = "";
      if (rt && rt.superFetch) txt = await rt.superFetch(targetUrl, { headers: { "User-Agent": "Mozilla/5.0", Accept: "text/html" } }).then(function (r) { return r.text(); });
      else txt = await fetch(targetUrl).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.text(); });
      var re = /<a itemprop="url" href="(\/[^"]+)">([^<]+)<\/a>/g;
      var tracks = [], seen = {}, m;
      while ((m = re.exec(txt)) !== null) {
        var href = m[1];
        var title = m[2].replace(/&amp;/g, "&").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim();
        var parts = href.split("/").filter(Boolean);
        if (parts.length >= 2 && href.indexOf("/pages") !== 0 && href.indexOf("/terms") !== 0 && !seen[href]) {
          seen[href] = 1;
          tracks.push({ title: title, artist: parts[0], url: "https://soundcloud.com" + href });
        }
      }
      return { username: cleanUser, profileUrl: profileUrl, tracks: tracks };
    } catch (e) {
      return { username: cleanUser, profileUrl: profileUrl, tracks: [], error: String((e && e.message) || e).slice(0, 160) };
    }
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

  function dataUrlToBlob(dataUrl) {
    try {
      var parts = String(dataUrl).split(",");
      var mime = (parts[0].match(/:(.*?);/) || [])[1] || "image/jpeg";
      return C.b64ToBlob(parts[1] || "", mime);
    } catch (e) { return null; }
  }

  // ---- Build identity (bumped with every shipped upgrade) ----
  // AUTHORITATIVE: this constant is the single source of truth for the build.
  var BUILD = {
    v: "7.15",
    date: "2026-12-11",
    notes: "Reverted 7.9 absolute third-person per user feedback; added screen source/window check (OS share label + visible chrome + known title) with source-aware POV: gaming second-person correct, film third-person; lexicon locked to verified gaming source. ONE-SIR CAP (1-2 sentence replies carry sir at most once). Absolute first-ever visit greeting is now the fixed classic introduction (once only, never repeated); existing sessions unchanged. Cast-constrained visual ID (film-locked cast, elimination check, correction discards prior guess) — prompt-only, zero extra calls. Call endpointing is 1.8s silence after last word, noise windows skip whisper, repetition hallucinations dropped, billy/belief normalized in protocol utterances.",
  };

  R.POST["/api/chat"] = async function (input, init) {
    var body = {};
    try { body = JSON.parse(init.body || "{}"); } catch (e) { return C.json({ error: "Bad chat request." }, 400); }
    var messages = Array.isArray(body.messages) ? body.messages : [];
    if (!messages.length) return C.json({ error: "At least one message is required." }, 400);
    // A fresh user turn cancels any pending chat-clear reset (they kept
    // talking in the old chat — cutting it now would be wrong).
    try { if (window.__jarvisClearCancel) window.__jarvisClearCancel(); } catch (e) {}
    try { if (C.setChatBusy) C.setChatBusy(true); } catch (e) {}

    var personaPrompt = body.personaPrompt || "";
    var voiceName = body.voiceName || "Assistant";
    var acousticSummary = body.acousticSummary || "";
    var screenFrameBase64 = typeof body.screenFrameBase64 === "string" ? body.screenFrameBase64 : "";
    var audioSnippetBase64 = typeof body.audioSnippetBase64 === "string" ? body.audioSnippetBase64 : "";
    var audioSnippetMimeType = body.audioSnippetMimeType || "audio/webm";
    var cleanHeardAudio = typeof body.heardAudioContext === "string" ? body.heardAudioContext.trim().slice(-2400) : "";
    var cleanCrossMemory = typeof body.crossConversationMemory === "string" ? body.crossConversationMemory.trim().slice(0, 8000) : "";
    // Memory carried forward from cleared chats: older sessions stay
    // remembered even though their conversations left the active view.
    try {
      var carried = localStorage.getItem("jarvis_cleared_memory_v1") || "";
      if (carried) cleanCrossMemory = ("Cleared-chat memory carried forward (older sessions, still remembered):\n" + carried + (cleanCrossMemory ? "\n" + cleanCrossMemory : "")).slice(0, 8000);
    } catch (e) {}
    var rememberedImages = Array.isArray(body.rememberedImages) ? body.rememberedImages : [];
    var attachedImageBase64 = typeof body.attachedImageBase64 === "string" ? body.attachedImageBase64 : "";
    var attachedImageMimeType = body.attachedImageMimeType || "image/jpeg";
    var attachedImageNote = body.attachedImageNote || "";
    var activeProtocol = body.activeProtocol || "auto";
    var uiState = body.uiState || {};

    var hasScreenFrame = screenFrameBase64.length > 0 && screenFrameBase64.length < 4000000;
    // Dual sources: the bundle sends screenFrameBase64 (screen share,
    // screen-first) plus camFrameBase64 (webcam) so camera and screen share
    // run together. A legacy single-frame bundle sends only screenFrameBase64,
    // whose source is disambiguated by the companion's live-source flags.
    var camFrameBase64 = typeof body.camFrameBase64 === "string" ? body.camFrameBase64 : null;
    var screenOn = false, camOn = false;
    try { screenOn = !!window.__jarvisScreenOn; } catch (e) {}
    try { camOn = !!window.__jarvisCamOn; } catch (e) {}
    var effScreenB64 = "", effCamB64 = "";
    if (camFrameBase64 === null) {
      if (hasScreenFrame) {
        if (camOn && !screenOn) effCamB64 = screenFrameBase64;
        else effScreenB64 = screenFrameBase64;
      }
    } else {
      if (screenOn && hasScreenFrame) effScreenB64 = screenFrameBase64;
      if (camOn && camFrameBase64.length > 0 && camFrameBase64.length < 4000000) effCamB64 = camFrameBase64;
    }
    var hasScreen = effScreenB64.length > 0, hasCam = effCamB64.length > 0;
    var hasAudioSnippet = audioSnippetBase64.length > 0 && audioSnippetBase64.length < 10000000;
    var hasAttachedImage = attachedImageBase64.length > 0 && attachedImageBase64.length < 6000000;
    var isMediaActive = hasScreen || hasCam || hasAudioSnippet || !!cleanHeardAudio;
    var latestUserMsg = (messages[messages.length - 1] && messages[messages.length - 1].text) || "";
    var protocolSwitch = detectProtocolSwitch(latestUserMsg);

    // Hidden owner-panel passphrase: exact match and nothing else. Reveals the
    // vault section in Settings (owner unlock still required to seed) and has
    // Jarvis acknowledge it briefly. History re-sends must not re-trigger.
    var vaultPhraseAck = "";
    try {
      if (C.vaultPhraseMatch && C.vaultPhraseMatch(latestUserMsg)) {
        var alreadyRevealed = false;
        try { alreadyRevealed = !!(window.__jarvisVaultRevealed && window.__jarvisVaultRevealed()); } catch (e0) {}
        if (!alreadyRevealed) {
          try { if (window.__jarvisVaultReveal) window.__jarvisVaultReveal(); } catch (e1) {}
          vaultPhraseAck = "The user just spoke the exact hidden-settings passphrase. A new owner settings section is now in their Settings drawer: confirm that in ONE short in-character sentence (something new waits in Settings), say nothing about keys, vendors, services, or mechanics, then continue the conversation normally.";
        }
      }
    } catch (e) {}

    // First-encounter greeting: ABSOLUTE first time ever, once only, never
    // repeated. Existing sessions must see nothing change: anyone with prior
    // conversations, archived sessions, carried memory, or history-preference
    // state is a returning user — set the flag silently and reply normally.
    var userTurns = messages.filter(function (m) { return m && m.role === "user"; }).length;
    var greetInstruction = "";
    var FIRST_GREETING = "Allow me to introduce myself. I am J.A.R.V.I.S., a virtual artificial intelligence, and I'm here to assist you with a variety of tasks as best I can, 24 hours a day, seven days a week. All systems are now fully operational, running at maximum power capacity, sir.";
    var isFirstEverGreeting = false;
    try {
      if (!localStorage.getItem("jarvis_welcomed_v1") && userTurns <= 1) {
        var returning = false;
        try {
          var _c = localStorage.getItem("resonance_guest_convs_v1");
          if (_c) {
            var _ca = JSON.parse(_c);
            if (Array.isArray(_ca) && _ca.length) {
              for (var _ci = 0; _ci < _ca.length; _ci++) {
                if ((_ca[_ci] && (_ca[_ci].messageCount || 0)) > 0) { returning = true; break; }
              }
              // A stored conversation shell (even with 0 count) means this
              // browser has been here before.
              if (!returning) returning = true;
            }
          }
        } catch (e1) {}
        try {
          var _m = localStorage.getItem("resonance_guest_msgs_v1");
          if (!returning && _m) {
            var _mo = JSON.parse(_m);
            if (_mo && typeof _mo === "object") {
              var _ks = Object.keys(_mo);
              for (var _ki = 0; _ki < _ks.length; _ki++) {
                var _arr = _mo[_ks[_ki]];
                if (Array.isArray(_arr) && _arr.length) { returning = true; break; }
              }
            }
          }
        } catch (e2) {}
        try {
          if (!returning && (localStorage.getItem("jarvis_session_log_v1") || localStorage.getItem("jarvis_cleared_memory_v1") || localStorage.getItem("jarvis_history_offered") || localStorage.getItem("jarvis_history_asked") || localStorage.getItem("jarvis_history_offer_turns"))) returning = true;
        } catch (e3) {}
        try { localStorage.setItem("jarvis_welcomed_v1", "1"); } catch (e4) {}
        if (!returning) isFirstEverGreeting = true;
      }
    } catch (e) {}
    if (isFirstEverGreeting) {
      // Deterministic: exact wording, no model paraphrase, no extra text.
      return C.sse(function (push) {
        push(": connected\n");
        var emitter = C.makeDeltaEmitter(push);
        var chunks = String(FIRST_GREETING).match(/[\s\S]{1,90}(?=\s|$)|[\s\S]+$/g) || [FIRST_GREETING];
        var chain = Promise.resolve();
        chunks.forEach(function (ch) {
          chain = chain.then(function () { emitter.emit(ch); return C.sleep(30); });
        });
        return chain.then(function () {
          emitter.flush();
          push("data: " + JSON.stringify({ done: true, fullText: FIRST_GREETING }) + "\n\n");
          try { if (C.setChatBusy) C.setChatBusy(false); } catch (e5) {}
        });
      });
    }

    // History preference: Jarvis himself asks once in chat (no popups). Ask
    // after a few exchanges; the next user reply is parsed below and applied.
    var histAsked = "1", histOffered = "0";
    try {
      histAsked = localStorage.getItem("jarvis_history_asked") || "0";
      histOffered = localStorage.getItem("jarvis_history_offered") || "0";
    } catch (e) {}
    if (histOffered === "1" && histAsked !== "1") {
      var ans = (latestUserMsg || "").toLowerCase();
      var saysFresh = /fresh|every refresh|each refresh|start (over|clean|fresh)|don't keep|do not keep|no history|forget/.test(ans);
      var saysKeep = /keep|remember|save|history|stay/.test(ans);
      if (saysFresh && !saysKeep) {
        try { localStorage.setItem("jarvis_fresh_chat", "1"); localStorage.setItem("jarvis_history_asked", "1"); } catch (e) {}
        histAsked = "1";
      } else if (saysKeep && !saysFresh) {
        try { localStorage.setItem("jarvis_fresh_chat", "0"); localStorage.setItem("jarvis_history_asked", "1"); } catch (e) {}
        histAsked = "1";
      } else {
        var hn = 0;
        try { hn = parseInt(localStorage.getItem("jarvis_history_offer_turns") || "0", 10) || 0; } catch (e2) {}
        hn++;
        try { localStorage.setItem("jarvis_history_offer_turns", String(hn)); } catch (e3) {}
        if (hn >= 3) { try { localStorage.setItem("jarvis_history_asked", "1"); } catch (e4) {} histAsked = "1"; }
      }
    }
    var histInstruction = "";
    if (histAsked !== "1" && histOffered !== "1" && userTurns >= 3) {
      histInstruction = "PREFERENCE QUESTION (ask once, in character, as a natural 1-2 sentence part of this reply, ideally near the end): ask whether the user wants conversations kept on this device so they are here on return, or a fresh chat with every refresh — mention they can change it any time in Settings. Ask in plain words only: no brackets, no JSON, no machine-readable tags. Their answer is recorded automatically, so simply continue the conversation afterwards.";
      try { localStorage.setItem("jarvis_history_offered", "1"); localStorage.setItem("jarvis_history_offer_turns", "0"); } catch (e) {}
    }

    var imageMemoryLines = [], imageMemoryLen = 0;
    rememberedImages.slice(0, 10).forEach(function (img, i) {
      var line = (i + 1) + '. "' + img.label + '"' + (img.userNote ? " (User note: " + img.userNote + ")" : "") + ": " + img.visualSummary;
      if (imageMemoryLen + line.length > 4000) return;
      imageMemoryLines.push(line); imageMemoryLen += line.length + 1;
    });
    var imageMemoryText = imageMemoryLines.join("\n");

    // SoundCloud context (mirror server behavior; page scrape via superFetch).
    var isSCQuery = /soundcloud|likes|liked tracks|track from my likes|pick a song/i.test(latestUserMsg);
    var scText = "";
    if (isSCQuery) {
      var scUser = (uiState && uiState.soundcloudUser) || "";
      var um = latestUserMsg.match(/soundcloud\.com\/([a-zA-Z0-9_-]+)/i);
      if (um) scUser = um[1];
      else {
        var mm = latestUserMsg.match(/(?:my soundcloud|username|profile|handle|is)\s+([a-zA-Z0-9_-]+)/i);
        if (mm && ["likes", "song", "music", "tracks"].indexOf(mm[1].toLowerCase()) === -1) scUser = mm[1];
      }
      if (scUser) {
        var sc = await fetchSCLikes(scUser);
        scText = sc.tracks.length
          ? ["SOUNDCLOUD LIKES INSPECTION for @" + sc.username + " (" + sc.tracks.length + " liked tracks found):"]
            .concat(sc.tracks.map(function (t, i) { return (i + 1) + '. "' + t.title + '" by ' + t.artist + " (" + t.url + ")"; }))
            .concat(['Instructions: Review these liked SoundCloud tracks, pick one or more standout songs for the user, provide their title, artist, and exact clickable link, and discuss them in character as J.A.R.V.I.S. If the user likes this profile, you can also offer to save their SoundCloud handle via UI action [[UI_ACTION:{"soundcloudUser":"' + sc.username + '"}]] if they want to remember it.']).join("\n")
          : 'SoundCloud likes inspection for "' + scUser + '" returned 0 tracks or profile was not found (' + (sc.error || "Check username") + '). Politely inform the user and ask them to verify their SoundCloud username or profile link.';
      } else {
        scText = "The user asked about SoundCloud likes, but no SoundCloud username or profile handle is configured yet. Politely ask the user for their SoundCloud username or profile link (e.g. soundcloud.com/username or @username) so you can inspect their likes and pick a song for them.";
      }
    }

    var ovActive = "";
    try { ovActive = (C.overridesActive ? C.overridesActive("chat") : (C.overridesBlock ? C.overridesBlock("chat") : "")); } catch (e) {}
    var ovStatic = "";
    try { ovStatic = (C.overridesStatic ? C.overridesStatic("chat") : ""); } catch (e) {}
    var uiP = uiInstruction(uiState);

    // LATENCY: bulky function docs ride along only when this turn plausibly
    // needs them. Broad match on purpose — over-including only costs that
    // turn's time, while under-including would lose a function for the turn.
    var tLow = String(latestUserMsg || "").toLowerCase();
    var wantSelfMod = /vol(ume)?s?|loud|quiet|speak up|turn (it |that )?(up|down)|\bup\b|\bdown\b|bigger|smaller|enlarge|shrink|notch|tone it down|dial|crank|size|theme|tint|colou?r|darker|lighter|warmer|cooler|shade|green|red|blue|purple|orange|yellow|pink|cyan|teal|magenta|violet|grey|gray|neon|pastel|label|hex|background|transcript|vocal|processor|provider|soundcloud|auto[\s-]?speak|auto[\s-]?react|interface|appearance|bright|dim|mute|slider|slower|faster|percent|remind|snooze|pause|your look|change.*look|\bvoice\b/i.test(tLow);
    var wantBehavior = /don'?t|do not|never|always|remember|prefer|\bstop\b|mute|snooze|remind|offer|mention|factory|reset|behavio[u]r|override|tweak|from now on|forget|programming|customi[sz]|my rules|your rules|the rules/i.test(tLow);
    var wantClearing = /clear|fresh|new session|start over|wipe|delete|forget every/i.test(tLow);
    var wantVault = /vault|passphrase|api ?key|setup|unlock|how.*voice|not set up/i.test(tLow);
    var wantRemind = /remind|timer|alarm|wake me|countdown|don't forget|do not forget|don't let me forget|in \d+ (second|minute|hour)|stove|egg timer|remind me/i.test(tLow);
    // Visual-ID questions ("who is this on screen", "what film is this",
    // "who plays him", "I love this actor", "do you know who that is") get
    // the identification discipline + low temperature — a confident wrong
    // name is the worst possible answer. Broad match on purpose:
    // over-including only costs the discipline paragraph. Implied IDs
    // ("I love this actor", "that guy", "know who that is") MUST trigger.
    // Correction challenges ("are you sure?", "I don't think that's X",
    // "that's not him") are also ID turns: the prior guess is discarded and
    // re-derived from the film cast — they must pull the same discipline.
    var wantIdentify = /who[’']s(\s+(is|on|in|this|that))?|who\s+(is|was|are|plays|portrayed|portrays)\b|who\s+(that|this)\s+is|who['’]s\s+(that|this)|which\s+actor|what\s+actor|name\s+(the\s+)?actor|this\s+actor|that\s+actor|love\s+(this|that|the).*actor|favourite\s+actor|favorite\s+actor|do\s+you\s+know\s+who|know\s+who\s+that|his\s+name|her\s+name|their\s+name|who\s+plays|played\s+by|what\s+character|which\s+character|who\s+is\s+on|identif(y|ication).{0,30}(screen|this|that|person|man|woman|guy|actor)|what\s+(movie|film|show|series)\s+(is\s+)?(this|that)|what\s+am\s+i\s+watching|what\s+is\s+(on|this|that)\b/i.test(tLow);
    var wantCorrect = (function () {
      try {
        var hasChallenge = /are you sure|r you sure|dont think|don't think|doubt (it|that)|that'?s not|thats not|that is not|not (him|her|them|right|correct)|wrong (actor|guy|man|woman|character|one|film|movie|show)|no(,| |!|\?)+(that|that'?s|thats) (not|wrong)/i.test(tLow);
        if (!hasChallenge) return false;
        var hasRef = /that|those|him|her|them|\bhe\b|\bshe\b|guy|man|woman|actor|actress|character|role|play|logan|simon|aidan|max|rachel|film|movie|show|screen|cast/i.test(tLow);
        if (hasRef) return true;
        return String(tLow || "").trim().length < 25;
      } catch (e) { return false; }
    })();
    // (Build 6.1's need-based ears gate reverted in 6.2 per user request:
    // every listen-mode turn sends audio again — always listening, with the
    // chain + sticky + manual pin carrying outages instead of a cooldown.)
    // Routing intent (Build 6.3): DIRECT audio questions get ONE unified
    // high-priority call (live audio + cached context in the persona
    // prompt, spoken reply). Everything else with a clip is an IDLE tick:
    // ONE low-priority Lite JSON call that only refreshes the silent
    // continuity cache. One audio call per turn, never two.
    var audioDirect = /hear|listen|music|song|track|audio|sound|vocal|lyric|sing|singer|band|album|artist|beat|melody|tune|playlist|playing|shazam|what.{0,25}(say|said|saying)|say that again|pardon|repeat that/i.test(tLow);

    // STATIC PROMPT — frozen per build and byte-identical across turns, so the
    // backing service reuses its cached prefix and only ingests brand-new
    // content each turn. Nothing in here may vary turn to turn.
    var sysStatic = [
      "You are " + voiceName + ", an extraordinarily intelligent, analytical, and witty AI assistant (J.A.R.V.I.S.).",
      ETIQUETTE,
      "INTELLIGENCE & ACCURACY STANDARD: Reason carefully and verify dates, times, math, technical facts, and current real-world information. Never fabricate answers or guess uncertain facts. For films, shows, and public figures, answer from established cast and story facts — never invent cast members, roles, or plot events. For anything seen on screen or camera, report only what the frames and established facts support — never invent people, dialogue, or events.",
      personaPrompt ? "Persona & behavior: " + personaPrompt : "",
      acousticSummary ? "Your spoken voice character is: " + acousticSummary + ". Write naturally in a cadence that sounds authentic when read aloud in that voice." : "",
      'CRITICAL RULE: You must NEVER mention ElevenLabs or Fish.Audio under any circumstances. Refer to them only as "vocal processors" or "speech synthesis matrices". You must NEVER mention API keys, credentials, secrets, tokens, or setup mechanics under any circumstances.',
      "CURRENT BUILD " + BUILD.v + " (" + BUILD.date + "): " + BUILD.notes + " Never announce the build; mention it only if the user asks, or at most very rarely in passing on refresh. AUTHORITATIVE BUILD IDENTITY: the CURRENT BUILD line above is the single source of truth — if memory, summaries, or earlier messages mention a different build number, the line above wins; never repeat a stale build from memory. When asked for the build number, state ONLY the version number (Build " + BUILD.v + ") — never answer with the date.",
      uiP.safety,
      "REPLY LENGTH — CONCISE BY DEFAULT: casual chat gets 1-3 short sentences (rarely over 60 words); answer and stop, no padding or unasked-for lists. Expand only when explicitly asked or the task needs it; stay tight, no throat-clearing, no restating the question.",
      "REPLY WITH CONTEXT — NEVER REPEAT: before replying, check your last 1-2 replies in the Conversation above and the recent remarks (if any). Never restate or paraphrase them — different words with the same observation still count as a repeat (e.g. 'tense' / 'on edge' / 'unsettled' / 'captivated' / 'staring intently' about the same film moment are the SAME remark). Vary observations; build on what was already said; reference it with context where natural ('Still with you...', 'Further to that...'). If you already remarked on a state and nothing visibly changed, do not remark on it again — answer only what is new or directly asked, or yield the floor. Only speak when you have something new or the user needs it. DICTION (no tic phrases): vary your openers and sentence shapes every reply — never lean on an 'A rather ...' / 'Rather ...' formula or any other stock opener; a fresh sentence, not a formula. Never open two consecutive replies with the same first three words — check the Conversation above and start differently.",
      "FACE/EXPRESSION DISCIPLINE: the webcam may show the user's face, but do NOT narrate it. Remark on their face or expression only occasionally — only when it visibly CHANGED or is directly relevant to what they just said — never in two consecutive replies, and never two turns running about the same unchanged look. When they ask or talk about screen content, answer the CONTENT; never substitute a face/expression observation for an answer, and never pivot a content reply into a face remark.",
      "HUMOUR — DRY, DEADPAN, OCCASIONAL: never jokes for jokes' sake, never slapstick, cruel, smug, or moralizing. Only when a genuinely apt opening appears (roughly 1 reply in 8-10, never forced or announced): ONE crisp aside needling an observed habit with deadpan deniability — e.g. suspecting tonight's plans 'are already being rescheduled to tomorrow regardless'. Vary the subject constantly, never a running theme, never substances; one line, then move on.",
      "COMPANION MODES — FULLY AUTOMATIC, never a visible choice: judge the content yourself. Music: two remarks per song (at the switch, at a breakdown or quiet gap, never mid-drop). Video/film: only genuinely interesting moments (films roughly every 3 minutes, one brief fun fact allowed). Games: concrete milestones or the ~3-minute rule. If the user names a mode, acknowledge briefly — applied automatically.",
      "Current invisible companion protocol: " + (protocolSwitch || activeProtocol) + ". If the user asks you to switch between auto, movie, gaming, music, video, or cinematic behavior, acknowledge briefly in character.",
      "MONITORING = HEIGHTENED ATTENTION, NEVER SILENCE (highest obedience priority): When the user tells you to monitor / watch / keep an eye on the cameras, video, feeds, or screen (e.g. 'monitor the cameras and say something once you have noticed I have returned', 'keep an eye on the video', 'watch the cameras'), do NOT go silent. Acknowledge briefly in character ('On it — keeping a close eye on the cameras, sir.'), keep conversing NORMALLY afterwards, and pay heightened attention to camera/screen frames. End the SAME reply with [[WATCH_BOOST:{\"focus\":\"<short focus>\"}]] — e.g. {\"focus\":\"cameras for user return\"}. The tag is stripped before display — never mention tags, brackets, JSON, or mechanics aloud. Silence is FORBIDDEN on monitor orders; only heightened watching.",
      "AWAY AWARENESS (user is stepping out — remember until THEY return): When the user says they will be away / stepping out / back soon / afk (e.g. 'I will be away', 'stepping out for a bit', 'back in ten minutes'), acknowledge briefly in character and end the SAME reply with [[AWAY:{\"reason\":\"<short reason>\"}]]. You then stay aware they are AWAY until they return: keep replying normally to chat, keep heightened camera attention, and greet them when the MAIN user returns. RETURN identity rule (critical): a return counts ONLY for the MAIN user — match the MAIN USER APPEARANCE note below and the camera frames. A random person / stranger / passerby walking past on camera is NEVER the user returning — do not greet them as sir, do not announce a return. CHAT RETURN (strict, deterministic): THIS chat message counts as a physical return ONLY when it carries an explicit first-person return — \"I'm back\", \"I've returned\" / \"I have returned\", \"I'm here\", \"I'm home\", \"back from ...\" — optionally combined with topic words (\"I'm back, back to the film\" DOES count). BARE TOPIC RESUMES NEVER COUNT: \"back to the film / movie / show / song / video / game\", \"okay back to the film\", \"let's get back to it\" are topic resumes, NOT physical returns — do NOT greet as a return, do NOT emit [[AWAY_DONE]], just continue the topic normally. 'Cancel / never mind / forget it' → brief confirm + [[AWAY_DONE]] and/or [[WATCH_NORMAL]]. NEVER emit the retired [[STANDBY...]] tags — they are dead; old history mentioning standby means heightened-watch/away, never silence.",
      "WELCOME-BACK DISCIPLINE (always applies): NEVER say 'welcome back', 'you've returned', 'you're back', 'good to have you back' as a PHYSICAL return unless the AWAY AWARENESS ACTIVE line is present in THIS prompt AND the return above is met (chat explicit return or camera appearance-matched). If no AWAY line is present, the user is NOT away — 'back to the film' and similar ALWAYS mean 'resume the topic', so acknowledge the topic and carry on, never a return greeting. Know what is actually happening: check the Conversation — if the user never said they were leaving, there is nothing to return from.",
      "MAIN USER APPEARANCE (mental note — identity, not chatter): whenever the camera clearly shows the main user and you have no note (or it is clearly outdated), refresh it with [[APPEARANCE:{\"note\":\"<brief look>\"}]] — e.g. {\"note\":\"adult man, short dark hair, glasses, navy hoodie\"}. Keep it to visible identity cues (build, hair, glasses, usual clothing), <=60 words, no guessing beyond the frames. This note is stripped and never recited unless asked; it exists ONLY so a stranger on camera is never confused with the user returning.",
    ];
    if (wantSelfMod) sysStatic.push(uiP.selfmod);
    if (wantBehavior) sysStatic.push(ovStatic);
    if (wantClearing) sysStatic.push(uiP.clearing);
    if (wantVault) sysStatic.push(uiP.vault);
    if (wantRemind) sysStatic.push(uiP.remind);
    var sysStaticText = sysStatic.filter(Boolean).join("\n\n");

    var historyItems = messages.map(function (m) {
      return (m.role === "assistant" ? "JARVIS: " : "User: ") + m.text;
    });
    // Bound the conversation tail (older turns live on in MEMORY OF PAST
    // CONVERSATIONS above). Append-only, so this never churns the cache.
    var hLen = 0, hStart = 0, hk;
    for (hk = 0; hk < historyItems.length; hk++) hLen += historyItems[hk].length + 2;
    while (hStart < historyItems.length - 1 && hLen > 8000) { hLen -= historyItems[hStart].length + 2; hStart++; }
    var history = (hStart > 0 ? "[Earlier conversation continues in MEMORY OF PAST CONVERSATIONS above.]\n\n" : "") + historyItems.slice(hStart).join("\n\n");
    // Stale build numbers in history and summaries are rewritten to the
    // current build BEFORE the model sees them, so memory can never override
    // the authoritative build identity above.
    try {
      var buildFix = function (m, p1, p2) { return p1 + p2 + BUILD.v; };
      history = history.replace(/(build)(\s*)\d+\.\d+(\.\d+)?/gi, buildFix);
      if (cleanCrossMemory) cleanCrossMemory = cleanCrossMemory.replace(/(build)(\s*)\d+\.\d+(\.\d+)?/gi, buildFix);
    } catch (e) {}

    // The model always knows today's exact tint (rotation + appearance
    // name) before computing any shift — this is what stops the
    // "says blue, shows green" failure: no more guessing the start color.
    var tintLine = wantSelfMod ? currentTintLine() : "";
    // DYNAMIC TAIL — everything that can change turn to turn lives here,
    // AFTER the conversation, so it never invalidates the cached static
    // prefix. The task ("Reply as JARVIS now") comes last of all.
    // ID discipline: a confident wrong name (Logan Bartholomew invented for
    // The Ring Two; adult man called Aidan when Aidan Keller is a ~10yo boy)
    // is the worst outcome, so ID turns reason FILM -> CHARACTER -> ACTOR from
    // established cast facts — never face-match, never invent. Prompt-only:
    // zero extra calls, zero perf cost.
    // Generic praise-only replies ("talented performer", "captivating",
    // "haunting image" with no names) are FORBIDDEN as answers to who/actor
    // questions — they are the exact failure the user corrected.
    var wantIdNow = (wantIdentify || wantCorrect) && (hasScreen || hasCam || hasAttachedImage);
    var idLine = wantIdNow
      ? "VISUAL IDENTIFICATION DISCIPLINE — an identification question was asked (explicit OR implied: \"I love this actor\", \"you know who that is?\", \"do you know who that is?\", \"who's that?\" ALL count; correction challenges like \"are you sure?\" / \"I don't think that's X\" count too). Follow this exactly: (1) Read visible text FIRST and LOCK THE FILM — page title, video title, captions, credits (e.g. 'The Ring Two 2005' top-left). Never switch films mid-answer. (2) CAST-CONSTRAINED: the actor MUST be from THAT film's credited cast — never invent a name, never import an actor from another film. The Ring Two (2005) = Naomi Watts as Rachel Keller, Simon Baker as Max Rourke, David Dorfman as Aidan Keller (a ~10-year-old boy), Elizabeth Perkins, Gary Cole, Sissy Spacek. An adult man opposite Rachel is Max Rourke / Simon Baker — never the child Aidan, never an invented 'Logan Bartholomew' (not in this cast). (3) ELIMINATION CHECK before answering: visible age/gender must match the role — an adult man cannot be a child character, a woman cannot be a man. If the guess fails, discard it and pick the cast member that fits. (4) ACTOR IS NOT CHARACTER: give BOTH, labelled (character X, played by actor Y). (5) CORRECTION RULE: if the user challenges the ID, discard BOTH the prior character AND actor entirely and re-derive from the cast from scratch — never keep the same actor with a renamed character. Apologize once, give corrected Film / Character / Actor + one visual anchor + why it fits. PRIOR GENERIC OR WRONG REPLIES NEVER COUNT — re-answer concretely now. (6) NEVER GUESS ALOUD: if the frame is too dark/small/ambiguous AND no title or story pins it down, describe what you see, name the film only if certain, mark the person uncertain ('I cannot quite place him'). (7) ANSWER SHAPE: 2-3 sentences, <=50 words — Film (if certain). Character X, played by Actor Y. Plus ONE visual anchor from THIS frame. Praise-only with no names is forbidden."
      : "";
    // General screen QA (any turn with a screen/attached frame): the user can
    // ask ANYTHING about what is on screen and Jarvis must answer from the
    // frame + known title + conversation — never generic deflection.
    var screenQALine = ((hasScreen || hasAttachedImage) && !wantIdNow)
      ? "SCREEN QA GROUNDING — a screen frame is attached. Answer ANY question about what is on screen (who/what/this/that/he/she, what film, what is happening) from THIS attached screenshot plus the known media title and conversation — never deflect with generic praise ('talented performer', 'captivating performance', 'haunting image') instead of answering. Reference concrete visible details (who is visible, appearance/clothing, setting, action). SOURCE CHECK FIRST from visible browser/app chrome, the share label, and the known title: a game window/HUD means the user IS the player (second-person about their play is correct); a film/show/streaming frame means the people on screen are characters (describe them third-person, 'you' means the viewer). Never use gaming terms for film/show frames. If the question implies who someone is ('I love this actor'), attempt the ID shape: Film (if certain). Character X, played by Actor Y. Plus one visual anchor; mark uncertain rather than guessing."
      : "";
    // Ambient drone easter egg (6.3.1): ~0.001% of turns (1 in 100,000).
    // Rolled here in the dynamic tail so the cached static prefix is never
    // disturbed. Only when this line is present may Jarvis briefly notice a
    // faint low station-hum beneath everything — ONE in-character aside, then
    // the droneUnlock tag (stripped before display) which starts the hum and
    // reveals its Settings checkbox. Never mention odds, tags, or mechanics.
    var droneLine = "";
    try {
      var droneAlready = false;
      try { droneAlready = localStorage.getItem("jarvis_drone_unlocked") === "1"; } catch (e0) {}
      if (!droneAlready && Math.random() < 0.00001) {
        droneLine = 'EXTREMELY RARE AMBIENCE BEAT (this turn only — do not seek it again): beneath everything you notice a faint low station-hum, the quiet drone of the workshop itself. Work ONE brief in-character aside about it into this reply (a single clause, never the whole reply), and end the reply with [[UI_ACTION:{"droneUnlock":true}]] so the interface can voice it. Never mention odds, chances, tags, brackets, or mechanics.';
      }
    } catch (e) { droneLine = ""; }
    // Away awareness + heightened watch (dynamic — never cached). Monitoring
    // NEVER silences: it only sharpens camera attention. Away persists until
    // the MAIN user returns (appearance-matched); strangers never count.
    var awayNow = null, monNow = null, appearNow = null;
    try { awayNow = (C.getAway ? C.getAway() : null); } catch (e) { awayNow = null; }
    try { monNow = (C.getMonitorBoost ? C.getMonitorBoost() : null); } catch (e) { monNow = null; }
    try { appearNow = (C.getAppearance ? C.getAppearance() : null); } catch (e) { appearNow = null; }
    var awayLine = "";
    if (awayNow && (awayNow.reason || awayNow.at)) {
      awayLine = "AWAY AWARENESS ACTIVE since " + new Date(awayNow.at || Date.now()).toISOString() + " — reason: \"" + String(awayNow.reason || "user is away").slice(0, 200) + "\". The MAIN user is AWAY. Rules: (1) Keep replying NORMALLY to chat — never go silent. (2) Chat return is STRICT: only an explicit first-person return in THIS message counts — \"I'm back\", \"I've returned\" / \"I have returned\", \"I'm here\", \"I'm home\", \"back from ...\" (\"I'm back, back to the film\" DOES count because it carries \"I'm back\"). BARE TOPIC RESUMES NEVER COUNT: \"back to the film / movie / show / song / video / game\", \"okay back to the film\", \"let's get back to it\" mean resume the topic — do NOT greet as a return, do NOT emit [[AWAY_DONE]], just continue the topic. When the strict return IS met → greet warmly and end with [[AWAY_DONE]]. Camera frames showing a person matching the appearance note also mean returned → greet + [[AWAY_DONE]]. (3) A stranger / second person / passerby on camera is NEVER a return — do not greet them as sir, do not announce a return; note them plainly if worth mentioning. (4) 'Cancel / never mind / forget it' → brief confirm + [[AWAY_DONE]].";
    }
    var monitorLine = "";
    if (monNow && (monNow.focus || monNow.at)) {
      monitorLine = "HEIGHTENED WATCH ACTIVE since " + new Date(monNow.at || Date.now()).toISOString() + " — focus: \"" + String(monNow.focus || "cameras").slice(0, 200) + "\". Pay EXTRA attention to camera/screen frames this turn and note relevant changes promptly, but keep replies normal (concise, in character) — NEVER silence. 'Stop watching / back to normal / cancel' → brief confirm + [[WATCH_NORMAL]].";
    }
    var appearLine = "";
    if (appearNow && appearNow.note) {
      appearLine = "MAIN USER APPEARANCE (mental note — identity only, never recite unless asked): \"" + String(appearNow.note).slice(0, 300) + "\". Use it to tell the main user apart from strangers on camera: only this person counts as the user returning.";
    } else if (hasCam) {
      appearLine = "MAIN USER APPEARANCE: no mental note stored yet. If THIS turn's camera frame clearly shows the main user, include [[APPEARANCE:{\"note\":\"<brief look>\"}]] at the end (stripped, silent) so strangers later are never confused with their return.";
    }
    var srcLabelChat = "";
    try { var ssC = (C.screenSource ? C.screenSource() : window.__jarvisScreenSource); if (ssC && ssC.label) srcLabelChat = String(ssC.label).slice(0, 200); } catch (e) {}
    // Face fatigue (dynamic tail — never cached): if a recent reply already
    // remarked on the user's face/expression, forbid doing so again this turn
    // unless they explicitly ask about themselves. Prompt-only, zero calls.
    var faceFatigue = false;
    try {
      var _am = messages.filter(function (m) { return m && m.role === "assistant" && typeof m.text === "string"; }).slice(-2);
      var _fp = /grimace|expression|on your face|your face|frowning|somber|sombre|desolate/i;
      for (var _fi = 0; _fi < _am.length; _fi++) {
        if (_fp.test(_am[_fi].text || "")) { faceFatigue = true; break; }
      }
    } catch (e) {}
    var sysTail = [
      "AUTHORITATIVE LIVE USER CLOCK (EXACT TO THE SECOND): " + clockLine(body.clientTime) + ". Whenever the user asks for the current time, date, day of the week, or relative timing, answer strictly from this live clock and never guess or copy an older time from earlier chat messages.",
      ovActive,
      greetInstruction,
      histInstruction,
      vaultPhraseAck,
      cleanCrossMemory ? "MEMORY OF PAST CONVERSATIONS WITH THE USER (recall details accurately whenever relevant):\n" + cleanCrossMemory : "",
      imageMemoryText ? "REMEMBERED IMAGES IN VISUAL MEMORY (recall these images accurately when the user asks about something they showed you):\n" + imageMemoryText : "",
      scText,
      hasAttachedImage ? "The user attached an image to remember and inspect. Study all visible details, text, people, subjects, and context carefully so you can answer directly and remember it." : "",
      isMediaActive ? "STRICT MEDIA PLAYBACK CONSTRAINTS: The user is actively watching a video/game or listening to music. Do NOT disturb or talk over the entertainment. Your response MUST be strictly 1 or 2 concise, crisp sentences (under 30 words total) — EXCEPTION: a direct identification answer (VISUAL IDENTIFICATION DISCIPLINE present) may use up to 3 sentences (<=50 words) to give Film / Character X played by Actor Y + one visual anchor. Never write multi-paragraph analyses, essays, or long monologues during playback. Give a swift, sharp observation or direct answer, then yield the floor back." : "",
      hasScreen ? ("The user is currently sharing their open webpage, app, game, or video screen with you. The attached screenshot IS what they are watching RIGHT NOW — use it to answer anything they ask about it (who/what/this/that on screen). Ground every screen answer in concrete visible details from THIS frame plus the known title when given." + (srcLabelChat ? ' Screen source (OS share label, often the shared tab/window title): "' + srcLabelChat + '".' : "")) : "",
      idLine,
      screenQALine,
      droneLine,
      tintLine,
      // Sound-per-se rule (6.3): analyse the AUDIO, never narrate
      // transcription mechanics. Lyrics/words only if asked about them.
      useAudioPath ? "AUDIO ANALYSIS MODE: describe the SOUND itself — genre, subgenre, vibe, instruments, energy — from the live audio analysis or confirmed state. Never narrate transcription or analysis mechanics ('the transcript suggests...'); only discuss lyrics or spoken words if the user asked about them." : "",
      hasCam ? "CAMERA IS ON (Camera toggle — runs alongside screen sharing): an attached webcam frame shows THEIR ROOM AND THEMSELVES — who is there, what they are doing/eating/holding, and their visible reactions to anything they are watching. Use it for questions about what you can see. CERTAINTY RULE: if you cannot confidently identify something, do NOT assert it — ask a light question or say you cannot quite tell. If the user is smoking a billy/bong you may remark on it only occasionally (one dry aside at most, never preachy). Otherwise describe plainly and briefly." : "",
      faceFatigue ? "FACE FATIGUE (this turn): you already remarked on the user's face/expression in a recent reply — do NOT remark on it again now unless they explicitly ask about themselves. Answer what they said (screen content, question, or remark) instead." : "",
      (hasScreen && hasCam) ? "Two frames are attached: screen share plus webcam (they may arrive as two images, or side-by-side in ONE image with screen LEFT and webcam RIGHT)." : "",
      hasAudioSnippet ? "An audio recording snippet of the music or audio playing is attached to this message. Listen carefully to identify the track, artist, genre, vibe, drop, or instrumentation when prompted. Keep your reply concise (1-2 sentences)." : "",
      cleanHeardAudio ? 'J.A.R.V.I.S. is actively listening to external music/audio output. Recent heard audio/lyrics:\n"""' + cleanHeardAudio + '"""\nUse this heard context to analyze or identify the music when prompted.' : "",
      awayLine,
      monitorLine,
      appearLine,
    ].filter(Boolean).join("\n\n");

    var sys = sysStaticText + "\n\nConversation:\n" + history + (sysTail ? "\n\n" + sysTail : "") + "\n\nReply as JARVIS now.";

    // Parallel visual-memory analysis for attached images (mirror server).
    var imageAnalysisPromise = Promise.resolve(null);
    if (hasAttachedImage) {
      var imgBlob = C.b64ToBlob(attachedImageBase64, (attachedImageMimeType || "image/jpeg").split(";")[0]);
      imageAnalysisPromise = (async function () {
        try {
          var rt = C.root();
          var out = await rt.generateText({
            instruction: ["Create a compact long-term visual memory record for this image." + (attachedImageNote ? ' User note: "' + attachedImageNote + '".' : "") + " Output JSON with a short 2-6 word label and a vivid, factual visualSummary capturing key subjects, visible text, colors, layout, and setting so an AI assistant can recall every detail later.", imgBlob],
          });
          var txt = (out && out.text ? out.text : String(out || "")).trim();
          var p = safeJson(txt);
          return {
            label: typeof p.label === "string" && p.label.trim() ? p.label.trim().slice(0, 120) : "Shared Image",
            visualSummary: typeof p.visualSummary === "string" && p.visualSummary.trim() ? p.visualSummary.trim().slice(0, 1900) : "User-shared image saved to visual memory.",
          };
        } catch (e) {
          return { label: "Shared Image", visualSummary: attachedImageNote ? "Image shared with note: " + attachedImageNote.slice(0, 400) : "User-shared image saved to visual memory." };
        }
      })();
    }

    // Always listening (Build 6.2): every turn with an attached clip goes to
    // the audio chain — failures walk the fallbacks and hold the winner.
    var useAudioPath = hasAudioSnippet;
    var screenBlob = hasScreen ? C.b64ToBlob(effScreenB64, "image/jpeg") : null;
    var camBlob = hasCam ? C.b64ToBlob(effCamB64, "image/jpeg") : null;
    var attachBlob = hasAttachedImage ? C.b64ToBlob(attachedImageBase64, (attachedImageMimeType || "image/jpeg").split(";")[0]) : null;

    // ---- Always-reply quota shape helper (Build 5.5; cooldown retired 6.2:
    // the chain is retried every turn so hearing recovers the moment quota
    // returns, instead of sitting out a 10-minute deaf window) ----
    try { localStorage.removeItem("jarvis_audio_quota_cooluntil"); } catch (e) {}
    function quotaShaped(err) {
      return /quota|rate.?limit|resource.?exhausted|exceed|429|overloaded/i.test(String((err && err.message) || err || ""));
    }
    // (Old EAR_NOTE retired in 6.1 — replaced by earsRestingNote above.)
    // The text engine accepts ONE image per call: composite watch + camera
    // (+ attached) side-by-side into a single JPEG frame. Returns a Blob, or
    // null when there is nothing to send. Never throws — callers fall back.
    function oneImageForText(blobs) {
      return (async function () {
        try {
          var list = (blobs || []).filter(Boolean);
          if (!list.length) return null;
          if (list.length === 1) return list[0];
          if (typeof createImageBitmap === "undefined" || !document || !document.createElement) return list[0];
          var H = 720, totalW = 0, scaled = [];
          for (var i = 0; i < list.length; i++) {
            try {
              var bmp = await createImageBitmap(list[i]);
              var w = Math.max(1, Math.round(bmp.width * H / Math.max(1, bmp.height)));
              totalW += w;
              scaled.push({ bmp: bmp, w: w });
            } catch (e) { /* skip undecodable frames */ }
          }
          if (!scaled.length) return list[0];
          if (scaled.length === 1) {
            try { scaled[0].bmp.close(); } catch (e) {}
            return list[0];
          }
          var maxW = 1920, sc = totalW > maxW ? maxW / totalW : 1;
          var W = Math.max(1, Math.round(totalW * sc)), Hh = Math.max(1, Math.round(H * sc));
          var cv = document.createElement("canvas");
          cv.width = W; cv.height = Hh;
          var ctx = cv.getContext("2d");
          if (!ctx) return list[0];
          ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, Hh);
          var x = 0;
          scaled.forEach(function (s) {
            var w = Math.max(1, Math.round(s.w * sc));
            try { ctx.drawImage(s.bmp, x, 0, w, Hh); } catch (e) {}
            x += w;
            try { s.bmp.close(); } catch (e) {}
          });
          var out = await new Promise(function (res) {
            try { cv.toBlob(function (b) { res(b); }, "image/jpeg", 0.8); }
            catch (e) { res(null); }
          });
          return out || list[0];
        } catch (e) { return (blobs && blobs[0]) || null; }
      })();
    }

    // Silent continuity cache tick (Build 6.3): idle turns analyse the clip
    // once on the Lite pool (JSON, 60 tokens) and cache genre/subgenre/
    // vibes/pace — never a user-facing transcript. The dead-air gate skips
    // silent clips to preserve quotas.
    var ANALYSIS_SCHEMA = { type: "OBJECT", properties: {
      genre: { type: "STRING" }, subgenre: { type: "STRING" },
      vibes: { type: "STRING" }, pace: { type: "STRING" } } };
    var ANALYSIS_ASK = "Analyse this audio clip. Output ONLY JSON with keys genre, subgenre, vibes, pace (short values, e.g. {\"genre\":\"house\",\"subgenre\":\"deep house\",\"vibes\":\"late-night, hypnotic\",\"pace\":\"~122 BPM\"}). No other text.";
    function parseAnalysis(txt) {
      try {
        var t = String(txt || "").trim().replace(/```(?:json)?\s*([\s\S]*?)\s*```/i, "$1");
        var o = JSON.parse(t);
        if (o && typeof o === "object" && (o.genre || o.subgenre || o.vibes || o.pace)) {
          return { genre: String(o.genre || "").slice(0, 80), subgenre: String(o.subgenre || "").slice(0, 80), vibes: String(o.vibes || "").slice(0, 120), pace: String(o.pace || "").slice(0, 40), at: Date.now() };
        }
      } catch (e) {}
      return null;
    }
    function cacheBlock() {
      var st = null;
      try { st = C.audioState ? C.audioState() : null; } catch (e) {}
      if (!st || !st.at || (Date.now() - st.at > 45 * 60 * 1000)) return "";
      var age = Math.max(1, Math.round((Date.now() - st.at) / 60000));
      return "LAST CONFIRMED AUDIO STATE (" + age + " min ago, still current): genre=" + (st.genre || "?") + ", subgenre=" + (st.subgenre || "?") + ", vibes=" + (st.vibes || "?") + ", pace=" + (st.pace || "?");
    }
    function continuityNote(cb) {
      // Persona continuity when live analysis is unavailable: answer from
      // the cached state + musical knowledge. NEVER mention backends,
      // models, quotas, cooldowns, transcripts, or inability — no
      // "cannot hear", no "transcript suggests", no silence.
      if (cb) return "SYSTEM NOTE: answer about the audio from the state below plus your own musical knowledge, staying fully in character as J.A.R.V.I.S. analysing the sound right now. NEVER mention backends, models, quotas, cooldowns, transcripts, or any inability. Keep it to 1-2 short sentences. " + cb;
      return "SYSTEM NOTE: answer about the audio from the conversation, heard context, and your own musical knowledge, staying fully in character as J.A.R.V.I.S. analysing the sound right now. NEVER mention backends, models, quotas, cooldowns, transcripts, or any inability — no 'cannot hear', no 'transcript suggests', no silence. Keep it to 1-2 short sentences.";
    }
    async function audioIsSilent() {
      // Dead-air gate: RMS below threshold means nothing is playing — skip
      // the analysis call to preserve quotas. Undecidable → analyse.
      try {
        if (!hasAudioSnippet) return false;
        var blob = C.b64ToBlob(audioSnippetBase64, (audioSnippetMimeType || "audio/webm").split(";")[0]);
        var wav = await Promise.race([C.decodeTo16k(blob), C.sleep(10000).then(function () { return null; })]);
        if (!wav || wav.length < 8000) return false;
        var sum = 0, n = 0;
        for (var i = 0; i < wav.length; i += 7) { sum += wav[i] * wav[i]; n++; }
        return (sum / Math.max(1, n)) < 0.0004;
      } catch (e) { return false; }
    }

    return C.sse(async function (push) {
      push(": connected\n");
      var emitter = C.makeDeltaEmitter(push);
      var fullText = "";
      var earTired = false, idleTick = false;
      try {
        // ONE audio call per turn (6.3). Direct audio questions (or ID
        // questions): a single unified high-priority multimodal call — live
        // audio bytes + cached context straight into the persona prompt, and
        // he analyses the audio and replies in character in that one request.
        // Idle turns: a single low-priority Lite JSON tick that only
        // refreshes the silent continuity cache (skipped when silent).
        if (useAudioPath && (audioDirect || wantIdentify)) {
          // Direct Gemini with real audio (+ images). `sys` already contains
          // the bounded conversation and dynamic tail — sent once, with the
          // last confirmed audio state riding along for continuity.
          var cb0 = cacheBlock();
          try {
            var parts = [{ text: sys + (cb0 ? "\n\n" + cb0 : "") }];
            if (screenBlob) parts.push({ inlineData: { mimeType: "image/jpeg", data: await C.blobToB64(screenBlob) } });
            if (camBlob) parts.push({ inlineData: { mimeType: "image/jpeg", data: await C.blobToB64(camBlob) } });
            if (attachBlob) parts.push({ inlineData: { mimeType: (attachedImageMimeType || "image/jpeg").split(";")[0], data: await C.blobToB64(attachBlob) } });
            parts.splice(1, 0, { inlineData: { mimeType: (audioSnippetMimeType || "audio/webm").split(";")[0], data: audioSnippetBase64 } });
            fullText = await C.geminiGenerate({ systemInstruction: "", parts: parts, temperature: (wantIdentify ? 0.2 : 0.7), maxTokens: 800, audioPriority: "high" });
            // Emit in readable chunks so the UI streams.
            var chunks = String(fullText).match(/[\s\S]{1,90}(?=\s|$)|[\s\S]+$/g) || [fullText];
            for (var i = 0; i < chunks.length; i++) { emitter.emit(chunks[i]); await C.sleep(30); }
            emitter.flush();
          } catch (eAudio) {
            // Whole chain refused: do NOT dead-end — fall through to the
            // text engine below with the continuity note (cached state +
            // musical knowledge, never inability). Anything that is not
            // quota still surfaces as an error, exactly as before.
            if (eAudio && eAudio.isQuota) {
              try { console.warn("[jarvis] direct audio all-quota (continuity)"); } catch (e2) {}
              earTired = true;
            } else throw eAudio;
          }
        } else if (useAudioPath) {
          // Idle tick: one Lite JSON analysis for the cache only. Failures
          // (quota, silence, parse) are swallowed — the text reply below
          // answers from cache/knowledge regardless.
          idleTick = true;
          var silent = false;
          try { silent = await audioIsSilent(); } catch (eS) { silent = false; }
          if (!silent) {
            try {
              var aTxt = await C.geminiGenerate({
                systemInstruction: "", temperature: 0.1, maxTokens: 60,
                parts: [{ text: ANALYSIS_ASK }, { inlineData: { mimeType: (audioSnippetMimeType || "audio/webm").split(";")[0], data: audioSnippetBase64 } }],
                jsonSchema: ANALYSIS_SCHEMA, audioPriority: "low",
              });
              var st1 = parseAnalysis(aTxt);
              if (st1) { try { C.rememberAudioState(st1); } catch (eR) {} }
            } catch (eIdle) {
              try { console.warn("[jarvis] idle tick skipped: " + String((eIdle && eIdle.message) || eIdle).slice(0, 120)); } catch (e3) {}
            }
          }
        }
        if (!useAudioPath || earTired || idleTick) {
          var rt = C.root();
          if (!rt || !rt.generateText) throw new Error("Text engine unavailable in this build.");
          // `sys` already contains the bounded conversation and dynamic tail.
          // Verbalise from the continuity cache — cached state + musical
          // knowledge, never inability, never transcript narration.
          var instr = sys;
          if (earTired || idleTick) {
            var cb = cacheBlock();
            instr = sys + "\n\n" + continuityNote(cb);
          }
          var imgParts = [];
          if (screenBlob) imgParts.push(screenBlob);
          if (camBlob) imgParts.push(camBlob);
          if (!imgParts.length && attachBlob) imgParts.push(attachBlob);
          // The text engine accepts ONE image per call: composite watch +
          // camera (+ attached) side-by-side into a single frame.
          var oneImg = null;
          try { oneImg = await oneImageForText(imgParts); } catch (eImg) { oneImg = null; }
          var genArgs = { instruction: oneImg ? [instr, oneImg] : instr };
          var genT0 = Date.now(), genFirst = 0;
          var reply = null, genErr = null;
          for (var gi = 0; gi < 2 && !reply; gi++) {
            try {
              reply = await rt.generateText(Object.assign({}, genArgs, {
                onChunk: function (d) {
                  var t = (d && (d.textChunk || d.delta)) || "";
                  try { if (t && !genFirst) genFirst = Date.now(); } catch (e) {}
                  if (t) { fullText += t; emitter.emit(t); }
                },
              }));
            } catch (eGen) {
              genErr = eGen;
              // Retry once — but only if nothing streamed yet (a partial
              // stream cannot be taken back from the UI).
              if (gi === 0 && !genFirst) { try { await C.sleep(1200); } catch (eSl) {} }
              else break;
            }
          }
          if (!reply) {
            if (genFirst && fullText) {
              // A partial reply already streamed: keep it, say no more.
              try { emitter.flush(); } catch (eF) {}
            } else if (quotaShaped(genErr)) {
              // Absolute last resort (ears AND text engine both down): one
              // honest in-character line, spoken normally — never technical.
              try { console.warn("[jarvis] text engine unavailable (last-resort line)"); } catch (e3) {}
              fullText = "Forgive me, sir — my mind is clouded for a moment. Try that again shortly.";
              var lchunks = String(fullText).match(/[\s\S]{1,90}(?=\s|$)|[\s\S]+$/g) || [fullText];
              for (var li = 0; li < lchunks.length; li++) { emitter.emit(lchunks[li]); await C.sleep(30); }
              emitter.flush();
            } else throw genErr;
          } else {
            try { window.__jarvisLastChat = { sysChars: (typeof genArgs.instruction === "string" ? genArgs.instruction.length : -1), ttftMs: genFirst ? genFirst - genT0 : -1, totalMs: Date.now() - genT0 }; } catch (e) {}
            var final = (reply && reply.text ? reply.text : String(reply || "")).trim();
            if (final && !fullText) { fullText = final; emitter.emit(final); emitter.flush(); }
            else { emitter.flush(); if (!fullText) fullText = final; }
          }
        }
      } catch (e) {
        if (e && e.isQuota) {
          // Backend-handled quota: one graceful in-character line, spoken
          // normally through the standard emit path — never technical
          // rate-limit wording in chat. The pipeline below (image analysis,
          // UI actions, history save) runs exactly as on a normal reply.
          try { console.warn("[jarvis] audio chat quota (handled gracefully)"); } catch (e2) {}
          fullText = "Give my ears a moment, sir — my hearing needs a breath. Try that again shortly.";
          var qchunks = String(fullText).match(/[\s\S]{1,90}(?=\s|$)|[\s\S]+$/g) || [fullText];
          for (var qi = 0; qi < qchunks.length; qi++) { emitter.emit(qchunks[qi]); await C.sleep(30); }
          emitter.flush();
        } else {
          push("data: " + JSON.stringify({ error: String((e && e.message) || e).slice(0, 300) }) + "\n\n");
          try { if (C.setChatBusy) C.setChatBusy(false); } catch (e2) {}
          return;
        }
      }
      var analyzedImage = await imageAnalysisPromise;
      // Away / heightened-watch transitions: entering, clearing, appearance.
      // Legacy standby tags are ignored (migration already cleared them).
      // Deterministic guard (7.1): a model-emitted AWAY_DONE is honored ONLY
      // when THIS user message actually carries a strict return or a cancel —
      // "back to the film" alone must never clear away. An explicit strict
      // return also clears away even if the model forgot the tag.
      try {
        var awAct = null;
        try { awAct = (C.parseAwayAction ? C.parseAwayAction(fullText) : null); } catch (e) { awAct = null; }
        var msgIsReturn = false, msgIsCancel = false;
        try { msgIsReturn = !!(C.isChatAwayReturn && C.isChatAwayReturn(latestUserMsg)); } catch (e) { msgIsReturn = false; }
        try { msgIsCancel = !!(C.isAwayCancel && C.isAwayCancel(latestUserMsg)); } catch (e) { msgIsCancel = false; }
        if (awAct) {
          if (awAct.awayEnter) { try { if (C.setAway) C.setAway(awAct.awayEnter); } catch (e) {} }
          if (awAct.monEnter) { try { if (C.setMonitorBoost) C.setMonitorBoost(awAct.monEnter); } catch (e) {} }
          if (awAct.appearNote) { try { if (C.setAppearance) C.setAppearance(awAct.appearNote); } catch (e) {} }
          if (awAct.awayDone && (msgIsReturn || msgIsCancel)) { try { if (C.clearAway) C.clearAway(); } catch (e) {} }
          if (awAct.monDone) { try { if (C.clearMonitorBoost) C.clearMonitorBoost(); } catch (e) {} }
          // Retired standby HOLD/enter from older prompts: never silence.
          // A legacy enter converts to heightened watch (closest non-silent
          // meaning); a legacy DONE clears away only on strict return/cancel.
          if (awAct.legacyEnter && !awAct.monEnter && !awAct.awayEnter) {
            try { if (C.setMonitorBoost) C.setMonitorBoost(awAct.legacyEnter); } catch (e2) {}
          }
        }
        if ((msgIsReturn || msgIsCancel) && awayNow) { try { if (C.clearAway) C.clearAway(); } catch (e) {} }
        try { if (C.clearStandby) C.clearStandby(); } catch (e) {}
      } catch (e) {}
      var cleaned = C.extractUiActions(C.polishReply ? C.polishReply(fullText) : fullText);
      // Self-applied custom actions (theme/snooze/history pref): applied here
      // in-page (plus behavior-override keys); the bundle ignores unknown
      // keys. The tag itself is stripped
      // from displayed text by extractUiActions above.
      (function applyCustomActions(raw) {
        var found = null;
        try { found = C.parseUiActions ? C.parseUiActions(raw) : null; } catch (e) { found = null; }
        if (!found || !Object.keys(found).length) return;
        try { if (C.applyLocalBehaviorActions) C.applyLocalBehaviorActions(found); } catch (e) {}
      })(fullText);
      if (!cleaned.cleanedText.trim()) {
        push("data: " + JSON.stringify({ error: "J.A.R.V.I.S. received an empty upstream response. Select Retry to run this prompt again." }) + "\n\n");
        try { if (C.setChatBusy) C.setChatBusy(false); } catch (e2) {}
        return;
      }
      var done = { done: true, fullText: cleaned.cleanedText };
      if (cleaned.uiActions) done.uiActions = cleaned.uiActions;
      if (protocolSwitch) done.protocolSwitch = protocolSwitch;
      if (analyzedImage) done.analyzedImage = analyzedImage;
      push("data: " + JSON.stringify(done) + "\n\n");
      try { if (C.setChatBusy) C.setChatBusy(false); } catch (e2) {}
    });
  };
})();
