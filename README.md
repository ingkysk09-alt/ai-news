# AI・Webニュース（自動収集ダッシュボード）

国内・海外のAI関連ニュースを3時間ごとに自動で集め、スマホで見られる1枚のページに表示します。
海外記事のタイトルと概要文は DeepL で日本語に訳します。

## フォルダの中身

| 場所 | 中身 |
|---|---|
| `site/index.html` | 画面の骨組み |
| `site/style.css` | 見た目（色・文字・余白） |
| `site/app.js` | `news.json` を読んで一覧を表示するしくみ |
| `site/news.json` | 集めたニュース（自動で作られるので、手で作らなくてよい） |
| `config/config.json` | 設定。集めるサイトと絞り方、分類（大きな分類・小さな分類）の言葉、外す言葉、残す日数と件数 |
| `scripts/collect.js` | ニュースを集めて翻訳し、`site/news.json` を作るプログラム（Node.js） |
| `.github/workflows/collect.yml` | 「3時間ごとに collect.js を動かして公開する」というGitHubへの指示 |

## 動くしくみ

1. GitHub Actions（GitHubの自動実行機能）が3時間ごと（日本時間の0時・3時・6時…の7分ごろ）に `scripts/collect.js` を動かす
2. 前回公開した `news.json` を読み、訳済みのタイトルは引き継ぐ（同じ文を訳し直さない）
3. 各サイトのRSSを読み、サイトごとの決まりで記事を絞り、新しい海外記事だけDeepLで訳し、分類をつける
4. `site` フォルダの中身を GitHub Pages（GitHubの無料公開機能）に公開する

## はじめの設定（1回だけ）

### 1. GitHub にファイルを置く
1. github.com にログインし、右上の「＋」→「New repository」
2. Repository name に `ai-news` と入れ、**Public（公開）** を選んで「Create repository」
   - GitHub Pages を無料で使うには公開が必要です。公開されるのはプログラムと記事タイトルの一覧で、APIキーは公開されません
3. この README がある `ai-news` フォルダの中身を、すべてアップロードする
   - `.github` フォルダは名前が「.」で始まるため、パソコンによっては見えません。見えないときは、作成したリポジトリの画面で「Add file」→「Create new file」を選び、ファイル名の欄に `.github/workflows/collect.yml` と入力して、中身を貼り付けて保存します

### 2. GitHub Pages を「GitHub Actions」で公開する設定にする
1. リポジトリの「Settings」→ 左の「Pages」
2. 「Build and deployment」の「Source」で **GitHub Actions** を選ぶ

### 3. DeepL のAPIキーを Secrets に入れる
1. DeepL の「DeepL API Free」に登録し、アカウント画面の「API Keys」でキーをコピーする（無料版のキーは最後が `:fx`）
2. リポジトリの「Settings」→ 左の「Secrets and variables」→「Actions」
3. 「New repository secret」を押し、Name に `DEEPL_API_KEY`、Secret にコピーしたキーを貼り付けて「Add secret」
   - キーはここにだけ入れます。ファイルの中には書きません

### 4. 1回目を手で動かす
1. リポジトリの「Actions」タブ →「ニュースを集めて公開」→「Run workflow」
2. 1〜2分で緑のチェックになれば成功。「Settings」→「Pages」に表示されるURL（例：`https://ユーザー名.github.io/ai-news/`）を開く
3. スマホでそのURLを開き、ホーム画面に追加しておくと便利です

以降は何もしなくても3時間ごとに更新されます。

## 設定を変えたいとき（`config/config.json`）

