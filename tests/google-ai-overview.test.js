const assert = require('node:assert/strict');
const {test} = require('node:test');
const {readFileSync} = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = readFileSync(require.resolve('../js/content/google-ai-overview.js'), 'utf8');

// Minimal fake DOM: just enough of Element/document for the handler's
// querySelectorAll / cloneNode / insertBefore paths. No browser needed.
class El {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.attributes = {};
    this.id = '';
    this._className = '';
    this._text = '';
    this.disabled = false;
    const self = this;
    this.classList = {contains: c => self._className.split(/\s+/).includes(c)};
  }
  get className() { return this._className; }
  set className(v) { this._className = v || ''; }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  set textContent(v) { this._text = v || ''; this.children = []; }
  get innerText() { return this.textContent; }
  set innerText(v) { this.textContent = v; }
  get firstChild() { return this.children[0] || null; }
  get nextSibling() {
    if (!this.parentElement) return null;
    const i = this.parentElement.children.indexOf(this);
    return this.parentElement.children[i + 1] || null;
  }
  appendChild(node) { node.remove(); node.parentElement = this; this.children.push(node); return node; }
  insertBefore(node, ref) {
    node.remove(); node.parentElement = this;
    const i = ref ? this.children.indexOf(ref) : -1;
    if (i < 0) this.children.push(node); else this.children.splice(i, 0, node);
    return node;
  }
  remove() {
    if (this.parentElement) {
      const i = this.parentElement.children.indexOf(this);
      if (i >= 0) this.parentElement.children.splice(i, 1);
      this.parentElement = null;
    }
  }
  getAttribute(name) {
    if (name == 'id') return this.id || null;
    if (name == 'class') return this._className || null;
    return name in this.attributes ? this.attributes[name] : null;
  }
  setAttribute(name, v) {
    if (name == 'id') this.id = v; else this.attributes[name] = v;
  }
  removeAttribute(name) { delete this.attributes[name]; }
  contains(node) { for (let el = node; el; el = el.parentElement) if (el === this) return true; return false; }
  cloneNode(deep) {
    const copy = new El(this.tagName.toLowerCase());
    copy.id = this.id; copy._className = this._className; copy._text = this._text;
    copy.attributes = {...this.attributes};
    if (deep) for (const child of this.children) copy.appendChild(child.cloneNode(true));
    return copy;
  }
  descendants(out = []) { for (const c of this.children) { out.push(c); c.descendants(out); } return out; }
  querySelectorAll(selector) { return this.descendants().filter(el => matches(el, selector)); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  click() {}
  addEventListener() {}
  removeEventListener() {}
}

function matches(el, selector) {
  return selector.split(',').some(part => matchesSimple(el, part.trim()));
}
function matchesSimple(el, simple) {
  let rest = simple;
  const tag = /^([a-zA-Z][\w-]*|\*)/.exec(rest);
  if (tag) {
    if (tag[1] != '*' && el.tagName != tag[1].toUpperCase()) return false;
    rest = rest.slice(tag[1].length);
  }
  while (rest) {
    let m;
    if ((m = /^\.([\w-]+)/.exec(rest))) {
      if (!el.classList.contains(m[1])) return false;
    }
    else if ((m = /^#([\w-]+)/.exec(rest))) {
      if (el.id != m[1]) return false;
    }
    else if ((m = /^\[([\w-]+)(?:(\*|\^)?="([^"]*)"( i)?)?\]/.exec(rest))) {
      const val = el.getAttribute(m[1]);
      if (val == null) return false;
      if (m[3] !== undefined) {
        const hay = m[4] ? val.toLowerCase() : val, needle = m[4] ? m[3].toLowerCase() : m[3];
        if (m[2] == '*') { if (!hay.includes(needle)) return false; }
        else if (m[2] == '^') { if (!hay.startsWith(needle)) return false; }
        else if (hay != needle) return false;
      }
    }
    else return false; // unsupported selector piece: do not match
    rest = rest.slice(m[0].length);
  }
  return true;
}

function el(tag, cls, text, attrs) {
  const e = new El(tag);
  if (cls) e.className = cls;
  if (text) e._text = text;
  if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]);
  return e;
}

