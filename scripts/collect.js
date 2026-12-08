// =====================================================================
// AIニュースの自動収集スクリプト
//
// GitHub Actions（GitHubの自動実行機能）が3時間ごとにこのファイルを動かす。
// やること：
//   1. config/config.json に書いたサイトのRSS（更新情報）を読みに行く
//   2. サイトごとの決まり（残す言葉・外す言葉）で記事を絞る
//   3. 海外記事のタイトルと概要文を DeepL で日本語に訳す（訳済みは訳し直さない）
//   3-2. 大きな分類（生成AI／Web／金融／セキュリティ）と小さな分類を自動でつける
//   3-3. 重要度のタグ（要確認・話題）をつける
//   4. 結果を site/news.json に書き出す（画面はこのファイルを読んで表示する）
//
// 追加のライブラリは使わず、Node.js（バージョン20以上）だけで動く。
// 手元で試すとき：ターミナルでこのフォルダの1つ上に移動して
//   node scripts/collect.js
// どの記事を残し、どれを外したかを見たいときは、次のように動かす
//   DEBUG_FILTER=1 node scripts/collect.js
// =====================================================================

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CONFIG_FILE = path.join(ROOT, 'config', 'config.json');
const OUTPUT_FILE = path.join(ROOT, 'site', 'news.json');

// DeepL のAPIキー（翻訳サービスを使うための合言葉）。
// コードには書かず、GitHub の Secrets（秘密の値の保管場所）から受け取る。
const DEEPL_API_KEY = process.env.DEEPL_API_KEY || '';

// 1 にすると、記事ごとに「残す／外す」の判定を画面に書き出す（言葉のリストを調整するとき用）
const DEBUG = process.env.DEBUG_FILTER === '1';

// 前回の news.json の場所。訳済みのタイトルや、取れなかったサイトの記事を引き継ぐのに使う。
// 公開中のページ（GitHub Pages）から読む。手元で試すときは site/news.json を読む。
const PREVIOUS_URL = /^https?:\/\//.test(process.env.PREVIOUS_URL || '') ? process.env.PREVIOUS_URL : guessPagesUrl();

// ---------------------------------------------------------------------
// メインの流れ
// ---------------------------------------------------------------------
async function main() {
  const config = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  const previous = await loadPrevious();
  const oldByUrl = new Map(previous.articles.map(a => [a.url, a]));

  const now = new Date();
  const DAY = 24 * 60 * 60 * 1000;
  const articles = [];
  const sources = [];

  // --- 1. サイトごとにRSSを読む ---
  for (const site of config.sites) {
    // 残す日数：サイトに keepDays があればそれ（更新が少ないサイト用）、なければ全体の keepDays
    const oldest = now.getTime() - (site.keepDays || config.keepDays) * DAY;
    try {
      const xml = await fetchText(site.url);
      const items = parseFeed(xml);
      if (items.length === 0) throw new Error('記事が1件も読み取れませんでした');

      let count = 0;
      for (const it of items) {
        const old = oldByUrl.get(it.url);
        // 公開日時がない記事は、前回見つけた時刻（はじめてなら今）を使う
        const published = it.date || (old && old.publishedAt) || now.toISOString();
        if (new Date(published).getTime() < oldest) continue; // 古すぎる記事は入れない
        // サイトごとの決まりで、残すかどうかを決める（翻訳の前に絞るので、翻訳の文字数も減る）
        const keep = shouldKeep(site, it, config);
        if (DEBUG) console.log(`  ${keep.ok ? '残す' : '外す'}｜${site.name}｜${it.title}${keep.ok ? '' : `（${keep.why}）`}`);
        if (!keep.ok) continue;
        articles.push(makeArticle(site, it, published, old, config));
        count++;
      }
      sources.push({ name: site.name, region: site.region, ok: true, count });
      console.log(`○ ${site.name}：${count}件`);
    } catch (err) {
      // 取れなかったサイトは、前回の記事をそのまま残す
      const kept = previous.articles.filter(a => a.source === site.name && new Date(a.publishedAt).getTime() >= oldest);
      for (const a of kept) a.region = site.region; // 古いデータの「日本」を「国内」にそろえる
      articles.push(...kept);
      sources.push({ name: site.name, region: site.region, ok: false, count: kept.length });
      console.log(`× ${site.name}：取得できませんでした（${err.message}）。前回の${kept.length}件を残します`);
    }
  }

  // --- 2. 同じURLの重複を除き、新しい順に並べ、件数を絞る ---
  const unique = [...new Map(articles.map(a => [a.url, a])).values()];
  unique.sort((x, y) => new Date(y.publishedAt) - new Date(x.publishedAt));
  const kept = unique.slice(0, config.maxArticles);

  // --- 2-2. 概要文がないサイトは、記事ページの紹介文で補う（取りに行くのは1記事1回だけ） ---
  const siteByName = new Map(config.sites.map(s => [s.name, s]));
  await fillPageSummaries(kept, siteByName, oldByUrl, config.summaryMaxLength);

  // --- 3. まだ訳していない海外記事を翻訳する ---
  await translateArticles(kept);

  // --- 4. 分類をつける（訳したあとの日本語タイトルと、原文タイトルの両方を見る） ---
  for (const a of kept) {
    const result = classify(a, siteByName.get(a.source), config);
    a.groups = result.groups;
    a.categories = result.categories;
  }

  // --- 4-2. 重要度のタグ（要確認・話題）をつける ---
  markImportance(kept, config.importance, siteByName);

  // --- 5. 書き出す ---
  // 1サイトも取れなかったときは、最終更新の時刻を前回のままにする
  //（画面に「更新が止まっているかも」と出て、気づけるようにするため）
  const anyOk = sources.some(s => s.ok);
  const output = {
    updatedAt: anyOk ? now.toISOString() : (previous.updatedAt || null),
    // 画面が分類のボタンを作るための一覧（大きな分類と、その中の小さな分類）
    groups: config.groups.map(g => ({ name: g.name, subs: (g.subs || []).map(s => s.name) })),
    sources,
    articles: kept
  };
  fs.mkdirSync(path.dirname(OUTPUT_FILE), { recursive: true });
  fs.writeFileSync(OUTPUT_FILE, JSON.stringify(output, null, 1));
  console.log(`news.json に ${kept.length}件を書き出しました`);
}

