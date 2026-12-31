/**
 * 中継しない体の見分け方の検査（2026-11-21・別の AI の点検の S3）。
 *
 *   node --test test/
 *
 * アプリが送る 3 つの形（写真の読み取り・出欠の読み取り・AI チャット）は通し、
 * アプリが使わない道具（Google 検索・コードの実行など）と cachedContent は断る。
 */
import './helpers/quietStdout.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { 中継しない体か, 体の骨 } from '../src/hontai.mjs';

const 字 = (体) => JSON.stringify(体);

test('アプリが送る形は通す', () => {
  // 写真の読み取り（OCRRecordModal：generationConfig の responseMimeType と写真）
  const 写真 = {
    contents: [
      {
        role: 'user',
        parts: [{ text: '読んでください' }, { inlineData: { mimeType: 'image/jpeg', data: 'QUJD' } }],
      },
    ],
    generationConfig: { responseMimeType: 'application/json', thinkingConfig: { thinkingBudget: 0 } },
  };
  assert.strictEqual(中継しない体か(字(写真)), null);
  // 出欠の読み取り（AttendanceScreen：temperature）
  assert.strictEqual(
    中継しない体か(字({ contents: [{ parts: [{ text: 'x' }] }], generationConfig: { temperature: 0.1 } })),
    null
  );
  // AI チャット（AIChatBot：systemInstruction と functionDeclarations の道具。道具の返事も積む）
  const チャット = {
    contents: [
      { role: 'user', parts: [{ text: '"tools": と書いた質問' }] },
      { role: 'model', parts: [{ functionCall: { name: '的中率', args: {} } }] },
      { role: 'user', parts: [{ functionResponse: { name: '的中率', response: { tools: 'x' } } }] },
    ],
    systemInstruction: { parts: [{ text: '弓道部の記録の AI です' }] },
    tools: [
      {
        functionDeclarations: [
          { name: '的中率', description: '', parameters: { type: 'OBJECT', properties: {} } },
        ],
      },
    ],
  };
  assert.strictEqual(中継しない体か(字(チャット)), null);
});

test('アプリが使わない道具は断る（camelCase・snake_case のどちらも・混ぜても）', () => {
  for (const 道具 of [
    { googleSearch: {} },
    { google_search: {} },
    { googleSearchRetrieval: {} },
    { codeExecution: {} },
    { urlContext: {} },
    { function_declarations: [] },
    { functionDeclarations: [], googleSearch: {} },
  ]) {
    assert.ok(中継しない体か(字({ contents: [], tools: [道具] })), `${Object.keys(道具).join('+')} が通った`);
  }
  assert.ok(
    中継しない体か(字({ contents: [], tools: [{ functionDeclarations: [] }, { googleSearch: {} }] })),
    '2 つ目の道具を見ていない'
  );
  assert.ok(中継しない体か(字({ contents: [], tools: { googleSearch: {} } })), '並びでない道具が通った');
});

test('cachedContent は断る', () => {
  assert.ok(中継しない体か(字({ cachedContent: 'cachedContents/abc', contents: [] })));
  assert.ok(中継しない体か(字({ cached_content: 'cachedContents/abc', contents: [] })));
});

test('体の無いもの・見張る項目の無いものは見ない', () => {
  assert.strictEqual(中継しない体か(null), null);
  assert.strictEqual(中継しない体か('{"contents":[]}'), null);
});

// ── 12/3 の点検で見つけた素通り（空白・字の逃がし・読めない体・4MB を超える体）──

test('名と : の間に空白があっても見る（"tools" :）', () => {
  assert.ok(中継しない体か('{"contents":[],"tools" : [{"googleSearch":{}}]}'), '空白入りの tools が通った');
  assert.ok(中継しない体か('{"contents":[],"cachedContent"\n:"cachedContents/abc"}'), '改行入りの cachedContent が通った');
  // アプリの道具（functionDeclarations）は空白があっても通す
  assert.strictEqual(中継しない体か('{"contents":[],"tools" : [{"functionDeclarations":[]}]}'), null);
});

test('字を逃がして書いた名も見る（"\\u0074ools"）', () => {
  assert.ok(中継しない体か('{"contents":[],"\\u0074ools":[{"googleSearch":{}}]}'), '逃がした tools が通った');
  assert.ok(中継しない体か('{"\\u0063achedContent":"cachedContents/abc","contents":[]}'), '逃がした cachedContent が通った');
  // 文の中に逃がした字があるだけの、アプリの体は通す（読み解いて確かめる）
  assert.strictEqual(中継しない体か(字({ contents: [{ role: 'user', parts: [{ text: 'a\u0001b' }] }] })), null);
});

test('見張る項目があるのに読み解けない体は断る（読み方の緩い上流で通らないように）', () => {
  assert.ok(中継しない体か('{"tools":[{"googleSearch"'));
  assert.ok(中継しない体か('{"contents":[],"\\u0074ools":[{"googleSearch":{}}],}'));
});

test('体の骨：写真を抜いた字で見るので、4MB を超える写真の体でも道具を見つける', () => {
  const 大きい写真 = 'A'.repeat(5 * 1024 * 1024);
  const 体 = new TextEncoder().encode(
    字({
      contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/jpeg', data: 大きい写真 } }] }],
      tools: [{ googleSearch: {} }],
    })
  );
  const 骨 = 体の骨(体, 4 * 1024 * 1024);
  assert.strictEqual(骨.大きすぎ, undefined);
  assert.ok(骨.抜いた);
  assert.ok(骨.字.length < 1000, `骨が大きい（${骨.字.length}）`);
  assert.ok(中継しない体か(骨.字), '4MB を超える写真の体の道具が通った');
});

test('体の骨：写真を抜いても字が上限を超える体は、字にせず「大きすぎ」と返す', () => {
  const 長い字 = 'あ'.repeat(2 * 1024 * 1024); // 6MB（UTF-8 で 1 字 3 バイト）
  const 体 = new TextEncoder().encode(字({ contents: [{ role: 'user', parts: [{ text: 長い字 }] }] }));
  assert.deepStrictEqual(体の骨(体, 4 * 1024 * 1024), { 字: null, 抜いた: false, 大きすぎ: true });
  // 上限を渡さなければ、これまでどおり全部を字にする（中継の外の使い道）
  assert.strictEqual(体の骨(体).字.length, 字({ contents: [{ role: 'user', parts: [{ text: 長い字 }] }] }).length);
});
