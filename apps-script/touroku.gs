/**
 * 団体の登録のメールを、窓口の Gmail から送る（Google Apps Script。2026-12-28）。
 * 置き方は apps-script/README.md。中継（src/touroku.mjs）が合言葉をつけて呼ぶ。
 *
 * 登録のリンクを持つ人は、そのアドレスの口座に入れる。リンクは送るメールにだけ書き、返事にもログにも出さない。
 */

/** 置く先の企画。検証環境は kyudoscoremanager-stg、本番は kyudoscoremanager */
const 企画 = 'kyudoscoremanager-stg';

/** リンクの戻り先にしてよいアプリの住所 */
const アプリの住所 = {
  'kyudoscoremanager-stg': [
    'https://kyudoscoremanager-stg.web.app',
    'https://kyudoscoremanager-stg.firebaseapp.com',
    'http://localhost:8090',
  ],
  kyudoscoremanager: ['https://kyudoscoremanager.web.app', 'https://kyudoscoremanager.firebaseapp.com'],
}[企画];

const 差出人 = '弓道部的中ノート';
/** 運営への知らせの宛先（このコードを動かす窓口の Gmail） */
const 窓口 = 'kyudoteamscorenote.dev@gmail.com';
/** 今日送れる残りがこの数を切ったら知らせる（1 日 100 通） */
const 残りの知らせ = 20;

/** 最初に 1 回だけ動かす。Google の許可を取り、合言葉を作って「スクリプト プロパティ」にしまう */
function 初めに一度だけ() {
  const 控え = PropertiesService.getScriptProperties();
  if (!控え.getProperty('合言葉')) 控え.setProperty('合言葉', Utilities.getUuid() + Utilities.getUuid());
  console.log(`準備ができました。今日送れる残り：${MailApp.getRemainingDailyQuota()} 通`);
}

/** 窓口へ試しに 1 通送る。設定の確かめ */
function 試しに窓口へ送る() {
  const 返り = 送る_({ メール: 窓口, 団体名: '試しの弓道部', 種類: '大学', 元: アプリの住所[0] });
  console.log(返り.結果 === '送った' ? '送りました。窓口の Gmail を見てください' : `送れませんでした：${返り.訳}`);
}

function doPost(e) {
  let 返り;
  try {
    const 頼み = JSON.parse(e.postData.contents);
    const 合言葉 = PropertiesService.getScriptProperties().getProperty('合言葉');
    返り = 合言葉 && 頼み.合言葉 === 合言葉 ? 送る_(頼み) : { 結果: 'だめ', 訳: '合言葉が違う' };
  } catch (誤り) {
    返り = { 結果: 'だめ', 訳: '途中で止まった' };
  }
  return ContentService.createTextOutput(JSON.stringify(返り)).setMimeType(ContentService.MimeType.JSON);
}

/** リンクを作って送る。返すのは結果と、送れなかった訳の名前だけ */
function 送る_({ メール, 団体名, 種類, 元 }) {
  if (!アプリの住所.includes(元)) return { 結果: 'だめ', 訳: '戻り先が違う' };
  const 残り = MailApp.getRemainingDailyQuota();
  if (残り < 1) return { 結果: 'だめ', 訳: '今日の数を使い切った' };

  const { リンク, 訳 } = リンクを作る_({ メール, 団体名, 種類, 元 });
  if (!リンク) {
    // 受け付けないアドレス（点が続くなど）は、入れた人の側のこと。故障ではないので知らせない
    if (!訳.includes('INVALID_EMAIL')) 一日に一度知らせる_('登録のリンクを作れません', `Google の返事：${訳}\nこの間は、前の道（1 日 5 通まで）で送っています。`);
    return { 結果: 'だめ', 訳: `リンクを作れない ${訳}` };
  }
  try {
    MailApp.sendEmail({ to: メール, name: 差出人, ...文_(団体名, リンク) });
  } catch (誤り) {
    // 誤りの文には宛先が入ることがあるので、そのままは返さない
    一日に一度知らせる_('登録のメールを送れません', 'この間は、前の道（1 日 5 通まで）で送っています。');
    return { 結果: 'だめ', 訳: '送れない' };
  }
  if (残り - 1 < 残りの知らせ)
    一日に一度知らせる_('登録のメールが、もうすぐ今日の上限です', `今日送れる残り：${残り - 1} 通`);
  return { 結果: '送った' };
}

