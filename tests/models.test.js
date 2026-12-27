'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, plain, ok, key, STATE, POOL } = require('./harness');

const withKey = (p, models) => ({ [STATE]: { settings: { keys: { [p]: 'fake-paid-key-0001' }, models: models || {} }, tasks: [] } });
function paid(p, reply, models) {
  const b = boot({ storage: withKey(p, models), reply });
  b.C.loadState();
  return b;
}
const notFound = { status: 404, body: { error: { message: 'model not found' } } };

test('유료: 저장된 옛 모델명이 새 기본 모델로 바뀐다', () => {
  const cases = [
    ['openai', ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1'], 'gpt-6-luna'],
    ['anthropic', ['claude-sonnet-5-5', 'claude-sonnet-4-5', 'claude-sonnet-4', 'claude-3-7-sonnet-latest'], 'claude-sonnet-5-6'],
    ['gemini', ['gemini-3.5-flash', 'gemini-3-flash-preview', 'gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.0-flash'], 'gemini-3.8-flash']
  ];
  for (const [p, olds, want] of cases) for (const old of olds) assert.equal(paid(p, null, { [p]: old }).C.state.settings.models[p], want, old);
});
test('유료: 사용자가 고른 살아 있는 모델은 그대로 둔다', () => {
  assert.equal(paid('openai', null, { openai: 'gpt-6.2-sol' }).C.state.settings.models.openai, 'gpt-6.2-sol');
  assert.equal(paid('gemini', null, { gemini: 'gemini-3.5-flash-lite' }).C.state.settings.models.gemini, 'gemini-3.5-flash-lite');
});
test('무료 풀: 옛 모델명이 바뀌고 곧바로 저장된다', () => {
  const b = boot({ coreOnly: true, storage: { [POOL]: { claudeModel: 'claude-sonnet-5-5', providers: [
    key('g1', 'gemini', { model: 'gemini-3.5-flash' }), key('g2', 'gemini', { model: 'gemini-3-flash-preview' }), key('g3', 'gemini', { model: 'gemini-2.5-flash' }),
    key('o1', 'openrouter', { model: 'baidu/ernie-5.5-flash-preview:free' })] } } });
  b.F.load();
  const s = b.ls.json(POOL);
  assert.deepEqual(s.providers.map((p) => p.model), ['gemini-3.8-flash', 'gemini-3.8-flash', 'gemini-3.8-flash', 'openrouter/free']);
  assert.equal(s.claudeModel, 'claude-sonnet-5-6');
});

test('OpenAI: temperature·top_p 없이 max_completion_tokens와 reasoning_effort를 보낸다', async () => {
  const b = paid('openai', () => ok.chat('답'));
  await b.C.callProvider('openai', { system: 's', user: 'u', maxTokens: 2000, temperature: 0.7 });
  const q = b.calls[0].body;
  assert.equal(q.model, 'gpt-6-luna');
  assert.equal(q.max_completion_tokens, 2000);
  assert.equal(q.reasoning_effort, 'low');
  for (const k of ['temperature', 'top_p', 'max_tokens']) assert.ok(!(k in q), k);
  await b.C.callProvider('openai', { user: 'u', effort: 'none' });
  assert.equal(b.calls[1].body.reasoning_effort, 'none');
});
test('OpenAI: 404면 다음 후보로 넘어가고 실제 쓴 모델을 알려 준다', async () => {
  const b = paid('openai', (u, i, n) => (n < 2 ? notFound : ok.chat('답')), { openai: 'gpt-6.9-none' });
  const r = await b.C.callProvider('openai', { user: 'u' });
  assert.deepEqual(b.calls.map((c) => c.body.model), ['gpt-6.9-none', 'gpt-6-luna', 'gpt-6.1-terra']);
  assert.equal(r.model, 'gpt-6.1-terra');
  assert.match(r.modelNote, /gpt-6\.9-none/);
});
test('Anthropic: 헤더·본문·폴백 사다리', async () => {
  const b = paid('anthropic', (u, i, n) => (n < 2 ? notFound : ok.claude('답')));
  const r = await b.C.callProvider('anthropic', { system: 's', user: 'u', maxTokens: 2000, temperature: 0.7 });
  assert.deepEqual(b.calls.map((c) => c.body.model), ['claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-sonnet-4-6']);
  assert.equal(r.model, 'claude-sonnet-4-6');
  const h = b.calls[0].headers;
  assert.equal(h['anthropic-version'], '2026-10-21');
  assert.equal(h['anthropic-dangerous-direct-browser-access'], 'true');
  assert.ok(!('Authorization' in h));
  for (const c of b.calls) for (const k of ['temperature', 'top_p', 'top_k']) assert.ok(!(k in c.body), k);
});
test('Anthropic: 404가 아니면 다른 모델로 넘어가지 않는다', async () => {
  const b = paid('anthropic', () => ({ status: 401, body: { error: { message: 'invalid x-api-key' } } }));
  await assert.rejects(b.C.callProvider('anthropic', { user: 'u' }), (e) => e.code === 'auth' && /키가 거부/.test(e.message));
  assert.equal(b.calls.length, 1);
});
test('빈 응답 + max_tokens면 토큰을 늘리라고 안내한다 (클로드·제미나이)', async () => {
  const a = paid('anthropic', () => ({ status: 200, body: { content: [{ type: 'thinking', thinking: '…' }], stop_reason: 'max_tokens' } }));
  await assert.rejects(a.C.callProvider('anthropic', { user: 'u' }), /보고서 최대 길이\(토큰\)를 늘려/);
  const g = paid('gemini', () => ({ status: 200, body: { candidates: [{ content: {}, finishReason: 'MAX_TOKENS' }] } }));
  await assert.rejects(g.C.callProvider('gemini', { user: 'u' }), /보고서 최대 길이\(토큰\)를 늘려/);
});
test('Gemini: thinkingConfig LOW는 3 이상에만, gemma에는 넣지 않는다', () => {
  const { F } = boot({ coreOnly: true });
  const cfg = (m) => F.util.buildRequest('gemini', { key: 'k', model: m, user: 'u' }).body.generationConfig;
  for (const m of F.MODELS.gemini.filter((x) => !/gemma/.test(x))) assert.deepEqual(plain(cfg(m).thinkingConfig), { thinkingLevel: 'LOW' }, m);
  for (const m of ['gemma-4-26b-a4b-it', 'gemma-4-31b-it', 'gemini-2.5-flash']) assert.equal(cfg(m).thinkingConfig, undefined, m);
  assert.ok(!JSON.stringify(cfg('gemini-3.8-flash')).includes('thinkingBudget'));
  const r = F.util.buildRequest('gemini', { key: 'k', user: 'u' });
  assert.equal(r.url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent');
  assert.equal(r.headers['x-goog-api-key'], 'k');
});
test('OpenRouter: file://에서도 HTTP-Referer가 올바른 주소이고 헤더는 ASCII다', () => {
  const { F } = boot({ coreOnly: true });
  const h = F.util.buildRequest('openrouter', { key: 'k', user: 'u' }).headers;
  assert.equal(h['HTTP-Referer'], 'https://gdhan77-cell.github.io/');
  for (const v of Object.values(h)) assert.match(v, /^[\x20-\x7e]*$/);
});
test('Perplexity: chat/completions형 출처를 읽고 제목을 채운다', async () => {
  const b = paid('perplexity', () => ok.chat('본문[1]', {
    citations: ['https://a.kr/1', 'https://b.kr/2', 'javascript:alert(1)'],
    search_results: [{ title: '나', url: 'https://b.kr/2' }, { title: '가', url: 'https://a.kr/1' }]
  }));
  const r = await b.C.callProvider('perplexity', { user: 'u', temperature: 0.7 });
  assert.deepEqual(plain(r.citations), [{ title: '가', url: 'https://a.kr/1' }, { title: '나', url: 'https://b.kr/2' }]);
  assert.equal(b.calls[0].url, 'https://api.perplexity.ai/chat/completions');
  assert.equal(b.calls[0].body.model, 'sonar');
  assert.ok(!('temperature' in b.calls[0].body));
});
test('Perplexity: Agent형 output[] 본문과 출처를 읽는다', () => {
  const { F } = boot({ coreOnly: true });
  const r = F.util.parseReply('perplexity', { output: [
    { type: 'search_results', results: [{ id: 1, title: '가', url: 'https://a.kr' }] },
    { type: 'message', content: [{ type: 'output_text', text: '본문' }] }] });
  assert.equal(r.text, '본문');
  assert.deepEqual(plain(r.citations), [{ title: '가', url: 'https://a.kr' }]);
});
test('오류 안내: 402·429·5xx·400을 나눠 알려 주고 재시도는 429·5xx만 한다', async () => {
  const run = async (status, message) => {
    const b = paid('openai', () => ({ status, body: { error: { message } } }));
    const e = await b.C.callProvider('openai', { user: 'u' }).then(() => null, (x) => x);
    return { e, n: b.calls.length };
  };
  let r = await run(402, 'no credit'); assert.match(r.e.message, /크레딧/); assert.equal(r.n, 1);
  r = await run(429, 'slow down'); assert.match(r.e.message, /한도/); assert.equal(r.n, 4);
  r = await run(503, 'busy'); assert.match(r.e.message, /서버 오류/); assert.equal(r.n, 4);
  r = await run(400, 'x'.repeat(290)); assert.ok(r.e.message.includes('x'.repeat(290))); assert.equal(r.n, 1);
});
test('시간제한: 응답이 없으면 전체 제한 시간에 끊고 안내한다', async () => {
  const b = paid('openai', () => 'hang');
  await assert.rejects(b.C.callProvider('openai', { user: 'u', timeoutMs: 30000 }), (e) => e.code === 'timeout' && /30초/.test(e.message));
});
test('모델 목록: 제공자별 응답을 읽고 쓸 수 없는 것을 걸러 낸다', async () => {
  const body = {
    'generativelanguage': { models: [{ name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-4-neon', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embed-1', supportedGenerationMethods: ['embedContent'] }, { name: 'models/gemini-3.5-flash', supportedGenerationMethods: ['generateContent'] }] },
    'api.openai.com': { data: [{ id: 'gpt-6-luna' }, { id: 'text-embedding-9' }, { id: 'gpt-4o-mini' }] },
    'api.anthropic.com': { data: [{ id: 'claude-sonnet-5-6' }] },
    'api.groq.com': { data: [{ id: 'openai/gpt-oss-20b' }, { id: 'whisper-large-v3' }] },
    'openrouter.ai': { data: [{ id: 'a/b:free', pricing: {} }, { id: 'c/d', pricing: { prompt: '0', completion: '0' } }, { id: 'e/f', pricing: { prompt: '0.1', completion: '0' } }] }
  };
  const { F, calls } = boot({ coreOnly: true, reply: (u) => ({ status: 200, body: body[Object.keys(body).find((k) => u.includes(k))] }) });
  const get = async (t, o) => plain(await F.listModels(t, 'fake-key', o));
  assert.deepEqual(await get('gemini', { freeOnly: true }), ['gemini-3.8-flash']);
  assert.deepEqual(await get('gemini'), ['gemini-3.8-flash', 'gemini-4-neon']);
  assert.deepEqual(await get('openai'), ['gpt-6-luna']);
  assert.deepEqual(await get('anthropic'), ['claude-sonnet-5-6']);
  assert.deepEqual(await get('groq'), ['openai/gpt-oss-20b']);
  assert.deepEqual(await get('openrouter'), ['a/b:free', 'c/d']);
  assert.ok(calls.every((c) => c.method === 'GET'));
});
