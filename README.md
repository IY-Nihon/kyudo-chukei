# kyudo-chukei — 弓道部的中ノートの Gemini 中継

Cloudflare Workers で動く小さな中継。アプリ（Expo Web）に Gemini の鍵を持たせず、
ここの secret にだけ置く。アプリは Firebase のログインの証（ID トークン）を
`Authorization: Bearer …` に付けて呼び、中継が証を確かめてから鍵を付けて Gemini へ流す。

- 配り先: https://kyudo-gemini-chukei.kyudo-chukei.workers.dev
- アプリ側の出入口: `kyudoscoremanager_app/src/geminiChukei.js`
- 受ける道: `GET /v1beta/models`、`POST /v1beta/models/{model}:generateContent`（`streamGenerateContent?alt=sse` も）、`POST /v1beta/decisions`（Gemini Decision。頼めるのは `gemini-decision-2` だけ。小さい頼み（問い 40 未満）は、3.5 秒で答えない・混んでいる・上限のとき中継が `gemini-decision-1` に送り直す。問い 40 以上の大きい頼みは送り直さず、20 秒まで待つ。入力は 40・問いは 1,000 まで。`X-Kyudo-Azuke: put` を付けると写真を 2 分だけ預かって `X-Kyudo-Azuke-Id` を返し、次の頼みは写真の代わりに `"@azuke"` と `X-Kyudo-Azuke: id:<id>` で送れる（無ければ 409）。2026-12-19）。
  判定は順番待ち（`src/junban-keisan.mjs`・Durable Object `Junban`）：鍵ごとに直近 1 分に使ったトークンを数え（上限は `DECISION_TPM`、既定 50,000＝無料枠）、空きのある鍵を押さえて送る。どの鍵も埋まっていれば `{"待ち": ミリ秒}` の 429 を返し、アプリは 1 枚で合計 90 秒まで待って送り直す（2026-12-19）。
  検証用（`--env stg`）だけ、試すための模型（gemini-4-helium・gemini-helium・3.5 lite・argon・carbon・neon）も通す。argon は Google に無く（404）、carbon・neon は無料枠では使えない（2026-12-19）。
  ほかに `/hozon`（改善のための保存）・`/kojin`（部員のログイン）・`/kanri`（管理者の合言葉）・`/jibun`（部員（自分）の記録）・
  `/enchou`（ライブのリンクの期限）・`/akashi`（前の個人ID の所属の証を消す）・`/touroku`（団体の登録のメール）・`/health`・`/shirase`（運営からの印）・`/kaisu`（画面ごとの回数）。
  道ごとの説明は `src/hontai.mjs` の頭（`src/index.mjs` は入口だけ）
- 守り: 出どころ（CORS）・証の署名と企画（本番／検証）・通してよい人か（団体の持ち主か所属の証のある部員）・模型の許可一覧・
  人ごとに 40 回/分・全員で 300 回/分・1 日に人ごと 300 回・団体ごと 1,000 回（`DAILY_PERSON`・`DAILY_GROUP`。`src/ichinichi.mjs`）・
  App Check の印（`APPCHECK_MODE`。2026-11-13 から本番で強制）・アプリが使わない道具と cachedContent は断る
- 鍵は何個でも持てる: `GEMINI_API_KEY`（1つ）＋ `GEMINI_API_KEYS`（`,` 区切り）。呼ぶたびに次の鍵から
- 有料の鍵: `GEMINI_PAID_KEYS`（秘密・`,` 区切り）は、`PAID_MODELS`（wrangler.toml）に書いた模型だけで使う（今は helium）。ほかの模型は無料の鍵のまま。有料の鍵が無ければ今までどおり（2026-12-20）
  始め（回し持ち。起きて最初の 1 回だけ、どの鍵から始めるかをくじで決める＝1 本目に偏らない。2026-12-17）、429／403／無効な鍵なら次の鍵で同じ体を送り直す。どの鍵で答えたかは
  `npx wrangler tail` の「鍵 3/7 200」で見る（返事や `/health` には載せない。載せると鍵の数と
  回し方が外から読め、上限まで使い切るのに何回要るかの見当を与える。2026-09-19 に外した）
