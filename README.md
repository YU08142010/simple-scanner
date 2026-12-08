# simple-scanner

English | [日本語](README.ja.md)

A server-hosted application for photographing paper documents with a smartphone, then storing and managing them.

## Overview

- Capture paper documents with a smartphone (or upload existing images) and store them
- Organize documents in directories (folders), like a file system, and browse them that way
- Browse, view, and search the stored documents
- Extract text from images with OCR and search it in full text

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

Releases are tagged `v1.0`, `v1.1`, ... on GitHub. The server checks for new releases about every 6 hours; when one exists, Settings shows an update button.

To update from the command line instead, run on the server:

```
cd ~/simple-scanner && git pull && docker compose up -d --build
```

The in-app update needs `REPO_DIR` (absolute path of this repository) and `UPDATER_TOKEN` (a long random string) in `.env`; see `.env.example`.

## License

Licensed under the Apache License 2.0. See [LICENSE](LICENSE).
