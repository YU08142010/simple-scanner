# CLAUDE.md

このファイルは、このリポジトリで作業するときの指針です。

## プロジェクト概要

スマホで撮影した紙の書類を画像として保存し、ディレクトリで整理し、OCRで全文検索できる、サーバー上で動くアプリ。
自宅のProxmoxサーバーで稼働し、外部からはTailscale Serve(HTTPS)経由で利用する。当面は個人利用。

## 構成

- `frontend/`: React + Vite(PWA)
- `backend/`: Python + FastAPI + SQLAlchemy、OCRはRapidOCR(日本語)、予備にTesseract
- `docker-compose.yml`: frontend(nginx)、backend、PostgreSQL
- DBは本番がPostgreSQL、テストとローカル実行はSQLite(`DATABASE_URL`で切り替え)

## 設計上の決定事項

- ディレクトリは入れ子にでき、DB上の論理構造のみ。ディスク上には対応する実フォルダを作らない
- 1つの書類が属するディレクトリは1つだけ。横断的な分類はタグで行う
- 画像ファイルは `STORAGE_DIR` 配下に一意なIDの名前で保存し、DBにはパスだけ記録する
- JPEG/PNG/WEBPは原本のまま保存し、HEIC等はJPEGに変換する。一覧用サムネイルは別に生成する
- アップロード後にバックグラウンドで、用紙の四隅の自動検出、透視変換によるクロップ、色味補正(影・色かぶりを除き背景を白に揃える。カラーは維持)を行い、その後OCRを実行する(`backend/app/scan.py`)。OCRエンジンは RapidOCR(PaddleOCR系のONNX版)を標準とし、失敗時は Tesseract に切り替える(`backend/app/ocr.py`)。結果は日本語の文字間の空白を除いて保存する(検索のため)。評価(合成した日本語書類5枚)では、文字の誤り率が Tesseract 標準 2.1%、高精度データ 3.7%、RapidOCR 0.4%だった。二値化と `--psm 6` は悪化したので使わない
- 補正前の原本は残し、補正済みと切り替えられる。補正済みを `processed/` に保存し、`rev` を更新ごとに増やしてURLのキャッシュを更新する
- 四隅の検出は、輪郭(Canny)で囲まれた領域、明るい領域(Otsu)の順に試し、画像全体を囲む結果は不採用にする(白い紙の余白や濃い印刷、明るい机でも失敗しにくくするため)。見つからなければ画像全体のまま色補正だけを行う
- 書類のタイトルは同じフォルダ内で重複させない。重複すると `名前 (2)` のように番号を付ける(アップロード、名前変更、フォルダ移動のすべて)
- 四隅の座標は画像サイズに対する割合(0〜1)で、左上・右上・右下・左下の順にDBに保存する。画面で手動調整して再補正できる
- 列を追加したときは `backend/app/db.py` の `_ADDED_COLUMNS` にも足す(既存DBに自動で列を追加するため)
- 全テーブルに `user_id` を持たせる。現状は固定ユーザー(`DEFAULT_USER_ID`)で、認証は未実装

## 撮影と設定

- サイト内のカメラ(`frontend/src/Camera.tsx`)で撮影する。HTTPS(Tailscale Serve)が必須。iOSのSafariでは動画の1コマを使うため、標準カメラより解像度は下がる。標準カメラの画像は「追加」で取り込める
- 自動シャッターは、四隅が約0.7秒止まり、かつピント(ラプラシアン分散)が直近の最高値の85%以上のときに切る。撮影後は同じ紙を撮り続けないよう、紙が約0.8秒見えなくなるか、撮影位置から動くまで再び切らない
- 紙の検出は、フレームを長辺480pxに縮小して行う。設定で「サーバー」(`POST /api/detect`、`scan.py`)と「端末」(`detect.ts`、OpenCV.js。選んだときだけ読み込む)を切り替えられ、2つは同じ手順で同じ結果になるようにしてある。片方を変えたらもう片方も直す
- 撮影後は、既存の詳細画面を確認画面として使う(保存・破棄)。名前・フォルダ・クロップの微調整はそこで行う。書類は撮影時点で作成済みで、「破棄」で削除する
- 設定(検出場所、自動シャッター、連続撮影、色味、言語)は端末の localStorage に保存する。色味は3段階(ナチュラル/標準/あざやか)で、彩度・コントラストの値に対応づけて(`settings.ts`)サーバーへ0〜1で送る
- 画像処理の定数(検出のしきい値、`INSET`、`STABLE_MS` など)を変えたら、テストと実際の写真で確認する

- 左のフォルダ階層も同様に、右クリックか長押しでメニュー(新規フォルダ、名前変更、移動、削除)が出る(`frontend/src/FolderMenu.tsx`)。フォルダの上なら、そのフォルダの中に作る。余白や「/」の上なら、一番上に作る。フォルダ追加の専用ボタンは置かない。サイドバーにルート(「/」)の項目は表示しない。ルートの内容を見るには、サイドバーの余白を左クリックする。右クリック・長押しの処理は `frontend/src/press.ts` に共通化してある
- 一覧の書類は、右クリック(PC)か長押し(スマホ、約0.5秒)でメニュー(開く、複製、名前変更、移動、ダウンロード、削除)が出る(`frontend/src/DocMenu.tsx`)。複製は画像ファイルも別IDでコピーする(`POST /api/documents/{id}/duplicate`)