- 模型は順に切り替える（`wrangler.toml` の `MODEL_CHAIN`＝写真の読み取りなど、`MODEL_CHAIN_STREAM`＝AI チャット）。
  - 503（模型が混んでいる）と 500・502・504（上流の一時の不調。2026-12-04 から）は鍵のせいではないので、次の模型があれば
    待たずに移る。最後の模型だけ 2・4・8 秒待って 3 回まで送り直す。それでもだめなら 503 をそのまま返し、アプリが「混み合っています」と出す
  - 1 回の頼みで上流へ送るのは 25 回まで（`送る上限`。2026-12-04）
  - どの鍵も 429、または 404 なら次の模型へ。429 で使い切った模型は 5 分飛ばす（最後の模型は飛ばさない）
  - 答えの頭が来ない模型は打ち切って次へ（流し読み 15 秒・生成 45 秒。流し読みは 2026-10-19 に 25 秒から縮めた）。
    次の模型へ移るのは 95 秒まで。最後の模型も 1 回の呼び出しを 95 秒で打ち切り、「締め切り」の 503 を返す
    （Cloudflare は 1 回の呼び出しで 100 秒たっても答えの頭が来ないと 524 で切る。2026-11-20）
  - 打ち切った模型は D1 の `mokei_osoi` に書き、6 時間は連鎖の後ろへ回す（打ち切ったあとに答えていれば戻す。どの実体からも読む。
    2026-11-20。前は実体ごとに 3 分だけ）
  - 直近に答えた模型を連鎖の先頭に回す（`chukei_calls` から読む。AI チャットは 7 日・写真の読み取りは 30 分のあいだ覚える。
    2026-11-20 に 30 分 → AI チャットだけ 7 日。2026-10-25：3.8・3.7 が答えなくなり、チャットが毎回 15 秒ずつ 2 回打ち切ってから 3.6 に回っていた）
  - 本番だけ 1 時間ごとに見回る（毎時 7 分の cron）：直近 1 時間に AI チャットが答えていなければ、いま先頭に来る模型へ短い問いを
    1 回送り、答えなければ打ち切った模型として書く（使う人の最初の 1 問で、答えない模型を待たせない。2026-11-20）
  - 切り替え先の模型（頼まれた模型でないもの）には考える量 0 を差す（`考えない体`）。AI チャットは 3.8 だけ考える量 1024（`チャットの考えを絞る`）
  - tail には「鍵 3/7 gemini-3.8-flash 200 混み1 1234ms 送った2 打ち切り1」
- 呼ぶたびに D1 の `chukei_calls` に 1 行残す（企画・種類・頼んだ模型・使った模型・状態・答えの頭までの ms・
  送った回数・混んだ回数・打ち切った回数）。遅さはここで見る（下の「読むとき」）

## 運営者が決める設定（2026-12-23。src/unei.mjs）

混んだ日・障害の日に、中継もアプリも配らずに変えられるようにした。D1 の `unei_settei`（`key`・`value`＝JSON・`at`＝ミリ秒）に書くと、
中継が 60 秒ごとに読む。**行が無ければ、今までどおり**（`wrangler.toml` の値）。形の違う行はその行だけ無いものとして扱う。

