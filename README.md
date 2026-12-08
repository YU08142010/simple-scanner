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

## Features (Planned)

- [ ] Capture and upload from a smartphone (PWA)
- [ ] Directory (folder) management: create, rename, move, and delete directories, and file documents into them
- [ ] Save and list documents (with thumbnails)
- [ ] Metadata management (title, tags, date, etc.)
- [ ] Text extraction and full-text search via OCR
- [ ] Download and delete
- [ ] (Future) Multi-user support and authentication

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

## Architecture

```
Smartphone (PWA)
   |  HTTPS (Tailscale Serve)
   v
Frontend (React + Vite) --> Backend (FastAPI) --> PostgreSQL
                                  |
                                  +--> Image storage (disk)
                                  +--> OCR jobs (Tesseract)
```

## Directory Structure (Planned)

```
simple-scanner/
  frontend/        React + Vite app
  backend/         FastAPI app (API, OCR, job processing)
  docker-compose.yml
  README.md
  README.ja.md
```

## Setup

Not yet available. To be added once the project skeleton is created.

## Notes

- HTTPS access is required to use the smartphone camera (handled by Tailscale Serve)
- Document images and DB files are not committed to the repository (excluded via `.gitignore`)

## License

Licensed under the Apache License 2.0. See [LICENSE](LICENSE).
