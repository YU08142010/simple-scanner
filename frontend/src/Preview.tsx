import { useEffect, useRef, useState } from "react";
import { api, Doc } from "./api";
import { ask } from "./Confirm";
import Icon from "./Icon";
import { t } from "./i18n";

/** 画像をクリップボードに入れる。クリップボードが受け付けるのは PNG なので変換する */
async function copyImage(url: string) {
  const png = async () => {
    const res = await fetch(url);
    if (!res.ok) throw new Error(res.statusText);
    const bmp = await createImageBitmap(await res.blob());
    const canvas = document.createElement("canvas");
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    canvas.getContext("2d")!.drawImage(bmp, 0, 0);
    return new Promise<Blob>((ok, ng) => canvas.toBlob((b) => (b ? ok(b) : ng(new Error("toBlob"))), "image/png"));
  };
  // Safari は、押した直後に write を呼ぶ必要があるので、中身は Promise のまま渡す
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png() })]);
}

/** 書類の表示だけの画面。編集・情報・削除などは上下のボタンから行う。 */
export default function Preview(props: {
  id: number;
  folderName: string;
  focusPage?: number;
  folders: { id: number; name: string; depth: number }[];
  onMoved: () => void;
  reloadKey: unknown;
  onClose: () => void;
  onEdit: () => void;
  onDeleted: () => void;
}) {
  const { id, folderName, focusPage, folders, reloadKey, onMoved, onClose, onEdit, onDeleted } = props;
  const [doc, setDoc] = useState<Doc | null>(null);
  const [error, setError] = useState("");
  const [bars, setBars] = useState(true);
  const [info, setInfo] = useState(false);
  const [now, setNow] = useState(1);
  const [copied, setCopied] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.doc(id).then(setDoc).catch((e) => setError(String(e.message ?? e)));
  }, [id, reloadKey]);

  // 補正の途中なら、終わるまで取り直す
  const working = doc?.scan_status === "pending";
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => api.doc(id).then(setDoc), 3000);
    return () => clearInterval(timer);
  }, [working, id]);

  // 開いたとき、指定のページへ移動する
  const pageCount = doc?.pages.length ?? 0;
  useEffect(() => {
    if (focusPage === undefined || !pageCount) return;
    document.getElementById(`view-page-${focusPage}`)?.scrollIntoView({ block: "start" });
  }, [focusPage, pageCount]);

  // 今見ているページの番号
  useEffect(() => {
    if (!box.current || !pageCount) return;
    const ob = new IntersectionObserver(
      (es) => es.forEach((e) => e.isIntersecting && e.intersectionRatio > 0.5 && setNow(Number((e.target as HTMLElement).dataset.n))),
      { root: box.current, threshold: [0.5] },
    );
    box.current.querySelectorAll("[data-n]").forEach((el) => ob.observe(el));
    return () => ob.disconnect();
  }, [pageCount]);

  const move = async (value: string) => {
    if (value === "") return;
    try {
      setError("");
      setDoc(await api.patchDoc(id, { move: true, directory_id: value === "root" ? null : Number(value) }));
      onMoved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  // 今見ているページの画像をコピーする
  const copy = async () => {
    const p = doc?.pages[now - 1] ?? doc?.pages[0];
    if (!p) return;
    try {
      setError("");
      await copyImage(api.pageFileUrl(id, p.id, { rev: p.rev }));
      setCopied(true);
    } catch {
      setError(t("copy_failed"));
    }
  };

  const remove = async () => {
    if (!(await ask(t("q_delete")(doc?.title ?? "")))) return;
    try {
      await api.deleteDoc(id);
      onDeleted();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  if (!doc) return error ? <div className="preview"><div className="error">{error}</div></div> : null;
  const many = doc.pages.length > 1;

  return (
    <div className="preview">
      <div className={bars ? "pv-top" : "pv-top hide"}>
        <button onClick={onClose} title={t("close")} aria-label={t("close")}><Icon name="x" /></button>
        <span className="pv-title">{doc.title}</span>
        {many && <span className="pv-no">{now}/{doc.pages.length}</span>}
      </div>

      <div className="pv-pages" ref={box} onClick={() => setBars((b) => !b)}>
        {doc.pages.map((p, i) => (
          <img
            key={p.id}
            id={`view-page-${p.id}`}
            data-n={i + 1}
            src={api.pageFileUrl(id, p.id, { rev: p.rev })}
            alt=""
            draggable={false}
          />
        ))}
      </div>

      <div className={bars ? "pv-bottom" : "pv-bottom hide"}>
        <button onClick={onEdit} title={t("edit")} aria-label={t("edit")}><Icon name="pencil" /></button>
        <button className={info ? "on" : ""} onClick={() => setInfo((v) => !v)} title={t("info")} aria-label={t("info")}><Icon name="info" /></button>
        <span className="iconsel" title={t("move")}>
          <Icon name="move" />
          <select aria-label={t("move")} value="" onChange={(e) => move(e.target.value)}>
            <option value="">·</option>
            {doc.directory_id !== null && <option value="root">/</option>}
            {folders
              .filter((f) => f.id !== doc.directory_id)
              .map((f) => (
                <option key={f.id} value={f.id}>
                  {"\u3000".repeat(f.depth)}
                  {f.name}
                </option>
              ))}
          </select>
        </span>
        <a className="btn" href={api.pdfUrl(id)} title={t("pdf")} aria-label={t("pdf")}><Icon name="download" /></a>
        <button onClick={copy} title={t("copy_image")} aria-label={t("copy_image")}><Icon name={copied ? "check" : "copy"} /></button>
        <button className="danger" onClick={remove} title={t("del")} aria-label={t("del")}><Icon name="trash" /></button>
      </div>

      {info && (
        <div className="pv-info" onClick={() => setInfo(false)}>
          <div className="pv-sheet" onClick={(e) => e.stopPropagation()}>
            <h3>{doc.title}</h3>
            <dl>
              <dt>{t("date")}</dt><dd>{doc.doc_date ?? "-"}</dd>
              <dt>{t("due")}</dt><dd>{doc.due_date ?? "-"}</dd>
              <dt>{t("folder")}</dt><dd>{folderName}</dd>
              <dt>{t("tags")}</dt><dd>{doc.tags.join(", ") || "-"}</dd>
              <dt>{t("pages_label")}</dt><dd>{doc.pages.length}</dd>
              <dt>{t("created")}</dt><dd>{new Date(doc.created_at).toLocaleString()}</dd>
            </dl>
            <details className="ocr">
              <summary>{t("ocr_label")}</summary>
              <pre>{doc.ocr_status === "pending" ? "…" : doc.ocr_text}</pre>
            </details>
          </div>
        </div>
      )}
      {error && <div className="error pv-error">{error}</div>}
    </div>
  );
}
