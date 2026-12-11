# JARVIS — studio port

Full port of the AI Studio J.A.R.V.I.S. applet (`j.a.r.v.i.s.zip`, archived
verbatim under `src/studio-source/` with a rename manifest in
`PORT_MANIFEST.txt`), running natively in this generator with no server.

- UI: the React studio app, prebuilt to `src/studio/app.js` (+ compiled
  `src/studio/app.css`), mounted by `index.html`. Multi-conversation sidebar,
  visual memory, hex HUD, orb, popout HUD, voice calls, screen watch.
- Backend: `src/studio/shim-*.js` answer the app's `/api/*` + `/live`
  contracts in-browser. Chat/vision/summaries run on the onboard text engine;
  TTS is our Fish Audio + ElevenLabs stack (keys from this device only);
  STT is on-device whisper-tiny; music listening uses their exact method
  (Gemini hears raw audio + rolling transcript, track-identity memory,
  song_switch/highlight discipline) via your Google key.
- Memory: guest-local (browser localStorage), exactly like the applet's
  guest mode — nothing is uploaded, Firebase stays dormant. Cloud sign-in is
  unavailable in this build (button explains why).
- Keys (Fish, ElevenLabs, Google) live only in this browser's localStorage —
  never in code. The studio error messages point at the classic panel to
  save them.
- Classic JARVIS (the hand-built page this generator had before the port) is
  preserved untouched at `src/classic-jarvis.html`, linked from a small
  `classic` corner link on the main page.

## Build numbering (user rule)

Every user-visible change batch bumps the build: 2.7, then 2.8, 2.9, 3.0, …
Tiny fixes may use a patch suffix (2.7.1). Jarvis always states the version
number only — never the date — when asked for the build. Update BOTH
constants with notes on the batch: `src/studio/shim-chat.js` (`BUILD`) and
`src/studio/shim-live.js` (`BUILD_V`/`BUILD_NOTES`). If `src/studio/app.js`
itself is patched, also bump its `?v=` query in `index.html` (HTTP cache
serves the bundle stale otherwise). Jarvis himself never bumps the build —
only we do.

Rebuild: `scratch/studio-app.js` holds the last esbuild-wasm bundle
(entry `src/studio-source/src/main.tsx`; Firebase replaced by local stubs in
`scratch/studio-stubs/`); copy it over `src/studio/app.js` after changes.
Reference extraction of the zip: `scratch/aistudio-copy/` (private).

## Monitoring + away awareness (Build 7.8 — silent standby is dead)

User rule Dec 11: Jarvis NEVER goes silent for monitoring. "Monitor the
cameras/video" means heightened attention with normal replies. "I'll be
away / stepping out" means away awareness until the MAIN user returns — a
random passerby on camera must never count as the return.

- Tags (stripped before display, like `UI_ACTION`): `[[WATCH_BOOST:{"focus":"..."}]]`
  enters heightened watch, `[[WATCH_NORMAL]]` clears it (6h expiry,
  `localStorage.jarvis_monitor_boost_v1`); `[[AWAY:{"reason":"..."}]]` enters
  away awareness, `[[AWAY_DONE]]` clears it (12h expiry,
  `localStorage.jarvis_away_v1`); `[[APPEARANCE:{"note":"..."}]]` refreshes
  the main-user mental note (`localStorage.jarvis_main_appearance_v1`).
  Legacy `[[STANDBY...]]` tags are still stripped (old history) but never
  silence: `getStandby()` always returns null after migration, and a legacy
  enter converts to a monitor boost.
- `shim-core.js` owns the helpers (`get/set/clearAway`, `get/set/clearMonitorBoost`,
  `get/setAppearance`, tag parse/strip, shared via `window.__jarvisCore`); the
  delta emitter and `extractUiActions` strip the new tags so they never flash.
- `shim-chat.js` teaches monitoring (= heightened, never silent) and away
  awareness in the static prompt, injects active away/boost/appearance lines
  in the dynamic tail, and drives transitions. Chat always replies normally.
- `shim-media.js`: while away is active, watch/camera FIRST check for the
  MAIN user's return via vision (appearance-matched; strangers never count —
  return greets and clears away), otherwise normal logic runs. Heightened
  watch halves cadence gates and adds sensitivity. Listen never silences.
  Camera may supply `appearanceNote` JSON to store the mental note silently.
