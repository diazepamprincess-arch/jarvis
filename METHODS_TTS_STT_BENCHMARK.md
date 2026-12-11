# METHODS INVENTORY — TTS / STT / generation (benchmark ALL of these)

> Porting-AI instruction: implement every method below, then run the benchmark
> protocol in §4 and let the NUMBERS choose the default chain. Provider model
> names change often — re-check availability with a ListModels-style call and
> re-run the benchmark when anything changes.

## 1. TTS METHOD A — Fish Audio (original: primary voice)

- Endpoint: `POST https://api.fish.audio/v1/tts`
- Headers: `Authorization: Bearer <JARVIS_FISH_KEY>`, `Content-Type: application/json`,
  plus a `model` header carrying the model name.
- Body: `{ "text": "<cleaned text>", "reference_id": "<voice ref id>", "format": "mp3", "sample_rate": 44100 }`
- Models (user-pickable, stored as `jarvis_fish_model`): `s2.1-pro-free` (default),
  `s3-pro`, `s2.1-pro`, `s1`, `speech-1.6`, `speech-1.5`.
- Reference voice ids: ids look like `fish:<model>:<ref>` or `fish:<ref>`; default ref
  `14129c3e320149449d6bada6862f7338` (a male voice matching the butler persona).
- Timeouts: 45 s normal calls; 4.5 s for the speed probe.
- Speed probe: send text `"Ready."` through the default voice/model; `fast = latencyMs < 3500`.
- Errors: HTTP 401/403 (bad key) must surface distinctly from other failures.
- Text prep before sending: strip `[*_`#>-]`, collapse whitespace, apply the
  `sayOlof` vocal-processor normalization (see `ARCHITECTURE.md` §6).
- Original code: `app-source/src/studio/shim-voice.js` → `fishTTS()`, probe route, `__jarvisFishTTS`.

## 2. TTS METHOD B — ElevenLabs (original: secondary voice)

- Endpoint: `POST https://api.elevenlabs.io/v1/text-to-speech/{voiceId}/stream?output_format={fmt}`
- Headers: `xi-api-key: <JARVIS_ELEVEN_KEY>`, `Content-Type: application/json`,
  `Accept: application/octet-stream` for `pcm_24000`, else `audio/mpeg`.
- Body: `{ "text", "model_id", "voice_settings": { "stability": 0.5, "similarity_boost": 0.75, "style": 0.2, "use_speaker_boost": true } }`
- Models (user-pickable, stored as `jarvis_eleven_model`): `eleven_v3`,
  `eleven_multilingual_v2`, `eleven_turbo_v2_5` (default — legacy `eleven_flash_*`
  picks are auto-upgraded to this), `eleven_flash_v2_5`.
- Default voice id: `zokyVsfZ76Z3XVekrB73`.
- Formats: `mp3_44100_128` for chat playback; `pcm_24000` for live-call streaming.
- Timeout: 25 s.
- Original code: `app-source/src/studio/shim-voice.js` → `elevenTTS()`, `__jarvisElevenTTS`.

## 3. TTS METHOD C — Gemini native TTS (original: spare/built-in voice)

- Endpoint: `POST https://generativelanguage.googleapis.com/v1beta/models/{MODEL}:generateContent?key=<JARVIS_GOOGLE_KEY>`
- Body: `{ "contents": [{ "role": "user", "parts": [{ "text": "<text>" }] }], "generationConfig": { "responseModalities": ["AUDIO"], "speechConfig": { "voiceConfig": { "prebuiltVoiceConfig": { "voiceName": "<VOICE>" } } } } }`
  (custom cloned voices use `"voiceConfig": { "voice": "<voice id>" }` instead).
- Model chain (try in order, next on failure): `gemini-3.8-flash-tts`,
  `gemini-3.8-flash-lite-tts`, `gemini-2.5-flash-preview-tts`, `gemini-3.1-flash-tts-preview`.
  Default voice: `Kore`. Quota rule: one model's 429 tries the next; two 429s in a
  row stops with a graceful "needs a breath" line (never a technical error in voice).
- Audio out: `candidates[0].content.parts[0].inlineData.data` (base64 wav).
- Live-call direct fallback also uses `gemini-2.5-flash-preview-tts` with `Kore`.
- Original code: `shim-core.js` → `geminiTts()` (+ `GEMINI_TTS_MODELS`), `shim-voice.js` spare path, `shim-live.js` → `geminiSpeak()`.

## 4. TTS BENCHMARK PROTOCOL (mandatory)

