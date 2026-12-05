// =====================================================================
// AIニュースの画面
// news.json（自動収集の結果）を読み込んで、記事の一覧を表示する。
// =====================================================================

// ===== 設定 =====
const DATA_URL = 'news.json'; // 読み込むデータのファイル
const PAGE = 20;              // 最初に見せる件数（「もっと見る」で20件ずつ増える）
const NEW_MIN = 60;           // この分数以内の記事に「新着」をつける
const STALE_HOURS = 3;        // 最終更新からこの時間がたったら「止まっているかも」と注意を出す
const OTHER = 'その他';

// ===== 画面の状態（いま選んでいるもの） =====
const state = {
  region: 'すべて',
  cat: 'すべて',
  q: '',
  limit: PAGE,
  status: 'loading', // loading（読み込み中）/ ok / error
  news: null         // 読み込んだ news.json の中身
};

// ===== 小さな道具 =====
// 文字を画面に安全に入れるための変換（< や & を記号としてそのまま表示させる）
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 日本時間で「12/4 18:00」の形にする
const fmt = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function dateTime(d) {
  const p = {};
  fmt.formatToParts(d).forEach(x => p[x.type] = x.value);
  return `${p.month}/${p.day} ${p.hour}:${p.minute}`;
}
// 何分前かを数える
const minutesAgo = d => Math.floor((Date.now() - d) / 60000);
// 24時間以内なら「○分前」「○時間前」を返す（それより古ければ空）
function ago(d) {
  const min = minutesAgo(d);
  if (min < 0 || min >= 1440) return '';
  return min < 60 ? `${min}分前` : `${Math.floor(min / 60)}時間前`;
}
// 表示用のタイトルと概要文（翻訳に失敗していたら英語のまま）
const showTitle = a => a.title || a.titleOriginal || '（タイトルなし）';
const showSummary = a => a.summary || a.summaryOriginal || '';
// リンクとして安全なURLだけ使う（http か https で始まるもの）
const safeUrl = u => /^https?:\/\//i.test(u || '') ? u : '#';

// ===== サイトごとの色（丸いアイコンの色）。知らないサイトは地域の色にする =====
const SOURCE_COLORS = {
  'ITmedia AI+': '#e4007f',
  'Publickey': '#2a7de1',
  'TechCrunch': '#0a9e01',
  'MIT Tech Review': '#d6001c',
  'VentureBeat': '#7b2cbf',
  'The Verge': '#5200ff'
};
function sourceBadge(a) {
  const color = SOURCE_COLORS[a.source] || (a.region === '日本' ? '#3d4cff' : '#e5484d');
  const initial = String(a.source || '?').trim().charAt(0).toUpperCase();
  return `<span class="av" style="--c:${color}" aria-hidden="true">${esc(initial)}</span><span class="src">${esc(a.source)}</span>`;
}

// ===== 絞り込み =====
// キーワード：日本語タイトルと原文タイトルの両方が対象（概要文は対象外）
function byKeyword(list) {
  const q = state.q.trim().toLowerCase();
  return list.filter(a => !q || `${a.title || ''} ${a.titleOriginal || ''}`.toLowerCase().includes(q));
}
const byRegion = (list, r) => list.filter(a => r === 'すべて' || a.region === r);
const byCat = (list, c) => list.filter(a => c === 'すべて' || (a.categories || []).includes(c));

