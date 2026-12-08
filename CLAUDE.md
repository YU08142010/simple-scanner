# CLAUDE.md

このファイルは、このリポジトリで作業するときの指針です。

## プロジェクト概要

スマホで撮影した紙の書類を画像として保存し、ディレクトリで整理し、OCRで全文検索できる、サーバー上で動くアプリ。
自宅のProxmoxサーバーで稼働し、外部からはTailscale Serve(HTTPS)経由で利用する。当面は個人利用。

## 構成

- `frontend/`: React + Vite(PWA)
- `backend/`: Python + FastAPI + SQLAlchemy、OCRはTesseract(`jpn+eng`)
- `docker-compose.yml`: frontend(nginx)、backend、PostgreSQL
- DBは本番がPostgreSQL、テストとローカル実行はSQLite(`DATABASE_URL`で切り替え)

## 設計上の決定事項

- ディレクトリは入れ子にでき、DB上の論理構造のみ。ディスク上には対応する実フォルダを作らない
- 1つの書類が属するディレクトリは1つだけ。横断的な分類はタグで行う
- 画像ファイルは `STORAGE_DIR` 配下に一意なIDの名前で保存し、DBにはパスだけ記録する
- JPEG/PNG/WEBPは原本のまま保存し、HEIC等はJPEGに変換する。一覧用サムネイルは別に生成する
- アップロード後にバックグラウンドで、用紙の四隅の自動検出、透視変換によるクロップ、色味補正(影・色かぶりを除き背景を白に揃える。カラーは維持)を行い、その後OCRを実行する(`backend/app/scan.py`)
- 補正前の原本は残し、補正済みと切り替えられる。補正済みを `processed/` に保存し、`rev` を更新ごとに増やしてURLのキャッシュを更新する
- 四隅の検出は、輪郭(Canny)で囲まれた領域、明るい領域(Otsu)の順に試し、画像全体を囲む結果は不採用にする(白い紙の余白や濃い印刷、明るい机でも失敗しにくくするため)。見つからなければ画像全体のまま色補正だけを行う
- 書類のタイトルは同じフォルダ内で重複させない。重複すると `名前 (2)` のように番号を付ける(アップロード、名前変更、フォルダ移動のすべて)
- 四隅の座標は画像サイズに対する割合(0〜1)で、左上・右上・右下・左下の順にDBに保存する。画面で手動調整して再補正できる
- 列を追加したときは `backend/app/db.py` の `_ADDED_COLUMNS` にも足す(既存DBに自動で列を追加するため)
- 全テーブルに `user_id` を持たせる。現状は固定ユーザー(`DEFAULT_USER_ID`)で、認証は未実装

## UIのルール

- 画面には機能に必要な最小限のラベルだけを置く。説明文、キャッチコピー、ヒント、空状態の長い案内など、余計な文言は入れない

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
