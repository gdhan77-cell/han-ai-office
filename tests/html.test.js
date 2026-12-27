'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { HTML, CORE, APP, boot, plain } = require('./harness');

test('HTML 뼈대: 시작·끝·스크립트 쌍·문법', () => {
  assert.ok(HTML.startsWith('<!DOCTYPE html>')); assert.ok(HTML.trimEnd().endsWith('</html>'));
  assert.equal((HTML.match(/<script\b/g) || []).length, 2); assert.equal((HTML.match(/<\/script>/g) || []).length, 2);
  for (const s of [CORE, APP]) { assert.ok(!/<\/?script/i.test(s)); new vm.Script(s); }
  assert.ok(!/<(script|link|img)[^>]+(src|href)=["']https?:/i.test(HTML), '외부 의존성 없음');
});
test('HTML 태그 짝이 맞고 id가 겹치지 않는다', () => {
  const body = HTML.slice(HTML.indexOf('<body>')).replace(/<!--[\s\S]*?-->/g, '').replace(/<script>[\s\S]*?<\/script>/g, '');
  const VOID = new Set(['input', 'br', 'img', 'hr', 'meta', 'link']);
  const stack = [];
  for (const m of body.matchAll(/<(\/?)([a-z][a-z0-9]*)\b[^>]*>/gi)) {
    const t = m[2].toLowerCase();
    if (VOID.has(t)) continue;
    if (!m[1]) stack.push(t); else if (t !== 'html') assert.equal(stack.pop(), t, m[0] + ' 근처');
  }
  assert.deepEqual(stack, []);
  const ids = [...body.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length);
  /* 앱이 $('…')로 부르는 고정 id는 실제로 있어야 한다 */
  const dynamic = new Set(['mText', 'mTaskSel', 'mAI', 'mInstr', 'mRejectText']);
  for (const m of APP.matchAll(/\$\('([A-Za-z]\w*)'\)/g)) if (!dynamic.has(m[1])) assert.ok(ids.includes(m[1]), m[1]);
  for (const p of ['anthropic', 'openai', 'gemini', 'perplexity', 'groq', 'openrouter']) for (const k of ['key_', 'model_', 'ml_', 'st_']) assert.ok(ids.includes(k + p), k + p);
});
test('퇴역·유료 전용 모델이 기본값·후보 목록에 없다', () => {
  const { F, C } = boot();
  const active = plain([C.DEFAULTS.models, Object.values(F.TYPES).map((t) => t.model), F.MODELS, F.PAID_MODELS]);
  const txt = JSON.stringify(active);
  for (const m of ['claude-sonnet-4-5', 'gemini-2.5', 'gemini-2.0', '"gemini-3.5-flash"', 'gemini-3-flash-preview', 'baidu/ernie', 'gpt-4', 'llama-3', 'gemini-4-neon', 'gemini-4-carbon']) assert.ok(!txt.includes(m), m);
  assert.deepEqual(plain(C.DEFAULTS.models), { anthropic: 'claude-sonnet-5-6', openai: 'gpt-6-luna', gemini: 'gemini-3.8-flash', perplexity: 'sonar' });
  /* RETIRED 표와 주석을 뺀 소스에도 없어야 한다 */
  const src = HTML.replace(/var RETIRED = \{[\s\S]*?\n  \};/, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  for (const m of ['claude-sonnet-4-5', 'gemini-2.5-flash', 'baidu/ernie-5.5-flash-preview:free', 'gpt-4o-mini']) assert.ok(!src.includes(m), m);
});
test('조직 구조: 5개 층·14개 부서의 id·이름·담당자·기본 AI가 그대로다', () => {
  const { C } = boot();
  assert.deepEqual(plain(C.FLOORS.map((f) => [f.no, f.name])), [['5F', '대표실'], ['4F', '명리·사업'], ['3F', '교육·콘텐츠'], ['2F', '창작·집필'], ['1F', '로비·비서실']]);
  assert.deepEqual(plain(C.DEPTS.map((d) => [d.id, d.floor, d.name, d.who, d.ai].join('|'))), [
    'myeongri|f4|명리·사주분석팀|서윤 팀장|anthropic', 'tarot|f4|타로·고객응대팀|하린 주임|openai', 'blog|f4|SNS·출판·홍보팀|다온 사원|anthropic',
    'poem|f3|시낭송교육·콘텐츠팀|미르 강사|anthropic', 'youtube|f3|유튜브·영상기획팀|태오 PD|gemini', 'design|f3|디자인·카드뉴스팀|소이 사원|gemini',
    'theater|f3|시극팀|여울 연출|anthropic', 'healing|f3|시치유팀|온유 상담사|openai',
    'novel|f2|소설·창작팀|이안 작가|anthropic', 'edit|f2|퇴고·교정팀|정우 교정위원|anthropic', 'research|f2|평론·자료조사팀|하윤 연구원|perplexity',
    'secretary|f1|비서실|연지 실장|yeonji', 'admin|f1|총무·일정팀|보람 주임|gemini', 'legal|f1|법무팀|한결 법무담당|perplexity']);
});
test('관제: 원칙 문구·기존 카드·새 카드·기준일', () => {
  const { C } = boot();
  assert.ok(HTML.includes('대본·원고는 <b>초안·임시저장까지만</b>, 최종 발행은 <b>대표님 확인 후</b>'));
  assert.ok(HTML.includes('🛰️ 관제')); assert.ok(HTML.includes('2026-12-27 링크 확인'));
  assert.equal(C.OPS_CARDS.length, 10);
  assert.ok(C.OPS_CARDS.some((c) => c.url === 'https://gdhan77-cell.github.io/hansol-saju/v2/'));
});
test('저장소에 올릴 파일에 실제 키처럼 보이는 값이 없다', () => {
  const files = ['index.html', 'README.md', ...fs.readdirSync(__dirname).map((f) => 'tests/' + f)];
  for (const f of files) assert.ok(!/(sk-(ant|proj|or)-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9]{20,}|gsk_[A-Za-z0-9]{16,}|AIza[A-Za-z0-9_-]{20,}|pplx-[A-Za-z0-9]{16,})/.test(fs.readFileSync(path.join(__dirname, '..', f), 'utf8')), f);
});
