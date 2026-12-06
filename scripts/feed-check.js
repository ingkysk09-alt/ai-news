// 一時的な確認用：RSSのURLが取れるかと、最近のタイトルを表示する
const urls = [
  'https://www.antiphishing.jp/atom.xml',
  'https://www.antiphishing.jp/news/alert/atom.xml'
];
(async () => {
  for (const u of urls) {
    try {
      const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ai-news-dashboard/1.0; personal RSS reader)' }, signal: AbortSignal.timeout(20000) });
      const t = await r.text();
      const titles = [...t.matchAll(/<title[^>]*>([\s\S]*?)<\/title>/gi)].map(m => m[1].replace(/<!\[CDATA\[|\]\]>/g, '').trim()).slice(0, 25);
      const rss = [...t.matchAll(/<link[^>]+(rss|atom)[^>]*>/gi)].map(m => m[0]).slice(0, 5);
      console.log(`\n=== ${r.status} ${u} (${t.length} bytes, items=${(t.match(/<item[\s>]|<entry[\s>]/g) || []).length})`);
      titles.forEach(x => console.log('  - ' + x));
      rss.forEach(x => console.log('  link: ' + x));
    } catch (e) { console.log(`\n=== ERROR ${u}: ${e.message}`); }
  }
})();
