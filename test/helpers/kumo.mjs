/**
 * 偽の雲（Firestore の REST）を作るときに要る物：サービスアカウントと、欄の形。
 * 前は検査ごとに写していて、数や空の書き方がファイルによって違っていた（2027-01-02）
 */

/** 検査用のサービスアカウント（本物の RSA の鍵。署名だけ使う） */
export async function 偽のサービスアカウント(企画 = 'kyudoscoremanager') {
  const 組 = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify']
  );
  const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', 組.privateKey)).toString('base64');
  return {
    type: 'service_account',
    project_id: 企画,
    client_email: `kensa@${企画}.iam.gserviceaccount.com`,
    private_key: `-----BEGIN PRIVATE KEY-----\n${der.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`,
  };
}

/** ふつうの値 → REST の欄（src/ran.mjs の 値に の逆） */
export const 値 = (v) => {
  if (v === null) return { nullValue: null };
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (v instanceof Date) return { timestampValue: v.toISOString() };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(値) } };
  return { mapValue: { fields: 欄に(v) } };
};
export const 欄に = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, 値(v)]));
