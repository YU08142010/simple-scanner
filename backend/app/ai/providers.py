"""Claude / ChatGPT / Gemini の API の形式の違いを吸収する。

会話の履歴は、各社の形式のまま持つ(Claude の思考ブロックや Gemini の署名は、そのまま返す必要がある)。
そのため、サービスやモデルを変えたら会話は作り直す。
"""
import base64
import json
import re
import time
from dataclasses import dataclass, field

import httpx

PROVIDERS = ("claude", "openai", "gemini")
_ANTHROPIC = "https://api.anthropic.com/v1"
_OPENAI = "https://api.openai.com/v1"
_GEMINI = "https://generativelanguage.googleapis.com/v1beta"
# 安全上の理由で断られたときに、別のモデルで自動的にやり直せるモデル
_FALLBACK_MODELS = ("claude-opus-5-5", "claude-sonnet-5-5")


class AIError(Exception):
    """利用者に見せる失敗の理由。"""


@dataclass
class Call:
    id: str
    name: str
    args: dict


@dataclass
class Result:
    id: str
    name: str
    text: str
    images: list[bytes] = field(default_factory=list)  # JPEG


@dataclass
class Reply:
    message: dict  # 履歴にそのまま足す、AI の返事
    text: str
    calls: list[Call] = field(default_factory=list)


# 相手側が混み合っているときのエラー。少し待ってやり直せば通ることが多い
_BUSY = (500, 502, 503, 529)
_RETRY_WAITS = (2, 5, 10)  # 秒


def _send(method: str, url: str, headers: dict, body: dict | None = None) -> dict:
    for wait in (*_RETRY_WAITS, None):
        try:
            r = httpx.request(method, url, headers=headers, json=body, timeout=180)
        except httpx.HTTPError as e:
            raise AIError(f"AI に接続できません: {type(e).__name__}") from None
        if r.status_code not in _BUSY or wait is None:
            break
        time.sleep(wait)
    if r.status_code in _BUSY:
        raise AIError(f"AI のサービスが混み合っています({r.status_code})。少し待つか、設定で別のモデルを選んでください")
    if r.status_code >= 400:
        try:
            msg = r.json()["error"]["message"]
        except Exception:
            msg = r.text[:200]
        raise AIError(f"{r.status_code}: {msg}")
    return r.json()


def _headers(provider: str, key: str) -> dict:
    if provider == "claude":
        return {"x-api-key": key, "anthropic-version": "2023-06-01"}
    if provider == "openai":
        return {"Authorization": f"Bearer {key}"}
    return {"x-goog-api-key": key}


# ---- モデルの一覧(キーの認証を兼ねる) ----

def list_models(provider: str, key: str) -> list[str]:
    if not key.isascii():
        raise AIError("API キーに使えない文字が含まれています")
    h = _headers(provider, key)
    if provider == "claude":
        ids = [m["id"] for m in _send("GET", f"{_ANTHROPIC}/models?limit=100", h)["data"]]
    elif provider == "openai":
        skip = ("audio", "realtime", "image", "tts", "transcribe", "search", "instruct", "codex", "embedding")
        ids = sorted(
            (m["id"] for m in _send("GET", f"{_OPENAI}/models", h)["data"]
             if re.match(r"(gpt-|o\d)", m["id"]) and not any(s in m["id"] for s in skip)),
            reverse=True,
        )
    else:
        skip = ("tts", "image", "embedding", "live", "audio", "nano-banana", "transcribe", "robotics", "computer-use")
        ids = [
            m["name"].removeprefix("models/")
            for m in _send("GET", f"{_GEMINI}/models?pageSize=1000", h).get("models", [])
            if "generateContent" in m.get("supportedGenerationMethods", [])
        ]
        ids = [i for i in ids if i.startswith("gemini") and not any(s in i for s in skip)]
    if not ids:
        raise AIError("使えるモデルがありません")
    return ids


def default_model(provider: str, models: list[str]) -> str:
    if provider == "claude":
        return "claude-opus-5-5" if "claude-opus-5-5" in models else models[0]
    if provider == "openai":
        plain = [m for m in models if re.fullmatch(r"gpt-\d+(\.\d+)?", m)]
        return max(plain, key=lambda m: float(m[4:])) if plain else models[0]
    if "gemini-flash-latest" in models:
        return "gemini-flash-latest"
    flash = sorted((m for m in models if re.fullmatch(r"gemini-[\d.]+-flash", m)), reverse=True)
    return flash[0] if flash else models[0]


# ---- 会話 ----

def user_message(provider: str, text: str) -> dict:
    if provider == "gemini":
        return {"role": "user", "parts": [{"text": text}]}
    return {"role": "user", "content": text}


