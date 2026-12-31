/**
 * 個人ID を替えた人の、前の ID の所属の証を消す（POST /akashi。src/akashi.mjs。2026-12-06）。
 *
 *   node --test test/
 */
import './helpers/quietStdout.cjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { 古い証を消す, 頼みを読む, 生きている鍵たち, 古い証か } from '../src/akashi.mjs';
import { 証の控えを忘れる } from '../src/kojin.mjs';

const 企画 = 'kyudoscoremanager';
const 今 = Date.UTC(2026, 11, 6, 3, 0, 0);
const 団体 = '265000';

async function 偽のサービスアカウント() {
  const 組 = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify']
  );
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', 組.privateKey)).toString('base64');
  return {
    type: 'service_account',
    project_id: 企画,
    client_email: `akashi@${企画}.iam.gserviceaccount.com`,
    private_key: `-----BEGIN PRIVATE KEY-----\n${der.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`,
  };
}
const env = { FIREBASE_SA_KEYS: JSON.stringify(await 偽のサービスアカウント()) };

const 欄に = (o) =>
  Object.fromEntries(
    Object.entries(o).map(([k, v]) => [
      k,
      typeof v === 'boolean'
        ? { booleanValue: v }
        : v instanceof Date
          ? { timestampValue: v.toISOString() }
          : { stringValue: String(v) },
    ])
  );
const 根 = `projects/${企画}/databases/(default)/documents`;

