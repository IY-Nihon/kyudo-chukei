# 団体の登録のメールを、窓口の Gmail から送る

`touroku.gs` を Google Apps Script に置くと、中継（`src/touroku.mjs`）から呼ばれて、登録のリンクを作り、メールで送ります。
検証環境と本番で **1 つずつ** 置きます（`touroku.gs` の上の `企画` が違うだけ）。どちらも窓口の Gmail で作業します。

1 日に送れるのは、2 つ合わせて 100 通です。中継は本番 80 通・検証環境 10 通までにしています（`wrangler.toml` の `TOUROKU_DAILY`）。

## 1. コードを置く
1. 窓口の Gmail で https://script.google.com を開き、「新しいプロジェクト」
2. 左の歯車（プロジェクトの設定）→「『appsscript.json』マニフェスト ファイルをエディタで表示する」に印を付ける
3. 左の「エディタ」に戻り、`コード.gs` の中身を `touroku.gs` に、`appsscript.json` の中身を同じ名前のファイルに入れ替えて保存
   （本番用は `企画` を `kyudoscoremanager` にする）
4. 上の欄で `初めに一度だけ` を選んで「実行」。Google の許可を求められたら進む
   （「このアプリは Google で確認されていません」と出たら「詳細」→「（安全ではないページ）に移動」。自分で置いたコードなので進んでよい）

## 2. リンクを作る役割を付ける
企画の持ち主のアカウントで https://shell.cloud.google.com を開き、1 行ずつ流す（`企画` と `窓口の Gmail` は置き換える）。

```
gcloud iam roles create tourokuMail --project=企画 --title="登録のリンクを作る" --permissions=firebaseauth.users.sendEmail,serviceusage.services.use
gcloud projects add-iam-policy-binding 企画 --member=user:窓口の Gmail --role=projects/企画/roles/tourokuMail --condition=None
```

付くのはこの 2 つの権限だけで、記録や部員の情報は読めません。

## 3. 確かめる
Apps Script に戻り、`試しに窓口へ送る` を実行する。窓口の Gmail に「団体の登録を続けてください」が届けばよい。

## 4. 中継につなぐ
1. Apps Script の右上「デプロイ」→「新しいデプロイ」→ 種類は「ウェブアプリ」→ 実行は「自分」・アクセスは「全員」→「デプロイ」。出た住所（`/exec` で終わる）を写す
2. 左の歯車 →「スクリプト プロパティ」の `合言葉` を写す（ほかの場所に書かない）
3. 中継の倉庫で流し、聞かれたら貼る（検証環境は `--env stg` を付ける。本番は付けない）

```
npx wrangler secret put TOUROKU_URL --env stg
npx wrangler secret put TOUROKU_AIKOTOBA --env stg
```

## コードを直したとき
貼り直して保存したあと、「デプロイ」→「デプロイを管理」→ 鉛筆 → バージョン「新バージョン」→「デプロイ」（住所は変わらない）。

## 止めるとき
`npx wrangler secret delete TOUROKU_URL` で中継のこの道が 404 になり、アプリは Firebase の道（1 日 5 通）で送ります。

## 様子を見る
- 今日の数：`npx wrangler d1 execute kyudo-kaizen --remote --command "SELECT key, n FROM ichinichi WHERE key LIKE 'touroku|%'"`
- 残りが 20 通を切った・リンクを作れない・送れないときは、窓口の Gmail に 1 日 1 通ずつ知らせが届きます
- 送ったメールは窓口の Gmail の「送信済み」にリンクごと残ります。リンクは使われる・送り直される・期限が切れるまで生きているので、窓口の Gmail は 2 段階認証で守ってください