- 変更はSSE(`GET /api/events`、`backend/app/events.py`)で全クライアントにリアルタイムに通知する。通知は「何か変わった」だけで、受け取った側(`App.tsx`)が一覧を取り直す。書類・フォルダを変更するAPIと、補正・OCRの完了時に通知する。メモリ内の仕組みなので、バックエンドは1プロセスで動かすこと。nginxは `/api/events` だけバッファリングを切っている(`frontend/nginx.conf`)

- 書類は複数のページ(`Page`)を持てる。画像・補正・OCR・OCRの文字位置はページごと。`Document` の `ocr_text`・各状態は、ページから `_sync()` で作り直す(検索用)。`Document` の旧い画像用の列は、起動時の `migrate_pages()` で Page に移す用で、今は使わない
- 撮影を始める前に「1枚/複数枚」を選ぶ。複数枚は撮影が続き、完了で1つの書類にまとまる。詳細画面から「ページを追加」もできる。ページごとに回転・切り取り・並べ替え・削除ができる
- PDF(`GET /api/documents/{id}/pdf`、`backend/app/pdfout.py`)は、ページ画像にOCRの文字を見えない形で重ねる検索できるPDF。文字の位置は OCR 時に `ocr_boxes` に保存する(Tesseract に切り替わったときは位置なし)
- 削除は、まずゴミ箱に入れる(`deleted_at`)。ゴミ箱の書類は一覧・検索・タイトルの重複判定に入らない。`TRASH_DAYS`(既定30日)を過ぎると自動で消える。確認画面の「破棄」は、ゴミ箱に残さず消す
- 詳細画面は、OCRの文字から作ったタイトルと日付の候補を出す(`_suggest`)。検索結果には、一致した前後の文字(`snippet`)を出す
- 通信できないときの撮影は、端末の IndexedDB に溜め、つながったら古い順に送る(`frontend/src/queue.ts`)。複数ページは同じ `group` でまとまる。溜まっている間は、ヘッダーに件数を出す

## バージョンと更新

- バージョンは `backend/VERSION`(例: `1.0`)と、GitHub のタグ・リリース(`v1.0`)で管理する。更新のたびに小数を増やす(1.0 → 1.1 → 1.2)。メジャー(2.0 など)はユーザーが指示したときだけ上げる
- `main` にマージしてプッシュするたびに、リリースを作る。手順: `develop` で `backend/VERSION` を上げてコミット → `main` にマージしてプッシュ → `git tag -a vX.Y -m "vX.Y"` → `git push origin vX.Y` → `gh release create vX.Y --generate-notes`
- サーバーは約6時間ごとに GitHub の最新リリースを確認する(`backend/app/routes/update.py`)。新しい版があると、設定画面に「vX.Y に更新」が出る
- 更新は `updater` サービス(`updater/`)が行う。Docker のソケットを持つのはこのサービスだけで、ポートは公開せず、トークン付きでタグ名(`vX.Y`)しか受け付けない。実際の更新(`git merge --ff-only` と `docker compose up -d --build`)は使い捨てコンテナで実行し、ログは `data/update.log` に出る
- `.env` に `REPO_DIR`(リポジトリの絶対パス)と `UPDATER_TOKEN` が必要。無いと更新ボタンは出ない

## UIのルール

- 表示文言は `frontend/src/i18n.ts` に日本語・英語の両方を置く。言語はブラウザが日本語なら日本語、それ以外は英語で、設定で切り替えられる。文言を足すときは両方に足す

- 画面には機能に必要な最小限のラベルだけを置く。説明文、キャッチコピー、ヒント、空状態の長い案内など、余計な文言は入れない

- ボタンは文字ではなくアイコン(`frontend/src/Icon.tsx`)にし、`title` と `aria-label` に文言を入れる。アイコンを足すときは `Icon.tsx` にパスを足す
- ブラウザ標準のダイアログ(`window.confirm` / `prompt` / `alert`)は使わない。確認は `frontend/src/Confirm.tsx` の `ask()`、文字の入力は `askText()` で、サイト内の画面を出す。エラーは画面内に表示する

- サイトのアイコン(タブ・ホーム画面)は `frontend/public/` の `favicon.svg`(元の図)と、そこから作った PNG(`icon-192.png`、`icon-512.png`、`apple-touch-icon.png`、`favicon-32.png`)。図を変えたら両方を作り直す

## 開発ルール

- ブランチは `develop` で実装し、後から `main` にマージしてリモートへプッシュする
- コミットメッセージは英語で書く
- コミット前に差分の内容と理由をユーザーに伝える
- ユーザーの明示的な確認なしに `git push` しない
- ローカルのMacでは、確認なしにDocker(OrbStack)を起動・使用しない。動作確認はPython・Nodeを直接使う
- 書類画像、DBファイル、`.env` はコミットしない(`.gitignore` で除外済み)
- README は英語版(`README.md`)が標準で、日本語版(`README.ja.md`)と内容を常に一致させる

## よく使うコマンド

```
# backend(backend/ で実行)
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/pytest
.venv/bin/uvicorn app.main:app --reload

# frontend(frontend/ で実行)
npm install
npm run dev
npm run build
```
