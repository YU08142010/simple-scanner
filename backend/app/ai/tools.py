"""AI に与えるツール。

調べるツールはその場で実行する。変えるツールは実行せず、予定(plan)に積む。
利用者が確認した後で execute() が、画面からの操作と同じ処理で実行する。
"""
import io
import json
from datetime import date

from fastapi import HTTPException
from PIL import Image
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import config, events
from ..models import Directory, Document, Page
from ..routes import directories, documents
from ..schemas import DirectoryIn, DirectoryPatch, DocumentPatch, MergeIn, SplitIn

UID = config.DEFAULT_USER_ID
MAX_LIST = 100
MAX_TEXT = 8000
PAGE_CHOICES = (1, 3, 5, 10, 0)  # 書類を読むときに一緒に渡すページ画像の数(設定で選ぶ。0 はすべて)
DEFAULT_PAGES = 3
MIN_IMAGE_LIMIT = 10  # 1回の依頼で渡すページ画像の上限は、これか、設定の2倍の大きいほう(会話が大きくなりすぎないように)
ALL_IMAGE_LIMIT = 100  # 「すべて」のときの上限。これ以上は AI の側が受け付けない


def _spec(name: str, description: str, required: tuple = (), /, **props) -> dict:
    return {
        "name": name,
        "description": description,
        "parameters": {"type": "object", "properties": props, "required": list(required)},
    }


def _s(description: str) -> dict:
    return {"type": "string", "description": description}


def _list(description: str) -> dict:
    return {"type": "array", "items": {"type": "string"}, "description": description}


_DOC = _s("Document id, or a 'new:N' reference returned earlier in this turn")
_FOLDER = _s("Folder id, a 'new:N' reference, or 'root' for the top level")

READ = [
    _spec("list_folders", "List every folder with its id, name and parent."),
    _spec(
        "search_documents",
        "List or search documents. All filters are optional; with none, lists all documents (newest first).",
        query=_s("Text to find in titles, tags and OCR text"),
        folder_id=_s("Only this folder ('root' for the top level)"),
        tag=_s("Only documents with this tag"),
        has_due={"type": "boolean", "description": "Only documents with a due date, earliest first"},
        in_trash={"type": "boolean", "description": "Search the trash instead"},
    ),
    _spec(
        "get_document",
        "Get one document's details, OCR text and the images of its first pages. The OCR text loses the layout "
        "of tables and can contain mistakes, so read the answer from the images.",
        ("document_id",),
        document_id=_DOC,
    ),
    _spec(
        "view_page",
        "Look at the image of one page that get_document did not include.",
        ("document_id",),
        document_id=_DOC,
        page_number={"type": "integer", "description": "Starts at 1"},
    ),
]

WRITE = [
    _spec("rename_document", "Rename a document.", ("document_id", "title"), document_id=_DOC, title=_s("New title")),
    _spec("move_document", "Move a document to a folder.", ("document_id", "folder_id"), document_id=_DOC, folder_id=_FOLDER),
    _spec("set_tags", "Replace all tags of a document.", ("document_id", "tags"), document_id=_DOC, tags=_list("Tags")),
    _spec("set_date", "Set the date written on a document.", ("document_id", "date"), document_id=_DOC, date=_s("YYYY-MM-DD, or '' to clear")),
    _spec("set_due_date", "Set the due date of a document.", ("document_id", "date"), document_id=_DOC, date=_s("YYYY-MM-DD, or '' to clear")),
    _spec("duplicate_document", "Copy a document.", ("document_id",), document_id=_DOC),
    _spec(
        "merge_documents",
        "Combine documents into one new document, pages in the given order. The originals go to the trash.",
        ("document_ids",),
        document_ids=_list("Two or more document ids"),
    ),
    _spec(
        "split_document",
        "Move some pages of a document into a new document.",
        ("document_id", "page_numbers"),
        document_id=_DOC,
        page_numbers={"type": "array", "items": {"type": "integer"}, "description": "Page numbers, starting at 1"},
    ),
    _spec("trash_document", "Move a document to the trash (it can be restored).", ("document_id",), document_id=_DOC),
    _spec("restore_document", "Restore a document from the trash.", ("document_id",), document_id=_DOC),
    _spec("create_folder", "Create a folder.", ("name",), name=_s("Folder name, without '/'"), parent_id=_FOLDER),
    _spec("rename_folder", "Rename a folder.", ("folder_id", "name"), folder_id=_FOLDER, name=_s("New name")),
    _spec("move_folder", "Move a folder into another folder.", ("folder_id", "parent_id"), folder_id=_FOLDER, parent_id=_FOLDER),
    _spec(
        "delete_folder",
        "Delete a folder. Everything still inside is deleted with it: the app automatically queues each document "
        "(to the trash) and subfolder before the folder. To keep something, move it out before calling this.",
        ("folder_id",),
        folder_id=_FOLDER,
    ),
]

