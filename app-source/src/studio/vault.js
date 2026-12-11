// Owner voice vault v2 (client): hidden until the exact settings passphrase is
// said to Jarvis (and nothing else); seeding stays owner-only; the sealed
// keys serve EVERY browser so voice works with zero setup (fresh devices,
// incognito included). Keys live only in server state + each device's own
// localStorage — never in code, files, URLs, or caches.
// NOTE (honest): the passphrase only hides the panel from casual eyes — it is
// in this shipped file, so anyone reading source learns it. The real lock on
// seeding is proveDev (checked server-side, cannot be faked). And sharing
// means any technical visitor can read their own browser's copy — inherent
// to zero-setup sharing, not a leak.
(function () {
  "use strict";

  // Vault slot -> this device's localStorage key.
  var LS_MAP = {
    primary_key: "jarvis_fish_key",
    secondary_key: "jarvis_eleven_key",
    listening_key: "jarvis_google_key",
    songid_key: "jarvis_audd_key",
    primary_voice: "jarvis_fish_voice",
    secondary_voice: "jarvis_eleven_voice",
  };
  var SLOT_NAMES = {
    primary_key: "Primary key", secondary_key: "Secondary key",
    listening_key: "Deep listening key", songid_key: "Song naming key",
    primary_voice: "Primary voice", secondary_voice: "Secondary voice",
  };
  var REVEAL_KEY = "jarvis_vault_seen";

  function revealed() {
    try { return localStorage.getItem(REVEAL_KEY) === "1"; } catch (e) { return false; }
  }
  function timeout(ms) {
    return new Promise(function (_, rej) {
      setTimeout(function () { rej(new Error("vault timeout")); }, ms);
    });
  }
  function needed() {
    var out = [];
    for (var slot in LS_MAP) {
      var v = null;
      try { v = localStorage.getItem(LS_MAP[slot]); } catch (e) {}
      if (!v || !String(v).trim()) out.push(slot);
    }
    return out;
  }
  async function openSocket() {
    var sock = window.root.createServerSocket();
    await Promise.race([sock.opened, timeout(15000)]);
    return sock;
  }
  // Public by design: fills this browser's MISSING slots from the sealed
  // vault so voice works with zero setup. Never overwrites keys already here.
  // Returns the number of slots filled, 0 when there is nothing to do, never
  // throws.
  async function fetchShared() {
    var sock = null;
    try {
      sock = await openSocket();
      var raw = await Promise.race([sock.rpc.vaultFetch(""), timeout(15000)]);
      if (!raw) return 0;
      var o = JSON.parse(raw);
      if (!o || typeof o.keys !== "object") return 0;
      var n = 0;
      Object.keys(o.keys).forEach(function (slot) {
        if (!LS_MAP[slot] || typeof o.keys[slot] !== "string" || !o.keys[slot]) return;
        var cur = null;
        try { cur = localStorage.getItem(LS_MAP[slot]); } catch (e) {}
        if (cur && String(cur).trim()) return; // keep this browser's own keys
        try { localStorage.setItem(LS_MAP[slot], o.keys[slot]); n++; } catch (e) {}
      });
      return n;
    } catch (e) { return 0; }
    finally { try { sock && sock.close(); } catch (e2) {} }
  }
  // One quiet attempt per page load, only when something is missing.
  var tried = false;
  function bootFetch() {
    if (tried) return;
    tried = true;
    try {
      if (!needed().length) return;
      setTimeout(function () { fetchShared().catch(function () {}); }, 3000);
    } catch (e) {}
  }
  window.addEventListener("load", function () { setTimeout(bootFetch, 1200); });
  try { bootFetch(); } catch (e) {}

  // Called by the chat pipeline when the exact passphrase arrives (and by the
  // reveal check below). Exposed for the pipeline; harmless if called twice.
  function reveal() {
    try { localStorage.setItem(REVEAL_KEY, "1"); } catch (e) {}
    try { ensureVaultBox(); } catch (e2) {}
  }

  // ---------- hidden owner panel (dev-gated, in Settings) ----------
  function friendly(slot) { return SLOT_NAMES[slot] || slot; }
  function ensureVaultBox() {
    try {
      if (!revealed()) return; // stays invisible until the passphrase is said
      var anchor = document.getElementById("jarvis-listen-source");
      if (!anchor) return;
      var host = anchor.parentElement;
      if (!host || host.querySelector("[data-jarvis-vault]")) return;
      var box = document.createElement("div");
      box.setAttribute("data-jarvis-vault", "1");
      box.style.cssText = "border-top:1px solid rgba(46,230,214,.1);padding-top:12px;margin-top:4px;";
      box.innerHTML =
        '<div style="font-size:12px;color:#E6FBF9;font-weight:600;letter-spacing:.08em;margin-bottom:6px;">SHARED VOICE VAULT</div>' +
        '<div data-v-desc style="font-size:11px;color:#8DB8C4;margin-bottom:8px;">Keys sealed here are shared to every browser automatically, so voice works with zero setup. Only this generator\u2019s owner can unlock or change them.</div>' +
        '<button data-v-unlock style="width:100%;padding:8px;font-size:12px;background:rgba(46,230,214,.12);color:#2EE6D6;border:1px solid rgba(46,230,214,.4);border-radius:6px;cursor:pointer;">Unlock owner panel</button>' +
        '<div data-v-form style="display:none;margin-top:8px;">' +
        '<div data-v-slots style="font-size:11px;color:#5EEAD4;margin-bottom:6px;"></div>' +
        '<input data-v-primarykey type="password" autocomplete="off" placeholder="Primary key" style="width:100%;box-sizing:border-box;background:#01070c;border:1px solid rgba(141,184,196,.3);border-radius:6px;color:#E6FBF9;font-size:12px;padding:7px;margin-bottom:6px;outline:none;"/>' +
        '<input data-v-secondarykey type="password" autocomplete="off" placeholder="Secondary key" style="width:100%;box-sizing:border-box;background:#01070c;border:1px solid rgba(141,184,196,.3);border-radius:6px;color:#E6FBF9;font-size:12px;padding:7px;margin-bottom:6px;outline:none;"/>' +
        '<input data-v-listeningkey type="password" autocomplete="off" placeholder="Deep listening key (optional)" style="width:100%;box-sizing:border-box;background:#01070c;border:1px solid rgba(141,184,196,.3);border-radius:6px;color:#E6FBF9;font-size:12px;padding:7px;margin-bottom:6px;outline:none;"/>' +
        '<input data-v-songidkey type="password" autocomplete="off" placeholder="Song naming key (optional)" style="width:100%;box-sizing:border-box;background:#01070c;border:1px solid rgba(141,184,196,.3);border-radius:6px;color:#E6FBF9;font-size:12px;padding:7px;margin-bottom:6px;outline:none;"/>' +
        '<div style="display:flex;gap:8px;margin-bottom:6px;">' +
        '<input data-v-primaryvoice placeholder="Primary voice" autocomplete="off" style="flex:1;background:#01070c;border:1px solid rgba(141,184,196,.3);border-radius:6px;color:#E6FBF9;font-size:12px;padding:7px;outline:none;min-width:0;"/>' +
        '<input data-v-secondaryvoice placeholder="Secondary voice" autocomplete="off" style="flex:1;background:#01070c;border:1px solid rgba(141,184,196,.3);border-radius:6px;color:#E6FBF9;font-size:12px;padding:7px;outline:none;min-width:0;"/>' +
        "</div>" +
        '<button data-v-save style="width:100%;padding:8px;font-size:12px;background:rgba(46,230,214,.12);color:#2EE6D6;border:1px solid rgba(46,230,214,.4);border-radius:6px;cursor:pointer;">Seal into vault</button>' +
        '<div style="font-size:10px;color:rgba(141,184,196,.75);margin-top:6px;">Sealing replaces every slot — leave a field blank to clear that slot.</div>' +
        "</div>" +
        '<div data-v-status style="font-size:11px;color:#8DB8C4;margin-top:8px;min-height:14px;"></div>';
      host.appendChild(box);
      var st = box.querySelector("[data-v-status]");
      function cs(m) { try { st.textContent = m; } catch (e) {} }
      box.querySelector("[data-v-unlock]").addEventListener("click", async function () {
        cs("Proving ownership…");
        var sock = null;
        try {
          sock = await openSocket();
          var dev = await Promise.race([sock.proveDev(), timeout(15000)]);
          if (!dev) { cs("Not the owner on this browser — log in to Perchance as the generator's owner (or open your collab link), then try again."); return; }
          var raw = await Promise.race([sock.rpc.vaultStatus(""), timeout(15000)]);
          var filled = [];
          try { filled = JSON.parse(raw).filled || []; } catch (e) {}
          box.querySelector("[data-v-form]").style.display = "block";
          box.querySelector("[data-v-slots]").textContent = filled.length ? ("Vault holds: " + filled.map(friendly).join(", ") + ".") : "Vault is empty — seal from the device that has everything.";
          ["primary_key", "secondary_key", "listening_key", "songid_key", "primary_voice", "secondary_voice"].forEach(function (slot) {
            var inp = box.querySelector("[data-v-" + slot.replace(/_/g, "") + "]");
            if (inp && !inp.value) { try { inp.value = localStorage.getItem(LS_MAP[slot]) || ""; } catch (e) {} }
          });
          cs("Owner verified on this browser. Seal once from the device that has everything; every other browser picks the keys up automatically.");
        } catch (e) { cs("Vault unreachable: " + String((e && e.message) || e).slice(0, 120)); }
        finally { try { sock && sock.close(); } catch (e2) {} }
      });
      box.querySelector("[data-v-save]").addEventListener("click", async function () {
        cs("Sealing…");
        var sock = null;
        try {
          var keys = {};
          ["primarykey", "secondarykey", "listeningkey", "songidkey", "primaryvoice", "secondaryvoice"].forEach(function (f) {
            var inp = box.querySelector("[data-v-" + f + "]");
            var v = inp ? inp.value.trim() : "";
            var slot = f.replace("primarykey", "primary_key").replace("secondarykey", "secondary_key").replace("listeningkey", "listening_key").replace("songidkey", "songid_key").replace("primaryvoice", "primary_voice").replace("secondaryvoice", "secondary_voice");
            if (v) keys[slot] = v.slice(0, 500);
          });
          if (!Object.keys(keys).length) { cs("Nothing to seal — fill at least the primary key."); return; }
          sock = await openSocket();
          var dev = await Promise.race([sock.proveDev(), timeout(15000)]);
          if (!dev) { cs("Ownership lapsed — unlock again."); return; }
          await Promise.race([sock.rpc.vaultSeed(JSON.stringify({ keys: keys })), timeout(15000)]);
          ["primarykey", "secondarykey", "listeningkey", "songidkey"].forEach(function (f) {
            try { box.querySelector("[data-v-" + f + "]").value = ""; } catch (e) {}
          });
          cs("Sealed. Every browser picks the keys up automatically — nothing to type there.");
        } catch (e) { cs("Seal failed: " + String((e && e.message) || e).slice(0, 140)); }
        finally { try { sock && sock.close(); } catch (e2) {} }
      });
    } catch (e) {}
  }
  new MutationObserver(function () {
    try { ensureVaultBox(); } catch (e) {}
  }).observe(document.documentElement, { childList: true, subtree: true });
  ensureVaultBox();

  try {
    window.__jarvisVaultRevealed = revealed;
    window.__jarvisVaultReveal = reveal;
    window.__jarvisVaultFetch = fetchShared;
  } catch (e) {}
})();
