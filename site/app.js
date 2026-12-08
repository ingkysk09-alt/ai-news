// =====================================================================
// AI・Webニュースの画面
// news.json（自動収集の結果）を読み込んで、記事の一覧を表示する。
// 上の段で大きな分類（生成AI／Web／金融／セキュリティ）、下の段で小さな分類を選べる。
// =====================================================================

// ===== 設定 =====
const DATA_URL = 'news.json'; // 読み込むデータのファイル
const RECENT_HOURS = 24;      // この時間以内の記事を「新着」としてそのまま並べる。それより前は日付ごとにまとめる
const NEW_MIN = 60;           // この分数以内の記事に「新着」をつける
const STALE_HOURS = 3;        // 最終更新からこの時間がたったら「止まっているかも」と注意を出す
const ALL = 'すべて';
// news.json に分類の一覧がないとき（古いデータ）に使う分類
const DEFAULT_GROUPS = [{ name: '生成AI', subs: [] }, { name: 'Web', subs: [] }, { name: '金融', subs: [] }, { name: 'セキュリティ', subs: [] }];
// 大きな分類ごとの色の名前（style.css の .g.ai などと対応）
const GROUP_CLASS = { '生成AI': 'ai', 'Web': 'web', '金融': 'fin', 'セキュリティ': 'sec' };

