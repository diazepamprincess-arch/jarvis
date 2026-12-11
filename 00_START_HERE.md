# J.A.R.V.I.S. → Google AI Studio: PORT MISSION (start here)

You are porting a complete, working voice-and-vision AI companion ("J.A.R.V.I.S.",
build 7.15) from Perchance to Google AI Studio / a Gemini-backed web app.
Everything you need is in this zip:

- `app-source/` — the complete original sources (verbatim, build 7.15):
  `index.html`, `main.pjs`, and the full `src/` tree (all behavior lives in
  `src/studio/*.js`; `src/README.md` is the original developer log).
- `METHODS_TTS_STT_BENCHMARK.md` — **mandatory reading**: every TTS, STT, and
  model-chain method used, with exact endpoints/params, plus the benchmark
  protocol you MUST run.
- `ARCHITECTURE.md` — routes, files, prompt layout, deterministic guards, key
  storage, and UI contracts.

## Your two non-negotiable mandates

1. **BENCHMARK EVERY TTS/STT METHOD FIRST.** `METHODS_TTS_STT_BENCHMARK.md`
   logs every speech method in the system (Fish Audio, ElevenLabs, Gemini TTS
   variants for voice output; on-device whisper-tiny + Gemini audio models for
   hearing). Test EACH ONE yourself with the same text/clip: measure
   time-to-first-audio and total latency (5 runs each), and score accuracy
   (STT: word-error against a known script; TTS: naturalness, no skipped
   words). Then wire the WINNER as the default with the same chain-fallback
   shape the original uses (fastest first, next on failure/quota). Do not pick
   by reputation — pick by your measurements. Re-run the benchmark whenever a
   provider changes models.
2. **PRESERVE ALL BEHAVIOR RULES.** The `ARCHITECTURE.md` rules (addressing,
   diction, anti-repeat, endpointing, grounding, POV, guards) are the product.
   Port each as stated — several are deterministic post-processing functions
   (`polishReply`, `isWatchRepeat`, face/fatigue guards) that must survive the
   port verbatim in spirit.

## Suggested port shape (adapt as you see fit)

- Replace the Perchance `generateText` plugin with Gemini `generateContent`
  streaming (SSE) using the SAME prompt assembly (static prefix → conversation
  → dynamic tail). Keep that order: it exists for prompt-cache efficiency.
- Replace `getUserMedia`/screen-share capture 1:1 in the browser; send frames
  as `inlineData` exactly as the shims do (JPEG, ≤960px, ≤2s cadence).
- Reimplement the `/api/*` routes as your backend endpoints (or in-app async
  functions) keeping request/response shapes in `ARCHITECTURE.md`, so the UI
  logic ports cleanly.
- Keys (`jarvis_fish_key`, `jarvis_eleven_key`, `jarvis_google_key`) stay
  user-supplied in Settings — never hardcode, never log.
- The prebuilt UI bundle (`app-source/src/studio/app.js`) is minified: do NOT
  try to port it line-by-line. Rebuild the UI fresh against the route
  contracts; port the *shim* logic (plain readable JS) as your backend.

## What "done" looks like

- [ ] Benchmark table for every TTS and STT method (latency + accuracy, winner chosen by data).
- [ ] Chat with streaming replies, voice calls with 1.8s endpointing, screen + camera awareness.
- [ ] All deterministic guards ported (`polishReply` incl. tic strip + one-sir cap, repeat/face/eating/POV guards).
- [ ] No Perchance-isms remain in the UI path (`[brackets]`, `$meta`, plugin imports gone; Gemini API throughout).
