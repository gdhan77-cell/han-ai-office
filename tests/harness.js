'use strict';
/* index.html의 실제 스크립트를 vm에 올리는 도구. 네트워크·브라우저 없이 가짜 fetch·localStorage·DOM만 쓴다.
   여기 나오는 키는 모두 가짜 문자열이다. */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const between = (a, b) => HTML.slice(HTML.indexOf(a), HTML.indexOf(b));
const scriptOf = (s) => s.match(/<script>([\s\S]*?)<\/script>/)[1];
const CORE = scriptOf(between('<!-- FREEAI-CORE:START -->', '<!-- FREEAI-CORE:END -->'));
const APP = scriptOf(HTML.slice(HTML.indexOf('<!-- FREEAI-CORE:END -->')));

const POOL = 'han_free_ai_pool_v1';
const STATE = 'hanoffice.state.v1';

function storage(init) {
  const m = new Map(Object.entries(init || {}).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); },
    json: (k) => JSON.parse(m.get(k) || 'null'), has: (k) => m.has(k)
  };
}
function element(id) {
  const el = {
    id, value: '', innerHTML: '', textContent: '', className: '', hidden: false, disabled: false, checked: false, tagName: 'DIV',
    style: {}, dataset: {}, options: [], children: [], files: [], scrollTop: 0, scrollHeight: 0, clientHeight: 0,
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    querySelector: () => null, querySelectorAll: () => [], setAttribute() {}, getAttribute: () => null, addEventListener() {},
    appendChild(c) { el.children.push(c); return c; }, add() {}, remove() {}, focus() {}, click() {}, scrollIntoView() {}, closest: () => null,
    getBoundingClientRect: () => ({ top: 0, left: 0, right: 0, width: 0, height: 0 })
  };
  return el;
}

/* reply(url, init, n) → { status, body, headers } | 'hang' | Error */
function boot(opts) {
  opts = opts || {};
  const calls = [];
  const els = {};
  const ls = storage(opts.storage);
  const fetch = (url, init) => {
    const n = calls.length;
    calls.push({ url: String(url), method: (init && init.method) || 'GET', headers: (init && init.headers) || {}, body: init && init.body ? JSON.parse(init.body) : null });
    const r = opts.reply ? opts.reply(String(url), init, n, calls) : new Error('가짜 fetch 응답이 없습니다');
    if (r === 'hang') return new Promise((_, no) => init.signal.addEventListener('abort', () => no(new Error('aborted'))));
    if (r instanceof Error) return Promise.reject(r);
    const text = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    const h = Object.fromEntries(Object.entries(r.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    return Promise.resolve({ ok: r.status >= 200 && r.status < 300, status: r.status, headers: { get: (k) => h[k.toLowerCase()] ?? null }, text: async () => text });
  };
  const win = {
    localStorage: ls, fetch, AbortController, TextDecoder, navigator: { onLine: true }, location: { origin: 'null', protocol: 'file:' }, console,
    /* 시간을 1000배 빠르게 — 20초 제한이 20ms에 끝난다 */
    setTimeout: (fn, ms) => setTimeout(fn, (ms || 0) / 1000), clearTimeout,
    Option: function (t, v) { this.text = t; this.value = v; }, confirm: opts.confirm || (() => true), addEventListener() {}, matchMedia: () => ({ matches: true }), innerWidth: 1280, scrollY: 0, scrollTo() {},
    document: {
      readyState: 'loading', addEventListener() {}, activeElement: null, body: element('body'), documentElement: element('html'), head: element('head'),
      getElementById: (id) => (els[id] = els[id] || element(id)), querySelector: () => null, querySelectorAll: () => [], createElement: () => element('')
    }
  };
  win.window = win;
  vm.createContext(win);
  vm.runInContext(CORE, win, { filename: 'freeai-core.js' });
  if (!opts.coreOnly) vm.runInContext(APP, win, { filename: 'app.js' });
  return { F: win.HanFreeAI, C: win.HanOfficeCore, calls, ls, els, win };
}

/* vm 안에서 만든 객체를 비교할 수 있게 평범한 값으로 */
const plain = (x) => JSON.parse(JSON.stringify(x));
const ok = {
  chat: (t, extra) => ({ status: 200, body: Object.assign({ choices: [{ message: { content: t }, finish_reason: 'stop' }] }, extra) }),
  gemini: (t) => ({ status: 200, body: { candidates: [{ content: { parts: [{ text: t }] }, finishReason: 'STOP' }] } }),
  claude: (t) => ({ status: 200, body: { content: [{ type: 'text', text: t }], stop_reason: 'end_turn' } })
};
const gemini429 = (quotaId, delay) => ({
  status: 429,
  body: { error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'You exceeded your current quota', details: [
    { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaId }] },
    { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: delay || '14s' }] } }
});
const key = (id, type, extra) => Object.assign({ id, type, label: id, apiKey: 'fake-' + id, enabled: true, priority: 1 }, extra);

module.exports = { HTML, CORE, APP, POOL, STATE, boot, plain, ok, gemini429, key };

if (require.main === module) {
  require('node:test')('도구: 두 스크립트가 브라우저 없이 적재된다', () => {
    const { F, C } = boot();
    require('node:assert').ok(F.call && C.parseFollowups);
  });
}
