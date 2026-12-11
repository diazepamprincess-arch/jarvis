// Chat auto-scroll, rewritten from scratch (single owner of the transcript
// box scroll). Rules:
//  - Jarvis replies: scroll ONLY when needed (the reply doesn't fit on
//    screen). Then jump to his in-chat nametag and follow the words to the
//    very bottom of the reply — newest words pinned near the bottom — until
//    the read-aloud fade finishes. Only a fresh user send or a new typing
//    indicator interrupts the follow.
//  - User sends: interrupt any follow, scroll to the bottom immediately.
//  - The user always wins: any wheel / touch / scroll from them pauses all
//    of the above until they send again or a new Jarvis reply starts.
(function () {
  "use strict";

  // The app bottom-pins the transcript on every streamed chunk via an empty
  // end-anchor (scrollIntoView on new messages / chunks / typing). That yank
  // is what cut replies' nametags off — this follower owns transcript
  // scrolling instead, so anchor scrolls inside the homepage transcript are
  // ignored. Real element scrolls are honored untouched.
  try {
    var origSIV = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function () {
      try {
        if (this && this.closest && this.closest("main")) {
          var empty = !(this.textContent || "").trim() && !this.querySelector("*");
          if (empty) return;
        }
      } catch (e) {}
      return origSIV.apply(this, arguments);
    };
  } catch (e) {}

  function findBox() {
    var els = document.querySelectorAll("main div");
    for (var i = 0; i < els.length; i++) {
      var c = els[i].className;
      if (typeof c === "string" && c.indexOf("overflow-y-auto") !== -1) return els[i];
    }
    return null;
  }

  var box = null, obs = null;
  var userHold = false;   // user took the wheel
  var activeWrap = null;  // Jarvis reply currently being read
  var seenWrap = null;    // latest reply identity (survives takeover)
  var seenTyping = null;  // typing-indicator identity (same idea)
  var lastGrowAt = 0;
  var userMsgCount = -1;
  var selfAt = 0;         // our own programmatic scrolls (ignore their echoes)
  var timer = null;

  function maxTop() {
    try { return Math.max(0, box.scrollHeight - box.clientHeight); } catch (e) { return 0; }
  }
  function setTop(v) {
    if (!box) return;
    try { selfAt = Date.now(); box.scrollTop = Math.max(0, Math.min(maxTop(), v)); } catch (e) {}
  }
  // Document position of an element's top / bottom, robust to offset chains.
  function docTop(el) {
    try {
      var br = box.getBoundingClientRect(), r = el.getBoundingClientRect();
      return box.scrollTop + (r.top - br.top);
    } catch (e) { return el.offsetTop; }
  }
  function docBottom(el) {
    try {
      var br = box.getBoundingClientRect(), r = el.getBoundingClientRect();
      return box.scrollTop + (r.bottom - br.top);
    } catch (e) { return el.offsetTop + el.offsetHeight; }
  }

  function assistantWraps() {
    var out = [];
    if (!box) return out;
    var nodes = box.querySelectorAll(".jarvis-chat-text");
    for (var i = 0; i < nodes.length; i++) {
      var wrap = nodes[i].closest("div.flex.flex-col");
      if (wrap && String(wrap.className || "").indexOf("items-start") !== -1) out.push(wrap);
    }
    return out;
  }
  function countUserMsgs() {
    if (!box) return 0;
    return box.querySelectorAll("div.items-end").length;
  }

  // Anchor a fresh reply: show its nametag, but ONLY if it doesn't already
  // fit on screen (otherwise leave the view exactly where it is).
  function maybeAnchor(wrap) {
    if (!box || !wrap) return;
    var viewTop = box.scrollTop, viewH = box.clientHeight;
    var wTop = docTop(wrap), wH = wrap.offsetHeight || 0;
    if (wTop < viewTop - 4 || wTop + wH > viewTop + viewH + 4) {
      setTop(wTop - 8);
    }
  }

  // The word currently being read aloud: the last fully-revealed word span.
  // Unspoken words carry an inline opacity style; spoken ones don't. Plain
  // (non-playing / still-streaming) text has no word spans at all — then the
  // frontier is simply the tail of the message. The word list is cached on
  // each DOM change so long replies don't pay a query on every tick.
  // The follow target is ALWAYS the tail bottom (never just the spoken
  // word): on long replies the streaming tail is plain text below the last
  // spoken span, and tracking only the spoken word left that tail off-screen.
  var wordCache = null;
  function refreshWords() {
    wordCache = null;
    try {
      if (activeWrap && activeWrap.isConnected) {
        var w = activeWrap.querySelectorAll(".jarvis-word");
        if (w && w.length) wordCache = w;
      }
    } catch (e) {}
  }
  function fadeState(wrap) {
    var st = { el: null, unspoken: 0, total: 0 };
    if (!wrap || !wrap.isConnected) return st;
    try {
      var words = (wordCache && wordCache.length) ? wordCache : wrap.querySelectorAll(".jarvis-word");
      st.total = words.length;
      var spoken = null;
      for (var i = 0; i < words.length; i++) {
        var op = words[i].style && words[i].style.opacity;
        if (op === "" || op === null || Number(op) >= 0.995) spoken = words[i];
        else st.unspoken++;
      }
      if (words.length && st.unspoken > 0) st.el = spoken || words[0];
      else {
        var txt = wrap.querySelector(".jarvis-chat-text");
        st.el = txt || wrap;
      }
    } catch (e) { st.el = null; }
    return st;
  }

  function followTick() {
    if (!box || !box.isConnected || userHold) return;
    if (!activeWrap || !activeWrap.isConnected) { activeWrap = null; wordCache = null; return; }
    var st = fadeState(activeWrap);
    // Long replies keep being read long after the text stops growing — only
    // stand down once the fade itself is finished AND the text has settled.
    if (st.total > 0 && st.unspoken === 0 && Date.now() - lastGrowAt > 3000) {
      activeWrap = null; wordCache = null; return;
    }
    if (!st.el) return;
    var viewTop = box.scrollTop, viewH = box.clientHeight;
    // Follow the words to the very bottom: target the tail of the reply
    // (text container bottom), which always covers the spoken word too.
    var tail = null;
    try { tail = activeWrap.querySelector(".jarvis-chat-text"); } catch (e) {}
    var fBottom = docBottom(st.el);
    if (tail) {
      try {
        var tBottom = docBottom(tail);
        if (tBottom > fBottom) fBottom = tBottom;
      } catch (e) {}
    }
    var line = viewTop + viewH - 32; // keep the newest words ~32px above the bottom
    if (fBottom > line + 4) setTop(viewTop + (fBottom - line));
  }

  function onMut() {
    if (!box) return;
    try {
      // Fresh user send: interrupt any follow, scroll to the bottom immediately.
      var uc = countUserMsgs();
      if (userMsgCount >= 0 && uc > userMsgCount) {
        userHold = false;
        activeWrap = null; wordCache = null;
        setTop(maxTop());
      }
      userMsgCount = uc;
      // Typing indicator: it interrupts the previous follow (a new reply is
      // coming); scroll to it when it appears (only if needed — a
      // fully-visible bubble never moves the view).
      var typing = null;
      try {
        var dots = box.querySelectorAll('[aria-label$="is composing a reply"]');
        for (var di = dots.length - 1; di >= 0; di--) {
          var tw = dots[di].closest("div.flex.flex-col");
          if (tw) { typing = tw; break; }
        }
      } catch (e) {}
      if (typing && typing !== seenTyping) {
        seenTyping = typing;
        userHold = false;
        activeWrap = null; wordCache = null;
        maybeAnchor(typing);
      }
      if (!typing) seenTyping = null;
      // New Jarvis reply: follow it from its nametag.
      var wraps = assistantWraps();
      var latest = wraps.length ? wraps[wraps.length - 1] : null;
      if (latest && latest !== seenWrap) {
        seenWrap = latest;
        activeWrap = latest;
        userHold = false;
        maybeAnchor(latest);
      }
      if (latest) { lastGrowAt = Date.now(); refreshWords(); }
      followTick();
    } catch (e) {}
  }

  function attach() {
    var nb = findBox();
    if (nb === box) return;
    box = nb;
    if (!box) return;
    userMsgCount = countUserMsgs();
    setTop(maxTop()); // start at the latest content
    if (obs) { try { obs.disconnect(); } catch (e) {} }
    obs = new MutationObserver(onMut);
    try { obs.observe(box, { childList: true, subtree: true, characterData: true }); } catch (e) {}
  }

  // The user always wins — but our own programmatic sets (which also fire
  // scroll events) are ignored.
  document.addEventListener("wheel", function () { userHold = true; }, { passive: true, capture: true });
  document.addEventListener("touchmove", function () { userHold = true; }, { passive: true, capture: true });
  document.addEventListener("scroll", function () {
    if (Date.now() - selfAt < 250) return;
    userHold = true;
  }, { passive: true, capture: true });
  try { window.addEventListener("resize", function () { followTick(); }); } catch (e) {}

  if (timer) { try { clearInterval(timer); } catch (e) {} }
  timer = setInterval(followTick, 250); // track the read-aloud word between DOM changes

  new MutationObserver(attach).observe(document.documentElement, { childList: true, subtree: true });
  attach();
})();