| key | value の例 | 効くこと |
|---|---|---|
| `帯` | `{"id":"a","文":"写真の読み取りが遅れています","種":"困りごと","まで":1798000000000}` | アプリの上に 1 行出す（`種` は `困りごと`・`お知らせ`。`まで` が `null` なら消すまで） |
| `止め` | `{"チャット":{"まで":null},"写真":null,"ライブ":null,"登録":null}` | AI チャット・写真の読み取り（予定表も）を止める。上流へ送らず 503（`運営の都合で止めています`）。`ライブ`（ライブ記録）と `登録`（新しい団体の登録）は中継を通らないので、`/shirase` で渡した印を見て、アプリが止める。いま続いているライブは切らない（`"ライブ":{"まで":null,"切る":true}` なら、それも終わらせる）。登録は、印に加えて Firestore の `unei/tome` を決まりが見て断る（アプリの倉庫の firestore.rules） |
| `お知らせ` | `[{"id":"b","at":1797900000000,"題":"…","点":["…"]}]` | アプリの「お知らせ」の窓に混ぜる（新しい 5 つ） |
| `順` | `{"チャット":["gemini-3.6-flash","gemini-3.8-flash"],"写真":null}` | 試すモデルの順。`null` ならいつもの順。`ALLOWED_MODELS` に無いものは捨てる。変えたら、直近に答えたモデルの控えは忘れて 1 番目から。2 つ同時に聞く環境（チャットは `CHAT_DOUJI`・写真は `SHASHIN_DOUJI`。src/douji.mjs）では、上から同じ数だけに同時に聞く。順に聞く環境では、チャットの順に helium を足しても有料の鍵は使わない（有料の 1 日の回数を数えない道なので） |
| `上限` | `{"人":300,"団体":1000,"有料":30}` | 1 日の回数（`DAILY_PERSON`・`DAILY_GROUP`・`CHAT_PAID_DAILY` の代わり。`有料` はチャットだけ） |
| `有料` | `{"使わない":true}` | 有料の鍵を使わない（写真の helium も、`CHAT_PAID_MODEL`・`SHASHIN_PAID_MODEL` も） |
| `相手` | `{"団体":{"100001":{"AI":1798000000000}},"人":{"100001":{"m1":{"ログイン":1798000000000}}}}` | 団体・部員を選んで止める。`AI` は `止め` と同じ 503。`ログイン` は部員のログイン（`/kojin`）を `止めている` で断り、AI も止める。値は止めた時刻。`"回数":{"団体":3000,"人":600,"まで":1798000000000}` を足すと、その団体だけ 1 日の回数が変わる（`上限` の代わり。書かないほうは `上限` のまま。`まで` が `null` なら消すまで）。団体を選んでライブ記録を止めるのは、ここではなく Firestore の `groups/{団体ID}` の `liveStopped`（アプリが見る。続いているライブも終わらせるなら `liveCut`） |
| `既定` | （中継が書く） | `wrangler.toml` の値と鍵の本数。設定する側が「いつもの値」を知るため。鍵そのものは書かない |

アプリは `GET /shirase`（ログインの証なし。`今`＝中継の時計・`帯`・`止め`・`お知らせ`）を読む。

急いで AI を止める・戻すとき（コマンドで）：

```
npx wrangler d1 execute kyudo-kaizen --remote --command "INSERT OR REPLACE INTO unei_settei VALUES ('止め', '{\"チャット\":{\"まで\":null}}', 0)"
npx wrangler d1 execute kyudo-kaizen --remote --command "DELETE FROM unei_settei WHERE key = '止め'"
```

**配る順**：`npx wrangler d1 migrations apply kyudo-kaizen --remote`（`0010_unei.sql`）→ `npx wrangler deploy`。
逆にしても AI は今までどおり動く（設定が効かず、鍵の番号と画面の回数が残らないだけ）。

## 画面ごとの回数と、答えた鍵（2026-12-23）

- `POST /kaisu`（src/kaisu.mjs）：アプリが裏に回るときに、開いた画面の回数を送る。`gamen_kaisu` に残すのは **日・画面・団体・回数だけ**で、
  だれが開いたかは残さない。31 日で消す。1 日 5,000 回まで・通信元ごとに 1 分 30 回（`RATE_KAISU`）
- 同じ口で、お問い合わせ・不具合の報告・団体の登録・団体の削除が **あった回数** も受ける（2026-12-25）。団体も中身も付かない。
  運営者が、Firestore を何度も読まずに早く気づくため。だれでも呼べる口なので、数は手がかりにするだけで、中身は Firestore で確かめる