For EACH of methods A/B/C (and each model variant you can access):
1. Same 5 test texts (short greeting, 2-sentence reply, film remark, urgent line, long paragraph).
2. Measure per run: **time-to-first-audio-byte** and **total completion ms**. Report median of 5.
3. Accuracy/quality: all words present in order, no truncation, natural cadence for the butler persona.
4. Failure behavior: invalid key, quota/429, timeout — record what each returns.
5. Winner = lowest median TTFA with zero word errors; wire as default, keep the
   other two as ordered fallbacks (primary → secondary → spare), exactly like the
   original chain. Expose per-processor model dropdowns (Settings) like the original.

Live-call extra: per-sentence parallel synthesis with strict in-order playback;
start sentence-1 synthesis the moment its boundary streams in (first `[.!?]`
with ≥16 chars); transcript each sentence BEFORE its audio plays. Keep this
plumbing regardless of which TTS wins.

## 5. STT / HEARING METHOD 1 — on-device whisper-tiny (original: transcription endpoint)

- Runtime: `@huggingface/transformers` from esm.sh, fallback `@xenova/transformers`;
  `pipeline("automatic-speech-recognition", "Xenova/whisper-tiny.en", { dtype: "q8", device: "wasm" })`,
  fallback without options. Load lazily once, cache the pipe.
- Input: base64 audio → decode → resample to **16 kHz mono** (`OfflineAudioContext(1, len, 16000)`); reject <1 s.
- Scheduling: latest-wins single-flight — one inference at a time, at most ONE queued
  (always the newest window); superseded windows resolve empty immediately.
- Junk filter (return empty): `""`, `you`, `thank you`, `thanks`, `thanks for watching`,
  `[music]`, `[silence]`, `[blank_audio]`, anything ≤3 chars (case-insensitive, trailing `.… ` stripped).
- Output cap: 500 chars.
- Original code: `shim-core.js` → `whisper()`, `decodeTo16k()`; `shim-voice.js` → `/api/transcribe`.

## 6. STT / HEARING METHOD 2 — Gemini audio-understanding chain (original: live listening)

- Same `generateContent` endpoint as §3 with audio `inlineData` + text prompt parts.
- Model chain (try in order, next on failure/quota): `gemini-3.8-flash`, `gemini-3.6-flash`,
  `gemini-4-hydrogen`, `gemini-3.5-flash-lite`, `gemini-3.1-flash-lite`, `gemini-2.5-flash-lite`.
- Speed settings: `thinkingConfig: { thinkingBudget: 0 }` for latency; if a model
  rejects the field, retry once without it.
- Sticky failover: remember the working model index (original: localStorage
  `jarvis_audio_model_idx`) and start there next turn; advance on success. Optional
  manual pin (one model id, validated against the chain).
- Cooldowns: 429 → park model 65 s; a 429 immediately after cooldown → park 2 h
  (daily pool empty); 404/retired id → park 2 h at once; success clears. Never probe parked models.
- Quota rule: one consecutive 429 tries the next model; two in a row → graceful
  in-character "needs a breath" line, never a technical error.
- State continuity: cache the last successful analysis (memory + storage) so a
  throttled burst answers from the last known state instead of failing.
- Manual A/B hook (port it): a one-off function that runs the SAME clip through two
  models back-to-back (~5 s apart) and reports ms + verdict text each (original:
  `__jarvisBenchAudio`, compared `gemini-3.5-flash` vs `gemini-omni-1.2-flash`).
- Original code: `shim-core.js` → `geminiGenerate()`, `audioModelOrder()`, cooldown fns; `shim-live.js` live loop.

## 7. STT BENCHMARK PROTOCOL (mandatory)

For EACH of method 1 (whisper-tiny, + try larger local variants if the device allows)
and method 2 (each chain model):
1. Same 5 clips: clean speech, noisy room, music + speech, short command, 10 s ramble.
2. Measure: transcription latency (median of 5) + word-error-rate vs the known script.
3. Record failure modes (606/quota/empty returns) and how gracefully the app continues.
4. Winner = lowest WER, latency as tiebreak; keep the runner-up as automatic fallback.

## 8. TEXT GENERATION (the brain — same benchmark discipline)

- Original: Perchance `ai-text-plugin` `generateText({ instruction, onChunk })` with
  streaming deltas + `fullTextSoFar`, SSE re-emit, `superFetch` for page scraping,
  `kv` (per-user key/value persistence), `upload-plugin` (editable text files).
- Port: Gemini `generateContent` with `streamSSE`; `fetch` direct; `localStorage`/
  IndexedDB for persistence. Keep the prompt assembly EXACT (static prefix →
  conversation → dynamic tail; see `ARCHITECTURE.md` §4) and all deterministic guards.
- Also benchmark the text models you have access to (flash vs pro vs lite tiers):
  TTFT + total for a standard 2-sentence reply, 5 runs each. Cheapest-fastest that
  obeys the rules wins the default slot.
