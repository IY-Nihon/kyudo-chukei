/**
 * Gemini の無料の鍵を 1 本ずつ確かめ、使える鍵だけを本番の中継の GEMINI_API_KEYS に入れる（2026-12-24 本人）。
 *
 *   node scripts/kagi-tameshi.mjs           … 確かめて、聞いてから入れる
 *   node scripts/kagi-tameshi.mjs --miru    … 確かめるだけ
 *   node scripts/kagi-tameshi.mjs --stg     … 検証環境に入れる（本番には触らない）
 *
 * 鍵を持っている人が自分の端末で動かす。貼った鍵は画面に出さず、ファイルにも残さない。出すのは番号と終わりの 4 字だけ。
 * 1 本につき模型ごとに 1 回だけ短く聞く（無料枠を 1 回ずつ使う）。
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const 聞く模型 = ['gemini-4-hydrogen', 'gemini-3.6-flash'];

/** 貼られた字から鍵を取り出す（, でも改行でも空白でもよい。同じ鍵は 1 つに） */
export function 鍵を取り出す(字) {
  return [...new Set(String(字).split(/[\s,"';]+/).filter((x) => /^[\w.-]{20,}$/.test(x)))];
}

/** 返事から、その鍵が使えるかを決める。枠切れ・混雑は鍵が正しいので「使える」 */
export function 見分ける(状態, 文) {
  if (状態 === 200) return { 使える: true, 訳: '答えた' };
  // 無料枠が 0 の模型・企画
  if (状態 === 429 && /limit: 0\b/.test(文)) return { 使える: false, 訳: '無料枠が無い' };
  if (状態 === 429) return { 使える: true, 訳: '今日か今の枠切れ（鍵は使える）' };
  if (状態 >= 500) return { 使える: true, 訳: '混雑（鍵は断られていない）' };
  if (状態 === 403 && /free tier is not available/i.test(文)) return { 使える: false, 訳: '無料枠が使えない企画' };
  if (状態 === 403 || 状態 === 401) return { 使える: false, 訳: '断られた' };
  if (状態 === 400 && /API.?key/i.test(文)) return { 使える: false, 訳: '鍵が無効' };
  return { 使える: null, 訳: `分からない（${状態}）` };
}

export async function 確かめる(鍵, 送る = fetch) {
  const 出 = await Promise.all(
    聞く模型.map(async (模型) => {
      try {
        const r = await 送る(`https://generativelanguage.googleapis.com/v1beta/models/${模型}:generateContent`, {
          method: 'POST',
          signal: AbortSignal.timeout(40000),
          headers: { 'x-goog-api-key': 鍵, 'content-type': 'application/json' },
          body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: '「はい」とだけ答えて' }] }] }),
        });
        return 見分ける(r.status, await r.text());
      } catch {
        return { 使える: null, 訳: 'つながらない・時間切れ' };
      }
    })
  );
  // 片方でも断られたら使わない。断りが無く、どちらかで使えると分かれば使う
  const 使える = 出.some((x) => x.使える === false) ? false : 出.some((x) => x.使える) ? true : null;
  return { 使える, 訳: [...new Set(出.map((x) => x.訳))].join('・') };
}

