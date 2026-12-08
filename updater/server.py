"""更新用の小さなサービス。compose のネットワーク内からだけ、トークン付きで呼ばれる。
タグ名(vX.Y)しか受け取らず、実際の更新は使い捨てのコンテナで実行する
(このサービス自身も作り直されるため、途中で止まらないようにする)。"""
import hmac
import json
import os
import re
import subprocess
from http.server import BaseHTTPRequestHandler, HTTPServer

TOKEN = os.environ.get("UPDATER_TOKEN", "")
REPO_DIR = os.environ["REPO_DIR"]
IMAGE = os.environ["UPDATER_IMAGE"]


class Handler(BaseHTTPRequestHandler):
    def _reply(self, code: int) -> None:
        self.send_response(code)
        self.end_headers()

    def do_POST(self):
        if self.path != "/run" or not TOKEN or not hmac.compare_digest(self.headers.get("X-Token", ""), TOKEN):
            return self._reply(403)
        try:
            tag = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0)))).get("tag", "")
        except ValueError:
            return self._reply(400)
        if not re.fullmatch(r"v\d+\.\d+", tag):
            return self._reply(400)
        subprocess.run(["docker", "rm", "-f", "simple-scanner-update"], capture_output=True)
        subprocess.run(
            ["docker", "run", "-d", "--rm", "--name", "simple-scanner-update",
             "-v", "/var/run/docker.sock:/var/run/docker.sock", "-v", f"{REPO_DIR}:{REPO_DIR}",
             "-e", f"REPO_DIR={REPO_DIR}", "-e", f"TAG={tag}", IMAGE, "sh", "/app/apply.sh"],
            check=True,
        )
        self._reply(202)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    HTTPServer(("0.0.0.0", 8081), Handler).serve_forever()
