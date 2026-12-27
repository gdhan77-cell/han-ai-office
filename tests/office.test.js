'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, plain, ok, key, STATE, POOL } = require('./harness');

const task = (x) => Object.assign({ id: 't1', deptId: 'poem', title: '지도안', ai: 'auto', status: 'awaiting', created: '2026-12-26T01:00:00.000Z', updated: '2026-12-26T02:00:00.000Z', messages: [], refs: [], report: '', followups: [] }, x);
function office(tasks, settings, opts) {
  const b = boot(Object.assign({ storage: { [STATE]: { v: 1, settings: settings || {}, tasks: tasks || [] } } }, opts));
  b.C.loadState();
  return b;
}
const settle = async (f) => { for (let i = 0; i < 400 && !f(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(f(), '기다리던 상태가 되지 않음'); };

/* ── 보고서 읽기 ── */
test('parseFollowups: 제목 변형을 모두 읽는다', () => {
  const { C } = boot();
  const want = ['날짜를 정해 주세요', '예산을 정해 주세요'];
  const heads = ['■ 대표님 확인 필요', '**대표님 확인 필요**', '### 대표님 확인 필요', '### **■ 대표님 확인 필요**', '4) 대표님 확인 필요', '4. **대표님 확인 필요**', '- 대표님 확인 필요', '대표님 확인 필요:', '■ 대표님 확인 필요 (2건)', '■ 대표님 확인 필요 사항', '■ 대표님이 결정하실 것', '■ 아래 두 가지는 대표님 확인 필요', '■ 확인 필요'];
  for (const h of heads) for (const [a, z] of [['1. ', '2. '], ['- ', '- '], ['• ', '• '], ['1) ', '2) '], ['① ', '② ']]) {
    const r = '■ 핵심 내용\n1. 본문\n\n' + h + '\n' + a + want[0] + '\n' + z + want[1] + '\n\n■ 근거·확인한 사실\n1. 사실\n- 끝 -';
    assert.deepEqual(plain(C.parseFollowups(r)), want, h + ' / ' + a);
  }
});
test('parseFollowups: 번호 매긴 다음 절·하위 줄·없음·표시 없는 문장', () => {
  const { C } = boot();
  const p = (s) => plain(C.parseFollowups(s));
  assert.deepEqual(p('4) 대표님 확인 필요\n- 하나\n- 둘\n5) 근거\n- 사실'), ['하나', '둘']);
  assert.deepEqual(p('■ 대표님 확인 필요\n1. 하나\n   - 이유: 비용\n2. 둘'), ['하나 — 이유: 비용', '둘']);
  assert.deepEqual(p('■ 대표님 확인 필요\n1. **날짜**: 정해 주세요\n**근거**\n- 사실'), ['날짜: 정해 주세요']);
  assert.deepEqual(p('■ 대표님 확인 필요\n- 없음\n- 끝 -'), []);
  assert.deepEqual(p('■ 대표님 확인 필요\n날짜를 정해 주세요.'), ['날짜를 정해 주세요.']);
  assert.deepEqual(p('대표님 확인 필요: 날짜를 정해 주세요'), ['날짜를 정해 주세요']);
});
test('parseFollowups: 본문 항목의 "확인 필요"에 속지 않고, 잘리거나 형식이 없으면 있는 만큼만', () => {
  const { C } = boot();
  const p = (s) => plain(C.parseFollowups(s));
  assert.deepEqual(p('■ 핵심 내용\n1. 시행일 확인 필요\n2. 본문\n■ 대표님 확인 필요\n1. 진짜'), ['진짜']);
  assert.deepEqual(p('■ 대표님 확인 필요\n1. 하나\n2. 둘 (중간에 잘'), ['하나', '둘 (중간에 잘']);
  for (const s of ['', null, '형식 없는 글입니다.\n둘째 줄']) assert.deepEqual(p(s), []);
  assert.equal(p('■ 대표님 확인 필요\n' + Array.from({ length: 9 }, (_, i) => (i + 1) + '. 항목').join('\n')).length, 6);
});
test('데모 보고서 14개가 새 형식을 지키고 확인 항목이 읽힌다', () => {
  const { C } = boot();
  for (const d of C.DEPTS) {
    const r = C.demoReport(d, '지시', [], '');
    for (const h of ['■ 한 줄 결론', '■ 핵심 내용', '■ 바로 쓸 수 있는 자료', '■ 대표님 확인 필요', '■ 근거·확인한 사실']) assert.ok(r.includes(h), d.id + h);
    assert.equal(C.parseFollowups(r).length, 3, d.id);
    assert.ok(C.conclusionOf(r).length > 10, d.id);
    assert.ok(r.trim().endsWith('- 끝 -'));
  }
});
test('cleanReport: 전체를 감싼 코드펜스와 생각 태그만 벗긴다', () => {
  const { C } = boot();
  assert.equal(C.cleanReport('```markdown\n■ 결론\n내용\n```'), '■ 결론\n내용');
  assert.equal(C.cleanReport('```\n■ 결론'), '■ 결론');
  assert.equal(C.cleanReport('<think>생각</think>\n■ 결론'), '■ 결론');
  assert.equal(C.cleanReport('본문\n```\n코드\n```'), '본문\n```\n코드\n```');
});

/* ── 프롬프트 ── */
test('buildUser: 자료·앞선 보고서·전체가 상한을 넘지 않고 생략 표시가 붙는다', () => {
  const { C } = boot();
  const L = C.LIMITS;
  assert.deepEqual([L.ref, L.refs, L.prev, L.file, L.total], [1200, 4000, 3500, 6000, 12000]);
  const refs = Array.from({ length: 5 }, (_, i) => ({ dept: '부서' + i, title: '제목', report: '나'.repeat(9000) }));
  const past = { messages: [{ role: 'user', text: '첫 지시' }, { role: 'user', text: '라'.repeat(5000) }, { role: 'user', text: '지금' }] };
  for (const n of [10, 3000, 8000, 10900, 11500, 50000]) for (const r of [refs, refs.slice(0, 1), []]) for (const prev of ['다'.repeat(20000), '']) {
    const u = C.buildUser(past, '가'.repeat(n), r, prev);
    assert.ok(u.length <= L.total, n + ' → ' + u.length);
    assert.ok(u.includes('[대표님 지시]'));
    if (n <= 11000) assert.equal(u.split('가').length - 1, n, '지시문은 온전해야 한다');
    if (n > 11000 || r.length || prev) assert.ok(u.includes('(이하 생략)'));
    assert.ok((u.match(/나/g) || []).length <= L.refs); assert.ok((u.match(/다/g) || []).length <= L.prev);
  }
  assert.ok((C.buildUser({}, 'x', refs.slice(0, 1), '').match(/나/g) || []).length <= L.ref);
});
test('buildUser: 이어서 지시할 때 처음 지시가 함께 전달된다', () => {
  const { C } = boot();
  const u = C.buildUser({ messages: [{ role: 'user', text: '60분 수업 지도안' }, { role: 'ai', text: '보고' }, { role: 'user', text: '더 짧게' }] }, '더 짧게', [], '앞 보고서');
  assert.match(u, /\[이 업무의 이전 지시\]\n- 60분 수업 지도안/);
  assert.ok(u.indexOf('앞 보고서') < u.indexOf('[대표님 지시]\n더 짧게'));
});
test('buildSystem: 한국 날짜·형식·분량·원래 페르소나가 들어간다', () => {
  const { C } = boot();
  const today = new Date().toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul', year: 'numeric', month: 'long', day: 'numeric' });
  for (const d of C.DEPTS) { const s = C.buildSystem(d); for (const x of [d.persona, today, '■ 근거·확인한 사실', '전체 분량은', '최종 발행은 대표님 확인 후']) assert.ok(s.includes(x), d.id + x); }
});

/* ── 상태·결재 흐름 ── */
test('새로고침으로 멈춘 업무는 반려로 돌아오고 앞선 보고서는 남는다', () => {
  const { C } = office([task({ status: 'working', report: '앞선 보고서', retry: { prompt: '지시', refs: [] } })]);
  const t = C.state.tasks[0];
  assert.equal(t.status, 'rejected'); assert.match(t.rejectReason, /새로고침/); assert.equal(t.messages.at(-1).role, 'sys');
  assert.equal(t.report, '앞선 보고서'); assert.equal(t.retry.prompt, '지시');
});
test('대표님 차례의 [보고서 보기]가 실제 업무 번호를 연다', () => {
  const { C } = office([task({ status: 'approved', followups: ['정해 주세요'] })]);
  const h = C.ceoHTML();
  assert.ok(h.includes('data-open="t1"')); assert.ok(!h.includes('data-open="1"'));
});
test('지시 → 승인 → 대표님 차례, 데모 보고서는 데모로 표시된다', async () => {
  const { C } = office([]);
  assert.equal(C.decideMode().kind, 'demo');
  const t = C.newTask('poem', 'auto', '지도안', {});
  assert.equal(t.status, 'working');
  await settle(() => t.status === 'awaiting');
  assert.match(C.providerTag(t), /데모\(모의\)/); assert.match(C.taskMarkdown(t), /담당 AI: 데모\(모의\)/); assert.match(C.taskMarkdown(t), /데모\(모의\) 보고서/);
  C.approveTask(t.id); C.approveTask(t.id);
  assert.equal(t.status, 'approved'); assert.equal(t.followups.length, 3);
  assert.equal(t.messages.filter((m) => /승인했습니다/.test(m.text)).length, 1, '두 번 눌러도 한 번만');
});
test('반려 사유와 앞선 보고서·처음 지시가 재작업에 전달된다', async () => {
  const { C, calls } = office([task({ report: '초안A', messages: [{ role: 'user', text: '원래 지시' }, { role: 'ai', text: '초안A', provider: 'openai' }] })], { keys: { openai: 'fake-paid' } }, { reply: () => ok.chat('■ 새 보고서') });
  C.rejectTask('t1', '근거가 부족합니다', true); C.rejectTask('t1', '두 번째 클릭', true);
  const t = C.state.tasks[0];
  await settle(() => t.status === 'awaiting');
  assert.equal(calls.length, 1);
  const u = calls[0].body.messages[1].content;
  for (const x of ['근거가 부족합니다', '초안A', '원래 지시']) assert.ok(u.includes(x), x);
  assert.equal(t.report, '■ 새 보고서'); assert.equal(t.rejectReason, '');
});
test('AI 오류: 새 업무는 반려 + 다시 시도, 승인된 업무는 원래 상태를 지킨다', async () => {
  let bad = true;
  const { C } = office([task({ status: 'approved', report: '좋은 보고서', followups: ['하나'], messages: [{ role: 'user', text: '처음' }, { role: 'ai', text: '좋은 보고서', provider: 'openai' }] })], { keys: { openai: 'fake-paid' } }, { reply: () => (bad ? { status: 401, body: '{}' } : ok.chat('살아난 보고서')) });
  const n = C.newTask('blog', 'openai', '새 글', {});
  await settle(() => n.status === 'rejected');
  assert.match(n.rejectReason, /키가 거부/); assert.equal(C.prevReportOf(n), '', '오류 안내문을 앞선 보고서로 넘기지 않는다');
  const old = C.state.tasks[0];
  await C.runTask(old, '이어서', {});
  assert.equal(old.status, 'approved'); assert.equal(old.report, '좋은 보고서'); assert.deepEqual(plain(old.followups), ['하나']);
  bad = false;
  C.retryTask(n.id);
  await settle(() => n.status === 'awaiting');
  assert.equal(n.report, '살아난 보고서'); assert.equal(n.retry, undefined);
});
test('무료 AI 배지가 다음 실행에 남지 않는다', async () => {
  const { C } = office([task({ aiVia: 'Gemini 1', messages: [{ role: 'user', text: 'a' }, { role: 'ai', text: '무료 답', provider: 'free', via: 'Gemini 1' }] })]);
  const t = C.state.tasks[0];
  assert.match(C.providerTag(t), /무료 AI · Gemini 1/);
  const p = C.runTask(t, '다시', {});
  assert.equal(t.aiVia, '');
  await p;
  assert.match(C.providerTag(t), /데모/); assert.ok(!/무료 AI/.test(C.providerTag(t)));
});
test('실제 AI에게 데모 보고서를 앞선 보고서로 넘기지 않는다', () => {
  const { C } = office([task({ report: '모의', messages: [{ role: 'ai', text: '모의', provider: 'demo' }] })], { keys: { openai: 'fake-paid' } });
  assert.equal(C.prevReportOf(C.state.tasks[0]), '');
});
test('자동 모드에서 무료 키만 있으면 데모가 아니라 무료 AI로 답한다', () => {
  const b = boot({ storage: { [POOL]: { providers: [key('g1', 'gemini')] } } });
  assert.equal(b.C.decideMode().kind, 'free');
  b.C.state.settings.mode = 'demo';
  assert.equal(b.C.decideMode().kind, 'demo');
});
test('길이 한도에서 잘린 보고서에는 안내가 붙는다', async () => {
  const { C } = office([], { keys: { openai: 'fake-paid' } }, { reply: () => ({ status: 200, body: { choices: [{ message: { content: '■ 대표님 확인 필요\n1. 하나' }, finish_reason: 'length' }] } }) });
  const t = C.newTask('blog', 'openai', '글', {});
  await settle(() => t.status === 'awaiting');
  assert.match(t.report, /길이 한도에서 잘렸습니다/); assert.deepEqual(plain(C.parseFollowups(t.report)), ['하나']);
});

/* ── 출처·HTML 안전 ── */
test('출처가 화면·md에 나오고 위험한 주소는 링크가 되지 않는다', async () => {
  const { C } = office([], { keys: { perplexity: 'fake-paid' } }, { reply: () => ok.chat('본문[1]', { citations: ['https://a.kr/1'], search_results: [{ title: '<b>제목</b>', url: 'https://a.kr/1' }] }) });
  const t = C.newTask('research', 'perplexity', '조사', {});
  await settle(() => t.status === 'awaiting');
  const h = C.msgHTML(t.messages.at(-1), 1, t.id);
  assert.match(h, /참고 출처/); assert.match(h, /href="https:\/\/a\.kr\/1"/); assert.ok(!h.includes('<b>제목</b>'));
  assert.match(C.taskMarkdown(t), /참고 출처\n1\. <b>제목<\/b> — https:\/\/a\.kr\/1/);
  assert.ok(!C.msgHTML({ role: 'ai', text: 'x', citations: [{ title: 't', url: 'javascript:alert(1)' }] }, 0, 't').includes('javascript:'));
});
test('esc와 렌더 함수가 사용자 입력·보고서를 그대로 끼워 넣지 않는다', () => {
  const evil = '<script>alert("1")</script>\'&<img src=x onerror=1>';
  const { C, F } = boot();
  for (const e of [C.esc, F.util.esc]) assert.equal(e('<a href="x">\'&'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
  const b = office([task({ status: 'approved', title: evil, report: evil, followups: [evil], aiVia: evil, messages: [{ role: 'user', text: evil, file: evil, refs: [{ dept: evil, title: evil }] }, { role: 'ai', text: evil, provider: 'free', via: evil, model: evil }, { role: 'sys', text: evil }] })]);
  const t = b.C.state.tasks[0];
  const html = b.C.ceoHTML() + b.C.providerTag(t) + t.messages.map((m, i) => b.C.msgHTML(m, i, t.id)).join('');
  assert.ok(html.includes('&lt;script&gt;')); assert.ok(!/<script|<img src=x/.test(html));
});
test('저장본·백업의 조작된 id·시각이 HTML 속성으로 새지 않는다', () => {
  const { C } = office([task({ id: '"><img src=x onerror=1>', status: 'approved', followups: ['a'], updated: '"><b>', messages: [{ role: 'ai', text: 'x', at: '"><i>' }] })]);
  const t = C.state.tasks[0];
  assert.match(t.id, /^[\w-]+$/); assert.ok(!/<img|<i>/.test(C.ceoHTML() + C.msgHTML(t.messages[0], 0, t.id)));
});

/* ── 백업·복원 ── */
test('백업에 API 키·무료 풀 키·브리지 토큰이 없다 (글 속에 섞인 키까지)', () => {
  const K = { anthropic: 'fake-anthropic-key-111', openai: 'fake-openai-key-222', gemini: 'fake-gemini-key-333', perplexity: 'fake-pplx-key-444' };
  const b = boot({ storage: {
    [STATE]: { settings: { keys: K, company: '오피스', proxy: 'https://p.kr/?token=fake-proxy-token' }, tasks: [task({ report: '메모 ' + K.openai })], seq: 7 },
    [POOL]: { claudeKey: 'fake-pool-claude-555', providers: [key('g1', 'gemini', { apiKey: 'fake-pool-gemini-666' }), key('a1', 'anthropic', { apiKey: 'fake-hub-anthropic-777' })] },
    'hanoffice.squad.v1': { token: 'fake-bridge-token-888' } } });
  b.C.loadState(); b.C.squad.cfg.token = 'fake-bridge-token-888';
  const out = b.C.buildBackup(false), txt = JSON.stringify(out);
  for (const s of [...Object.values(K), 'fake-pool-claude-555', 'fake-pool-gemini-666', 'fake-hub-anthropic-777', 'fake-bridge-token-888', 'fake-proxy-token']) assert.ok(!txt.includes(s), s);
  assert.equal(out.settings.keys, undefined); assert.equal(out.v, 1); assert.equal(out.seq, 7); assert.ok(out.exportedAt); assert.equal(out.tasks.length, 1); assert.equal(out.settings.company, '오피스');
  const withKeys = b.C.buildBackup(true);
  assert.deepEqual(plain(withKeys.settings.keys), K); assert.ok(!JSON.stringify(withKeys).includes('fake-pool-gemini-666'));
});
test('복원: 업무·설정은 바뀌고 지금 키는 그대로, 옛 모델명은 치환된다', () => {
  const a = office([task({ id: 'old1', title: '옮길 업무', messages: [{ role: 'user', text: 'a' }] })], { company: '새 이름', maxTokens: 3000, models: { openai: 'gpt-6.2-sol' } });
  const file = JSON.parse(JSON.stringify(a.C.buildBackup(false))); file.settings.models.anthropic = 'claude-sonnet-5-5'; file.settings.keys = { openai: 'fake-from-file', gemini: 'fake-file-gemini' };
  const b = office([task()], { keys: { openai: 'fake-mine' } });
  assert.equal(b.C.restoreBackup(JSON.stringify(file)), true);
  const s = b.C.state;
  assert.deepEqual(plain(s.tasks.map((t) => t.title)), ['옮길 업무']); assert.equal(s.settings.company, '새 이름'); assert.equal(s.settings.maxTokens, 3000);
  assert.equal(s.settings.models.openai, 'gpt-6.2-sol'); assert.equal(s.settings.models.anthropic, 'claude-sonnet-5-6');
  assert.equal(s.settings.keys.openai, 'fake-mine'); assert.equal(s.settings.keys.gemini, 'fake-file-gemini', '빈 칸만 채운다');
  assert.equal(b.ls.json(STATE).tasks[0].title, '옮길 업무');
});
test('복원: 잘못된 파일·취소·저장 실패면 지금 상태를 그대로 둔다', () => {
  const b = office([task()], { company: '지금' });
  const before = JSON.stringify([b.C.state.tasks, b.C.state.settings]);
  for (const bad of ['', '{깨짐', '[]', 'null', '"글"', '{}', '{"tasks":{}}', '{"tasks":[],"settings":[]}', '{"tasks":[{"id":"x","deptId":"없는부서"}]}', '{"v":99,"tasks":[]}']) assert.throws(() => b.C.restoreBackup(bad), (e) => !!e.code, bad);
  assert.equal(JSON.stringify([b.C.state.tasks, b.C.state.settings]), before);
  const no = office([task()], {}, { confirm: () => false });
  assert.equal(no.C.restoreBackup('{"tasks":[]}'), false); assert.equal(no.C.state.tasks.length, 1);
  b.ls.setItem = () => { throw new Error('QuotaExceeded'); };
  assert.throws(() => b.C.restoreBackup('{"tasks":[]}'), /저장 공간/); assert.equal(b.C.state.tasks.length, 1);
});
test('깨진 저장본은 원문을 따로 남긴다, 예전 부서별 형식도 읽는다', () => {
  const b = boot({ storage: { [STATE]: '{깨짐' } }); b.C.loadState();
  assert.equal(b.ls.getItem(STATE + '.broken'), '{깨짐');
  const c = boot({ storage: { [STATE]: { depts: [{ id: 'poem', tasks: [{ id: 'a1', title: '옛 업무', status: 'done' }] }] } } }); c.C.loadState();
  assert.equal(c.C.state.tasks[0].status, 'approved'); assert.equal(c.C.state.tasks[0].deptId, 'poem');
});

/* ── 브리지(가짜 응답만, 실제 시트에는 쓰지 않는다) ── */
test('브리지: 시간 초과면 안내하고 불러오는 중 표시가 풀린다', async () => {
  const b = boot({ reply: () => 'hang' });
  b.C.squad.items = [{ id: 'T1', task: '앞서 받은 지시', status: 'pending' }];
  await b.C.refreshOps(false);
  assert.equal(b.C.squad.loading, false); assert.match(b.C.squad.error, /20초/); assert.equal(b.C.squad.items.length, 1, '앞서 받은 목록은 지우지 않는다');
  assert.match(b.els.opsList.innerHTML, /다시 불러오기/); assert.equal(b.els.opsRefresh.disabled, false);
});
test('브리지: HTML·HTTP 오류·네트워크·ok:false를 나눠 안내한다', async () => {
  const cases = [[{ status: 200, body: '<!DOCTYPE html><title>로그인</title>' }, 'html', /\/exec.*공개 범위/], [{ status: 403, body: 'x' }, 'http', /HTTP 403/], [new TypeError('Failed to fetch'), 'net', /CORS/], [{ status: 200, body: { ok: false, error: '토큰 오류' } }, 'bridge', /토큰 오류/]];
  for (const [reply, code, re] of cases) await assert.rejects(boot({ reply: () => reply }).C.SQUAD_CLIENT.get('ping'), (e) => e.code === code && re.test(e.message));
  const good = await boot({ reply: () => ({ status: 200, body: { ok: true, sheetName: 'Tasks' } }) }).C.SQUAD_CLIENT.get('ping');
  assert.equal(good.sheetName, 'Tasks');
});
test('작업함에 올리기: 부서명·결론·담당·분류를 싣고 두 번 올라가지 않는다', async () => {
  const { C, calls } = office([task({ report: '■ 한 줄 결론\n60분이 알맞습니다.', messages: [{ role: 'user', text: 'a' }, { role: 'ai', text: 'x', provider: 'anthropic' }] })], {}, { reply: () => ({ status: 200, body: { ok: true, item: { id: 'T9' } } }) });
  await Promise.all([C.postToSquad('t1'), C.postToSquad('t1')]); await C.postToSquad('t1');
  assert.equal(calls.length, 1);
  const q = calls[0].body;
  assert.deepEqual([q.action, q.task, q.assignee, q.category], ['add', '[시낭송교육·콘텐츠팀] 지도안 — 60분이 알맞습니다.', '클로드', '검수']);
  const who = (provider, ai) => C.squadPayload(Object.assign(plain(C.state.tasks[0]), { ai: ai || 'auto', messages: [{ role: 'ai', text: 'x', provider }] })).assignee;
  assert.deepEqual([who('openai'), who('gemini'), who('free'), who('demo'), who('anthropic', 'yeonji')], ['챗GPT', '제미나이', '무료AI', '연지(피클)', '연지(피클)']);
});
