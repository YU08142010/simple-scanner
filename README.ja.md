# simple-scanner

[English](README.md) | 日本語

紙の書類をスマートフォンで撮影して保存・管理するための、サーバー上で動作するアプリケーションです。

## 概要

- スマホで紙の書類を撮影(または画像をアップロード)して保存する
- ファイルシステムのように、書類をディレクトリ(フォルダ)で整理・閲覧できる
- 保存した書類を一覧・閲覧・検索できる
- OCRで画像から文字を抽出し、全文検索できる

## 前提・方針

- 当面は個人利用。将来のユーザー追加に備え、DBには最初から `user_id` を持たせる
- 書類は汎用性を考えて画像で保存する(原本を保持し、一覧用のサムネイルを別途生成)
- OCRは重い処理のため、アップロードとは非同期にバックグラウンドで実行する
- 保存容量は大きく確保し、保存先は容易に拡張できるようにする

## 技術スタック

| 領域 | 採用技術 |
|---|---|
| フロントエンド | React + Vite(PWA) |
| バックエンド | Python + FastAPI |
| OCR | Tesseract(日本語) ※精度次第でPaddleOCR等に変更可 |
| DB | PostgreSQL |
| 画像保存 | ディスク上のファイル(パスのみDBに記録) |
| ジョブ処理 | 初期はFastAPI内蔵のバックグラウンド処理、必要に応じてRedis + RQ等 |
| 実行環境 | Proxmox上のLXC/VM + Docker Compose |
| 外部アクセス | Tailscale Serve(HTTPS) |

## ディレクトリ構成

```
simple-scanner/
  frontend/        React + Vite アプリ
  backend/         FastAPI アプリ(API、OCR、ジョブ処理)
  docker-compose.yml
  README.md
  README.ja.md
```

## 更新

GitHub のリリース(`v1.0`、`v1.1`、…)で管理します。サーバーは約6時間ごとに新しいリリースを確認し、あれば設定画面に更新ボタンが出ます。

コマンドで更新する場合は、サーバー上で次を実行します。

```
cd ~/simple-scanner && git pull && docker compose up -d --build
```

サイトからの更新には、`.env` に `REPO_DIR`(このリポジトリの絶対パス)と `UPDATER_TOKEN`(長いランダムな文字列)が必要です。`.env.example` を参照してください。

## ライセンス

Apache License 2.0 です。詳細は [LICENSE](LICENSE) を参照してください。