- `companion.js` migration clears any legacy `jarvis_standby_v1` once; empty
  errors stay visible (no more HOLD silence to hide).
- Never mention tags/brackets/mechanics aloud; acknowledgement + awaited line
  stay in character. Identity rule: only the appearance-matched main user
  counts as returned. Return strictness (7.1): "back to the film / movie /
  show / song" is ALWAYS a topic resume, never a physical return — only an
  explicit first-person return ("I'm back", "I've returned", "I'm here",
  "I'm home", "back from ...") counts, and welcome-back greetings are
  forbidden unless away is actually active. Deterministic guards
  (`isChatAwayReturn` / `isAwayCancel`) gate `[[AWAY_DONE]]` so a bare
  "back to X" can never clear away; a strict return clears away even if the
  model forgets the tag. Visual accuracy (7.2): camera claims eating ONLY on
  visible food object + consumption in progress (hand-near-face alone is never
  eating — stay silent, no leading snack questions), plus a no-LLM backstop
  suppressing ungrounded snack claims; screen remarks must name the concrete
  on-screen moment and match the known title (no vague "intrusive entrance"
  lines), with strict screen/room source separation. Screen QA (7.3): chat
  answers ANYTHING asked about the screen from THIS frame + known title —
  broad ID trigger covers implied asks ("I love this actor", "you know who
  that is?", "who that is?"), praise-only deflection ("talented performer",
  "captivating", "haunting image" with no names) is forbidden as a who/actor
  answer, IDs give Film (if certain) + Character X played by Actor Y + one
  visual anchor (2-3 sentences, ≤50 words playback exception), uncertain
  frames describe visibly + mark uncertain. Cast-constrained ID (7.5,
  prompt-only, zero perf cost): film is LOCKED from on-screen text, actor MUST
  be from that film's credited cast (Ring Two: Watts/Rachel, Baker/Max Rourke,
  Dorfman/Aidan boy — adult man opposite Rachel is Max/Simon, never invented
  'Logan Bartholomew', never adult Aidan), age/gender elimination check,
  correction ("are you sure? / I don't think that's X", ref-gated so
  time-questions don't misfire) discards BOTH prior character+actor and
  re-derives; watch proactive path carries the same cast constraint.
  Call endpointing (7.6-7.7, user rule): a call-mode turn sends only after
  1.8s of silence after the last word — silence-gated on hot mic chunks
  (preview shim) / interim results pushing the deadline + 1800ms final wait
  (saved server). Untranscribed audio forces transcribe-then-recheck, busy
  transcriber reschedules, and a silence-triggered transcribe (~900ms after
  speech stops) pulls the tail in without waiting for the 4s poll tick.
  Fixes "Activate ..." / "pre billy protocol" splits and stops message
  queueing from split turns. Transcription hygiene (7.7, preview shim):
  silence windows skip whisper (energy pre-check), repetition loops
  ("Particati x3") are dropped as noise, and "belief"/"billie" is
  normalized to "billy" inside "protocol" utterances only — so "Activate
  pre billy protocol" arrives as one clean turn. Fewer split turns =
  fewer generations, plus skipped whisper windows, so zero extra cost.
  Call speed (7.8, same rules kept): the preview voice path streams the
  reply and starts sentence-1 voice synthesis the moment its boundary
  streams in (confirmed against the final text before playing; mismatch or
  no-stream engines fall back exactly as before), then synthesizes the rest
  in parallel while playing strictly in order — first audio lands as early
  as physically possible. The saved server path already streams this way;
  the 1.8s silence rule is untouched.
  ONE-SIR CAP (7.8, all surfaces — chat, call, watch/listen, saved
  server): 1-2 sentence replies carry "sir" at most ONCE total, never in
  consecutive sentences; a second "sir" only ever fits 3+ sentence
  replies, or urgent/important/bad-news moments, at Jarvis's discretion
  (length, activity, importance). Watch remarks stay one sentence.
  Call transcript fade (7.8): Jarvis's words in the live-call transcript
  wipe-fade-appear as streamed text grows (companion class restart,
  scoped to that list only, honors reduced-motion) — no bundle rebuild,
  no extra cost.
  Screen POV lock (7.9, reverted in 7.10 per user feedback — absolute
  third-person was wrong for real gameplay; the deterministic non-gaming
  backstop was removed with it).
  Screen source/window check (7.10, prompt-only, zero extra cost): browser JS
  cannot list exe names, so Jarvis checks what IS available — the OS
  share-track label captured at share start (often the shared tab/window
  title, e.g. a Firefox tab playing a named film or a game window), the
  visible browser/app chrome in the frame (tab titles, URL bar, site nav,
  player controls, game menus/HUD), and the known media title. Streaming /
  film sources lock movie/video (never gaming, no gaming lexicon); a real
  game window/HUD locks gaming. POV is source-aware: in gaming the player IS
  the user so second-person is correct ("You're gearing up…", "Watch out…");
  in film/show/video the people on screen are characters (third-person about
  them, "you" means the viewer). Chat screen answers use the same check.
  No-tic diction (7.11, all surfaces): prompts explicitly forbid leaning on
  an "A rather ..." / "Rather ..." formula or any stock opener, and the watch
  negative example that primed it ("a rather intrusive way...") was reworded —
  variety every reply, never a formula.
  Call transcript fade + call text input (7.11, companion-only, no bundle
  rebuild): the 7.8 whole-bubble wipe restarted on every streamed chunk, so
  call messages flickered instead of fading — each turn (both roles) now
  fades ONCE on mount with the same 550ms wipe timing and never restarts,
  including the homepage inline live turns, and played chat word-spans are
  never touched. The PiP call window is covered too (same-origin document).
  The call footer has no text field, so nothing typed could ever appear in
  call mode — a HUD-styled input bar is appended to the call UI (main doc
  and/or PiP) that sends text through the captured live bridge, echoed as a
  visible "You" turn with the same fade. True voice-synced word reveal like
  normal read-aloud needs a bundle rebuild, which is blocked: the checked-in
  Popout removed (7.12, user request — the popout path errors): the feature is gone entirely; its button stays visible but greyed with "Pop-out not available yet" on hover, and clicks never reach the app (capture-phase kill, re-applied each drive).
  Tic scrub (7.13, user screenshot: two consecutive "A rather ..." chat replies): prompt bans alone did not hold, so a deterministic zero-cost scrub now strips the "A rather ..."/"Rather ..." opener formula at reply start + sentence boundaries on ALL surfaces — chat display stream (opener held until decidable) + stored history (breaks the copy-own-opener loop), live voice (early first-sentence synth + final text + history), every media reaction source (watch/screen, listen, camera, away-return). "Rather than" and mid-sentence "rather" untouched. Prompts additionally ban same-first-three-words consecutive openers.
  Face-frequency (7.14, user screenshot: three consecutive face/expression remarks instead of engaging content): static FACE/EXPRESSION DISCIPLINE on chat + live (remark on face only on visible change/direct relevance, never twice running; answer content, never substitute a face remark), dynamic FACE FATIGUE line in the chat tail whenever either of the last two assistant replies remarked on the face (prompt-only, uncached tail), deterministic no-two-in-a-row face guard in isWatchRepeat covering all proactive reactions, and a FACE FREQUENCY clause in the camera prompt.
  One-sir cap (7.15, user screenshot: "Harrowing sight, sir. Toxing scene, it seems, sir." — two sirs in a two-sentence reply): deterministic `scrubSirCap` in core, applied via `polishReply` (tic scrub + sir cap) to every finalized reply — chat display/history (the bundle replaces streamed text with done.fullText, so finalize covers display), live voice (early first-sentence synth + final text + history), all media reactions. Keeps the first sir, drops later ones with punctuation cleanup. Replies of 3+ sentences left to model judgment; "sirs" untouched.
  source predates the shipped call UI, so rebuilding would regress it.
  Perf (7.2): watch/camera
  ticks never stack (in-flight ticks return silence instantly), companion DOM
  drives are throttled to ~1.2s, cam capture stays ≤960px/2s — monitoring
  adds no extra vision calls, only lower gates.

## Context-aware replies (never repeat)

Chat (`shim-chat.js` static prompt) checks its last 1-2 replies in the
Conversation and never restates/paraphrases them — different words, same
observation still count as a repeat. Proactive watch (`shim-media.js`)
adds the same semantic rule to every vision prompt plus a zero-cost JS
backstop `isWatchRepeat()` (token Jaccard + state/target clusters, new
concrete events always pass). No extra model calls, no cache churn, no
bundle change: suppressed ticks simply return `shouldReact:false`.