/** 偽の雲。文書 は道 → 欄。問い合わせは集まりの名と等しい欄で絞る。消した道を返す */
function 偽の雲(文書) {
  const 消した = [];
  const 送る = async (宛先, 頼み = {}) => {
    const 道 = String(宛先);
    if (道.startsWith('https://oauth2.googleapis.com/token'))
      return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }), { status: 200 });
    const 本体 = 道.split('/documents')[1] || '';
    if (頼み.method === 'DELETE') {
      消した.push(decodeURIComponent(本体.replace(/^\//, '')));
      return new Response('{}', { status: 200 });
    }
    if (本体.endsWith(':commit')) {
      for (const 一つ of JSON.parse(頼み.body).writes) 消した.push(一つ.delete.split('/documents/')[1]);
      return new Response('{}', { status: 200 });
    }
    if (本体.endsWith(':runQuery')) {
      const 親 = 本体.replace(/:runQuery$/, '').replace(/^\//, '');
      const 問い = JSON.parse(頼み.body).structuredQuery;
      const 集まり = 問い.from[0].collectionId;
      const 条件 = 問い.where.compositeFilter ? 問い.where.compositeFilter.filters : [問い.where];
      const 行 = Object.entries(文書)
        .filter(([d]) => {
          const 部分 = d.split('/');
          return 部分.slice(0, -2).join('/') === 親 && 部分[部分.length - 2] === 集まり;
        })
        .filter(([, 中]) => 条件.every((c) => 中[c.fieldFilter.field.fieldPath] === c.fieldFilter.value.stringValue))
        .map(([d, 中]) => ({ document: { name: `${根}/${d}`, fields: 欄に(中) } }));
      return new Response(JSON.stringify(行), { status: 200 });
    }
    const 中 = 文書[decodeURIComponent(本体.replace(/^\//, ''))];
    return 中
      ? new Response(JSON.stringify({ fields: 欄に(中) }), { status: 200 })
      : new Response('{}', { status: 404 });
  };
  return { 送る, 消した };
}

const 頼む = (体) =>
  new Request('https://x/akashi', {
    method: 'POST',
    body: JSON.stringify(体),
    headers: { 'Content-Type': 'application/json' },
  });
const 団体の人 = {
  aud: 企画,
  sub: 'owner-uid',
  email: 'club@example.com',
  email_verified: true,
  firebase: { sign_in_provider: 'password' },
};
const ふつうの雲 = (足す = {}) => ({
  [`group_accounts/${団体}`]: { email: 'club@example.com', id: 団体, verified: true },
  [`groups/${団体}/members/m1`]: { name: '部員1', enrollment: '在籍' },
  [`groups/${団体}/members/m2`]: { name: '部員2', enrollment: '在籍' },
  // m1 は ABCDEF から NEWNEW に替えた（前の行は消した印）
  [`groups/${団体}/member_lookup/ABCDEF`]: { memberId: '', 消した: true },
  [`groups/${団体}/member_lookup/NEWNEW`]: { memberId: 'm1' },
  [`groups/${団体}/member_lookup/OTHER2`]: { memberId: 'm2' },
  [`groups/${団体}/member_lookup/${'m2'.repeat(16)}`]: { memberId: 'm2', 招待: true, expiresAt: new Date(今 - 1000) },
  'member_claims/old-1': { groupId: 団体, memberId: 'm1', personalId: 'ABCDEF' },
  'member_claims/old-2': { groupId: 団体, memberId: 'm1', personalId: 'x'.repeat(32), kojinId: 'ABCDEF' },
  'member_claims/new-1': { groupId: 団体, memberId: 'm1', personalId: 'NEWNEW' },
  'member_claims/m2-1': { groupId: 団体, memberId: 'm2', personalId: 'OTHER2' },
  'member_claims/m2-2': { groupId: 団体, memberId: 'm2', personalId: 'm2m2m2m2m2m2m2m2m2m2m2m2m2m2m2m2' },
  'member_claims/m2-3': { groupId: '999999', memberId: 'm1', personalId: 'ABCDEF' },
  ...足す,
});

test.beforeEach(() => 証の控えを忘れる());

test('頼みの形：団体と memberId', () => {
  assert.deepStrictEqual(頼みを読む({ 団体, memberId: 'm1' }), { 団体, memberId: 'm1' });
  assert.strictEqual(頼みを読む({ 団体, memberId: '../x' }), null);
  assert.strictEqual(頼みを読む({ 団体: '', memberId: 'm1' }), null);
});

test('生きている鍵：消した印・ほかの人は数えない（招待は期限が切れても消した印までは生きている）', () => {
  const 行 = (id, 中) => ({ name: `${根}/groups/${団体}/member_lookup/${id}`, fields: 欄に(中) });
  const 鍵たち = 生きている鍵たち(
    [
      行('NEWNEW', { memberId: 'm1' }),
      行('ABCDEF', { memberId: 'm1', 消した: true }),
      行('OTHER2', { memberId: 'm2' }),
      行('i'.repeat(32), { memberId: 'm1', 招待: true, expiresAt: new Date(今 + 1000) }),
      行('j'.repeat(32), { memberId: 'm1', 招待: true, expiresAt: new Date(今 - 1000) }),
    ],
    'm1'
  );
  assert.deepStrictEqual([...鍵たち].sort(), ['NEWNEW', 'i'.repeat(32), 'j'.repeat(32)].sort());
  // 招待で入った人は本当の個人ID で見る
  assert.strictEqual(古い証か(欄に({ personalId: 'i'.repeat(32), kojinId: 'ABCDEF' }), 鍵たち), true);
  assert.strictEqual(古い証か(欄に({ personalId: 'i'.repeat(32) }), 鍵たち), false);
  assert.strictEqual(古い証か(欄に({ personalId: 'NEWNEW' }), 鍵たち), false);
});

test('団体のアカウントが呼ぶと、その人の前の ID の証だけ消す（今の ID・ほかの人・ほかの団体は残す）', async () => {
  const 雲 = 偽の雲(ふつうの雲());
  const 結果 = await 古い証を消す(頼む({ 団体, memberId: 'm1' }), env, 団体の人, { 送る: 雲.送る, 今 });
  assert.deepStrictEqual(結果, { 状態: 200, 中身: { 結果: '片付けた', 消した: 2 } });
  assert.deepStrictEqual(雲.消した.sort(), ['member_claims/old-1', 'member_claims/old-2']);
});

test('替えずに呼んでも、今の ID で入っている人は消さない', async () => {
  const 雲 = 偽の雲(ふつうの雲());
  const 結果 = await 古い証を消す(頼む({ 団体, memberId: 'm2' }), env, 団体の人, { 送る: 雲.送る, 今 });
  // m2-2 は期限の切れた招待で入った人（行は消した印でない）。どちらも残る
  assert.deepStrictEqual(雲.消した, []);
  assert.strictEqual(結果.中身.消した, 0);
});

test('在籍している部員は呼べる。卒業した部員・よその団体の人・確認の済んでいないメールは呼べない', async () => {
  const 部員 = { aud: 企画, sub: 'new-1', firebase: { sign_in_provider: 'anonymous' } };
  let 雲 = 偽の雲(ふつうの雲());
  assert.strictEqual((await 古い証を消す(頼む({ 団体, memberId: 'm1' }), env, 部員, { 送る: 雲.送る, 今 })).状態, 200);
  雲 = 偽の雲(ふつうの雲({ [`groups/${団体}/members/m1`]: { name: '部員1', enrollment: '卒業' } }));
  assert.strictEqual((await 古い証を消す(頼む({ 団体, memberId: 'm2' }), env, 部員, { 送る: 雲.送る, 今 })).状態, 403);
  assert.deepStrictEqual(雲.消した, []);
  const よそ = { aud: 企画, sub: 'm2-3', firebase: { sign_in_provider: 'anonymous' } };
  雲 = 偽の雲(ふつうの雲());
  assert.strictEqual((await 古い証を消す(頼む({ 団体, memberId: 'm1' }), env, よそ, { 送る: 雲.送る, 今 })).状態, 403);
  const 未確認 = Object.assign({}, 団体の人, { email_verified: false });
  雲 = 偽の雲(ふつうの雲());
  assert.strictEqual((await 古い証を消す(頼む({ 団体, memberId: 'm1' }), env, 未確認, { 送る: 雲.送る, 今 })).状態, 403);
  // 運営者が止めている団体（12/31）
  const 止め = { email: 'club@example.com', id: 団体, verified: true, stopped: true };
  雲 = 偽の雲(ふつうの雲({ [`group_accounts/${団体}`]: 止め }));
  assert.strictEqual((await 古い証を消す(頼む({ 団体, memberId: 'm1' }), env, 団体の人, { 送る: 雲.送る, 今 })).状態, 403);
  assert.deepStrictEqual(雲.消した, []);
});

test('形が違う・POST でない', async () => {
  const 雲 = 偽の雲(ふつうの雲());
  assert.strictEqual((await 古い証を消す(頼む({ 団体 }), env, 団体の人, { 送る: 雲.送る, 今 })).状態, 400);
  const GET = new Request('https://x/akashi', { method: 'GET' });
  assert.strictEqual((await 古い証を消す(GET, env, 団体の人, { 送る: 雲.送る, 今 })).状態, 405);
});