def chat(provider: str, key: str, model: str, system: str, history: list, tools: list) -> Reply:
    fn = {"claude": _claude, "openai": _openai, "gemini": _gemini}[provider]
    return fn(key, model, system, history, tools)


def _claude(key: str, model: str, system: str, history: list, tools: list) -> Reply:
    body = {
        "model": model,
        "max_tokens": 16000,
        "system": system,
        "messages": history,
        "tools": [
            {"name": t["name"], "description": t["description"], "input_schema": t["parameters"]} for t in tools
        ],
    }
    headers = _headers("claude", key)
    if model in _FALLBACK_MODELS:
        headers["anthropic-beta"] = "server-side-fallback-2026-07-01"
        body["fallbacks"] = "default"
    r = _send("POST", f"{_ANTHROPIC}/messages", headers, body)
    if r.get("stop_reason") == "refusal":
        raise AIError("AI がこの依頼を断りました")
    if r.get("stop_reason") == "max_tokens":
        raise AIError("AI の返事が長すぎて途中で切れました。依頼を分けてください")
    content = r["content"]
    return Reply(
        message={"role": "assistant", "content": content},
        text="".join(b["text"] for b in content if b["type"] == "text"),
        calls=[Call(b["id"], b["name"], b.get("input") or {}) for b in content if b["type"] == "tool_use"],
    )


def _openai(key: str, model: str, system: str, history: list, tools: list) -> Reply:
    body = {
        "model": model,
        "messages": [{"role": "system", "content": system}, *history],
        "tools": [{"type": "function", "function": t} for t in tools],
    }
    m = _send("POST", f"{_OPENAI}/chat/completions", _headers("openai", key), body)["choices"][0]["message"]
    message = {"role": "assistant", "content": m.get("content")}
    calls = []
    if m.get("tool_calls"):
        message["tool_calls"] = m["tool_calls"]
        for c in m["tool_calls"]:
            try:
                args = json.loads(c["function"]["arguments"] or "{}")
            except json.JSONDecodeError:
                args = {}
            calls.append(Call(c["id"], c["function"]["name"], args))
    return Reply(message=message, text=m.get("content") or "", calls=calls)


def _gemini(key: str, model: str, system: str, history: list, tools: list) -> Reply:
    decls = []
    for t in tools:
        d = {"name": t["name"], "description": t["description"]}
        if t["parameters"]["properties"]:  # 引数のないツールは parameters を省く
            d["parameters"] = t["parameters"]
        decls.append(d)
    body = {
        "systemInstruction": {"parts": [{"text": system}]},
        "contents": history,
        "tools": [{"functionDeclarations": decls}],
    }
    r = _send("POST", f"{_GEMINI}/models/{model}:generateContent", _headers("gemini", key), body)
    cand = (r.get("candidates") or [{}])[0]
    parts = cand.get("content", {}).get("parts")
    if not parts:
        raise AIError(f"AI が返事を返しませんでした ({cand.get('finishReason', 'unknown')})")
    calls = []
    for i, p in enumerate(parts):
        if "functionCall" in p:
            f = p["functionCall"]
            calls.append(Call(f.get("id") or f"call-{i}", f["name"], f.get("args") or {}))
    return Reply(
        message={"role": "model", "parts": parts},
        text="".join(p.get("text", "") for p in parts if not p.get("thought")),
        calls=calls,
    )


def tool_results(provider: str, results: list[Result]) -> list[dict]:
    """ツールの結果を、履歴に足すメッセージにする。"""
    b64 = lambda data: base64.b64encode(data).decode()
    if provider == "claude":
        blocks = []
        for r in results:
            content = [{"type": "text", "text": r.text}]
            content += [
                {"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": b64(i)}}
                for i in r.images
            ]
            blocks.append({"type": "tool_result", "tool_use_id": r.id, "content": content})
        return [{"role": "user", "content": blocks}]
    if provider == "openai":
        out = [{"role": "tool", "tool_call_id": r.id, "content": r.text} for r in results]
        images = [
            {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64(i)}"}}
            for r in results for i in r.images
        ]
        if images:  # ツールの結果には画像を入れられないので、続けて渡す
            out.append({"role": "user", "content": [{"type": "text", "text": "(tool images)"}, *images]})
        return out
    parts = []
    for r in results:
        res = {"name": r.name, "response": {"result": r.text}}
        if not r.id.startswith("call-"):
            res["id"] = r.id
        parts.append({"functionResponse": res})
    parts += [{"inlineData": {"mimeType": "image/jpeg", "data": b64(i)}} for r in results for i in r.images]
    return [{"role": "user", "parts": parts}]
