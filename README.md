# simple-scanner

English | [日本語](README.ja.md)

A server-hosted application for photographing paper documents with a smartphone, then storing and managing them.

## Overview

- Capture paper documents with a smartphone (or upload existing images) and store them
- Organize documents in directories (folders), like a file system, and browse them that way
- Browse, view, and search the stored documents
- Extract text from images with OCR and search it in full text
- Ask an AI to find, read, and organize documents (optional)

## AI Chat

Turn on AI features in Settings, pick Claude, ChatGPT, or Gemini, and enter your API key. Once the key is verified, an AI button appears in the header.

- Ask in plain words, for example "move the receipts into an Expenses folder". The conversation keeps its context, so "now delete that one" works
- Searching and reading run automatically. Changes (rename, move, tags, dates, merge, split, trash, folder operations) are listed in order and run only after you approve them
- The AI cannot permanently delete anything
- When the AI reads a document, it looks at the page images as well as the text, so it can read tables. Choose how many pages it reads at once (1, 3, 5, 10, or all) in Settings
- Document text and page images are sent to the service you chose, and its API charges apply
- The key is stored in the server's database. The app has no login, so anyone who can open the site can reveal it

## Premises and Policies

- Personal use for now. The DB carries a `user_id` from the start to make adding users later easy
- Documents are stored as images for versatility (originals are kept; thumbnails are generated separately for lists)
- OCR is heavy, so it runs asynchronously in the background, separate from uploads
- Storage capacity is large, and the storage location can be expanded easily

## Tech Stack

| Area | Technology |
|---|---|
| Frontend | React + Vite (PWA) |
| Backend | Python + FastAPI |
| OCR | Tesseract (Japanese); may switch to PaddleOCR etc. depending on accuracy |
| Database | PostgreSQL |
| Image storage | Files on disk (only paths are recorded in the DB) |
| Job processing | FastAPI built-in background tasks at first; Redis + RQ etc. if needed |
| Runtime | LXC/VM on Proxmox + Docker Compose |
| External access | Tailscale Serve (HTTPS) |

## Directory Structure

```
simple-scanner/
  frontend/        React + Vite app
  backend/         FastAPI app (API, OCR, job processing)
  docker-compose.yml
  README.md
  README.ja.md
```

## Updating

Releases are tagged `v1.0`, `v1.1`, ... on GitHub. The server checks for new releases about every hour; when one exists, Settings shows an update button.

To update from the command line instead, run on the server:

```
cd ~/simple-scanner && git pull && docker compose up -d --build
```

The in-app update needs `REPO_DIR` (absolute path of this repository) and `UPDATER_TOKEN` (a long random string) in `.env`; see `.env.example`.

## License

Licensed under the Apache License 2.0. See [LICENSE](LICENSE).
