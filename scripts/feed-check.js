// 一時的な確認用：RSSのURLが取れるかと、最近のタイトルを表示する
const urls = [
  'https://openai.com/news/rss.xml',
  'https://www.suzukikenichi.com/blog/feed/',
  'https://developers.google.com/search/blog/feed.xml',
  'https://webtan.impress.co.jp/rss.xml',
  'https://markezine.jp/rss/new/20/index.xml',
  'https://www.fsa.go.jp/fsaNewsListAll_rss2.xml',
  'https://www.jpcert.or.jp/rss/jpcert.rdf',
  'https://www.jpcert.or.jp/rss/jpcert-all.rdf',
  'https://www.antiphishing.jp/rss.xml',
  'https://www.antiphishing.jp/news/rss.xml',
  'https://www.antiphishing.jp/feed',
  'https://www.antiphishing.jp/news/alert/index.xml',
  'https://www.antiphishing.jp/'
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