SPECS = READ + WRITE
_READ_NAMES = {s["name"] for s in READ}
_WRITE_NAMES = {s["name"] for s in WRITE}
_REQUIRED = {s["name"]: s["parameters"]["required"] for s in SPECS}

# 確認画面に出す文
_LABELS = {
    "ja": {
        "rename_document": "「{doc}」の名前を「{title}」に変更",
        "move_document": "「{doc}」を「{folder}」へ移動",
        "set_tags": "「{doc}」のタグを「{tags}」にする",
        "set_date": "「{doc}」の日付を {date} にする",
        "set_due_date": "「{doc}」の期限を {date} にする",
        "duplicate_document": "「{doc}」を複製",
        "merge_documents": "{docs} を1つに結合",
        "split_document": "「{doc}」の {pages} ページ目を別の書類に抜き出す",
        "trash_document": "「{doc}」を削除",
        "restore_document": "「{doc}」をゴミ箱から戻す",
        "create_folder": "「{parent}」にフォルダ「{name}」を作成",
        "rename_folder": "フォルダ「{folder}」の名前を「{name}」に変更",
        "move_folder": "フォルダ「{folder}」を「{parent}」へ移動",
        "delete_folder": "フォルダ「{folder}」を削除",
        "none": "なし",
    },
    "en": {
        "rename_document": 'Rename "{doc}" to "{title}"',
        "move_document": 'Move "{doc}" to "{folder}"',
        "set_tags": 'Set the tags of "{doc}" to "{tags}"',
        "set_date": 'Set the date of "{doc}" to {date}',
        "set_due_date": 'Set the due date of "{doc}" to {date}',
        "duplicate_document": 'Duplicate "{doc}"',
        "merge_documents": "Merge {docs} into one",
        "split_document": 'Split pages {pages} of "{doc}" into a new document',
        "trash_document": 'Delete "{doc}"',
        "restore_document": 'Restore "{doc}" from the trash',
        "create_folder": 'Create the folder "{name}" in "{parent}"',
        "rename_folder": 'Rename the folder "{folder}" to "{name}"',
        "move_folder": 'Move the folder "{folder}" to "{parent}"',
        "delete_folder": 'Delete the folder "{folder}"',
        "none": "none",
    },
}


class ToolError(Exception):
    """AI に返して、やり直させる失敗。"""


def _int(value) -> int:
    try:
        return int(str(value))
    except ValueError:
        raise ToolError(f"invalid id: {value}") from None


def _date(value: str) -> date | None:
    if not value:
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise ToolError(f"invalid date: {value} (use YYYY-MM-DD)") from None