// ===== 記事1件の表示 =====
function itemHtml(a) {
  const d = new Date(a.publishedAt);
  const valid = !isNaN(d);
  const isNew = valid && minutesAgo(d) < NEW_MIN;
  const rel = valid ? ago(d) : '';
  const sum = showSummary(a);
  // 概要文が英語のまま（訳せなかった）なら lang="en" をつける
  const sumLang = !a.summary && a.summaryOriginal ? ' lang="en"' : '';
  const flag = a.region === '日本' ? '<span class="rg jp">日本</span>' : '<span class="rg en">海外</span>';
  return `<li class="item"><a class="card" href="${esc(safeUrl(a.url))}" target="_blank" rel="noopener" data-i="${state.news.articles.indexOf(a)}">
    <span class="meta">
      ${sourceBadge(a)}${flag}
      <span class="time num">${valid ? dateTime(d) : '日時不明'}${rel ? '・' + rel : ''}</span>
      ${isNew ? '<span class="new">NEW</span>' : ''}
    </span>
    <span class="ttl"${a.title ? '' : ' lang="en"'}>${esc(showTitle(a))}</span>
    ${a.title && a.titleOriginal ? `<span class="orig" lang="en">${esc(a.titleOriginal)}</span>` : ''}
    ${sum ? `<span class="sum"${sumLang}>${esc(sum)}</span>` : ''}
    <span class="tags">
      ${a.highlight ? '<span class="hl">★ 注目</span>' : ''}
      ${(a.categories || []).map(c => `<span class="cat">${esc(c)}</span>`).join('')}
    </span>
  </a></li>`;
}

// ===== 注目ニュースの欄（いちばん上に目立たせて出す） =====
// 収集スクリプトが highlight をつけた記事を、点数（当たった言葉の数）の高い順に並べる。
// 検索中やカテゴリを選んでいるときは、一覧に集中できるように出さない。
function highlightHtml(list) {
  if (state.q.trim() || state.cat !== 'すべて') return '';
  const picks = list.filter(a => a.highlight)
    .sort((x, y) => (y.highlight.length - x.highlight.length) || (new Date(y.publishedAt) - new Date(x.publishedAt)));
  if (!picks.length) return '';
  const items = picks.map((a, i) => {
    const d = new Date(a.publishedAt);
    const rel = isNaN(d) ? '' : ago(d);
    return `<li><a class="pcard p${i % 5}" href="${esc(safeUrl(a.url))}" target="_blank" rel="noopener" data-i="${state.news.articles.indexOf(a)}">
      <span class="rank num">${i + 1}</span>
      <span class="meta">${sourceBadge(a)}${rel ? `<span class="time num">${rel}</span>` : ''}</span>
      <span class="ttl"${a.title ? '' : ' lang="en"'}>${esc(showTitle(a))}</span>
      <span class="why">${a.highlight.map(w => `<span>${esc(w)}</span>`).join('')}</span>
    </a></li>`;
  }).join('');
  return `<section class="pick" aria-labelledby="pick-h">
    <div class="sec-h"><h2 id="pick-h">注目ニュース</h2><span class="sub">注目ワードで自動選出</span></div>
    <ul class="pscroll">${items}</ul></section>`;
}


// ===== データの状態ごとのメッセージ =====
function message(kind) {
  if (kind === 'loading') return `<p class="info">読み込み中…</p>`;
  if (kind === 'error') {
    // パソコンでファイルを直接開いたときは読み込めないので、そのことを伝える
    const local = location.protocol === 'file:'
      ? '<br>※ファイルを直接開いた場合は表示できません。公開したページのURLから開いてください。' : '';
    return `<div class="empty err" role="alert"><b>ニュースを読み込めませんでした</b>通信状態を確かめて、もう一度お試しください。${local}<br><button data-act="reload">もう一度読み込む</button></div>`;
  }
  if (kind === 'none') return `<div class="empty"><b>まだ記事がありません</b>自動収集が始まると、ここに新しい順で並びます。</div>`;
  return `<div class="empty"><b>条件に合う記事はありません</b>キーワードやカテゴリを変えてみてください。<br><button data-act="reset">条件をすべてクリア</button></div>`;
}

