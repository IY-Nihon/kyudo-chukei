/**
 * 中継の入口（wrangler.toml の main）。中身はすべて src/hontai.mjs にある。
 *
 * ここでは既定の書き出し（fetch・scheduled を持つ Worker）だけを出す。名前付きの書き出しを入口に置くと、
 * 手元の workerd（wrangler dev）がそれを Worker の入口として読み、数の値（チャットの考える量 など）で
 * 「Incorrect type for map entry」と止まって起動しなかった（12/11 に分けた。本番の Cloudflare は前から動いていた）。
 * 検査は src/hontai.mjs から名前付きで読む。
 */
import 本体, { 落ちても返す } from './hontai.mjs';

export default { ...本体, fetch: 落ちても返す(本体.fetch) };
// 判定の順番待ち（Durable Object。wrangler.toml の durable_objects。12/19）。クラスは入口から名前付きで出す決まり
export { Junban } from './junban.mjs';