/** 登録のリンク。アプリの src/touroku.js の リンクの設定 と同じ戻り先にする */
function リンクを作る_({ メール, 団体名, 種類, 元 }) {
  const 印 = Object.entries({ touroku: '1', d: 団体名, s: 種類, e: メール })
    .map(([鍵, 値]) => `${鍵}=${encodeURIComponent(値)}`)
    .join('&');
  const 返り = UrlFetchApp.fetch(
    `https://identitytoolkit.googleapis.com/v1/projects/${企画}/accounts:sendOobCode`,
    {
      method: 'post',
      contentType: 'application/json',
      headers: {
        Authorization: `Bearer ${ScriptApp.getOAuthToken()}`,
        'x-goog-user-project': 企画,
        'X-Firebase-Locale': 'ja',
      },
      payload: JSON.stringify({
        requestType: 'EMAIL_SIGNIN',
        email: メール,
        continueUrl: `${元}/?${印}`,
        canHandleCodeInApp: true,
        returnOobLink: true,
      }),
      muteHttpExceptions: true,
    }
  );
  const 中身 = JSON.parse(返り.getContentText());
  if (中身.oobLink) return { リンク: 中身.oobLink };
  const { status = '', message = '' } = 中身.error || {};
  return { 訳: `${返り.getResponseCode()} ${status} ${String(message).split(/[\s:]/)[0]}`.trim() };
}

/** 件名と本文 */
function 文_(団体名, リンク) {
  // 住所のような名前は書かない（人をよそへ誘う文を、このメールで送らせない）
  const 名 = /[/:@\\]|\.[a-z]{2,}/i.test(団体名) ? '' : `「${団体名}」`;
  const 始め = `弓道部的中ノートの団体${名}の登録を受け付けました。`;
  const 続け = 'パスワードを決めると、登録が終わります。';
  const 終わり = [
    // 送り直すと、前のリンクは使えなくなる（Firebase の決まり）
    'このリンクは 1 回だけ使えます。何度か送ったときは、いちばん新しいメールのリンクだけが使えます。使えなくなっていたら、アプリの登録の画面からもう一度送ってください。',
    '心当たりがないときは、このメールを捨ててください。押さなければ、何も登録されません。',
  ];
  const 逃がす = (字) => 字.replace(/[&<>"']/g, (x) => `&#${x.charCodeAt(0)};`);
  const 段 = (字, 形 = '') => `<p style="margin:0 0 16px;${形}">${字}</p>`;
  return {
    subject: '【弓道部的中ノート】団体の登録を続けてください',
    body: [始め, `次のリンクを開いて、${続け}`, '', リンク, '', ...終わり].join('\n'),
    htmlBody: [
      '<div style="max-width:480px;font-size:15px;line-height:1.7;color:#222">',
      段(逃がす(始め) + `<br>下のボタンを押して、${続け}`),
      段(
        `<a href="${逃がす(リンク)}" style="display:inline-block;padding:12px 28px;border-radius:8px;` +
          'background:#1b3a5c;color:#fff;text-decoration:none;font-weight:bold">登録を続ける</a>'
      ),
      段(
        `ボタンを押せないときは、次のリンクを開いてください。<br><span style="word-break:break-all">${逃がす(リンク)}</span>`,
        'font-size:13px;color:#555'
      ),
      ...終わり.map((x) => 段(x, 'font-size:13px;color:#555')),
      '</div>',
    ].join(''),
  };
}

/** 同じ知らせは 1 日に 1 通だけ、窓口へ送る。送れなくても登録は止めない */
function 一日に一度知らせる_(題, 文) {
  try {
    const 控え = PropertiesService.getScriptProperties();
    const 今日 = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd');
    if (控え.getProperty(`知らせた：${題}`) === 今日) return;
    MailApp.sendEmail({ to: 窓口, name: 差出人, subject: `【運営】${題}（${企画}）`, body: 文 });
    控え.setProperty(`知らせた：${題}`, 今日);
  } catch (誤り) {
    console.warn(`知らせを送れませんでした：${題}`);
  }
}
