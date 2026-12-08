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
- OCRはアップロードとは非同期にバックグラウンドで実行する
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