/** 画面に出さずに貼ってもらう。貼ったあと、Enter だけを押したら終わり */
function 隠して読む() {
  return new Promise((r, だめ) => {
    const 入 = process.stdin;
    if (!入.isTTY) return だめ(new Error('端末から直に動かしてください'));
    let 全 = '';
    let 行 = '';
    入.setRawMode(true);
    入.setEncoding('utf8');
    const 終える = (f) => {
      入.setRawMode(false);
      入.pause();
      入.off('data', 受ける);
      process.stdout.write('\n');
      f();
    };
    let 前の時刻 = 0;
    const 受ける = (生) => {
      const 塊 = 生.replace(/\x1b\[20[01]~/g, '').replace(/\r\n/g, '\n');
      // 貼った中の空行では終わらない（残りの鍵が端末にこぼれて見えてしまう）。間を置いて Enter だけを押したら終わり
      const 押した = /^[\r\n]$/.test(塊) && Date.now() - 前の時刻 > 250;
      前の時刻 = Date.now();
      if (押した && !行.trim() && 全.trim()) return 終える(() => r(全));
      for (const c of 塊) {
        if (c === '\x03') return 終える(() => だめ(new Error('やめました')));
        if (c === '\r' || c === '\n') {
          全 += 行 + '\n';
          行 = '';
        } else if (c === '\x7f' || c === '\b') 行 = 行.slice(0, -1);
        else 行 += c;
      }
      process.stdout.write(`\r受け取った鍵 ${鍵を取り出す(全 + 行).length} 本。全部貼ったら Enter を 2 回 `);
    };
    入.on('data', 受ける);
    入.resume();
  });
}

function 答えを読む(問) {
  return new Promise((r) => {
    process.stdout.write(問);
    process.stdin.resume();
    process.stdin.once('data', (d) => {
      process.stdin.pause();
      r(String(d).trim());
    });
  });
}

const 台所 = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const wrangler = (後, 入力) =>
  spawnSync(`npx wrangler ${後}`, { shell: true, cwd: 台所, input: 入力, encoding: 'utf8', maxBuffer: 1e8 });

/** いちばん新しい版が 100% 配られているか。違うと Cloudflare が鍵の登録を断る */
export function 登録できるか(版たち, 配信) {
  const 新 = [...版たち].sort((a, b) => (a.metadata.created_on < b.metadata.created_on ? 1 : -1))[0];
  return !!新 && 配信.versions.length === 1 && 配信.versions[0].version_id === 新.id;
}

async function 動かす() {
  const 検証か = process.argv.includes('--stg');
  const 行き先 = 検証か ? '検証環境' : '本番';
  const 環境 = 検証か ? '--env stg' : '--env=""';
  console.log('Gemini の無料の鍵を全部貼って、Enter を 2 回押してください（画面には出ません。, でも改行でも区切れます）。');
  const 鍵たち = 鍵を取り出す(await 隠して読む());
  if (!鍵たち.length) return console.log('鍵が見つかりませんでした。');
  console.log(`${鍵たち.length} 本を確かめています…`);
  const 結果 = await Promise.all(鍵たち.map((k) => 確かめる(k)));
  結果.forEach((x, i) =>
    console.log(
      `${i + 1} 番目（…${鍵たち[i].slice(-4)}） ${x.使える ? '○ 使える' : x.使える === false ? '× 使えない' : '？ 分からない'}  ${x.訳}`
    )
  );
  const 良い = 鍵たち.filter((_, i) => 結果[i].使える);
  console.log(`使える鍵は ${良い.length} 本です。`);
  if (process.argv.includes('--miru') || !良い.length) return;
  if (結果.some((x) => x.使える === null))
    return console.log('分からない鍵があるので、登録しませんでした。少し待ってからもう一度動かしてください。');
  let できる = false;
  try {
    できる = 登録できるか(
      JSON.parse(wrangler(`versions list --json ${環境}`).stdout),
      JSON.parse(wrangler(`deployments status --json ${環境}`).stdout)
    );
  } catch {
    return console.log(行き先 + 'の中継の様子を確かめられなかったので、登録しませんでした。');
  }
  if (!できる)
    return console.log('まだ登録できません：配っていない新しい版があります。中継を配信してから、もう一度動かしてください。');
  const 答え = await 答えを読む(
    `${行き先}の GEMINI_API_KEYS を、この ${良い.length} 本に入れ替えます（すぐ効きます）。よければ yes と打ってください：`
  );
  if (答え !== 'yes') return console.log('登録しませんでした。');
  const r = wrangler(`secret put GEMINI_API_KEYS ${環境}`, 良い.join(','));
  if (r.status !== 0) {
    console.log('登録できませんでした。');
    console.log(String(r.stderr || r.stdout).slice(0, 600));
    process.exitCode = 1;
  } else console.log(`${行き先}に登録しました（${良い.length} 本）。`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  動かす().catch((e) => {
    console.log(e.message);
    process.exitCode = 1;
  });