- `chukei_calls` の `kagi`（答えた鍵の番号。有料は `有1`）と `kotowari`（断られた鍵。`3:gemini-3.6-flash:403 有1:gemini-4-helium:支払い`）：
  使えなくなった鍵を見つけるため。ふつうの上限（429）は残さない。番号は `GEMINI_API_KEY`（あれば）が 1、続けて `GEMINI_API_KEYS` の順
- 無料の鍵が断られた訳の文は `kagi_kotowari`（番号ごとに最後の 1 つ）。2 つ同時に聞く形・順に聞く形・写真・見回りのどれでも残す

## 2026-11-04 の直し（速く・固く・部員のログイン）

- **前ぶれを同時に進める**: 証を確かめたら、通してよいかの確かめ・体の受け取り・直近に答えた模型・回数の上限を同時に始める
  （前は 1 つずつ待っていた）。かかった時間は `chukei_calls.pre_ms` に残る
- **通してよいかは Firestore を 1 回読むだけ**: アプリが入っている団体を `X-Kyudo-Group` に付け、中継はその人の証で
  `groups/{団体}` を読む（前は米国の Firestore を 2 回続けて読んでいた）。答えは実体の中と D1 の `toosu`（印はハッシュ）に控える
  （通す 10 分・通さない 1 分）。付いていない古い版のアプリは前の 2 回の道
- **Firestore に届かないときは通さない**（前は誰でも通していた）。前に通した人だけ、最後に確かめてから 1 時間まで通す
- **App Check の印**: アプリが `X-Firebase-AppCheck` を付ける。中継は Google の鍵で確かめ、`chukei_calls.appcheck` に
  `ok`・`none`・`bad` を残す。`wrangler.toml` の `APPCHECK_MODE` が `log`（既定。数えるだけ）か `enforce`（無い・正しくないものを断る）
- 偽の証を何度送られても、公開鍵を取り直すのは 1 分に 1 回まで（`src/kagi.mjs`）。直近に答えた模型は実体の中で 60 秒控える。
  体を字にするのは 1 回だけ。`/hozon` の大きすぎる体は読む前に 413
- 流し読みで中身の無い 200 が来たら、最後の模型でなければ次の模型へ（前はそのまま返し、アプリが送り直していた）
- **部員のログインの確かめ `POST /kojin`**（`src/kojin.mjs`）: 個人ID の総当たりを止める。下の「部員のログイン」
- **部員（自分）の記録 `POST /jibun`**（`src/jibun.mjs`）: 役に「ほかの人の記録も見られる」の無い個人ログインは、決まりで記録を直接読めない（練習 1 回の記録に全員の ○× が入っているため）。中継がサービスアカウントで読み、その人の行だけにして渡す（ほかの人の列は空の列・途中交代の相手の射は空・出欠は自分の分だけ）。差分・全部（25 件ずつ）・id の 3 つの形。人ごとに 1 分 120 回（`RATE_JIBUN`）。鍵（`FIREBASE_SA_KEYS`）が無ければ 404 で、アプリは前の道で記録を直接読む
- **前の個人ID の所属の証を消す `POST /akashi`**（`src/akashi.mjs`。2026-12-06）: アプリのメンバーの編集で個人ID を 1 人だけ新しくしたあと、前の ID で入った端末の所属の証（member_claims）をサービスアカウントで消して追い出す。消すのは、今の逆引き表で生きている鍵に当たらない証だけ（今の ID で入っている人は消さない）。呼べるのは団体のアカウントと在籍している部員。人ごとに 1 分 10 回（`RATE_KOJIN`）

## 部員のログイン（POST /kojin）

前は部員の端末が匿名で入り、自分で逆引き表を引いて所属の証を書いていた。匿名の口座はいくらでも作れ、逆引き表は 1 件ずつなら
誰でも引けたので、個人ID を回数の上限なしに試せた。いまはアプリが `{団体, 鍵}` をここへ送り、中継が
通信元ごとに 1 分 10 回・団体ごとに 1 分 60 回（`RATE_KOJIN`・`RATE_KOJIN_GROUP`）まで受けて、サービスアカウントで
逆引き表・団体の帳面・名簿を読み、前の決まりと同じこと（6 字か・招待の期限・団体の確認済みか。4 桁と猶予は期限が過ぎたので 12/4 に外した）を
確かめてから `member_claims/{uid}` を書く。試した結果は D1 の `kojin_tries` に数だけ残す（人・通信元・団体は置かない）。