function loadHandler(rootEl) {
  const head = new El('head'), body = new El('body');
  body.appendChild(rootEl);
  const docRoot = new El('html');
  docRoot.appendChild(head); docRoot.appendChild(body);
  const document = {
    body, head, documentElement: docRoot,
    querySelectorAll: sel => [docRoot, ...docRoot.descendants()].filter(e => matches(e, sel)),
    querySelector: sel => document.querySelectorAll(sel)[0] || null,
    createElement: tag => new El(tag),
    getElementById: id => [docRoot, ...docRoot.descendants()].find(e => e.id == id) || null,
  };
  const sent = [];
  const sandbox = {
    document, console,
    brapi: {runtime: {getURL: p => 'moz-extension://test/' + p, sendMessage: msg => { sent.push(msg); return Promise.resolve('STOPPED'); }}},
    MutationObserver: class { observe() {} disconnect() {} },
    setInterval: () => 1, clearInterval: () => {},
    setTimeout, clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox, {filename: 'google-ai-overview.js'});
  return {doc: sandbox.readAloudDoc, sent, document};
}

function aiOverviewFixture() {
  // 2026-style: data-attrid container, .Y3BBE paragraphs, citation chip, source card.
  const chip = el('span', 'WTfRgd', 'Science News +3');
  const p1 = el('div', 'Y3BBE', 'Photosynthesis is how plants convert sunlight, water and carbon dioxide into oxygen and energy-rich sugars. ');
  p1.appendChild(chip);
  const p2 = el('div', 'Y3BBE', 'This process takes place primarily in the leaves, inside organelles called chloroplasts.');
  const dup = el('div', 'Y3BBE', p2.textContent);
  const card = el('li', 'jydCyd', 'NASA - Photosynthesis overview');
  const showMore = el('button', '', 'Show more');
  const header = el('div', '', '');
  header.appendChild(el('h2', '', 'AI Overview'));
  const container = el('div', 'Kevs9', '', {'data-attrid': 'ai_overview'});
  container.appendChild(header); container.appendChild(p1); container.appendChild(p2); container.appendChild(dup);
  container.appendChild(el('ul', '', '')).appendChild(card); container.appendChild(showMore);
  return {container, header};
}

test('extractTexts keeps answer paragraphs and strips citations, sources and UI', () => {
  const {container} = aiOverviewFixture();
  const {doc} = loadHandler(container);
  assert.equal(doc._test.findContainer(), container);
  const texts = doc._test.extractTexts(container);
  assert.equal(texts.length, 2, 'duplicate paragraph deduped');
  assert.match(texts[0], /^Photosynthesis is how plants/);
  assert.doesNotMatch(texts.join(' '), /Science News|NASA|Show more/);
  assert.ok(doc._test.isReady(texts));
});

test('Listen button is injected next to the AI Overview heading', () => {
  const {container, header} = aiOverviewFixture();
  loadHandler(container);
  const btn = container.querySelector('.btn-readaloud-ai-overview');
  assert.ok(btn, 'button created on load without a toolbar click');
  assert.equal(header.children[1], btn);
  assert.match(btn.textContent, /Listen/);
  assert.equal(btn.disabled, false);
});

test('heading-text fallback finds the container when attributes rotate away', () => {
  const content = el('div', '', '');
  content.appendChild(el('div', 'Y3BBE', 'A perfectly ordinary explanation that is long enough to be spoken aloud here.'));
  const header = el('div', '', '');
  header.appendChild(el('h2', '', 'AI Overview'));
  const wrapper = el('div', '', '');
  wrapper.appendChild(header); wrapper.appendChild(content);
  const {doc} = loadHandler(wrapper);
  assert.equal(doc._test.findContainer(), wrapper);
});

test('cleanBlocks filters UI/placeholder text and leaked CSS', () => {
  const {doc} = loadHandler(aiOverviewFixture().container);
  const out = doc._test.cleanBlocks([
    '  Hello   world. ', 'Show more', 'AI Overview', '.foo{color:red} Leaked CSS removed here',
    'hello world.', 'Generating your answer...', '',
  ]);
  assert.equal(JSON.stringify(out), JSON.stringify(['Hello world.', 'Leaked CSS removed here']));
  assert.equal(doc._test.isReady(['Generating your answer... please wait a moment for results']), false);
});

test('routing: google /search pages use the AI Overview handler', () => {
  const contentJs = readFileSync(require.resolve('../js/content.js'), 'utf8');
  assert.ok(contentJs.includes('js/content/google-ai-overview.js'), 'google-ai-overview.js referenced');
});

test('en locale defines the error message for missing overviews', () => {
  const en = JSON.parse(readFileSync(path.join(__dirname, '..', '_locales/en/messages.json'), 'utf8'));
  assert.ok(en.error_google_ai_overview, 'error_google_ai_overview message defined');
  assert.ok(en.error_google_ai_overview.message.includes('AI Overview'));
});
