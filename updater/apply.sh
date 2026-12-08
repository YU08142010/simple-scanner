#!/bin/sh
# 指定タグを取り込み、compose で作り直す。ログは data/update.log に残す。
set -eu
mkdir -p "$REPO_DIR/data"
exec >> "$REPO_DIR/data/update.log" 2>&1
echo "== $(date -u +%FT%TZ) update to $TAG"
cd "$REPO_DIR"
git config --global --add safe.directory "$REPO_DIR"
OWNER=$(stat -c %u:%g .git)
git fetch --tags origin
git merge --ff-only "$TAG"
chown -R "$OWNER" .git
git ls-files -z | xargs -0 chown "$OWNER"
docker compose -p simple-scanner --project-directory "$REPO_DIR" -f "$REPO_DIR/docker-compose.yml" up -d --build
echo "== done $TAG"