鍵が置かれていない（`FIREBASE_SA_KEYS` が無い）ときは 404 を返す（古い中継と同じ）。アプリはそのとき前の道で入る。

### 配る順（一度だけ。逆にすると部員が入れない）

1. Google Cloud のコンソールで、本番（kyudoscoremanager）と検証（kyudoscoremanager-stg）のそれぞれに
   サービスアカウントを作り、役割「Cloud Datastore ユーザー」と「Firebase Realtime Database 管理者」（`/enchou` がライブの期限を書く）を付けて、鍵（JSON）を作る。鍵は Firestore を読み書きできるので、
   ほかに置かない（倉庫にも入れない）
2. 2 つの鍵を 1 つの JSON にまとめて置く:
   ```bash
   # {"kyudoscoremanager": {本番の鍵の中身}, "kyudoscoremanager-stg": {検証の鍵の中身}}
   npx wrangler secret put FIREBASE_SA_KEYS < 鍵たち.json
   ```
3. D1 に表を足す（`toosu`・`kojin_tries`・`chukei_calls` の `appcheck`・`pre_ms`）:
   `npx wrangler d1 migrations apply kyudo-kaizen --remote`
4. `npx wrangler deploy`
5. アプリを配る（`npm run deploy:web`）。そのあと決まりを配る（`npm run deploy:rules`）。決まりは端末が証を書くことを断るので、
   中継より先に配ると部員が新しく入れない

試した数は次で見る:
```bash
npx wrangler d1 execute kyudo-kaizen --remote --command "SELECT result, count(*) FROM kojin_tries WHERE project NOT LIKE '%-stg' GROUP BY result"
```

## 団体の登録のメール（POST /touroku、2026-12-28）

登録のメールを、Firebase（1 日 5 通まで）の代わりに窓口の Gmail から送ります。リンクを作るのも送るのも Google Apps Script（`apps-script/`）で、
中継は送ってよい頼みかを確かめて渡すだけです（リンクは中継を通りません）。送れないときは `{"結果": "送れない"}` を返し、アプリが Firebase の道で送ります。
置き方・止め方・今日の数の見方は `apps-script/README.md`。置くまでは 404 です。

## App Check（2026-11-13 から本番で強制）

`wrangler.toml` の `APPCHECK_MODE = "enforce"`（本番・検証とも。検証は `APPCHECK_SKIP_PROJECTS` で検証環境の企画を外している）。
印の無い・正しくない呼び出しの数は次で見る（強制の前は、これが十分に減るのを待った）:
```bash
npx wrangler d1 execute kyudo-kaizen --remote --command "SELECT appcheck, count(*) FROM chukei_calls WHERE project NOT LIKE '%-stg' AND at > (strftime('%s','now') - 7*86400) * 1000 GROUP BY appcheck"
```

## 手順

```bash
npx wrangler login                       # 一度だけ
npm run deploy                           # 配る（検査 → D1 の移行 → 中継 の順。wrangler の版は package.json で決めてある）
npx wrangler secret put GEMINI_API_KEY   # 鍵を置く／替える（一度だけ。束には入れない）
npx wrangler secret put GEMINI_API_KEYS  # 追加の鍵（, 区切り）。ファイルから流すなら  … | npx wrangler secret put GEMINI_API_KEYS
node scripts/kagi-tameshi.mjs            # 鍵を 1 本ずつ確かめ、使える鍵だけを GEMINI_API_KEYS に入れる（--miru は確かめるだけ。配っていない新しい版があると登録できない）
npx wrangler tail                        # 動いている様子を見る（過ぎた分は、Cloudflare の画面の Worker →「Logs」に 7 日残る。2027-01-01 から）
node --test test/*.mjs                   # 手元の検査（模型の切り替え・送り直す訳・通してよいか・各道。src の関数を直に呼ぶ）
```

