# ARCHITECTURE — what the code does (port all of it)

Original: a Perchance generator. Perchance specifics (`main.pjs` plugin imports,
`[bracket]` templating, `$meta`) are THIN — all behavior is in `app-source/`.
`app-source/src/studio/app.js` is the minified prebuilt UI: rebuild the UI fresh,
do not port it line-by-line.

## 1. File roles (`app-source/src/studio/`)

| File | Role (port as) |
|---|---|
| `shim-core.js` | Foundation: key storage, Gemini REST helpers (`geminiGenerate`, `geminiTts`), audio chain + cooldowns, whisper loader, 16 kHz decode, SSE/delta utilities, ALL deterministic text guards (`scrubTic`, `scrubSirCap`, `polishReply`, UI-action tag parsing/stripping, away/monitor/appearance state, overrides). Port first. |
| `shim-chat.js` | `POST /api/chat` (SSE: `delta` events + final `done` with `fullText`): prompt assembly, vision frames, audio clips, deterministic return/monitor/appearance handling, reply finalize (`polishReply` → strip tags → history). |
| `shim-voice.js` | `POST /api/tts` (Fish → Eleven → Gemini-spare), `/api/integrations/fish/probe`, `POST /api/transcribe` (whisper-tiny). |
| `shim-media.js` | `POST /api/watch/react` (screen), `/api/watch/identify-media`, `/api/listen/react` (music), camera react; cadence gates; ALL proactive guards (repeat, face, eating, billy, POV/lexicon, source-window check). |
| `shim-live.js` | Voice-call session (`/live` socket): 1.8 s endpointing, bridge capture, early first-sentence TTS, per-sentence transcript+audio, call etiquette, typed-text-in-call. |
| `companion.js` | DOM layer: mount-once fade-in for call transcript turns, call text-input bar, UI grey-out/kill patterns, throttled DOM drives (≤1.2 s). Rebuild equivalents in your UI. |
| `scroll-follow.js`, `sync.js`, `vault.js`, `call-stability.js`, `sfx.js` | Chat scroll UX, state sync, owner vault, call-watchdog, UI sounds. Port as needed. |
| `index.html` (root) | Page shell + script load order (core → chat → voice → media → live → UI layers). |
| `main.pjs` (root) | Only `$meta` + plugin imports (`ai-text-plugin`, `super-fetch-plugin`, `kv-plugin`, `upload-plugin`, `server-plugin`). Replace with direct APIs. |
| `src/README.md` | Original build log (7.0–7.15): every rule's rationale + what broke before. Read fully. |

## 2. Backend route contracts (keep these shapes)

- `POST /api/chat` → SSE `data: {delta}`… then `data: {done:true, fullText, uiActions?, protocolSwitch?, analyzedImage?}`. **Display contract: final `fullText` REPLACES accumulated deltas.**
- `POST /api/tts` `{text, cloningMode, geminiVoiceId, prebuiltVoiceId}` → `{audioBase64, mimeType, provider, latencyMs}`.
- `POST /api/transcribe` `{audioBase64, mimeType}` → `{text}` (empty string = heard nothing).
- `POST /api/watch/react` `{screenFrameBase64?, frameBase64?, recentObservations[], personaPrompt, voiceName, companionMode, mediaName, musicState, heardAudio…}` → `{detectedMode, mediaName, isCrazyMoment, gameEvent, audioPhase, shouldReact, reaction}`.
- `POST /api/listen/react` `{transcript, audioSnippetBase64, …}` → `{mediaName, audioPhase, shouldReact, reaction}`.
- `POST /api/watch/identify-media`, `POST /api/memory/summarize`, fish probe, voices catalog/status — mirror from code.
- Voice call: socket with `{type:"inputTranscript"|"outputTranscript"|"turnComplete"|"speak_reaction"|"text"…}`, PCM-24k audio frames ordered, 1.8 s silence endpointing.

## 3. Frames & audio capture (browser side, keep numbers)

- Screen share + webcam via capture APIs; JPEG frames; camera path ≤960 px / 2 s cadence.
- Screen-first + camera dual frames (side-by-side single image or two images; ONE image per text call — composite watch+camera+attached into one frame).
- Mic: `getUserMedia` → `MediaRecorder` → base64 webm windows; rolling transcript windows for the listen path.

## 4. Prompt architecture (keep EXACTLY — it is a caching design)

1. **Static prefix** (identical every call: persona, etiquette, rules, build identity — ONE build line is the single source of truth, never recite unless asked).
2. **Conversation** (bounded tail ~8000 chars; older turns live in a carried memory summary).
3. **Dynamic tail** (everything that varies: clock, memories, screen/camera/audio context lines, away/monitor/appearance lines, ID/screen-QA lines, fatigue lines). Task instruction ("Reply as JARVIS now") comes LAST.
- Vision/music calls additionally: source-window check (share label + visible chrome + known title), POV rule (gaming = second-person, film = third-person), lexicon lock, cast-constrained ID with elimination + correction-discards-prior-guess.

## 5. Deterministic guards (port verbatim in spirit — zero extra model calls)

- `polishReply` = tic-strip (`A rather…`/`Rather…` at start + sentence boundaries; `rather than` + mid-sentence `rather` preserved) + one-sir cap (1–2 sentence replies keep ONE `sir`; 3+ untouched; `sirs` untouched).
- Streaming: hold reply opener until decidable; final `fullText` replaces deltas (re-apply polish there).
- Anti-repeat: paraphrases count (`tense/on edge/captivated…` = same remark); new concrete events always pass.
- Face-frequency: no face/expression remark twice running (proactive) + fatigue line (chat) + change-or-relevance only.
- Eating claims: require visible food object AND consumption in frame, else silence.
- Away: strict first-person return only (`I'm back…`); bare topic resumes (`back to the film`) never count; strangers never count (appearance-note matched).
- Monitoring orders: heightened attention, NEVER silence.
- billy/bong: occasional single dry aside max, fatigue-guarded, never preachy.
- Greeting: absolute first-ever visit gets the fixed classic intro once; existing sessions unchanged.

## 6. Voice & persona specifics

- `sayOlof` text normalization before every TTS; chat TTS reads finalized (post-polish) text.
- Call flow: transcript-first per sentence, parallel synth, strict order, early sentence-1 start, 1.8 s endpointing, transcription hygiene (noise skip, anti-hallucination, junk filter), typed text in call echoes as a visible You-turn then runs the voice turn.
- Transcript turns fade in once on mount (550 ms wipe), never restart while streaming; `prefers-reduced-motion` honored.
- Form of address: `sir` only, roughly every 2nd–4th sentence, sentence-final; `Sir,…` sentence-initial reserved for urgent/shocking; one-sir cap enforced.

## 7. Keys & storage (user-supplied, never hardcoded/logged)

`jarvis_fish_key`, `jarvis_eleven_key`, `jarvis_google_key`; model picks
`jarvis_fish_model`, `jarvis_eleven_model`, `jarvis_audio_pinned` (+ sticky idx,
cooldowns `jarvis_ac_*`); appearance `jarvis_appearance*`; monitors/snoozes as in code.
Persist per-user (your IndexedDB/localStorage equivalent of the original `kv`).

## 8. Known constraints carried over

- Never rebuild the UI bundle from `src/studio-source/` (stale, predates the call UI) — it is NOT in this zip for that reason.
- No new polling/intervals beyond what exists; perf budget: no extra model calls for any guard.
