
/*
 * Google AI Overview handler.
 *
 * Google renders AI Overviews asynchronously (often a few seconds after the
 * SERP loads, behind a "Generating..." state) and rotates its markup every
 * few months, so this handler:
 *   1. probes a battery of container selectors (attribute/ARIA first, which
 *      are the most stable, then obfuscated classes, then a heading-text
 *      fallback),
 *   2. watches for the overview with a MutationObserver (plus a 1s polling
 *      fallback, like chatgpt.js) and injects a "Listen" button into it, and
 *   3. extracts only the answer text (citations badges, source carousel and
 *      "Show more" UI are stripped) and sends it via bgInvoke("playText"),
 *      like js/content/chatgpt.js (Firefox: runtime.sendMessage).
 *
 * Toolbar playback (playTab -> getTexts) reads the AI Overview when one is
 * present; otherwise it reports no text (like the ChatGPT handler).
 */

var readAloudDoc = new function() {
  var BUTTON_CLASS = "btn-readaloud-ai-overview";
  var STYLE_ID = "readaloud-ai-overview-style";

  // Strong selectors are accepted on their own (the container may exist as an
  // empty shell while Google generates the answer). Weak selectors need
  // corroboration (an "AI Overview" heading or .Y3BBE paragraph inside).
  var STRONG_SELECTORS = [
    'div[aria-label="AI Overview"]',
    '[data-attrid="ai_overview"]',
    '[data-attrid="AI Overview"]',
    '[data-attrid*="overview" i]',
    '[data-attrid="wa:/description"]',
    ".Kevs9",
    "#m-x-content",
  ];
  var WEAK_SELECTORS = [
    'div[jsname][data-rl*="ai_overview"]',
    "div[jsname][data-rl]",
  ];

  // Citation chips, the source carousel and UI chrome must never be spoken.
  var SKIP_SELECTOR = [
    "script", "style", "button", "svg", "noscript",
    "." + BUTTON_CLASS, ".btn-readaloud",
    ".WTfRgd", ".wJwe6c",
    "li.jydCyd",
    "a[data-citation]",
    '[aria-label^="Show more" i]', '[aria-label^="Show less" i]',
  ].join(", ");

  var currentButton = null;
  var buttonContainer = null;
  var playingText = null;
  var playerPoll = null;

  this.getCurrentIndex = function() {
    if (isReady(getOverviewTexts())) return 0;
    throw new Error(JSON.stringify({code: "error_google_ai_overview"}));
  };

  this.getTexts = function(index) {
    if (index !== 0) return null;
    var texts = getOverviewTexts();
    if (isReady(texts)) return texts;
    return null;
  };

  // Exposed for tests/google-ai-overview.test.js (no browser DOM there).
  this._test = {
    cleanBlocks: cleanBlocks,
    extractTexts: extractTexts,
    findContainer: findContainer,
    isReady: isReady,
    STRONG_SELECTORS: STRONG_SELECTORS,
    WEAK_SELECTORS: WEAK_SELECTORS,
  };

  function getOverviewTexts() {
    var container = findContainer();
    return container ? extractTexts(container) : [];
  }

  function isReady(texts) {
    var joined = (texts || []).join(" ").trim();
    return joined.length >= 40 && !/^(generating|thinking)\b/i.test(joined);
  }

  // ---- container detection -------------------------------------------------

  function findContainer() {
    if (typeof document == "undefined") return null;
    var i, els, el;
    for (i = 0; i < STRONG_SELECTORS.length; i++) {
      els = safeQuery(document, STRONG_SELECTORS[i]);
      if (els.length) return els[0];
    }
    for (i = 0; i < WEAK_SELECTORS.length; i++) {
      els = safeQuery(document, WEAK_SELECTORS[i]);
      for (var j = 0; j < els.length; j++) {
        el = els[j];
        if (el.querySelector("div.Y3BBE") || findHeading(el)) return el;
      }
    }
    return findByHeading();
  }

  function findByHeading() {
    var heading = findHeading(document);
    if (!heading) return null;
    var el = heading;
    var grandparentFallback = null;
    var smallestWithParagraphs = null;
    for (var depth = 0; depth < 8; depth++) {
      el = el.parentElement;
      if (!el || el.id == "search" || el.id == "rso" || el.getAttribute("role") == "main") break;
      if (depth == 1) grandparentFallback = el;
      if (!smallestWithParagraphs && el.querySelector && el.querySelector("div.Y3BBE")) {
        smallestWithParagraphs = el;
        break;
      }
      if (el.querySelectorAll && el.querySelectorAll("div.g, [data-rpos]").length > 3) break;
    }
    return smallestWithParagraphs || grandparentFallback || heading.parentElement || null;
  }

  function findHeading(root) {
    var els = safeQuery(root, 'h1, h2, h3, [role="heading"], div[jsname][role="heading"] strong, .Fzsovc, .YzCcne');
    for (var i = 0; i < els.length; i++) {
      if (/^\s*AI Overview\s*$/i.test(els[i].textContent || "")) return els[i];
    }
    return null;
  }

  function safeQuery(root, selector) {
    try {
      return Array.prototype.slice.call(root.querySelectorAll(selector));
    }
    catch (err) {
      return [];
    }
  }

  // ---- text extraction -----------------------------------------------------

  function queryAll(root, selector) {
    try {
      return Array.prototype.slice.call(root.querySelectorAll(selector));
    }
    catch (err) {
      return [];
    }
  }

  function extractTexts(container) {
    if (!container) return [];
    var clone = container.cloneNode(true);
    queryAll(clone, SKIP_SELECTOR).forEach(function(el) { el.remove(); });

    var raw = queryAll(clone, "div.Y3BBE").map(blockText);
    if (!raw.length) raw = queryAll(clone, "p, li, h3, h4").map(blockText);
    if (!raw.length) raw = (clone.innerText || clone.textContent || "").split(paragraphSplitterFallback());

    return cleanBlocks(raw);
  }

  function blockText(el) {
    return (el.innerText || el.textContent || "").trim();
  }

  function paragraphSplitterFallback() {
    return /(?:\s*\r?\n\s*){2,}/;
  }

  // Pure (DOM-free) so it can be unit tested in Node.
  function cleanBlocks(rawTexts) {
    var out = [];
    var seen = new Set();
    (rawTexts || []).forEach(function(raw) {
      var text = String(raw == null ? "" : raw)
        .replace(/\.[A-Za-z0-9_-]+\{[^{]*\}/g, " ") // leaked CSS rules
        .replace(/\s+/g, " ")
        .trim();
      if (text.length < 2) return;
      if (/^AI Overview$/i.test(text)) return;
      if (/^(show|see) (more|all|less)\b/i.test(text)) return;
      if (/^(generating|thinking|please wait)\b/i.test(text) && text.length < 80) return;
      if (/not available.*try again|try again later/i.test(text)) return;
      var key = text.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      out.push(text);
    });
    return out;
  }

  // ---- Listen button ---------------------------------------------------------

  function check() {
    if (typeof document == "undefined") return;
    var container = findContainer();
    if (!container) {
      if (currentButton && !(document.body && document.body.contains(currentButton))) resetButton();
      return;
    }
    var button = container.querySelector("." + BUTTON_CLASS);
    if (!button || container !== buttonContainer) {
      if (currentButton && currentButton !== button) currentButton.remove();
      button = createButton(container);
      currentButton = button;
      buttonContainer = container;
      if (playingText) setPlaying(null);
    }
    else {
      currentButton = button;
      buttonContainer = container;
    }
    updateButtonState(button, container);
  }

  function resetButton() {
    currentButton = null;
    buttonContainer = null;
  }

  function createButton(container) {
    ensureStyle();
    var button = document.createElement("button");
    button.type = "button";
    button.className = BUTTON_CLASS;
    button.setAttribute("aria-label", "Read AI Overview aloud");
    button.title = "Read AI Overview aloud";

    if (typeof brapi != "undefined" && brapi.runtime && brapi.runtime.getURL) {
      var img = document.createElement("img");
      img.src = brapi.runtime.getURL("img/icon.png");
      img.alt = "";
      img.width = 16;
      img.height = 16;
      button.appendChild(img);
    }
    var label = document.createElement("span");
    label.className = "readaloud-ai-overview-label";
    label.textContent = "Listen";
    button.appendChild(label);

    button.addEventListener("click", function(event) {
      event.preventDefault();
      event.stopPropagation();
      onButtonClick(container);
    });

    var heading = findHeading(container);
    if (heading && heading.parentElement) {
      heading.parentElement.insertBefore(button, heading.nextSibling);
    }
    else {
      container.insertBefore(button, container.firstChild);
    }
    return button;
  }

  function updateButtonState(button, container) {
    if (playingText) return; // label owned by setPlaying while playing
    var ready = isReady(extractTexts(container));
    button.disabled = !ready;
    setButtonLabel(button, ready ? "Listen" : "Generating AI Overview...");
  }

  function setButtonLabel(button, text) {
    var label = button.querySelector(".readaloud-ai-overview-label");
    if (label && label.textContent !== text) label.textContent = text;
  }

  // Firefox branch: content scripts talk to the persistent background page
  // with runtime.sendMessage({method, args}) and get the raw result back.
  // Chrome master has bgPageInvoke (dest:"serviceWorker") -- use it if present
  // so this file also works when ported there.
  function bgInvoke(method, args) {
    if (typeof bgPageInvoke == "function") return bgPageInvoke(method, args || []);
    return brapi.runtime.sendMessage({method: method, args: args || []}).then(function(res) {
      if (res && res.error) throw new Error(res.error);
      return res;
    });
  }

  async function onButtonClick(container) {
    if (!currentButton || currentButton.disabled) return;
    if (playingText) {
      await bgInvoke("stop").catch(function() {});
      setPlaying(null);
      return;
    }
    try {
      await expandIfNeeded(container);
      var texts = extractTexts(container);
      if (!texts.length) return;
      var text = texts.join("\n\n");
      await bgInvoke("playText", [text]);
      setPlaying(text);
      startPlayerPoll();
    }
    catch (err) {
      console.error(err);
      setPlaying(null);
    }
  }

  function setPlaying(text) {
    playingText = text;
    if (!currentButton) return;
    if (text) {
      currentButton.setAttribute("data-playing", "true");
      currentButton.setAttribute("aria-label", "Stop reading AI Overview");
      setButtonLabel(currentButton, "Stop");
    }
    else {
      currentButton.removeAttribute("data-playing");
      currentButton.setAttribute("aria-label", "Read AI Overview aloud");
      setButtonLabel(currentButton, "Listen");
      stopPlayerPoll();
    }
  }

  function startPlayerPoll() {
    stopPlayerPoll();
    playerPoll = setInterval(function() {
      bgInvoke("getPlaybackState")
        .then(function(res) {
          // Firefox replies with the state string, Chrome master with {state}.
          var state = (res && res.state) || res;
          if (playingText && state == "STOPPED") setPlaying(null);
        })
        .catch(function() { setPlaying(null); });
    }, 2000);
  }

  function stopPlayerPoll() {
    if (playerPoll) clearInterval(playerPoll);
    playerPoll = null;
  }

  async function expandIfNeeded(container) {
    var btn = safeQuery(container, '[aria-label="Show more AI Overview"]').shift()
      || safeQuery(container, '[aria-label^="Show more" i]').shift()
      || safeQuery(container, "button, [role='button']").filter(function(el) {
          return /^show more/i.test((el.textContent || "").trim()) && !el.classList.contains(BUTTON_CLASS);
        }).shift();
    if (!btn || typeof btn.click != "function") return;
    var before = extractTexts(container).join(" ").length;
    btn.click();
    // Give Google a moment to render the expanded text, then stop waiting.
    for (var i = 0; i < 10; i++) {
      await waitMillis(150);
      if (extractTexts(container).join(" ").length > before) break;
    }
  }

  function ensureStyle() {
    if (typeof document == "undefined" || document.getElementById(STYLE_ID)) return;
    var style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = [
      "." + BUTTON_CLASS + "{display:inline-flex;align-items:center;gap:6px;margin:8px 0 4px;padding:6px 14px;border:1px solid #dadce0;border-radius:999px;background:#fff;color:#1a73e8;font:500 14px/1.2 Roboto,Arial,sans-serif;cursor:pointer}",
      "." + BUTTON_CLASS + ":hover{background:#f1f3f4}",
      "." + BUTTON_CLASS + ":disabled{color:#80868b;cursor:default;background:#fff}",
      "." + BUTTON_CLASS + '[data-playing="true"]{background:#e8f0fe;border-color:#1a73e8}',
      "." + BUTTON_CLASS + " img{width:16px;height:16px}",
    ].join("\n");
    (document.head || document.documentElement).appendChild(style);
  }

  function waitMillis(millis) {
    return new Promise(function(fulfill) { setTimeout(fulfill, millis); });
  }

  // ---- watch for the (async) overview --------------------------------------

  var scheduled = false;
  function scheduleCheck() {
    if (scheduled) return;
    scheduled = true;
    setTimeout(function() {
      scheduled = false;
      check();
    }, 250);
  }

  if (typeof document != "undefined") {
    try {
      check();
      if (typeof MutationObserver != "undefined" && document.body) {
        new MutationObserver(scheduleCheck).observe(document.body, {
          childList: true, subtree: true, characterData: true,
        });
      }
      setInterval(check, 1000);
    }
    catch (err) {
      console.error(err);
    }
  }
}
