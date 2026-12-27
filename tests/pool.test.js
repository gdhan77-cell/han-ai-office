'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, plain, ok, gemini429, key, POOL } = require('./harness');

const pool = (providers, extra) => ({ [POOL]: Object.assign({ version: 1, claudeFallbackEnabled: false, claudeKey: '', providers }, extra) });
const two = () => [key('g1', 'gemini', { priority: 1 }), key('q1', 'groq', { priority: 2 })];
const isG = (u) => u.includes('generativelanguage');
const isC = (u) => u.includes('api.anthropic.com');
const left = (b, id) => b.ls.json(POOL).providers.find((p) => p.id === id).cooldownUntil - Date.now();

test('첫 키 429 → 다음 키로 넘어가 성공하고, 막힌 키는 쉬게 한다', async () => {
  const b = boot({ coreOnly: true, storage: pool(two()), reply: (u) => (isG(u) ? gemini429('GenerateRequestsPerMinutePerProjectPerModel-FreeTier', '14s') : ok.chat('답')) });
  const r = await b.F.call({ user: 'u' });
  assert.equal(r.text, '답'); assert.equal(r.label, 'q1'); assert.equal(r.model, 'openai/gpt-oss-120b');
  assert.deepEqual(plain(r.tried.map((t) => [t.label, t.status, t.scope])), [['g1', 'quota', 'minute']]);
  assert.ok(left(b, 'g1') > 10000 && left(b, 'g1') <= 14000);
  /* 쉬는 키는 건너뛴다 */
  b.calls.length = 0;
  await b.F.call({ user: 'u' });
  assert.equal(b.calls.length, 1); assert.ok(!isG(b.calls[0].url));
});
test('Gemini PerDay → 다음 태평양 자정까지 쉬고, 분당 한도와 섞여 와도 일일로 본다', async () => {
  const mixed = gemini429('GenerateRequestsPerMinute-FreeTier', '20s');
  mixed.body.error.details[0].violations.push({ quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier' });
  const b = boot({ coreOnly: true, storage: pool(two()), reply: (u) => (isG(u) ? mixed : ok.chat('답')) });
  const want = b.F.util.nextPacificMidnight(Date.now()) - Date.now();
  await b.F.call({ user: 'u' });
  assert.ok(Math.abs(left(b, 'g1') - want) < 120000);
  assert.match(b.ls.json(POOL).providers[0].lastError, /무료 일일 한도 소진/);
});
test('태평양 자정: 겨울 08:00 UTC, 서머타임 07:00 UTC', () => {
  const { F } = boot({ coreOnly: true });
  const at = (s) => new Date(F.util.nextPacificMidnight(Date.parse(s))).toISOString();
  assert.equal(at('2026-12-27T05:00:00Z'), '2026-12-27T08:00:00.000Z');
  assert.equal(at('2026-12-27T08:00:00Z'), '2026-12-28T08:00:00.000Z');
  assert.equal(at('2026-07-01T05:00:00Z'), '2026-07-01T07:00:00.000Z');
});
test('일일 한도 안내에 풀리는 한국 시각이 들어간다', async () => {
  const b = boot({ coreOnly: true, storage: pool([key('g1', 'gemini')]), reply: () => gemini429('X-PerDay-FreeTier') });
  await assert.rejects(b.F.call({ user: 'u' }), /무료 일일 한도 소진.*태평양 자정\(한국 시간 오후 [45]시\)/);
});
test('Groq: Retry-After(초)를 지키고 하루 100회 가능성을 알린다', async () => {
  const b = boot({ coreOnly: true, storage: pool([key('q1', 'groq')]), reply: () => ({ status: 429, headers: { 'Retry-After': '420' }, body: { error: { message: 'Rate limit reached' } } }) });
  await assert.rejects(b.F.call({ user: 'u' }), /100회/);
  assert.ok(left(b, 'q1') > 400000 && left(b, 'q1') <= 420000);
});
test('402 → 결제 필요로 표시하고 다음 키로 넘어간다', async () => {
  const b = boot({ coreOnly: true, storage: pool([key('o1', 'openrouter', { priority: 1 }), key('q1', 'groq', { priority: 2 })]), reply: (u) => (u.includes('openrouter') ? { status: 402, body: { error: { message: 'Insufficient credits' } } } : ok.chat('답')) });
  const r = await b.F.call({ user: 'u' });
  assert.equal(r.label, 'q1'); assert.equal(r.tried[0].status, 'quota'); assert.equal(r.tried[0].scope, 'billing');
  assert.ok(left(b, 'o1') > 3000000);
});
test('모델 404 → 같은 키로 다른 모델을 시도하고, 저장된 모델명은 바꾸지 않는다', async () => {
  const b = boot({ coreOnly: true, storage: pool([key('g1', 'gemini', { model: 'gemini-9-none' })]), reply: (u) => (u.includes('9-none') ? { status: 404, body: { error: { message: 'not found' } } } : ok.gemini('답')) });
  const r = await b.F.call({ user: 'u' });
  assert.equal(r.model, 'gemini-3.8-flash'); assert.match(r.modelNote, /gemini-9-none/);
  assert.equal(b.F.load().providers[0].model, 'gemini-9-none');
  await b.F.call({ user: 'u' });
  assert.equal(b.calls.length, 3, '두 번째 호출은 없는 모델을 먼저 부르지 않는다');
});
test('모든 모델이 404 → 한 시간 쉬고 다음 키로', async () => {
  const b = boot({ coreOnly: true, storage: pool(two()), reply: (u) => (isG(u) ? { status: 404, body: '{}' } : ok.chat('답')) });
  assert.equal((await b.F.call({ user: 'u' })).label, 'q1');
  assert.equal(b.calls.filter((c) => isG(c.url)).length, b.F.MODELS.gemini.length);
  assert.ok(left(b, 'g1') > 3500000);
});
test('401·5xx·네트워크 실패도 다음 키로 넘어간다', async () => {
  for (const [bad, code] of [[{ status: 401, body: '{}' }, 'auth'], [{ status: 503, body: 'x' }, 'server'], [new Error('Failed to fetch'), 'net']]) {
    const b = boot({ coreOnly: true, storage: pool(two()), reply: (u) => (isG(u) ? bad : ok.chat('답')) });
    const r = await b.F.call({ user: 'u' });
    assert.equal(r.tried[0].status, code); assert.equal(r.label, 'q1'); assert.ok(left(b, 'g1') > 0);
  }
});
test('전부 실패 + 클로드 보완 켜짐 → 클로드가 답하고 시도 기록이 남는다', async () => {
  const b = boot({ coreOnly: true, storage: pool(two(), { claudeFallbackEnabled: true, claudeKey: 'fake-claude' }), reply: (u) => (isC(u) ? ok.claude('클로드 답') : { status: 500, body: '' }) });
  const r = await b.F.call({ user: 'u' });
  assert.equal(r.text, '클로드 답'); assert.equal(r.claudeFallback, true); assert.equal(r.model, 'claude-sonnet-5-6'); assert.equal(r.tried.length, 2);
});
test('무료 키 0개·전부 대기 중이어도 클로드 보완은 바로 동작한다', async () => {
  const claude = { claudeFallbackEnabled: true, claudeKey: 'fake-claude' };
  for (const list of [[], [key('g1', 'gemini', { cooldownUntil: Date.now() + 60000 })]]) {
    const b = boot({ coreOnly: true, storage: pool(list, claude), reply: () => ok.claude('답') });
    assert.equal((await b.F.call({ user: 'u' })).type, 'claude');
    assert.equal(b.calls.length, 1); assert.ok(isC(b.calls[0].url));
  }
});
test('보완이 꺼져 있으면 클로드를 부르지 않고 모두의 실패 원인을 알려 준다', async () => {
  const b = boot({ coreOnly: true, storage: pool(two(), { claudeKey: 'fake-claude' }), reply: (u) => (isG(u) ? { status: 401, body: '{}' } : { status: 500, body: '' }) });
  await assert.rejects(b.F.call({ user: 'u' }), (e) => e.code === 'allfail' && /g1\(키 거부\), q1\(서버 오류\)/.test(e.message));
  assert.ok(!b.calls.some((c) => isC(c.url)));
});
test('모두 대기 중: 곧 풀릴 키는 한 번 시험하고, 오래 남은 키는 부르지 않는다', async () => {
  const soon = boot({ coreOnly: true, storage: pool([key('g1', 'gemini', { cooldownUntil: Date.now() + 60000 })]), reply: () => ok.gemini('답') });
  assert.equal((await soon.F.call({ user: 'u' })).text, '답');
  const far = boot({ coreOnly: true, storage: pool([key('g1', 'gemini', { cooldownUntil: Date.now() + 5 * 3600000 })]), reply: () => ok.gemini('답') });
  await assert.rejects(far.F.call({ user: 'u' }), /시간.*뒤 재시도/);
  assert.equal(far.calls.length, 0);
});
test('생각만 하다 끝난 응답을 보고서로 내보내지 않고 다음 키로 간다', async () => {
  const b = boot({ coreOnly: true, storage: pool(two()), reply: (u) => (isG(u) ? ok.gemini('답') : null) });
  b.F.setModel('gemini', 'gemini-3.8-flash');
  const c = boot({ coreOnly: true, storage: pool([key('q1', 'groq', { priority: 1 }), key('g1', 'gemini', { priority: 2 })]), reply: (u) => (isG(u) ? ok.gemini('진짜 답') : { status: 200, body: { choices: [{ message: { content: '', reasoning: 'Let me think' }, finish_reason: 'length' }] } }) });
  const r = await c.F.call({ user: 'u' });
  assert.equal(r.text, '진짜 답'); assert.equal(r.tried[0].status, 'maxtok');
  assert.ok(left(c, 'q1') <= 0, '키 잘못이 아니므로 쉬게 하지 않는다');
});
test('호출하는 사이 추가한 키와 허브 통계를 덮어쓰지 않는다', async () => {
  let b;
  b = boot({ coreOnly: true, storage: pool([key('g1', 'gemini')]), reply: () => {
    const p = b.ls.json(POOL); p.providers.push(key('new1', 'groq', { priority: 2 })); p.stats = { freeCalls: 9 };
    b.ls.setItem(POOL, JSON.stringify(p));
    return ok.gemini('답');
  } });
  await b.F.call({ user: 'u' });
  const s = b.ls.json(POOL);
  assert.deepEqual(s.providers.map((p) => p.id), ['g1', 'new1']); assert.equal(s.stats.freeCalls, 9);
});
test('클로드 확인은 저장된 키가 아니라 방금 입력한 키로 한다', async () => {
  const b = boot({ coreOnly: true, storage: pool([], { claudeKey: 'fake-old' }), reply: () => ok.claude('연결됨') });
  const r = await b.F.testClaude('fake-new', '');
  assert.equal(b.calls[0].headers['x-api-key'], 'fake-new');
  assert.ok(r.ok); assert.match(r.message, /초 · claude-sonnet-5-6/);
  assert.ok(b.calls[0].body.max_tokens >= 512);
});
test('연결 테스트: 원인을 나눠 보여 주고 성공하면 시간·모델을 적는다', async () => {
  const t = async (reply) => boot({ coreOnly: true, reply: () => reply }).F.testProvider({ type: 'gemini', apiKey: 'fake-x', label: '테스트' });
  const good = await t(ok.gemini('연결됨'));
  assert.ok(good.ok); assert.match(good.message, /정상 ✓ [\d.]+초 · gemini-3\.8-flash/);
  const cases = [
    [new Error('Failed to fetch'), 'net', /CORS/], [{ status: 403, body: '{}' }, 'auth', /키가 거부/],
    [{ status: 400, body: { error: { message: 'API key not valid. Please pass a valid API key.' } } }, 'auth', /키가 거부/],
    [{ status: 404, body: '{}' }, 'model', /모델명을 찾지 못/], [gemini429('A-PerDay'), 'quota', /일일 한도/], [gemini429('A-PerMinute'), 'quota', /분당 한도/],
    [{ status: 402, body: '{}' }, 'quota', /크레딧/], [{ status: 400, body: { error: { message: 'bad field' } } }, 'http', /bad field/]
  ];
  for (const [reply, code, re] of cases) { const r = await t(reply); assert.equal(r.ok, false); assert.equal(r.code, code); assert.match(r.message, re); }
});
test('OpenRouter가 HTTP 200에 담아 보낸 오류도 알아본다', async () => {
  const b = boot({ coreOnly: true, storage: pool([key('o1', 'openrouter')]), reply: () => ({ status: 200, body: { error: { code: 429, message: 'Rate limit exceeded: free-models-per-day' } } }) });
  await assert.rejects(b.F.call({ user: 'u' }), /일일 한도/);
});
test('오류 문구에 섞인 키 조각을 가린다', async () => {
  const b = boot({ coreOnly: true, storage: pool([key('q1', 'groq')]), reply: () => ({ status: 401, body: { error: { message: 'Incorrect API key: ' + 'gsk_' + 'FAKEFAKE1234' } } }) });
  await assert.rejects(b.F.call({ user: 'u' }), (e) => !/FAKEFAKE/.test(e.message));
});

/* ── free-ai-hub 호환 ── */
const hub = () => ({
  version: 1, mode: 'free_first', claudeFallbackEnabled: false, claudeKey: 'fake-claude', claudeModel: 'claude-sonnet-5-6',
  providers: [
    key('g1', 'gemini', { priority: 1, model: 'gemini-3.5-flash', lastStatus: { state: 'ok', at: 1, msg: '연결 정상' } }),
    key('a1', 'anthropic', { priority: 2, model: 'claude-sonnet-5-5', lastStatus: { state: 'fail', at: 2, msg: 'x' } }),
    key('a2', 'anthropic', { priority: 3, model: 'claude-opus-4-5' }),
    key('q1', 'groq', { priority: 4, model: 'openai/gpt-oss-20b', lastStatus: { state: 'unknown', at: null, msg: '' } })
  ],
  stats: { freeCalls: 12, claudeSaved: 340, failovers: 3, logs: [{ from: 'a' }] }
});
test('허브 풀: load만 해도, save를 해도 anthropic 칸·통계·모드가 그대로다', () => {
  const src = hub();
  const b = boot({ coreOnly: true, storage: { [POOL]: src } });
  const p = b.F.load();
  assert.deepEqual(plain(p.providers.map((x) => x.id)), ['g1', 'q1'], '화면·호출에는 쓰지 않는다');
  for (const step of ['load', 'save']) {
    if (step === 'save') b.F.save(p);
    const s = b.ls.json(POOL);
    assert.deepEqual(s.providers.map((x) => x.id), ['g1', 'a1', 'a2', 'q1'], step);
    assert.deepEqual(s.providers.slice(1, 3), src.providers.slice(1, 3), step);
    assert.deepEqual(s.providers[0].lastStatus, src.providers[0].lastStatus);
    assert.deepEqual(s.stats, src.stats); assert.equal(s.mode, 'free_first'); assert.equal(s.claudeFallbackEnabled, false);
  }
});
test('허브 풀: 키를 지우거나 더하거나 순서를 바꿔도 anthropic 칸은 남는다', async () => {
  const b = boot({ coreOnly: true, storage: { [POOL]: hub() }, reply: () => ok.gemini('답') });
  let p = b.F.load(); p.providers.reverse(); b.F.save(p);
  assert.deepEqual(b.ls.json(POOL).providers.map((x) => x.id), ['q1', 'a1', 'a2', 'g1']);
  p = b.F.load(); p.providers = p.providers.filter((x) => x.id !== 'q1'); b.F.save(p);
  assert.deepEqual(b.ls.json(POOL).providers.map((x) => x.id), ['a1', 'a2', 'g1']);
  b.F.setKey('openrouter', 'fake-new'); await b.F.call({ user: 'u' });
  const s = b.ls.json(POOL);
  assert.deepEqual(s.providers.map((x) => x.type), ['anthropic', 'anthropic', 'gemini', 'openrouter']);
  assert.ok(s.providers[3].priority > 3, '새 칸은 맨 뒤 순서');
});
test('mode ↔ 클로드 보완 스위치 대응', () => {
  const on = (mode, sw) => boot({ coreOnly: true, storage: { [POOL]: { mode, claudeFallbackEnabled: sw, providers: [] } } });
  assert.equal(on('free_only', true).F.load().claudeFallbackEnabled, false);
  assert.equal(on('claude_fallback', false).F.load().claudeFallbackEnabled, true);
  assert.equal(on('free_first', false).F.load().claudeFallbackEnabled, false);
  assert.equal(on('free_first', true).F.load().claudeFallbackEnabled, true);
  const b = on('claude_fallback', true);
  const p = b.F.load(); p.claudeFallbackEnabled = false; b.F.save(p);
  assert.equal(b.ls.json(POOL).mode, 'free_only');
});
test('깨진 저장값·이상한 항목이 있어도 멈추지 않는다', () => {
  assert.equal(boot({ coreOnly: true, storage: { [POOL]: '{깨짐' } }).F.load().providers.length, 0);
  const b = boot({ coreOnly: true, storage: { [POOL]: { providers: [null, 3, { type: '미래' , id: 'x' }, key('g1', 'gemini')] } } });
  const p = b.F.load(); assert.equal(p.providers.length, 1); b.F.save(p);
  assert.deepEqual(b.ls.json(POOL).providers.map((x) => x.id), ['x', 'g1']);
});