// ---------------------------------------------------------------------
// 記事1件のデータを作る（企画書の「保存するデータ」の形）
// ---------------------------------------------------------------------
function makeArticle(site, it, published, old, config) {
  const summary = shorten(trimSummaryStart(it.summary, site.summaryStartAfter), config.summaryMaxLength);
  if (site.region !== '海外') {
    return {
      title: it.title, titleOriginal: null,
      summary: summary || null, summaryOriginal: null,
      url: it.url, source: site.name, region: site.region,
      groups: [], categories: [], publishedAt: published
    };
  }
  // 海外記事：前回訳したものがあればそれを使う（同じ原文のときだけ）
  const sameTitle = old && old.titleOriginal === it.title;
  const sameSummary = old && old.summaryOriginal === (summary || null);
  return {
    title: sameTitle ? old.title : null,           // 日本語訳（訳せていなければ null）
    titleOriginal: it.title,                       // 英語の原文
    summary: sameSummary ? old.summary : null,     // 概要文の日本語訳
    summaryOriginal: summary || null,              // 概要文の原文（訳せなかったときに表示する）
    url: it.url, source: site.name, region: site.region,
    groups: [], categories: [], publishedAt: published
  };
}

// ---------------------------------------------------------------------
// 記事ページの紹介文で概要文を補う
// サイトの設定で pageSummary を true にしたサイトだけが対象（RSSに概要文が入っていないサイト）。
// 紹介文とは、記事ページの <meta property="og:description"> や <meta name="description"> に
// サイト自身が書いている1〜2文の説明（検索結果やSNSに出る文）のこと。
// 一度取りに行った記事は pageTried を記録し、次の回からは取りに行かない（相手のサイトに負担をかけないため）
// ---------------------------------------------------------------------
const PAGE_FETCH_LIMIT = 20; // 1回の収集で取りに行く記事ページの上限