// ===== 画面の状態（いま選んでいるもの） =====
const state = {
  group: ALL,  // 上の段で選んでいる大きな分類
  sub: ALL,    // 下の段で選んでいる小さな分類
  q: '',
  dayOpen: {},  // 日付ごとのまとまりを、自分で開いた（true）・閉じた（false）記録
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
// 日本時間の日付を「2026-12-07」の形にする（日付ごとにまとめるときの目印に使う）
const dayKeyFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' });
const dayKey = d => isNaN(d) ? 'unknown' : dayKeyFmt.format(d);
// 日付の見出し：「12月7日（月）」。今日・昨日にはそのことも添える
const dayLabelFmt = new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', weekday: 'short' });
function dayLabel(key, d) {
  if (key === 'unknown') return '日時不明';
  const p = {};
  dayLabelFmt.formatToParts(d).forEach(x => p[x.type] = x.value);
  const label = `${p.month}月${p.day}日（${p.weekday}）`;
  const today = dayKey(new Date());
  const yesterday = dayKey(new Date(Date.now() - 86400000));
  if (key === today) return `今日・${label}`;
  if (key === yesterday) return `昨日・${label}`;
  return label;
}
// 記事を「新着（24時間以内）」と「それより前（日付ごと）」に分ける。list は新しい順に並んでいる前提
function splitByDay(list) {
  const recent = [];
  const days = []; // [{ key, label, items }] の形で、新しい日付から順に入る
  for (const a of list) {
    const d = new Date(a.publishedAt);
    // 日時がない記事は新着に入れず、いちばん下の「日時不明」にまとめる
    if (!isNaN(d) && minutesAgo(d) < RECENT_HOURS * 60) { recent.push(a); continue; }
    const key = dayKey(d);
    let day = days.find(x => x.key === key);
    if (!day) { day = { key, label: dayLabel(key, d), items: [] }; days.push(day); }
    day.items.push(a);
  }
  // 「日時不明」はいちばん下にする
  days.sort((x, y) => (x.key === 'unknown') - (y.key === 'unknown'));
  return { recent, days };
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
  'OpenAI': '#10a37f',
  'Google Gemini': '#1a73e8',
  '海外SEO情報ブログ': '#e8590c',
  'Google検索セントラル': '#4285f4',
  'Web担当者Forum': '#0b7285',
  'U-Site': '#5f3dc4',
  'ベイジ': '#2b8a3e',
  'gihyo.jp': '#d9480f',
  'WebKit': '#1971c2',
  '金融庁': '#495057',
  'JPCERT/CC': '#c92a2a',
  'フィッシング対策協議会': '#862e9c',
  'ITmedia セキュリティ': '#a61e4d',
  'Security NEXT': '#364fc7'
};
// 国内の記事か（古いデータでは「日本」と書かれている）
const isDomestic = a => a.region === '国内' || a.region === '日本';
// 国内／海外のタグ
const regionTag = a => isDomestic(a) ? '<span class="rg jp">国内</span>' : '<span class="rg en">海外</span>';
function sourceBadge(a) {
  const color = SOURCE_COLORS[a.source] || (isDomestic(a) ? '#3d4cff' : '#e5484d');
  const initial = String(a.source || '?').trim().charAt(0).toUpperCase();
  return `<span class="av" style="--c:${color}" aria-hidden="true">${esc(initial)}</span><span class="src">${esc(a.source)}</span>`;
}

// ===== 絞り込み =====
// キーワード：日本語タイトルと原文タイトルの両方が対象（概要文は対象外）
function byKeyword(list) {
  const q = state.q.trim().toLowerCase();
  return list.filter(a => !q || `${a.title || ''} ${a.titleOriginal || ''}`.toLowerCase().includes(q));
}
const byGroup = (list, g) => list.filter(a => g === ALL || (a.groups || []).includes(g));
const bySub = (list, c) => list.filter(a => c === ALL || (a.categories || []).includes(c));
// 記事の分類タグ（大きな分類は色つき、小さな分類は灰色）
function tagsHtml(a) {
  const groups = (a.groups || []).map(g => `<span class="g ${GROUP_CLASS[g] || ''}">${esc(g)}</span>`).join('');
  const subs = (a.categories || []).map(c => `<span class="cat">${esc(c)}</span>`).join('');
  return (a.highlight ? '<span class="hl">★ 注目</span>' : '') + groups + subs;
}

// ===== 記事1件の表示 =====
function itemHtml(a) {
  const d = new Date(a.publishedAt);
  const valid = !isNaN(d);
  const isNew = valid && minutesAgo(d) < NEW_MIN;
  const rel = valid ? ago(d) : '';
  const sum = showSummary(a);
  // 概要文が英語のまま（訳せなかった）なら lang="en" をつける
  const sumLang = !a.summary && a.summaryOriginal ? ' lang="en"' : '';
  return `<li class="item"><a class="card" href="${esc(safeUrl(a.url))}" target="_blank" rel="noopener" data-i="${state.news.articles.indexOf(a)}">
    <span class="meta">
      ${sourceBadge(a)}${regionTag(a)}
      <span class="time num">${valid ? dateTime(d) : '日時不明'}${rel ? '・' + rel : ''}</span>
      ${isNew ? '<span class="new">NEW</span>' : ''}
    </span>
    <span class="ttl"${a.title ? '' : ' lang="en"'}>${esc(showTitle(a))}</span>
    ${a.title && a.titleOriginal ? `<span class="orig" lang="en">${esc(a.titleOriginal)}</span>` : ''}
    ${sum ? `<span class="sum"${sumLang}>${esc(sum)}</span>` : ''}
    <span class="tags">${tagsHtml(a)}</span>
  </a></li>`;
}

// ===== 注目ニュースの欄（いちばん上に目立たせて出す） =====
// 収集スクリプトが highlight をつけた記事を、点数（当たった言葉の数）の高い順に並べる。
// 検索中や分類を選んでいるときは、一覧に集中できるように出さない。
function highlightHtml(list) {
  if (state.q.trim() || state.group !== ALL) return '';
  const picks = list.filter(a => a.highlight)
    .sort((x, y) => (y.highlight.length - x.highlight.length) || (new Date(y.publishedAt) - new Date(x.publishedAt)));
  if (!picks.length) return '';
  const items = picks.map((a, i) => {
    const d = new Date(a.publishedAt);
    const rel = isNaN(d) ? '' : ago(d);
    return `<li><a class="pcard p${i % 5}" href="${esc(safeUrl(a.url))}" target="_blank" rel="noopener" data-i="${state.news.articles.indexOf(a)}">
      <span class="rank num">${i + 1}</span>
      <span class="meta">${sourceBadge(a)}${regionTag(a)}${rel ? `<span class="time num">${rel}</span>` : ''}</span>
      <span class="ttl"${a.title ? '' : ' lang="en"'}>${esc(showTitle(a))}</span>
      <span class="why">${a.highlight.map(w => `<span>${esc(w)}</span>`).join('')}</span>
    </a></li>`;
  }).join('');
  return `<section class="pick" aria-labelledby="pick-h">
    <div class="sec-h"><h2 id="pick-h">注目ニュース</h2><span class="sub">注目ワードで自動選出</span></div>
    <ul class="pscroll">${items}</ul></section>`;
}


// ===== 記事の一覧：新着はそのまま、それより前は日付ごとに折りたたむ =====
// name は今選んでいる分類の名前（「すべて」のときは空）
function listHtml(rows, name) {
  const { recent, days } = splitByDay(rows);
  const searching = !!state.q.trim();

  // 新着（24時間以内）
  let html = `<div class="sec-h"><h2>${esc(name ? name + 'の新着' : '新着')}</h2><span class="sub">24時間以内・<span class="num">${recent.length}</span>件</span></div>`;
  html += recent.length
    ? `<ul class="list">${recent.map(itemHtml).join('')}</ul>`
    : `<p class="none-new">24時間以内の新しい記事はありません。下の日付から過去の記事を見られます。</p>`;

  // それより前：日付ごとのまとまり（タップで開閉）
  if (days.length) {
    const older = days.reduce((n, day) => n + day.items.length, 0);
    html += `<div class="sec-h"><h2>これまでの記事</h2><span class="sub">日付ごと・<span class="num">${older}</span>件</span></div><div class="days">`;
    days.forEach((day, i) => {
      // 開くかどうか：自分で開閉した記録があればそれ。なければ、検索中はすべて開く／新着が0件なら最新の日だけ開く
      const auto = searching || (!recent.length && i === 0);
      const open = searching ? true : (state.dayOpen[day.key] ?? auto);
      html += `<details class="day" data-day="${esc(day.key)}"${open ? ' open' : ''}>
        <summary><span class="dname">${esc(day.label)}</span><span class="dcnt num">${day.items.length}件</span></summary>
        <ul class="list">${day.items.map(itemHtml).join('')}</ul>
      </details>`;
    });
    html += '</div>';
  }
  return html;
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
  return `<div class="empty"><b>条件に合う記事はありません</b>キーワードや分類を変えてみてください。<br><button data-act="reset">条件をすべてクリア</button></div>`;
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

  // キーワードで絞ったあと、上の段（大きな分類）ごとの件数を数える
  const hit = byKeyword(all).sort((x, y) => new Date(y.publishedAt) - new Date(x.publishedAt));
  const groups = (news && Array.isArray(news.groups) && news.groups.length) ? news.groups : DEFAULT_GROUPS;
  const tabs = [{ name: ALL }, ...groups].map(g => `<button role="tab" data-group="${esc(g.name)}" aria-selected="${state.group === g.name}">${esc(g.name)}<span class="cnt num">${all.length ? byGroup(hit, g.name).length : ''}</span></button>`).join('');

  // 下の段（小さな分類）のボタン。小さな分類がある大きな分類を選んだときだけ出す
  const inGroup = byGroup(hit, state.group);
  const current = groups.find(g => g.name === state.group);
  const subNames = current && current.subs && current.subs.length ? [ALL, ...current.subs] : [];
  const subs = subNames.map(c => `<button data-sub="${esc(c)}" aria-pressed="${state.sub === c}">${esc(c)}<span class="cnt num">${all.length ? bySub(inGroup, c).length : ''}</span></button>`).join('');
  const rows = bySub(inGroup, state.sub);
  const name = state.group === ALL ? '' : (state.sub !== ALL ? state.sub : state.group);

  let body;
  if (state.status !== 'ok') body = message(state.status);
  else if (!all.length) body = message('none');
  else if (!rows.length) body = message('zero');
  else body = highlightHtml(inGroup) + (state.q.trim() ? `<p class="info">「${esc(state.q.trim())}」の検索結果：<span class="num">${rows.length}</span>件</p>` : '')
    + listHtml(rows, name);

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
      <div class="htxt"><h1>AI・Webニュース</h1><p class="lead">生成AI・Web・金融・セキュリティの新着を3時間ごとにあつめて日本語で</p></div>
      ${updHtml}
    </header>
    <div class="bar">
      <div class="tabs" role="tablist" aria-label="大きな分類">${tabs}</div>
      ${subs ? `<div class="cats" aria-label="小さな分類">${subs}</div>` : ''}
      <div class="sbox"><input id="q" type="search" placeholder="キーワード（例：Claude、GA4）" value="${esc(state.q)}" aria-label="キーワード検索">
        ${state.q ? '<button class="x" data-act="clear" aria-label="検索をクリア">×</button>' : ''}</div>
    </div>
    ${body}
    ${failNote}
    <p class="note">海外記事のタイトルと概要文は DeepL による自動翻訳です。記事をタップすると詳細が開き、そこから元のサイトを読めます。</p>`;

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
    <div class="meta">${sourceBadge(a)}${regionTag(a)}
      <span class="time num">${valid ? dateTime(d) : '日時不明'}${valid && ago(d) ? '・' + ago(d) : ''}</span></div>
    <h2 class="dttl" id="detail-title"${a.title ? '' : ' lang="en"'}>${esc(showTitle(a))}</h2>
    ${a.title && a.titleOriginal ? `<p class="orig" lang="en">${esc(a.titleOriginal)}</p>` : ''}
    <div class="dsum"${sumLang}>${sum ? esc(sum) : '<span class="none">このサイトは概要文を配信していません。元の記事で内容を確かめてください。</span>'}</div>
    ${a.region === '海外' && a.summary ? '<p class="credit">概要文はサイトの説明文を DeepL で自動翻訳したものです</p>' : ''}
    <div class="tags">${tagsHtml(a)}</div>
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
  // 日付の見出しをタップしたら、開いた／閉じたを覚えておく（1分ごとの描き直しや分類の切り替えでも元に戻らないように）
  const sum = e.target.closest('details.day > summary');
  if (sum) {
    const day = sum.parentElement;
    state.dayOpen[day.dataset.day] = !day.open; // タップの直後に開閉が切り替わるので、今の逆を記録する
    return;
  }
  const card = e.target.closest('a[data-i]');
  if (card) {
    e.preventDefault();
    openDetail(state.news.articles[Number(card.dataset.i)]);
    return;
  }
  const t = e.target.closest('button');
  if (!t) return;
  // 大きな分類を変えたら、小さな分類は「すべて」に戻す
  if (t.dataset.group) { state.group = t.dataset.group; state.sub = ALL; render(); scrollTo(0, 0); }
  if (t.dataset.sub) { state.sub = t.dataset.sub; render(); }
  if (t.dataset.act === 'reset') { state.q = ''; state.group = ALL; state.sub = ALL; render(); }
  if (t.dataset.act === 'clear') { state.q = ''; render(); }
  if (t.dataset.act === 'reload') load();
});
app.addEventListener('input', e => {
  if (e.target.id === 'q') { state.q = e.target.value; render(); }
});

load();
// 「○分前」の表示を1分ごとに新しくする（入力中は描き直さない）
setInterval(() => { if (detail && detail.open) return; if (!document.activeElement || document.activeElement.id !== 'q') render(); }, 60000);
// 画面に戻ってきたとき、最後の読み込みから10分以上たっていれば読み直す
let lastLoad = Date.now();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && Date.now() - lastLoad > 10 * 60000) { lastLoad = Date.now(); load(); }
});
