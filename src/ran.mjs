/**
 * Firestore の REST の欄（{ stringValue: 'x' } など）を読む。
 * 前は kojin・kanri・jibun・enchou・akashi が同じ物を 1 つずつ持っていた（2027-01-02 にまとめた）。
 * 在籍の見方（src/zaiseki.mjs）は決まりの truthy に合わせた別の読み方なので、ここには入れない
 */

/** 字。字でなければ '' */
export const 字の欄 = (欄) => (欄 && typeof 欄.stringValue === 'string' ? 欄.stringValue : '');
/** true のときだけ true（1 や 'true' は真とみなさない） */
export const 真偽の欄 = (欄) => !!(欄 && 欄.booleanValue === true);
/** 日時をミリ秒で。日時でなければ NaN */
export const 時刻の欄 = (欄) => (欄 && 欄.timestampValue ? Date.parse(欄.timestampValue) : NaN);
/** 入れ物の中の欄たち。入れ物でなければ {} */
export const 地図の欄 = (欄) => (欄 && 欄.mapValue && 欄.mapValue.fields) || {};
/** 字の並び。並びでなければ null */
export const 一覧の欄 = (欄) =>
  欄 && 欄.arrayValue ? (Array.isArray(欄.arrayValue.values) ? 欄.arrayValue.values.map(字の欄) : []) : null;

/** ふつうの値に直す（日時はミリ秒）。知らない形は undefined */
export function 値に(欄) {
  if (!欄 || typeof 欄 !== 'object') return undefined;
  if ('stringValue' in 欄) return 欄.stringValue;
  if ('integerValue' in 欄) return Number(欄.integerValue);
  if ('doubleValue' in 欄) return Number(欄.doubleValue);
  if ('booleanValue' in 欄) return !!欄.booleanValue;
  if ('nullValue' in 欄) return null;
  if ('timestampValue' in 欄) return Date.parse(欄.timestampValue);
  if ('arrayValue' in 欄) return ((欄.arrayValue && 欄.arrayValue.values) || []).map(値に);
  if ('mapValue' in 欄) return 中身に((欄.mapValue && 欄.mapValue.fields) || {});
  return undefined;
}

/** 文書の fields を、ふつうの値の表に直す */
export function 中身に(欄たち) {
  const 出 = {};
  for (const [鍵, 欄] of Object.entries(欄たち || {})) {
    const 値 = 値に(欄);
    if (値 !== undefined) 出[鍵] = 値;
  }
  return 出;
}

/** その企画の Firestore の文書の根 */
export const 文書の根 = (企画) =>
  `https://firestore.googleapis.com/v1/projects/${企画}/databases/(default)/documents`;