async function fillPageSummaries(list, siteByName, oldByUrl, max) {
  let fetched = 0, found = 0;
  for (const a of list) {
    const site = siteByName.get(a.source);
    if (!site || !site.pageSummary) continue;
    if (a.summary || a.summaryOriginal) continue; // RSSに概要文があれば何もしない
    const field = a.region === '海外' ? 'summaryOriginal' : 'summary';
    // 前回すでに取りに行った記事は、そのときの結果を使う
    const old = oldByUrl.get(a.url);
    if (old && old.pageTried) {
      a.pageTried = true;
      a[field] = old[field] || null;
      if (field === 'summaryOriginal') a.summary = old.summary || null; // 訳済みも引き継ぐ
      continue;
    }
    if (fetched >= PAGE_FETCH_LIMIT) continue; // 多すぎる分は次の回に回す
    fetched++;
    try {
      const html = await fetchPage(a.url);
      const text = shorten(cleanText(findDescription(html)), max);
      // タイトルと同じだけの紹介文は意味がないので使わない
      if (text && text !== a.title && text !== a.titleOriginal) { a[field] = text; found++; }
      a.pageTried = true;
    } catch (err) {
      // 取れなくても画面は壊さない。ページがない（404など）ときは、もう取りに行かない。
      // 通信の失敗など一時的なものなら pageTried をつけず、次の回にもう一度試す
      if (/^HTTP 4/.test(err.message)) a.pageTried = true;
      console.log(`紹介文：${a.source} の記事ページを読めませんでした（${err.message}）`);
    }
    await new Promise(r => setTimeout(r, 1000)); // 1秒あけて、相手のサイトに負担をかけない
  }
  if (fetched) console.log(`紹介文：記事ページ${fetched}件を読み、${found}件の概要文を補いました`);
}