// ===== 画面を組み立てる =====
const app = document.getElementById('app');
function render() {
  const news = state.news;
  const all = news ? news.articles : [];

  // 最終更新の表示（3時間以上たっていたら注意の色にする）
  let updHtml = '<span class="upd">最終更新：不明</span>';
  if (news && news.updatedAt) {
    const updated = new Date(news.updatedAt);
    const stale = minutesAgo(updated) >= STALE_HOURS * 60;
    updHtml = `<span class="upd${stale ? ' stale' : ''}"><i class="dot" aria-hidden="true"></i>${stale ? '更新が止まっているかも・' : ''}最終更新 <span class="num">${dateTime(updated)}</span></span>`;
  }

  // キーワードで絞ったあと、タブごとの件数を数える
  const hit = byKeyword(all).sort((x, y) => new Date(y.publishedAt) - new Date(x.publishedAt));
  const tabs = ['すべて', '日本', '海外'].map(r => `<button role="tab" data-region="${r}" aria-selected="${state.region === r}">${r}<span class="cnt num">${all.length ? byRegion(hit, r).length : ''}</span></button>`).join('');

  // カテゴリのボタン（いまの地域・キーワードで何件あるかも出す）
  const inRegion = byRegion(hit, state.region);
  const catNames = ['すべて', ...((news && news.categories) || []), OTHER];
  const cats = catNames.map(c => `<button data-cat="${esc(c)}" aria-pressed="${state.cat === c}">${esc(c)}<span class="cnt num">${all.length ? byCat(inRegion, c).length : ''}</span></button>`).join('');
  const rows = byCat(inRegion, state.cat);
  const shown = rows.slice(0, state.limit);

  let body;
  if (state.status !== 'ok') body = message(state.status);
  else if (!all.length) body = message('none');
  else if (!rows.length) body = message('zero');
  else body = highlightHtml(inRegion) + (state.q.trim() ? `<p class="info">「${esc(state.q.trim())}」の検索結果：<span class="num">${rows.length}</span>件</p>` : '')
    + `<div class="sec-h"><h2>新着順</h2><span class="sub num">${rows.length}件</span></div><ul class="list">${shown.map(itemHtml).join('')}</ul>`
    + (rows.length > shown.length ? `<button class="more" data-act="more">もっと見る（残り<span class="num">${rows.length - shown.length}</span>件）</button>` : '');

  // 取れなかったサイトがあれば、いちばん下にお知らせを出す
  const failed = news && news.sources ? news.sources.filter(s => !s.ok).map(s => s.name) : [];
  const failNote = failed.length
    ? `<p class="note warn">前回の収集で取得できなかったサイト：${esc(failed.join('、'))}（前回までの記事を表示しています）</p>` : '';

  // 検索欄に入力中なら、描き直したあとも入力を続けられるようにする
  const typing = document.activeElement && document.activeElement.id === 'q';
  const pos = typing ? document.activeElement.selectionStart : 0;

  app.innerHTML = `
    <header class="head">
      <div class="logo" aria-hidden="true">AI</div>
      <div class="htxt"><h1>AIニュース</h1><p class="lead">国内・海外のAIニュースを3時間ごとにあつめて日本語で</p></div>
      ${updHtml}
    </header>
    <div class="bar">
      <div class="tabs" role="tablist" aria-label="地域">${tabs}</div>
      <div class="cats" aria-label="カテゴリ">${cats}</div>
      <div class="sbox"><input id="q" type="search" placeholder="キーワードで探す（例：LLM）" value="${esc(state.q)}" aria-label="キーワード検索">
        ${state.q ? '<button class="x" data-act="clear" aria-label="検索をクリア">×</button>' : ''}</div>
    </div>
    ${body}
    ${failNote}
    <p class="note">海外記事のタイトルと概要文は DeepL による自動翻訳です。記事をタップすると元のサイトが開きます。</p>`;

  if (typing) { const q = document.getElementById('q'); q.focus(); q.setSelectionRange(pos, pos); }
}