- **サイトを足す・消す**：`sites` の行を足す・消す。1行に次のことを書きます
  - `region`：`国内` か `海外`（海外はタイトルと概要文を翻訳します）
  - `keep`：`all`（外す言葉に当たらなければ全部残す）か `match`（残す言葉に当たった記事だけ残す）
  - `mainGroup`：そのサイトの記事に必ずつける大きな分類（`ai`＝生成AI、`web`＝Web、`fin`＝金融、`sec`＝セキュリティ）
  - `matchGroups`・`addWords`・`include`：`match` のときに使う「残す言葉」。`include` があればそれだけを使い、なければ `matchGroups` の分類の言葉と `addWords` を使います
  - `exclude`：外す言葉のリストの名前（`excludeLists` に書いたもの）
  - `pageSummary`（なくてもよい）：`true` にすると、RSSに概要文がない記事は、記事ページの紹介文（検索結果やSNSに出るサイト自身の説明文）を1記事1回だけ読んで概要文にします（今は金融庁）
  - `keepDays`（なくてもよい）：そのサイトだけ残す日数を変えます。更新が週1回以下のサイト（Google検索セントラル、JPCERT/CCなど）は14日にして、画面から消えすぎないようにしています
  - `excludeCategories`（なくてもよい）：RSSで記事についているカテゴリ名がこれに当たったら外します（例：OpenAI の `Research` や `Startup`）
  - `summaryStartAfter`（なくてもよい）：概要文の頭にタイトルのくり返しや筆者名・シェアボタンの文字が入るサイト用。ここに書いた言葉より後ろだけを概要文にします（例：Web担当者Forum は `Googleのお気に入りに追加`）
- **外す言葉を直す**：`excludeLists` の中のリストに言葉を足す・消す。`exceptWords`（金融機関の言葉）が入った記事は、外す言葉に当たっても残します
- **分類の分け方を直す**：`groups` の `words`（大きな分類）と、`subs` の `words`（小さな分類）に言葉を足す・消す。英語の言葉は単語として一致したときだけ当てはまります。言葉の先頭に `^` をつけると、タイトルがその言葉で始まるときだけ当てはまります
- **どの記事が外れたかを見る**：手元で `DEBUG_FILTER=1 node scripts/collect.js` と動かすと、記事ごとに「残す／外す」と理由が表示されます
- **注目ニュースの選び方**：`highlight` の `words`（注目ワード）に言葉を足す・消す。タイトルに注目ワードが `minScore` 個以上入った、`withinHours` 時間以内の記事から、多く当たった順に `maxItems` 件を画面のいちばん上に出します。出すぎるときは `minScore` を上げ、少なすぎるときは下げます
- **残す期間と件数**：`keepDays`（日数）と `maxArticles`（件数）
- **概要文の長さ**：`summaryMaxLength`（文字数の上限）。上限をこえるときは、文の途中で切らず、上限までにある最後の「。」や「. 」で切ります。サイト側で「...」と途中で切られた概要文も、最後の文の終わりまでに整えます

GitHub の画面でファイルを開き、鉛筆マーク（Edit）で直して「Commit changes」を押すと、数分後に公開ページへ反映されます。
JSONは「,」や「"」が1つ欠けただけで動かなくなるので、直したあとは Actions が緑のチェックになったか確かめてください。

## データについて

- 集めたニュースは GitHub Pages 上の `news.json` にだけ置かれ、スマホやパソコンのブラウザには保存しません
- `keepDays` より古い記事と、`maxArticles` を超えた古い記事は自動で消えます
- 1サイトが取れなかったときは、そのサイトの前回の記事を残します。全サイトが取れなかったときは「最終更新」が進まず、3時間たつと画面に注意が出ます

## うまく動かないとき

- **画面に「ニュースを読み込めませんでした」**：Actions がまだ1回も成功していない可能性があります。Actions タブで赤い×がないか確認してください
- **海外記事が英語のまま**：Secrets の名前が `DEEPL_API_KEY` になっているか、キーを正しく貼ったか確認してください。Actions の記録（ログ）に「翻訳：」で始まる行があり、理由が書かれています
- **更新が止まっている**：GitHub は混雑時に自動実行を遅らせることがあります。また、リポジトリに60日間何も変更がないと自動実行が止まることがあります。そのときは Actions タブで「Enable workflow」を押してください
- **パソコンで `site/index.html` を直接開くと表示されない**：ブラウザの安全のしくみで、直接開いたファイルからは `news.json` を読めません。公開したURLで確認してください