// HTMLから紹介文を探す（og:description を優先し、なければ description）
function findDescription(html) {
  const metas = html.match(/<meta\b[^>]*>/gi) || [];
  const pick = re => {
    for (const m of metas) {
      if (!re.test(m)) continue;
      const c = m.match(/content\s*=\s*("([^"]*)"|'([^']*)')/i);
      if (c) return c[2] ?? c[3] ?? '';
    }
    return '';
  };
  return pick(/property\s*=\s*["']og:description["']/i) || pick(/name\s*=\s*["']description["']/i);
}

// 記事ページを読む（文字コードが UTF-8 以外のページにも対応する）
async function fetchPage(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; ai-news-dashboard/1.0; personal RSS reader)' },
    signal: AbortSignal.timeout(20000)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  let charset = ((res.headers.get('content-type') || '').match(/charset=([\w-]+)/i) || [])[1];
  if (!charset) charset = (buf.toString('latin1', 0, 3000).match(/charset=["']?([\w-]+)/i) || [])[1];
  try { return new TextDecoder(charset || 'utf-8').decode(buf); }
  catch { return buf.toString('utf8'); }
}

// ---------------------------------------------------------------------
// 翻訳（DeepL）
// ---------------------------------------------------------------------
async function translateArticles(list) {
  // 訳す必要がある文をまとめる
  const jobs = [];
  for (const a of list) {
    if (a.region !== '海外') continue;
    if (!a.title && a.titleOriginal) jobs.push({ article: a, field: 'title', text: a.titleOriginal });
    if (!a.summary && a.summaryOriginal) jobs.push({ article: a, field: 'summary', text: a.summaryOriginal });
  }
  if (jobs.length === 0) { console.log('翻訳：新しく訳す文はありません'); return; }
  if (!DEEPL_API_KEY) { console.log(`翻訳：APIキーがないため、${jobs.length}件を英語のままにします`); return; }

  // 無料版のキーは最後が「:fx」。それで送り先を切り替える
  const endpoint = DEEPL_API_KEY.endsWith(':fx')
    ? 'https://api-free.deepl.com/v2/translate'
    : 'https://api.deepl.com/v2/translate';

  let done = 0, chars = 0;
  // 一度に送りすぎないよう、30文ずつ送る
  for (let i = 0; i < jobs.length; i += 30) {
    const batch = jobs.slice(i, i + 30);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Authorization': `DeepL-Auth-Key ${DEEPL_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: batch.map(j => j.text), source_lang: 'EN', target_lang: 'JA' }),
        signal: AbortSignal.timeout(30000)
      });
      if (res.status === 456) { console.log('翻訳：DeepLの今月の無料枠を使い切りました。残りは英語のままにします'); return; }
      if (!res.ok) throw new Error(`DeepLが ${res.status} を返しました`);
      const data = await res.json();
      data.translations.forEach((t, k) => { batch[k].article[batch[k].field] = t.text; });
      done += batch.length;
      chars += batch.reduce((n, j) => n + j.text.length, 0);
    } catch (err) {
      // 失敗した分は英語のまま。次の回にもう一度訳す
      console.log(`翻訳：一部を訳せませんでした（${err.message}）。英語のまま表示します`);
    }
  }
  console.log(`翻訳：${jobs.length}件中${done}件・約${chars}文字を訳しました`);
}

// ---------------------------------------------------------------------
// 言葉の一致を調べる
// 英語の言葉は単語として一致したときだけ（「AI」が「said」に一致しないように）
// 日本語の言葉は、文の中に含まれていれば一致
// 先頭に「^」をつけた言葉は、タイトルがその言葉で始まるときだけ一致（例：「^How 」）
// ---------------------------------------------------------------------
function matchesAny(text, words) {
  const t = String(text || '');
  return words.some(w => {
    if (w.startsWith('^')) return t.startsWith(w.slice(1));
    if (/^[\x00-\x7F]+$/.test(w)) {
      const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(^|[^A-Za-z0-9])${escaped}($|[^A-Za-z0-9])`, 'i').test(t);
    }
    return t.includes(w);
  });
}

// ---------------------------------------------------------------------
// 記事を残すかどうかを、サイトごとの決まりで判断する
//   0. RSSのカテゴリが excludeCategories に当たったら外す
//   1. 外す言葉（exclude で選んだリスト）に当たったら外す。
//      ただし金融機関の言葉（exceptWords）も入っていれば、例外として残す
//   2. keep が "all" のサイトは、外す言葉に当たらなければすべて残す
//   3. 金融機関の言葉と AI の言葉（financeAiWords）の両方がある記事は残す
//   4. keep が "match" のサイトは、残す言葉に当たった記事だけ残す
//      残す言葉は include があればそれ、なければ分類（mainGroup・matchGroups）の言葉＋addWords
// ---------------------------------------------------------------------
function shouldKeep(site, item, config) {
  const title = item.title;
  // RSSのカテゴリ（サイト側がつけた分類名）で外す。例：OpenAI の「Research」「Startup」
  const badCategory = (item.categories || []).find(c => (site.excludeCategories || []).some(x => x.toLowerCase() === c.toLowerCase()));
  if (badCategory) return { ok: false, why: `外すカテゴリ：${badCategory}` };
  const lists = config.excludeLists || {};
  for (const name of site.exclude || []) {
    if (matchesAny(title, lists[name] || []) && !matchesAny(title, config.exceptWords || [])) {
      return { ok: false, why: `外す言葉：${name}` };
    }
  }
  if (site.keep === 'all') return { ok: true };
  // 金融機関とAIの両方の言葉がある記事は、どのサイトでも残す（金融機関のAI活用は大事な情報のため）
  if (matchesAny(title, config.exceptWords || []) && matchesAny(title, config.financeAiWords || [])) return { ok: true };
  const ids = site.matchGroups || [site.mainGroup];
  const words = site.include || config.groups.filter(g => ids.includes(g.id)).flatMap(g => g.words).concat(site.addWords || []);
  return matchesAny(title, words) ? { ok: true } : { ok: false, why: '残す言葉に当たらない' };
}

// ---------------------------------------------------------------------
// 分類をつける
// 大きな分類：サイトの mainGroup（必ずつく）＋ タイトルに言葉が当たった分類
// 小さな分類：つけた大きな分類の中で、言葉が当たったもの（当たらなければ空）
// 1つの記事が複数の分類に入ることもある
// ---------------------------------------------------------------------
function classify(a, site, config) {
  const text = `${a.title || ''} ${a.titleOriginal || ''}`;
  const hit = config.groups.filter(g => (site && g.id === site.mainGroup) || matchesAny(text, g.words));
  const categories = hit.flatMap(g => (g.subs || []).filter(s => matchesAny(text, s.words)).map(s => s.name));
  return { groups: hit.map(g => g.name), categories: [...new Set(categories)] };
}

// ---------------------------------------------------------------------
// 重要度のタグをつける（12月8日に決めた定義）
//   要確認：仕事に影響がある記事（金融庁の発表、注意喚起、金融をかたるフィッシング、
//           検索アップデート、GA4・Search Console の変更）
//   話題  ：業界の大ニュース（大手AIの新モデル・新サービス、大型の買収・資金調達、
//           AI規制の決定、複数のサイトが同じ話題を報道）
// どちらの決まりも config.json の importance に書いてあり、言葉を足し引きできる。
// 当たった記事には importance（[{ name: "要確認", why: "金融庁の発表" }] の形）をつける。
// ---------------------------------------------------------------------
function markImportance(list, setting, siteByName) {
  for (const a of list) { delete a.importance; delete a.highlight; } // highlight は以前の「注目」の印
  if (!setting) return;
  const levels = [setting.check, setting.hot].filter(Boolean);
  // 「複数のサイトが報道」に当たる記事を先に調べておく
  const sameTopic = setting.hot && setting.hot.sameTopic ? findSameTopic(list, setting.hot.sameTopic) : new Set();

  for (const a of list) {
    const site = siteByName.get(a.source);
    const marks = [];
    for (const level of levels) {
      const rule = (level.rules || []).find(r => ruleMatches(r, a, site));
      if (rule) marks.push({ name: level.name, why: rule.why });
      else if (level === setting.hot && sameTopic.has(a)) marks.push({ name: level.name, why: level.sameTopic.why });
    }
    if (marks.length) a.importance = marks;
  }
}

// 決まり1つに当たるかどうか。書いてある条件は「すべて」満たす必要がある
//   sites    ：このサイトの記事（サイトの id で書く）
//   words    ：タイトルにこのどれかが入っている
//   andWords ：さらに、タイトルにこのどれかも入っている
//   notWords ：タイトルにこのどれかが入っていたら当たらない
function ruleMatches(rule, a, site) {
  const text = `${a.title || ''} ${a.titleOriginal || ''}`;
  if (rule.sites && !(site && rule.sites.includes(site.id))) return false;
  if (rule.words && !matchesAny(text, rule.words)) return false;
  if (rule.andWords && !matchesAny(text, rule.andWords)) return false;
  if (rule.notWords && matchesAny(text, rule.notWords)) return false;
  return true;
}

// 違うサイトどうしで、タイトルがよく似ている記事を探す（同じ話題を複数のサイトが報じたとみなす）
// 似ている度合い：タイトルを2文字ずつに区切り、共通する組の数 ÷ 短いほうのタイトルの組の数
function findSameTopic(list, opt) {
  const found = new Set();
  const grams = list.map(a => titleGrams(a.title || a.titleOriginal));
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const x = list[i], y = list[j];
      if (x.source === y.source) continue;
      const gap = Math.abs(new Date(x.publishedAt) - new Date(y.publishedAt));
      if (!(gap <= opt.withinHours * 60 * 60 * 1000)) continue;
      let shared = 0;
      for (const g of grams[i]) if (grams[j].has(g)) shared++;
      const size = Math.min(grams[i].size, grams[j].size);
      if (size && shared >= opt.minShared && shared / size >= opt.minSimilarity) { found.add(x); found.add(y); }
    }
  }
  return found;
}
function titleGrams(title) {
  const t = String(title || '').toLowerCase().replace(/[\s「」『』（）()、。・,.:：!！?？"'“”‘’\-–—|｜\[\]【】［］]/g, '');
  const set = new Set();
  for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2));
  return set;
}

// ---------------------------------------------------------------------
// RSS（RSS 2.0）と Atom の両方を読めるようにした、簡単な読み取り
// ---------------------------------------------------------------------
function parseFeed(xml) {
  const blocks = xml.match(/<item[\s>][\s\S]*?<\/item>/gi) || xml.match(/<entry[\s>][\s\S]*?<\/entry>/gi) || [];
  const items = [];
  for (const b of blocks) {
    const title = cleanText(tag(b, 'title'));
    const url = findLink(b);
    if (!title || !url) continue;
    const dateText = tag(b, 'pubDate') || tag(b, 'published') || tag(b, 'updated') || tag(b, 'dc:date');
    const d = dateText ? new Date(dateText.trim()) : null;
    const summary = pickSummary(b);
    const categories = findCategories(b);
    items.push({ title, url, summary, categories, date: d && !isNaN(d) ? d.toISOString() : null });
  }
  return items;
}

// 概要文に使う文を選ぶ
// ふつうは description（RSS）か summary（Atom）を使う。
// ただし、それがないときや、サイト側で「...」と途中で切られているときは、
// より長い content（本文の抜粋）があればそちらを使う（あとで文の区切りで短くする）
function pickSummary(block) {
  const main = cleanText(tag(block, 'description') || tag(block, 'summary'));
  const content = cleanText(tag(block, 'content'));
  if (!main) return content;
  const cutBySite = /(\.{3,}|…+|\[…\])$/.test(main);
  return cutBySite && content.length > main.length ? content : main;
}

// 記事についているカテゴリ名をすべて取り出す
// RSSは <category>名前</category>、Atomは <category term="名前"/>
function findCategories(block) {
  const list = [];
  for (const m of block.matchAll(/<category\b([^>]*?)(?:\/>|>([\s\S]*?)<\/category>)/gi)) {
    const term = (m[1].match(/term=["']([^"']+)["']/i) || [])[1];
    const name = cleanText(term || m[2] || '');
    if (name) list.push(name);
  }
  return list;
}

// <名前>…</名前> の中身を取り出す
function tag(block, name) {
  const m = block.match(new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? m[1] : '';
}

// 記事のURLを探す（RSSは <link>URL</link>、Atomは <link href="URL"/>）
function findLink(block) {
  const rss = tag(block, 'link').trim();
  if (rss && /^https?:/.test(stripCdata(rss).trim())) return stripCdata(rss).trim();
  const links = block.match(/<link\b[^>]*>/gi) || [];
  for (const l of links) {
    const href = (l.match(/href=["']([^"']+)["']/i) || [])[1];
    const rel = (l.match(/rel=["']([^"']+)["']/i) || [])[1] || 'alternate';
    if (href && rel === 'alternate') return decodeEntities(href);
  }
  return '';
}

const stripCdata = s => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');

// HTMLのタグや記号を取り除いて、ふつうの文にする
function cleanText(s) {
  if (!s) return '';
  let t = stripCdata(s);
  t = decodeEntities(t);          // 中身が &lt;p&gt; のように書かれていることがあるので先に戻す
  t = t.replace(/<[^>]*>/g, ' '); // HTMLのタグを消す
  t = decodeEntities(t);
  return t.replace(/\s+/g, ' ').trim();
}

function decodeEntities(s) {
  const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return named[e.toLowerCase()] ?? m;
  });
}

// 概要文の頭についている余計な部分（タイトルのくり返し・筆者名・日付・シェアボタンの文字など）を消す
// サイトの設定 summaryStartAfter に書いた言葉が見つかったら、その言葉より後ろだけを使う
// 例：Web担当者Forum は「…シェア ポスト はてブ Bluesky Googleのお気に入りに追加」のあとに本文が始まる
function trimSummaryStart(s, marker) {
  if (!s || !marker) return s || '';
  const i = s.indexOf(marker);
  return i >= 0 ? s.slice(i + marker.length).trim() : s;
}

// 長い概要文を決まった文字数におさめる
// 文の途中でぶつ切りにすると、読みにくく、翻訳もおかしくなるため、
// できるだけ「。」や「. 」など文の終わりで切る
function shorten(s, max) {
  if (!s) return '';
  // 「The post ○○ appeared first on △△.」のような決まり文句を消す
  s = s.replace(/\s*The post .* appeared first on .*$/i, '').trim();
  // 本文の後ろにつく「関連記事」の一覧から先を消す
  s = s.replace(/\s+関連記事\s[\s\S]*$/, '').trim();
  // 末尾の「続きを読む」「Read more」などを消す
  s = s.replace(/\s*(続きを読む|続きを見る|もっと読む|Read more|Continue reading)\s*[»›>…]*\s*$/i, '').trim();

  // サイト側で途中で切られている（末尾が「...」「…」）なら、最後の文の終わりまでに戻す
  const cutBySite = /(\.{3,}|…+|\[…\])$/.test(s);
  if (cutBySite) s = s.replace(/\s*(\.{3,}|…+|\[…\])$/, '');

  if (s.length <= max && !cutBySite) return s;

  // 上限までの範囲で、最後の文の終わりを探す
  const head = s.slice(0, max + 1);
  const end = lastSentenceEnd(head);
  // 文の終わりが前のほう（上限の4割より前）にしかないなら、短くなりすぎるので使わない。
  // ただしサイト側で途中で切られた文は、短くても切れ目のない文だけを残すほうを選ぶ
  const enough = cutBySite ? 30 : max * 0.4;
  if (end >= enough) return s.slice(0, end).trim();

  // 文の終わりで切れないときは、英語なら単語の区切りで切って「…」をつける
  let cut = s.slice(0, Math.min(max, s.length));
  const space = cut.lastIndexOf(' ');
  if (/[A-Za-z]$/.test(cut) && space >= max * 0.6) cut = cut.slice(0, space);
  return cut.trim() + '…';
}

// 文の終わり（「。」「！」「？」、または英語の「. 」「! 」「? 」）の位置を後ろから探す
// 見つかったら、その記号のすぐ後ろの位置を返す。なければ -1
function lastSentenceEnd(t) {
  let best = -1;
  const re = /[。！？]|[.!?]["”’)）]?(?=\s|$)/g;
  let m;
  while ((m = re.exec(t)) !== null) {
    // 「U.S.」「Inc.」のような略語の点は文の終わりとみなさない
    const before = t.slice(Math.max(0, m.index - 4), m.index);
    if (m[0][0] === '.' && /(^|\s)([A-Z]|[A-Z][a-z]{1,2}|[A-Z]\.[A-Z])$/.test(before)) continue;
    best = m.index + m[0].length;
  }
  return best;
}

// ---------------------------------------------------------------------
// 通信まわり
// ---------------------------------------------------------------------
async function fetchText(url) {
  // 混み合っていると断られた（429・503）ときは、15秒待ってもう1回だけ試す
  for (let attempt = 1; attempt <= 2; attempt++) {
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; ai-news-dashboard/1.0; personal RSS reader)',
        'Accept': 'application/rss+xml, application/atom+xml, application/xml;q=0.9, */*;q=0.8'
      },
      signal: AbortSignal.timeout(20000)
    });
    if (res.ok) return res.text();
    if (attempt === 1 && (res.status === 429 || res.status === 503)) {
      await new Promise(r => setTimeout(r, 15000));
      continue;
    }
    throw new Error(`HTTP ${res.status}`);
  }
}

// 前回の news.json を読む。なければ空から始める
async function loadPrevious() {
  const empty = { updatedAt: null, articles: [] };
  try {
    if (PREVIOUS_URL) {
      const res = await fetch(PREVIOUS_URL, { signal: AbortSignal.timeout(20000) });
      if (res.ok) {
        const data = await res.json();
        console.log(`前回のデータを読みました（${data.articles.length}件）`);
        return data;
      }
      console.log(`前回のデータはまだありません（${res.status}）。はじめから集めます`);
      return empty;
    }
    if (fs.existsSync(OUTPUT_FILE)) return JSON.parse(fs.readFileSync(OUTPUT_FILE, 'utf8'));
  } catch (err) {
    console.log(`前回のデータを読めませんでした（${err.message}）。はじめから集めます`);
  }
  return empty;
}

// GitHub Actions の中で動いているとき、公開ページの news.json のURLを組み立てる
function guessPagesUrl() {
  const repo = process.env.GITHUB_REPOSITORY; // 例：yusuke/ai-news
  if (!repo) return '';
  const [owner, name] = repo.split('/');
  const base = name.toLowerCase() === `${owner.toLowerCase()}.github.io`
    ? `https://${owner.toLowerCase()}.github.io`
    : `https://${owner.toLowerCase()}.github.io/${name}`;
  return `${base}/news.json`;
}

// テストのために一部の関数を外から使えるようにする
module.exports = { main, parseFeed, matchesAny, shouldKeep, classify, markImportance, findSameTopic, cleanText, shorten, trimSummaryStart, findDescription };

// 直接実行されたときだけ収集を始める
if (require.main === module) {
  main().catch(err => {
    console.error('収集中に止まりました：', err);
    process.exit(1);
  });
}