// ===== 記事の詳細（下から出てくる画面） =====
// index.html の <dialog id="detail"> に中身を入れて開く
const detail = document.getElementById('detail');
function openDetail(a) {
  if (!a || !detail) return;
  const d = new Date(a.publishedAt);
  const valid = !isNaN(d);
  const sum = showSummary(a);
  const sumLang = !a.summary && a.summaryOriginal ? ' lang="en"' : '';
  detail.querySelector('.sheet').innerHTML = `
    <div class="grab" aria-hidden="true"></div>
    <div class="meta">${sourceBadge(a)}${a.region === '日本' ? '<span class="rg jp">日本</span>' : '<span class="rg en">海外</span>'}
      <span class="time num">${valid ? dateTime(d) : '日時不明'}${valid && ago(d) ? '・' + ago(d) : ''}</span></div>
    <h2 class="dttl" id="detail-title"${a.title ? '' : ' lang="en"'}>${esc(showTitle(a))}</h2>
    ${a.title && a.titleOriginal ? `<p class="orig" lang="en">${esc(a.titleOriginal)}</p>` : ''}
    <div class="dsum"${sumLang}>${sum ? esc(sum) : '<span class="none">このサイトは概要文を配信していません。元の記事で内容を確かめてください。</span>'}</div>
    ${a.region === '海外' && a.summary ? '<p class="credit">概要文はサイトの説明文を DeepL で自動翻訳したものです</p>' : ''}
    <div class="tags">${a.highlight ? '<span class="hl">★ 注目</span>' : ''}${(a.categories || []).map(c => `<span class="cat">${esc(c)}</span>`).join('')}</div>
    <div class="dact">
      <a class="go" href="${esc(safeUrl(a.url))}" target="_blank" rel="noopener">元の記事を読む ↗</a>
      <button class="close" data-act="close-detail">閉じる</button>
    </div>`;
  detail.showModal();
  detail.querySelector('.sheet').scrollTop = 0;
}
if (detail) {
  // 「閉じる」ボタン、または画面の暗いところをタップしたら閉じる
  detail.addEventListener('click', e => {
    if (e.target === detail || e.target.closest('[data-act="close-detail"]')) detail.close();
  });
}

// ===== データを読み込む =====
async function load() {
  state.status = 'loading';
  render();
  try {
    // cache: 'no-store' で、いつも最新のファイルを取りに行く
    const res = await fetch(DATA_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (!data || !Array.isArray(data.articles)) throw new Error('データの形が正しくありません');
    state.news = data;
    state.status = 'ok';
  } catch (err) {
    console.error('news.json を読み込めませんでした', err);
    state.status = 'error';
  }
  render();
}

// ===== 操作への反応 =====
app.addEventListener('click', e => {
  // 記事カードをタップしたら、元のページへ行かずに詳細（概要文の全文）を開く
  const card = e.target.closest('a[data-i]');
  if (card) {
    e.preventDefault();
    openDetail(state.news.articles[Number(card.dataset.i)]);
    return;
  }
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.region) { state.region = t.dataset.region; state.limit = PAGE; render(); scrollTo(0, 0); }
  if (t.dataset.cat) { state.cat = t.dataset.cat; state.limit = PAGE; render(); }
  if (t.dataset.act === 'reset') { state.q = ''; state.cat = 'すべて'; state.region = 'すべて'; state.limit = PAGE; render(); }
  if (t.dataset.act === 'more') { state.limit += PAGE; render(); }
  if (t.dataset.act === 'clear') { state.q = ''; state.limit = PAGE; render(); }
  if (t.dataset.act === 'reload') load();
});
app.addEventListener('input', e => {
  if (e.target.id === 'q') { state.q = e.target.value; state.limit = PAGE; render(); }
});

load();
// 「○分前」の表示を1分ごとに新しくする（入力中は描き直さない）
setInterval(() => { if (detail && detail.open) return; if (!document.activeElement || document.activeElement.id !== 'q') render(); }, 60000);
// 画面に戻ってきたとき、最後の読み込みから10分以上たっていれば読み直す
let lastLoad = Date.now();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Date.now() - lastLoad > 10 * 60000) { lastLoad = Date.now(); load(); }
});