push すると GitHub が同じ検査を流す（`.github/workflows/test.yml`）。配るのは手元から。

鍵を替えるときは Google AI Studio で新しい鍵を作り、`secret put` で置き換えてから古い鍵を消す。
`secret put` は「配っていない新しい版」があると断られる。先に `npx wrangler deploy` するか、`npx wrangler rollback` のあとなら配り直す。
設定（許す出どころ・模型・企画）は `wrangler.toml` の `[vars]`。

## 検証用の中継（2026-11-26）

検証環境（kyudoscoremanager-stg）のアプリは、本番とは別の Worker `kyudo-gemini-chukei-stg` を呼ぶ（`wrangler.toml` の `[env.stg]`）。
検証環境の証だけを受け、Gemini の鍵は本番の鍵のうち 3 つを共有し、呼ぶ全員の 1 日の合計を `DAILY_TOTAL`（300 回）までにする。
改善のための保存の D1（`kyudo-kaizen-stg`）と KV も本番と分けてある。1 時間ごとの見回りは置かない。

```bash
npm run deploy:stg                                                   # 配る（検査 → D1 の移行 → 中継 の順）
npx wrangler secret put GEMINI_API_KEYS --env stg                    # 本番の鍵のうち 3 つ（, 区切り）
npx wrangler secret put FIREBASE_SA_KEYS --env stg < 検証環境の鍵.json  # 部員のログイン・管理者の合言葉・自分の記録
npx wrangler d1 migrations apply kyudo-kaizen-stg --env stg --remote # D1 の形（本番の D1 に足したら、こちらにも）
```

本番の中継（`[vars]`）からは、検証環境の企画と localhost を外してある（2026-11-28。検証環境の束がこちらを呼ぶように替えたあと）。

## 通し検査（検証環境の団体の証で）

アプリ側の `scripts/fb-rest.mjs` で検証環境の証を取り、証なし＝401、偽の証＝401、
出どころ違い＝403、模型違い＝404、一覧と生成＝200、41 回目＝429 になることを見る
（2026-09-13 に確認）。

## アプリの改善のための保存（/hozon、2026-09-26）

使う人が AI に送ったものと答え・読み取りの結果を 1 年だけ取っておく（`src/hozon.mjs`）。
運用者が決めた（AI チャットの質問と答え・写真読み取りの結果と直しと写真・出欠の予定表）。
プライバシーポリシー第12条に書いてある。

- `POST /hozon` … `{id, 種類, 中身}`（JSON、256KB まで）を D1 の `kaizen_logs` に 1 行
- `PUT /hozon/photo/{id}/{番}` … 写真・PDF をそのまま（5MB まで）KV に `photo/{id}/{番}`、1 年の期限付き。
  JSON に埋めないのは、無料枠の CPU 10ms を base64 の読み解きで超えるため
- 写真は、同じ人（証の sub）が先に書いた記録にしか付けられない
- 1 年を過ぎた行は毎日の定時の処理（`scheduled`）で消す。写真は KV の期限で消える
- 置き場がつながっていなければ 503（アプリは黙って捨てる。AI 機能は止まらない）
- 置くのは本番の企画（kyudoscoremanager）の証で来たものだけ。検証環境の e2e や試しは 202 を返して置かない
  （無料枠を守るため）。検証環境でも置きたいときは [vars] に HOZON_PROJECTS = "kyudoscoremanager,kyudoscoremanager-stg"

### 初めて配るとき（一度だけ）

