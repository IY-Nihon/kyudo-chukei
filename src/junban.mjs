/**
 * 判定の順番待ちの Durable Object の殻（Cloudflare でだけ読める。計算は src/junban-keisan.mjs で、node の検査はそちらを読む）
 */
import { DurableObject } from 'cloudflare:workers';
import { 帳面を作る, 押さえる, 直す, 埋まった } from './junban-keisan.mjs';

/** 順番待ちの Durable Object。中継のすべての実体が、名前 'hantei' の 1 つを使う */
export class Junban extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.帳面 = 帳面を作る();
  }
  async fetch(request) {
    const 体 = await request.json().catch(() => ({}));
    const 道 = new URL(request.url).pathname;
    let 答え = {};
    if (道 === '/osaeru') 答え = 押さえる(this.帳面, 体);
    else if (道 === '/naosu') 直す(this.帳面, 体);
    else if (道 === '/umatta') 埋まった(this.帳面, 体);
    return new Response(JSON.stringify(答え), { headers: { 'Content-Type': 'application/json' } });
  }
}

