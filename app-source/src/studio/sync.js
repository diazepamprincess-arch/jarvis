// Device sync without Google: passphrase-encrypted backup in a public editable
// file. The server only ever sees ciphertext; the passphrase never leaves the
// browser. API keys are deliberately NEVER synced (re-enter per device).
// Also hides the dead "Sign in with Google to Sync" button (Firebase was
// stubbed local-only — that button can never work).
(function () {
  "use strict";

  // Everything synced (conversations, voices, images, prefs, models) —
  // secrets (…_key) stay on this device.
  var SYNC_KEYS = [
    "resonance_guest_convs_v1", "resonance_guest_msgs_v1",
    "resonance_guest_voices_v1", "jarvis_guest_images_v1",
    "jarvis_ui_prefs_v1", "jarvis_provider", "jarvis_model",
    "jarvis_listen_mic", "jarvis_muted", "jarvis_listen_gain",
    "jarvis_voice_mode", "jarvis_transcribe", "jarvis_volume",
    "jarvis_primary_volume_v1", "jarvis_secondary_volume_v1",
    "jarvis_voice_provider_v1", "jarvis_fish_voice", "jarvis_eleven_voice",
    "jarvis_fish_model", "jarvis_eleven_model", "jarvis_app_icon",
    "jarvis_user_overrides_v1",
    "resonance_fish_jarvis_default_v1",
    "jarvis_call_mic", "jarvis_theme_hue", "jarvis_watch_mode", "jarvis_fresh_chat",
    "jarvis_sfx_on", "jarvis_sfx_vol", "jarvis_drone_on", "jarvis_drone_unlocked",
    "jarvis_ui_snapshot_v1", "jarvis_history_asked", "jarvis_history_offered",
    "jarvis_history_offer_turns", "jarvis_welcomed_v1", "jarvis_session_log_v1",
    "jarvis_cleared_memory_v1",
  ];
  var LS_EDITKEY = "jarvis_sync_editkey";
  var MAX_BYTES = 4500000;

  function te(s) { return new TextEncoder().encode(s); }
  function b64e(bytes) {
    var s = "";
    for (var i = 0; i < bytes.length; i += 8192) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return btoa(s);
  }
  function b64d(s) {
    var bin = atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function hex(bytes) {
    return Array.prototype.map.call(bytes, function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
  }
  async function sha256hex(s) {
    var d = await crypto.subtle.digest("SHA-256", te(s));
    return hex(new Uint8Array(d));
  }
  async function deriveKey(pw, salt) {
    var base = await crypto.subtle.importKey("raw", te(pw), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: salt, iterations: 120000, hash: "SHA-256" },
      base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  async function slotFor(pw) {
    return "jarvis-sync-" + (await sha256hex("jarvis-sync-v1:" + pw)).slice(0, 32);
  }
  async function encrypt(pw, obj) {
    var salt = crypto.getRandomValues(new Uint8Array(16));
    var iv = crypto.getRandomValues(new Uint8Array(12));
    var key = await deriveKey(pw, salt);
    var ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, key, te(JSON.stringify(obj))));
    return JSON.stringify({ v: 1, salt: b64e(salt), iv: b64e(iv), data: b64e(ct) });
  }
  async function decrypt(pw, payload) {
    var o = JSON.parse(payload);
    if (!o || o.v !== 1) throw new Error("bad slot data");
    var key = await deriveKey(pw, b64d(o.salt));
    var pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64d(o.iv) }, key, b64d(o.data));
    return JSON.parse(new TextDecoder().decode(pt));
  }

  function collect() {
    var out = {};
    SYNC_KEYS.forEach(function (k) {
      try { var v = localStorage.getItem(k); if (v !== null) out[k] = v; } catch (e) {}
    });
    return out;
  }
  function sizeOf(o) { return JSON.stringify(o).length; }

  async function push(pw, status) {
    var up = window.root && window.root.uploadPlugin;
    if (!up || !up.editable) throw new Error("upload plugin unavailable");
    var data = collect();
    var editKey = null;
    try { editKey = localStorage.getItem(LS_EDITKEY); } catch (e) {}
    var body = await encrypt(pw, { editKey: editKey, keys: data });
    if (body.length > MAX_BYTES) throw new Error("backup too large (" + Math.round(body.length / 1048576) + "MB). Remove remembered images and retry.");
    var slot = await slotFor(pw);
    status("Uploading " + Math.round(body.length / 1024) + "KB…");
    var res;
    try {
      res = editKey
        ? await up.editable.set(slot, body, { editKey: editKey })
        : await up.editable.set(slot, body);
    } catch (e) {
      // Name taken by another device: pull once to adopt its editKey, then retry.
      if (!editKey && /auth|permission|forbidden|edit/i.test(String((e && e.message) || e))) {
        status("Joining existing sync…");
        var cur = await up.editable.get(slot);
        if (!cur) throw new Error("sync slot unreadable");
        var dec = await decrypt(pw, cur);
        if (dec && dec.editKey) {
          try { localStorage.setItem(LS_EDITKEY, dec.editKey); } catch (e2) {}
          res = await up.editable.set(slot, body, { editKey: dec.editKey });
        } else throw new Error("existing sync has no shared key — push from the first device again");
      } else throw e;
    }
    if (res && res.editKey) { try { localStorage.setItem(LS_EDITKEY, res.editKey); } catch (e) {} }
    if (res && res.superseded) throw new Error("upload superseded, try again");
    if (res && res.error) throw new Error(res.error);
    return slot;
  }

  async function pull(pw, status) {
    var up = window.root && window.root.uploadPlugin;
    if (!up || !up.editable) throw new Error("upload plugin unavailable");
    var slot = await slotFor(pw);
    status("Downloading…");
    var cur = await up.editable.get(slot);
    if (!cur) throw new Error("no sync found for that passphrase");
    var dec = await decrypt(pw, cur);
    if (!dec || !dec.keys) throw new Error("wrong passphrase or corrupt backup");
    if (dec.editKey) { try { localStorage.setItem(LS_EDITKEY, dec.editKey); } catch (e) {} }
    var n = 0;
    Object.keys(dec.keys).forEach(function (k) {
      if (SYNC_KEYS.indexOf(k) === -1) return;
      try { localStorage.setItem(k, dec.keys[k]); n++; } catch (e) {}
    });
    return n;
  }

  // ---------- settings UI ----------
  function hideGoogleButtons() {
    var btns = document.querySelectorAll("button");
    for (var i = 0; i < btns.length; i++) {
      var t = (btns[i].textContent || "");
      if (/sign in with google|sync via google/i.test(t)) {
        btns[i].style.display = "none";
        ensurePanel(btns[i]);
      }
    }
    // Preemptive: never show raw credential fields anywhere in settings.
    var inputs = document.querySelectorAll("input");
    for (var j = 0; j < inputs.length; j++) {
      var inp = inputs[j];
      if (inp.hasAttribute("data-s-pass") || inp.hasAttribute("data-s-fresh")) continue;
      var hay = ((inp.placeholder || "") + " " + (inp.getAttribute("aria-label") || "")).toLowerCase();
      if (inp.type === "password" || /api[_-]?key|secret|token/.test(hay)) inp.style.display = "none";
    }
  }
  var panelBuiltFor = null;
  function ensurePanel(googleBtn) {
    var host = googleBtn.parentElement;
    if (!host || panelBuiltFor === host) return;
    if (host.querySelector("[data-jarvis-sync]")) { panelBuiltFor = host; return; }
    panelBuiltFor = host;
    var box = document.createElement("div");
    box.setAttribute("data-jarvis-sync", "1");
    box.style.cssText = "margin-top:10px;padding:10px;border:1px solid rgba(46,230,214,.25);border-radius:8px;background:rgba(2,12,18,.6);";
    box.innerHTML =
      '<div style="font-size:11px;letter-spacing:.18em;color:#2EE6D6;margin-bottom:8px;">DEVICE SYNC (NO GOOGLE)</div>' +
      '<input data-s-pass type="password" placeholder="Sync passphrase (same on all devices)" autocomplete="off" ' +
      'style="width:100%;box-sizing:border-box;background:#01070c;border:1px solid rgba(141,184,196,.3);border-radius:6px;color:#E6FBF9;font-size:13px;padding:8px;margin-bottom:8px;outline:none;"/>' +
      '<div style="display:flex;gap:8px;">' +
      '<button data-s-push style="flex:1;padding:8px;font-size:12px;background:rgba(46,230,214,.12);color:#2EE6D6;border:1px solid rgba(46,230,214,.4);border-radius:6px;cursor:pointer;">Push this device</button>' +
      '<button data-s-pull style="flex:1;padding:8px;font-size:12px;background:transparent;color:#8DB8C4;border:1px solid rgba(141,184,196,.35);border-radius:6px;cursor:pointer;">Pull to this device</button>' +
      "</div>" +
      '<div data-s-status style="font-size:11px;color:#8DB8C4;margin-top:8px;min-height:14px;">Conversations, voices, prefs sync. Private items stay on this device. Private items stay on this device.</div>' +
      '<label style="display:flex;align-items:center;gap:8px;font-size:12px;color:#8DB8C4;margin-top:10px;cursor:pointer;"><input data-s-fresh type="checkbox" style="accent-color:#2EE6D6;"' + (function(){ try { return localStorage.getItem("jarvis_fresh_chat")==="1" ? " checked" : ""; } catch(e){ return ""; } })() + '/> Fresh chat on every refresh</label>';
    host.appendChild(box);
    var pass = box.querySelector("[data-s-pass]");
    var st = box.querySelector("[data-s-status]");
    function status(m) { st.textContent = m; }
    var fresh = box.querySelector("[data-s-fresh]");
    if (fresh) fresh.addEventListener("change", function () {
      try { localStorage.setItem("jarvis_fresh_chat", fresh.checked ? "1" : "0"); } catch (e) {}
      status(fresh.checked ? "Fresh chat on: every refresh starts clean." : "History kept: conversations return after refresh.");
    });
    box.querySelector("[data-s-push]").addEventListener("click", async function () {
      var pw = (pass.value || "").trim();
      if (pw.length < 4) { status("Passphrase needs at least 4 characters."); return; }
      status("Working…");
      try {
        await push(pw, status);
        status("Pushed. Enter the same passphrase on your other device and Pull.");
      } catch (e) { status("Push failed: " + String((e && e.message) || e).slice(0, 140)); }
    });
    box.querySelector("[data-s-pull]").addEventListener("click", async function () {
      var pw = (pass.value || "").trim();
      if (!pw) { status("Enter your sync passphrase first."); return; }
      status("Working…");
      try {
        var n = await pull(pw, status);
        status("Pulled " + n + " items. Reloading…");
        setTimeout(function () { try { location.reload(); } catch (e) {} }, 900);
      } catch (e) { status("Pull failed: " + String((e && e.message) || e).slice(0, 140)); }
    });
  }

  new MutationObserver(hideGoogleButtons).observe(document.documentElement, { childList: true, subtree: true });
  hideGoogleButtons();
})();
