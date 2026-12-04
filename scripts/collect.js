// =====================================================================
// AIニュースの自動収集スクリプト
//
// GitHub Actions（GitHubの自動実行機能）が1時間ごとにこのファイルを動かす。
// やること：
//   1. config/config.json に書いたサイトのRSS（更新情報）を読みに行く
//   2. AIに関係する記事だけを残し、カテゴリを自動でつける
//   3. 海外記事のタイトルと概要文を DeepL で日本語に訳す（訳済みは訳し直さない）
//   4. 結果を site/news.json に書き出す（画面はこのファイルを読んで表示する）
//
// 追加のライブラリは使わず、Node.js（バージョン20以上）だけで動く。
// 手元で試すとき：ターミナルでこのフォルダの1つ上に移動して
//   node scripts/collect.js
// =====================================================================

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const CONFIG_FILE = path.join(ROOT, 'config', 'config.json');
const OUTPUT_FILE = path.join(ROOT, 'site', 'news.json');

// DeepL のAPIキー（翻訳サービスを使うための合言葉）。
// コードには書かず、GitHub の Secrets（秘密の値の保管場所）から受け取る。
const DEEPL_API_KEY = process.env.DEEPL_API_KEY || '';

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
  const oldest = now.getTime() - config.keepDays * 24 * 60 * 60 * 1000;
  const articles = [];
  const sources = [];

  // --- 1. サイトごとにRSSを読む ---
  for (const site of config.sites) {
    try {
      const xml = await fetchText(site.url);
      let items = parseFeed(xml);
      if (items.length === 0) throw new Error('記事が1件も読み取れませんでした');

      // AI以外の記事も多いサイトは、タイトルの言葉で絞る
      if (site.aiOnly) {
        items = items.filter(it => matchesAny(it.title, config.aiKeywords));
      }

      let count = 0;
      for (const it of items) {
        const old = oldByUrl.get(it.url);
        // 公開日時がない記事は、前回見つけた時刻（はじめてなら今）を使う
        const published = it.date || (old && old.publishedAt) || now.toISOString();
        if (new Date(published).getTime() < oldest) continue; // 古すぎる記事は入れない
        articles.push(makeArticle(site, it, published, old, config));
        count++;
      }
      sources.push({ name: site.name, region: site.region, ok: true, count });
      console.log(`○ ${site.name}：${count}件`);
    } catch (err) {
      // 取れなかったサイトは、前回の記事をそのまま残す
      const kept = previous.articles.filter(a => a.source === site.name && new Date(a.publishedAt).getTime() >= oldest);
      articles.push(...kept);
      sources.push({ name: site.name, region: site.region, ok: false, count: kept.length });
      console.log(`× ${site.name}：取得できませんでした（${err.message}）。前回の${kept.length}件を残します`);
    }
  }

  // --- 2. 同じURLの重複を除き、新しい順に並べ、件数を絞る ---
  const unique = [...new Map(articles.map(a => [a.url, a])).values()];
  unique.sort((x, y) => new Date(y.publishedAt) - new Date(x.publishedAt));
  const kept = unique.slice(0, config.maxArticles);

  // --- 3. まだ訳していない海外記事を翻訳する ---
  await translateArticles(kept);

  // --- 4. カテゴリをつける（訳したあとの日本語タイトルも使う） ---
  for (const a of kept) a.categories = classify(a, config.categories);

  // --- 4-2. 注目ニュースを選ぶ（注目ワードに多く当たった、新しい記事） ---
  markHighlights(kept, config.highlight, now);

  // --- 5. 書き出す ---
  // 1サイトも取れなかったときは、最終更新の時刻を前回のままにする
  //（画面に「更新が止まっているかも」と出て、気づけるようにするため）
  const anyOk = sources.some(s => s.ok);
  const output = {
    updatedAt: anyOk ? now.toISOString() : (previous.updatedAt || null),
    categories: config.categories.map(c => c.name),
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
  const summary = shorten(it.summary, config.summaryMaxLength);
  if (site.region === '日本') {
    return {
      title: it.title, titleOriginal: null,
      summary: summary || null, summaryOriginal: null,
      url: it.url, source: site.name, region: site.region,
      categories: [], publishedAt: published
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
    categories: [], publishedAt: published
  };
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
// ---------------------------------------------------------------------
function matchesAny(text, words) {
  const t = String(text || '');
  return words.some(w => {
    if (/^[\x00-\x7F]+$/.test(w)) {
      const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp(`(^|[^A-Za-z0-9])${escaped}($|[^A-Za-z0-9])`, 'i').test(t);
    }
    return t.includes(w);
  });
}

// タイトル（日本語訳と原文の両方）の言葉でカテゴリを決める。当てはまらなければ「その他」
function classify(a, categories) {
  const text = `${a.title || ''} ${a.titleOriginal || ''}`;
  const hits = categories.filter(c => matchesAny(text, c.words)).map(c => c.name);
  return hits.length ? hits : ['その他'];
}

// ---------------------------------------------------------------------
// 注目ニュースの選び方
// タイトル（日本語訳と原文）に注目ワードがいくつ入っているかを数えて点数にする。
// 点数が minScore 以上で、withinHours 時間以内の記事から、点数の高い順に maxItems 件を選ぶ。
// 選ばれた記事には highlight（当たった言葉の一覧）をつける。
// ---------------------------------------------------------------------
function markHighlights(list, setting, now) {
  for (const a of list) delete a.highlight;
  if (!setting || !Array.isArray(setting.words)) return;
  const since = now.getTime() - setting.withinHours * 60 * 60 * 1000;
  const candidates = [];
  for (const a of list) {
    if (new Date(a.publishedAt).getTime() < since) continue;
    const text = `${a.title || ''} ${a.titleOriginal || ''}`;
    const hits = setting.words.filter(w => matchesAny(text, [w]));
    if (hits.length >= setting.minScore) candidates.push({ a, hits });
  }
  // 点数が同じなら新しい記事を先にする
  candidates.sort((x, y) => (y.hits.length - x.hits.length) || (new Date(y.a.publishedAt) - new Date(x.a.publishedAt)));
  for (const c of candidates.slice(0, setting.maxItems)) c.a.highlight = c.hits;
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
    const summary = cleanText(tag(b, 'description') || tag(b, 'summary') || tag(b, 'content'));
    items.push({ title, url, summary, date: d && !isNaN(d) ? d.toISOString() : null });
  }
  return items;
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

// 長い概要文を決まった文字数で切る
function shorten(s, max) {
  if (!s) return '';
  // 「The post ○○ appeared first on △△.」のような決まり文句を消す
  s = s.replace(/\s*The post .* appeared first on .*$/i, '').trim();
  return s.length > max ? s.slice(0, max).trim() + '…' : s;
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
module.exports = { main, parseFeed, matchesAny, classify, markHighlights, cleanText, shorten };

// 直接実行されたときだけ収集を始める
if (require.main === module) {
  main().catch(err => {
    console.error('収集中に止まりました：', err);
    process.exit(1);
  });
}