class ToolSession:
    """1回の依頼の間の、ツールの実行と予定。"""

    def __init__(self, db: Session, lang: str = "ja", pages: int = DEFAULT_PAGES):
        self.db = db
        self.pages = pages or None  # None はすべて
        self.max_images = max(MIN_IMAGE_LIMIT, pages * 2) if pages else ALL_IMAGE_LIMIT
        self.words = _LABELS.get(lang, _LABELS["en"])
        self.plan: list[dict] = []
        self.refs: dict[str, str] = {}  # new:N -> これから作るものの名前
        self.images = 0  # 渡したページ画像の数

    def call(self, name: str, args: dict) -> tuple[str, list[bytes]]:
        missing = [k for k in _REQUIRED.get(name, []) if k not in args]
        if missing:
            raise ToolError(f"missing arguments: {', '.join(missing)}")
        if name in _READ_NAMES:
            return getattr(self, f"_{name}")(args)
        if name in _WRITE_NAMES:
            return self._queue(name, args), []
        raise ToolError(f"unknown tool: {name}")

    # ---- 調べる ----

    def _doc(self, value) -> Document:
        d = self.db.get(Document, _int(value))
        if not d or d.user_id != UID:
            raise ToolError(f"document {value} not found")
        return d

    def _dir(self, value) -> Directory:
        d = self.db.get(Directory, _int(value))
        if not d or d.user_id != UID:
            raise ToolError(f"folder {value} not found")
        return d

    def _brief(self, d: Document) -> dict:
        return {
            "id": str(d.id), "title": d.title,
            "folder_id": "root" if d.directory_id is None else str(d.directory_id),
            "tags": [t for t in d.tags.split(",") if t],
            "date": str(d.doc_date) if d.doc_date else None,
            "due_date": str(d.due_date) if d.due_date else None,
            "pages": len(d.pages),
            "added": d.created_at.date().isoformat(),
        }

    def _list_folders(self, _args):
        rows = self.db.scalars(select(Directory).where(Directory.user_id == UID).order_by(Directory.name)).all()
        out = [{"id": str(f.id), "name": f.name, "parent_id": "root" if f.parent_id is None else str(f.parent_id)} for f in rows]
        return json.dumps(out, ensure_ascii=False), []

    def _search_documents(self, args):
        folder = args.get("folder_id")
        found = documents.list_documents(
            directory_id=_int(folder) if folder and folder != "root" else None,
            root=folder == "root",
            q=args.get("query") or None,
            tag=args.get("tag") or None,
            trash=bool(args.get("in_trash")),
            due=bool(args.get("has_due")),
            db=self.db,
        )
        items = []
        for o in found[:MAX_LIST]:
            item = self._brief(self.db.get(Document, o.id))
            if o.snippet:
                item["match"] = o.snippet
            items.append(item)
        return json.dumps({"total": len(found), "documents": items}, ensure_ascii=False), []

    def _get_document(self, args):
        d = self._doc(args["document_id"])
        info = self._brief(d) | {"in_trash": d.deleted_at is not None, "ocr_text": d.ocr_text[:MAX_TEXT]}
        images = []
        for p in d.pages[: self.pages]:
            if self.images >= self.max_images:
                break
            try:
                images.append(self._image(p))
            except ToolError:
                break  # 画像が読めなくても、文字は返す
        if images:
            info["images"] = f"pages 1-{len(images)} of {len(d.pages)} are attached"
        return json.dumps(info, ensure_ascii=False), images

    def _view_page(self, args):
        d = self._doc(args["document_id"])
        n = _int(args.get("page_number") or 1)
        if not 1 <= n <= len(d.pages):
            raise ToolError(f"this document has {len(d.pages)} pages")
        if self.images >= self.max_images:
            raise ToolError("no more images in this request")
        return f"Page {n} of document {d.id}", [self._image(d.pages[n - 1])]

    def _image(self, p: Page) -> bytes:
        try:
            with Image.open(config.STORAGE_DIR / (p.processed_path or p.file_path)) as im:
                im = im.convert("RGB")
                im.thumbnail((1568, 1568))
                buf = io.BytesIO()
                im.save(buf, "JPEG", quality=85)
        except OSError:
            raise ToolError("could not read the image") from None
        self.images += 1
        return buf.getvalue()

    # ---- 変える(予定に積む) ----

    def _doc_name(self, value) -> str:
        if str(value).startswith("new:"):
            if value not in self.refs:
                raise ToolError(f"unknown reference: {value}")
            return self.refs[value]
        return self._doc(value).title

    def _folder_name(self, value) -> str:
        if value in (None, "", "root"):
            return "/"
        if str(value).startswith("new:"):
            return self._doc_name(value)
        return self._dir(value).name

    def _contents(self) -> tuple[dict, dict]:
        """予定をすべて実行した後の、書類とフォルダの置き場所。{番号か new:N: 入っているフォルダ}"""

        def key(value) -> str:
            return "root" if value in (None, "") else str(value)

        rows = self.db.scalars(select(Document).where(Document.user_id == UID)).all()
        home = {str(d.id): key(d.directory_id) for d in rows}  # ゴミ箱の中も含む
        docs = {str(d.id): home[str(d.id)] for d in rows if d.deleted_at is None}
        folders = {
            str(f.id): key(f.parent_id)
            for f in self.db.scalars(select(Directory).where(Directory.user_id == UID).order_by(Directory.name))
        }
        for item in self.plan:
            tool, args, ref = item["tool"], item["args"], item.get("ref")
            doc = str(args.get("document_id"))
            if tool == "move_document":
                docs[doc] = home[doc] = key(args["folder_id"])
            elif tool == "trash_document":
                docs.pop(doc, None)
            elif tool == "restore_document":
                docs[doc] = home.get(doc, "root")
            elif tool in ("duplicate_document", "split_document"):
                docs[ref] = home[ref] = home.get(doc, "root")
            elif tool == "merge_documents":
                ids = [str(i) for i in args["document_ids"]]
                docs[ref] = home[ref] = home.get(ids[0], "root")
                for i in ids:
                    docs.pop(i, None)
            elif tool == "create_folder":
                folders[ref] = key(args.get("parent_id"))
            elif tool == "move_folder":
                folders[str(args["folder_id"])] = key(args["parent_id"])
            elif tool == "delete_folder":
                folders.pop(str(args["folder_id"]), None)
        return docs, folders

    def _planned(self, tool: str, field: str, value) -> bool:
        return any(i["tool"] == tool and str(i["args"].get(field)) == str(value) for i in self.plan)

    def _empty_folder(self, folder: str) -> None:
        """中身のあるフォルダは削除できないので、中身の削除を先に予定に積む。"""
        docs, folders = self._contents()
        for sub, parent in folders.items():
            if parent == folder:
                self._queue("delete_folder", {"folder_id": sub})
        for doc, parent in docs.items():
            if parent == folder:
                self._queue("trash_document", {"document_id": doc})

    def _queue(self, name: str, args: dict) -> str:
        w = self.words
        v: dict = {}
        ref_name = None  # このツールが何かを作る場合の、その名前
        if "document_id" in args:
            v["doc"] = self._doc_name(args["document_id"])
        if name == "rename_document":
            v["title"] = str(args["title"]).strip()
            if not v["title"]:
                raise ToolError("title is empty")
        elif name == "move_document":
            v["folder"] = self._folder_name(args["folder_id"])
        elif name == "set_tags":
            v["tags"] = ", ".join(map(str, args["tags"])) or w["none"]
        elif name in ("set_date", "set_due_date"):
            d = _date(args["date"])
            v["date"] = d.isoformat() if d else w["none"]
        elif name == "duplicate_document":
            ref_name = v["doc"]
        elif name == "merge_documents":
            ids = list(dict.fromkeys(args["document_ids"]))
            if len(ids) < 2:
                raise ToolError("need at least two documents")
            names = [self._doc_name(i) for i in ids]
            v["docs"] = "、".join(f"「{n}」" for n in names) if w is _LABELS["ja"] else ", ".join(f'"{n}"' for n in names)
            ref_name = names[0]
        elif name == "split_document":
            v["pages"] = ", ".join(str(_int(n)) for n in args["page_numbers"])
            ref_name = v["doc"]
        elif name == "create_folder":
            v["name"] = ref_name = str(args["name"]).strip()
            v["parent"] = self._folder_name(args.get("parent_id"))
        elif name in ("rename_folder", "move_folder", "delete_folder"):
            v["folder"] = self._folder_name(args["folder_id"])
            if v["folder"] == "/":
                raise ToolError("the top level cannot be changed")
            if name == "rename_folder":
                v["name"] = str(args["name"]).strip()
            elif name == "move_folder":
                v["parent"] = self._folder_name(args["parent_id"])

        reply = "Queued. It will run only after the user approves."
        if name == "trash_document":
            doc = str(args["document_id"])
            if self._planned(name, "document_id", doc) and doc not in self._contents()[0]:
                return "Already queued."
        elif name == "delete_folder":
            folder = str(args["folder_id"])
            if self._planned(name, "folder_id", folder):
                return "Already queued."
            before = len(self.plan)
            self._empty_folder(folder)
            if len(self.plan) > before:
                reply += " Deleting what is inside it was queued first."
        item = {"tool": name, "args": args, "label": w[name].format(**v)}
        if ref_name is not None:
            ref = f"new:{len(self.refs) + 1}"
            self.refs[ref] = ref_name
            item["ref"] = ref
            reply += f" Refer to the new item as '{ref}'."
        self.plan.append(item)
        return reply