```bash
npx wrangler d1 create kyudo-kaizen            # 出た database_id を wrangler.toml へ
npx wrangler kv namespace create KAIZEN_PHOTOS # 出た id を wrangler.toml へ
# wrangler.toml に次を足す（番号は上で出たもの）
#   [[d1_databases]] binding = "KAIZEN_DB", database_name = "kyudo-kaizen", database_id = "…", migrations_dir = "migrations"
#   [[kv_namespaces]] binding = "KAIZEN_PHOTOS", id = "…"
#   [triggers] crons = ["17 18 * * *"]   （毎日 3:17 JST）
npx wrangler d1 migrations apply kyudo-kaizen --remote
npx wrangler deploy
```

### 読むとき

```bash
npx wrangler d1 execute kyudo-kaizen --remote --command "SELECT kind, count(*) FROM kaizen_logs GROUP BY kind"
npx wrangler d1 execute kyudo-kaizen --remote --command "SELECT id, created_at, group_id, content FROM kaizen_logs WHERE kind='写真読み取り' ORDER BY created_at DESC LIMIT 20"
npx wrangler kv key get --binding KAIZEN_PHOTOS --remote "photo/{id}/0" > 写真.jpg
# 中継の遅さ（本番だけ。project が -stg の行は検証環境の試し）
npx wrangler d1 execute kyudo-kaizen --remote --command "SELECT kind, used, count(*), round(avg(first_ms)), max(first_ms), round(avg(sends),1) FROM chukei_calls WHERE project NOT LIKE '%-stg' GROUP BY kind, used"
```

`chukei_calls` は migrations の 0002（表）と 0003（`slow` の列）・0004（`appcheck`・`pre_ms` の列）で作る。ほかの表は
0004（`toosu`・`kojin_tries`）・0005（`ichinichi`。1 日の数）・0006（`kanri`。管理者の合言葉のまちがい）・0007（`mokei_osoi`。打ち切った模型）・
0008（`toosu` の `grp` の列）・0009（`kagi_kotowari`。断られた鍵）・0010（`unei_settei` ほか。運営者が決める設定と画面ごとの回数）。列を足す変更は、アプリの中継より先に
`npx wrangler d1 migrations apply kyudo-kaizen --remote` を当ててから `npx wrangler deploy` する。

名前の入った中身なので、倉庫や他の AI には入れない。消してほしいと言われたら `uid` か `group_id` で探して消す。
手元で試すときは `npx wrangler d1 migrations apply kyudo-kaizen --local` と `npx wrangler dev --local` を使っていた
（2026-09-26 に文字の記録・写真・無い記録への写真 404・証なし 401 を確かめた）。
前は `src/index.mjs` が数の値（`チャットの考える量` など）を export していて、手元の workerd がそれを入口と見て
「Incorrect type for map entry」で止まった。2026-12-11 に中身を `src/hontai.mjs` へ移し、`src/index.mjs` は既定の入口だけを
出す形にして起動するようになった（`/health` が答え、各道は証が無ければ 401）。検査は `src/hontai.mjs` から読む。

## 困ったとき

```bash
npx wrangler deployments list                       # 配った版の一覧
npx wrangler rollback <版の番号>                       # 前の版へ戻す（D1 の中身と秘密の値は戻らない）
npx wrangler d1 time-travel info kyudo-kaizen --timestamp <時刻>     # その時刻の印を見る（読むだけ）
npx wrangler d1 time-travel restore kyudo-kaizen --timestamp <時刻>  # D1 をまるごとその時刻へ戻す（無料の枠は 7 日前まで）。あとの書き込みは消える
npx wrangler d1 export kyudo-kaizen --remote --output=<倉庫の外>.sql  # 控えを取る（名前の入った中身。倉庫に入れない）
```

- D1 には、ここにしか無い物がある（管理者の合言葉の印 `kanri`・運営者が決める設定 `unei_settei`）。毎日のバックアップには入らないので、
  表を変える前（`d1 migrations apply`）に上の `export` で控えを取る
- 合言葉の表を失ったら、団体は管理者の合言葉を決め直す
- AI だけを急いで止めるのは、配り直さずに「運営者が決める設定」の `止め` でできる

## ライセンス

コードは公開していますが、利用の許諾はしていません（[LICENSE](LICENSE)）。使う・直す・配るには、著作権者の許しが要ります。