def _run_one(db: Session, tool: str, args: dict, ids: dict[str, int]) -> int | None:
    """予定の1件を実行する。何かを作ったら、その番号を返す。"""

    def num(value) -> int:
        if str(value).startswith("new:"):
            if value not in ids:
                raise ToolError(f"unknown reference: {value}")
            return ids[value]
        return _int(value)

    def folder(value) -> int | None:
        return None if value in (None, "", "root") else num(value)

    if tool == "rename_document":
        documents.update_document(num(args["document_id"]), DocumentPatch(title=args["title"]), db)
    elif tool == "move_document":
        documents.update_document(num(args["document_id"]), DocumentPatch(move=True, directory_id=folder(args["folder_id"])), db)
    elif tool == "set_tags":
        documents.update_document(num(args["document_id"]), DocumentPatch(tags=[str(t) for t in args["tags"]]), db)
    elif tool == "set_date":
        d = _date(args["date"])
        documents.update_document(num(args["document_id"]), DocumentPatch(doc_date=d, clear_date=d is None), db)
    elif tool == "set_due_date":
        d = _date(args["date"])
        documents.update_document(num(args["document_id"]), DocumentPatch(due_date=d, clear_due=d is None), db)
    elif tool == "duplicate_document":
        return documents.duplicate_document(num(args["document_id"]), db).id
    elif tool == "merge_documents":
        return documents.merge_documents(MergeIn(ids=[num(i) for i in args["document_ids"]]), db).id
    elif tool == "split_document":
        d = documents._get(db, num(args["document_id"]))
        numbers = [_int(n) for n in args["page_numbers"]]
        if not all(1 <= n <= len(d.pages) for n in numbers):
            raise ToolError(f"this document has {len(d.pages)} pages")
        return documents.split_document(d.id, SplitIn(page_ids=[d.pages[n - 1].id for n in numbers]), db).id
    elif tool == "trash_document":
        d = documents._get(db, num(args["document_id"]))
        if d.deleted_at is not None:  # ゴミ箱にあるものを消すと完全削除になるので、させない
            raise ToolError("already in the trash")
        documents.delete_document(d.id, False, db)
    elif tool == "restore_document":
        documents.restore_document(num(args["document_id"]), db)
    elif tool == "create_folder":
        body = DirectoryIn(name=args["name"], parent_id=folder(args.get("parent_id")))
        return directories.create_directory(body, db).id
    elif tool == "rename_folder":
        directories.update_directory(num(args["folder_id"]), DirectoryPatch(name=args["name"]), db)
    elif tool == "move_folder":
        directories.update_directory(num(args["folder_id"]), DirectoryPatch(move=True, parent_id=folder(args["parent_id"])), db)
    elif tool == "delete_folder":
        directories.delete_directory(num(args["folder_id"]), db)
    else:
        raise ToolError(f"unknown tool: {tool}")
    return None


def execute(db: Session, plan: list[dict]) -> list[dict]:
    """予定を上から順に実行する。失敗したらそこで止め、残りは実行しない。"""
    ids: dict[str, int] = {}
    results: list[dict] = []
    failed = False
    for item in plan:
        r = {"label": item.get("label", item.get("tool", "")), "status": "skipped", "error": "", "ref": item.get("ref"), "id": None}
        results.append(r)
        if failed:
            continue
        try:
            new_id = _run_one(db, item.get("tool", ""), item.get("args", {}), ids)
        except (HTTPException, ToolError, KeyError, TypeError, ValueError) as e:
            db.rollback()
            failed = True
            r["status"], r["error"] = "failed", str(getattr(e, "detail", e))
            continue
        r["status"] = "done"
        if new_id is not None and item.get("ref"):
            ids[item["ref"]] = r["id"] = new_id
    events.publish()
    return results
