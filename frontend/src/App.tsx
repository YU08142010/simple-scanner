import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, Dir, Doc, VersionInfo } from "./api";
import Camera from "./Camera";
import Icon from "./Icon";
import { ask, askText, ConfirmHost } from "./Confirm";
import DocMenu, { MenuTarget } from "./DocMenu";
import { t, setLang } from "./i18n";
import { COLORS, Color, Settings, loadSettings, saveSettings, strength } from "./settings";

type Pt = [number, number];
const FULL: Pt[] = [[0, 0], [1, 0], [1, 1], [0, 1]];

type Flat = { dir: Dir; depth: number };

function flatten(dirs: Dir[]): Flat[] {
  const by = new Map<number | null, Dir[]>();
  for (const d of dirs) by.set(d.parent_id, [...(by.get(d.parent_id) ?? []), d]);
  const out: Flat[] = [];
  const walk = (pid: number | null, depth: number) => {
    for (const d of by.get(pid) ?? []) {
      out.push({ dir: d, depth });
      walk(d.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

function descendants(dirs: Dir[], id: number): Set<number> {
  const s = new Set<number>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const d of dirs) {
      if (d.parent_id != null && s.has(d.parent_id) && !s.has(d.id)) {
        s.add(d.id);
        grew = true;
      }
    }
  }
  return s;
}

export default function App() {
  const [dirs, setDirs] = useState<Dir[]>([]);
  const [cur, setCur] = useState<number | null>(null);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [q, setQ] = useState("");
  const [tag, setTag] = useState("");
  const [open, setOpen] = useState<number | null>(null);
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState("");
  const [settings, setSettings] = useState<Settings>(() => {
    const v = loadSettings();
    setLang(v.lang);
    return v;
  });
  const [showSettings, setShowSettings] = useState(false);
  const [camera, setCamera] = useState<{ armed: boolean } | null>(null);
  const [shootDir, setShootDir] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<number | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [menuDoc, setMenuDoc] = useState<MenuTarget | null>(null);
  const press = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null);

  const cancelPress = () => {
    if (press.current) clearTimeout(press.current.timer);
  };
  const startPress = (d: Doc, e: React.PointerEvent) => {
    if (e.pointerType === "mouse") return;
    const x = e.clientX;
    const y = e.clientY;
    cancelPress();
    const st = { timer: 0, x, y, fired: false };
    st.timer = window.setTimeout(() => {
      st.fired = true;
      setMenuDoc({ doc: d, x, y });
    }, 500);
    press.current = st;
  };
  const movePress = (e: React.PointerEvent) => {
    const st = press.current;
    if (st && Math.hypot(e.clientX - st.x, e.clientY - st.y) > 10) cancelPress();
  };

  const changeSettings = (v: Settings) => {
    setLang(v.lang);
    setSettings(v);
    saveSettings(v);
  };

  const flat = useMemo(() => flatten(dirs), [dirs]);
  const curDir = dirs.find((d) => d.id === cur) ?? null;

  const run = useCallback(async <T,>(fn: () => Promise<T>) => {
    try {
      setError("");
      return await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const loadDirs = useCallback(() => run(async () => setDirs(await api.dirs())), [run]);
  const loadDocs = useCallback(
    () => run(async () => setDocs(await api.docs({ directory_id: cur, q, tag }))),
    [run, cur, q, tag],
  );

  useEffect(() => void loadDirs(), [loadDirs]);
  useEffect(() => {
    const t = setTimeout(loadDocs, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [loadDocs, q]);

  // 他の端末での変更をリアルタイムに反映する(SSE)。接続し直したときと、タブに戻ったときも取り直す
  const reload = useRef(() => {});
  reload.current = () => {
    loadDirs();
    loadDocs();
  };
  useEffect(() => {
    let timer = 0;
    const soon = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => reload.current(), 150);
    };
    const es = new EventSource("/api/events");
    let opened = false;
    es.onopen = () => {
      if (opened) soon();
      opened = true;
    };
    es.onmessage = soon;
    const visible = () => document.visibilityState === "visible" && soon();
    document.addEventListener("visibilitychange", visible);
    return () => {
      clearTimeout(timer);
      es.close();
      document.removeEventListener("visibilitychange", visible);
    };
  }, []);

  const onFiles = async (files: FileList | null) => {
    if (!files) return;
    for (const f of Array.from(files)) await run(() => api.upload(f, cur, strength(settings)));
    await loadDocs();
  };

  const newDir = async () => {
    const name = await askText(t("name"));
    if (!name) return;
    await run(() => api.createDir(name, cur));
    await loadDirs();
  };
  const renameDir = async () => {
    if (!curDir) return;
    const name = await askText(t("name"), curDir.name);
    if (!name || name === curDir.name) return;
    await run(() => api.renameDir(curDir.id, name));
    await loadDirs();
  };
  const moveDir = async (parent: number | null) => {
    if (!curDir) return;
    await run(() => api.moveDir(curDir.id, parent));
    await loadDirs();
  };
  const deleteDir = async () => {
    if (!curDir || !(await ask(t("delete_dir")(curDir.name)))) return;
    const ok = await run(async () => (await api.deleteDir(curDir.id), true));
    if (ok) {
      setCur(curDir.parent_id);
      await loadDirs();
    }
  };

  const select = (id: number | null) => {
    setCur(id);
    setQ("");
    setTag("");
    setMenu(false);
  };

  const blocked = curDir ? descendants(dirs, curDir.id) : new Set<number>();
  const searching = q !== "" || tag !== "";

  return (
    <div className="app">
      <aside className={menu ? "side open" : "side"}>
        <button className={cur === null && !searching ? "node active" : "node"} onClick={() => select(null)}>
          /
        </button>
        {flat.map(({ dir, depth }) => (
          <button
            key={dir.id}
            className={cur === dir.id && !searching ? "node active" : "node"}
            style={{ paddingLeft: 12 + depth * 16 }}
            onClick={() => select(dir.id)}
          >
            {dir.name}
          </button>
        ))}
      </aside>

      <main>
        <header>
          <button className="icon menu-btn" onClick={() => setMenu(!menu)} aria-label="menu">
            <Icon name="menu" />
          </button>
          <input type="search" placeholder={t("search")} value={q} onChange={(e) => setQ(e.target.value)} />
          <button
            onClick={() => {
              setShootDir(cur);
              setCamera({ armed: true });
            }}
            title={t("shoot")}
            aria-label={t("shoot")}
          >
            <Icon name="camera" />
          </button>
          <button onClick={() => picker.current?.click()} title={t("add")} aria-label={t("add")}>
            <Icon name="plus" />
          </button>
          <button onClick={() => setShowSettings(true)} title={t("settings")} aria-label={t("settings")}>
            <Icon name="gear" />
          </button>
          <input ref={picker} type="file" accept="image/*" multiple hidden onChange={(e) => (onFiles(e.target.files), (e.target.value = ""))} />
        </header>

        <div className="bar">
          {tag && (
            <button className="chip active" onClick={() => setTag("")}>
              {tag} ×
            </button>
          )}
          {!searching && (
            <>
              <button onClick={newDir} title={t("new_folder")} aria-label={t("new_folder")}><Icon name="folderplus" /></button>
              {curDir && (
                <>
                  <button onClick={renameDir} title={t("rename")} aria-label={t("rename")}><Icon name="pencil" /></button>
                  <span className="iconsel" title={t("move")}>
                  <Icon name="move" />
                  <select aria-label={t("move")} value="" onChange={(e) => e.target.value !== "" && moveDir(e.target.value === "root" ? null : Number(e.target.value))}>
                    <option value="">·</option>
                    {curDir.parent_id !== null && <option value="root">/</option>}
                    {flat
                      .filter(({ dir }) => !blocked.has(dir.id) && dir.id !== curDir.parent_id)
                      .map(({ dir, depth }) => (
                        <option key={dir.id} value={dir.id}>
                          {"  ".repeat(depth)}
                          {dir.name}
                        </option>
                      ))}
                  </select>
                  </span>
                  <button className="danger" onClick={deleteDir} title={t("del")} aria-label={t("del")}><Icon name="trash" /></button>
                </>
              )}
            </>
          )}
        </div>

        {error && <div className="error">{error}</div>}

        <div className="grid">
          {docs.map((d) => (
            <button
              key={d.id}
              className="card"
              onClick={() => {
                if (press.current?.fired) press.current.fired = false;
                else setOpen(d.id);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                cancelPress();
                if (press.current) press.current.fired = false;
                setMenuDoc({ doc: d, x: e.clientX, y: e.clientY });
              }}
              onPointerDown={(e) => startPress(d, e)}
              onPointerMove={movePress}
              onPointerUp={cancelPress}
              onPointerCancel={cancelPress}
            >
              <img src={api.thumbUrl(d.id, d.rev)} alt="" loading="lazy" />
              <span className="title">{d.title}</span>
              {d.ocr_status === "pending" && <span className="badge">OCR</span>}
            </button>
          ))}
        </div>
      </main>

      <ConfirmHost />

      {menuDoc && (
        <DocMenu
          target={menuDoc}
          folders={flat.map(({ dir, depth }) => ({ id: dir.id, name: dir.name, depth }))}
          onClose={() => setMenuDoc(null)}
          onOpen={() => setOpen(menuDoc.doc.id)}
          onDuplicate={() => run(async () => (await api.duplicateDoc(menuDoc.doc.id), loadDocs()))}
          onRename={async () => {
            const name = await askText(t("name"), menuDoc.doc.title);
            if (name) run(async () => (await api.patchDoc(menuDoc.doc.id, { title: name }), loadDocs()));
          }}
          onMove={(dir) => run(async () => (await api.patchDoc(menuDoc.doc.id, { move: true, directory_id: dir }), loadDocs()))}
          onDownload={() => {
            const a = document.createElement("a");
            a.href = api.fileUrl(menuDoc.doc.id, { download: true });
            a.click();
          }}
          onDelete={() => {
            ask(menuDoc.doc.title).then((ok) => { if (ok) run(async () => (await api.deleteDoc(menuDoc.doc.id), loadDocs(), loadDirs())); });
          }}
        />
      )}

      {showSettings && <SettingsPanel value={settings} onChange={changeSettings} onClose={() => setShowSettings(false)} />}

      {camera && (
        <Camera
          settings={settings}
          dirs={flat}
          folder={shootDir}
          armed={camera.armed}
          onFolder={setShootDir}
          onClose={() => {
            setCamera(null);
            loadDocs();
          }}
          onCaptured={(id) => {
            setCamera(null);
            setConfirm(id);
          }}
        />
      )}

      {confirm !== null && (
        <Detail
          id={confirm}
          dirs={flat}
          settings={settings}
          confirm={{
            onDone: () => {
              setConfirm(null);
              loadDocs();
              loadDirs();
              if (settings.continuous) setCamera({ armed: false });
            },
          }}
          onClose={() => {}}
          onChanged={loadDocs}
          onTag={() => {}}
        />
      )}

      {open !== null && (
        <Detail
          id={open}
          dirs={flat}
          settings={settings}
          onClose={() => setOpen(null)}
          onChanged={loadDocs}
          onTag={(t) => {
            setTag(t);
            setQ("");
            setOpen(null);
          }}
        />
      )}
    </div>
  );
}

function Detail(props: {
  id: number;
  dirs: Flat[];
  settings: Settings;
  confirm?: { onDone: () => void };
  onClose: () => void;
  onChanged: () => void;
  onTag: (t: string) => void;
}) {
  const { id, dirs, settings, confirm, onClose, onChanged, onTag } = props;
  const [doc, setDoc] = useState<Doc | null>(null);
  const [title, setTitle] = useState("");
  const [tags, setTags] = useState("");
  const [date, setDate] = useState("");
  const [error, setError] = useState("");
  const [showOrig, setShowOrig] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);

  const apply = (d: Doc) => {
    setDoc(d);
    setTitle(d.title);
    setTags(d.tags.join(", "));
    setDate(d.doc_date ?? "");
  };

  useEffect(() => {
    api.doc(id).then(apply).catch((e) => setError(String(e.message ?? e)));
  }, [id]);

  useEffect(() => {
    if (doc?.ocr_status !== "pending") return;
    const t = setInterval(() => api.doc(id).then(setDoc), 3000);
    return () => clearInterval(t);
  }, [doc?.ocr_status, id]);

  const save = async (body: Record<string, unknown>) => {
    try {
      setError("");
      apply(await api.patchDoc(id, body));
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const rescan = async (corners: Pt[] | null) => {
    try {
      setError("");
      setBusy(true);
      setDoc(await api.rescan(id, corners, strength(settings)));
      setShowOrig(false);
      setEditing(false);
      onChanged();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!confirm && !(await ask(doc?.title ?? t("del")))) return;
    await api.deleteDoc(id);
    onChanged();
    if (confirm) confirm.onDone();
    else onClose();
  };

  if (!doc) return null;
  const tagList = () => tags.split(",").map((t) => t.trim()).filter(Boolean);

  return (
    <div className="modal" onClick={confirm ? undefined : onClose}>
      <div className="panel" onClick={(e) => e.stopPropagation()}>
        <div className="panel-head">
          {confirm ? (
            <>
              <button className="primary" onClick={confirm.onDone} title={t("save")} aria-label={t("save")}><Icon name="check" /></button>
              <button className="danger" onClick={remove} title={t("discard")} aria-label={t("discard")}><Icon name="trash" /></button>
            </>
          ) : (
            <>
              <button onClick={onClose} title={t("close")} aria-label={t("close")}><Icon name="x" /></button>
              <a className="btn" href={api.fileUrl(id, { download: true, original: showOrig })} title={t("download")} aria-label={t("download")}><Icon name="download" /></a>
              <button className="danger" onClick={remove} title={t("del")} aria-label={t("del")}><Icon name="trash" /></button>
            </>
          )}
        </div>
        {error && <div className="error">{error}</div>}
        {editing ? (
          <CornerEditor
            src={api.fileUrl(id, { original: true, rev: doc.rev })}
            initial={doc.corners ?? FULL}
            busy={busy}
            onApply={rescan}
            onAuto={() => rescan(null)}
            onCancel={() => setEditing(false)}
          />
        ) : (
          <>
            <div className="panel-head">
              {doc.has_processed && (
                <>
                  <button className={showOrig ? "" : "chip active"} onClick={() => setShowOrig(false)}>
                    {t("processed")}
                  </button>
                  <button className={showOrig ? "chip active" : ""} onClick={() => setShowOrig(true)}>
                    {t("original")}
                  </button>
                </>
              )}
              <button disabled={doc.scan_status === "pending"} onClick={() => setEditing(true)}>
                {t("crop")}
              </button>
            </div>
            <a href={api.fileUrl(id, { original: showOrig, rev: doc.rev })} target="_blank" rel="noreferrer">
              <img className="full" src={api.fileUrl(id, { original: showOrig, rev: doc.rev })} alt="" />
            </a>
          </>
        )}
        <label>
          {t("title")}
          <input value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => title.trim() && title !== doc.title && save({ title })} />
        </label>
        <label>
          {t("date")}
          <input
            type="date"
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              save(e.target.value ? { doc_date: e.target.value } : { clear_date: true });
            }}
          />
        </label>
        <label>
          {t("tags")}
          <input value={tags} onChange={(e) => setTags(e.target.value)} onBlur={() => save({ tags: tagList() })} />
        </label>
        <div className="chips">
          {doc.tags.map((t) => (
            <button key={t} className="chip" onClick={() => onTag(t)}>
              {t}
            </button>
          ))}
        </div>
        <label>
          {t("folder")}
          <select value={doc.directory_id ?? ""} onChange={(e) => save({ move: true, directory_id: e.target.value === "" ? null : Number(e.target.value) })}>
            <option value="">/</option>
            {dirs.map(({ dir, depth }) => (
              <option key={dir.id} value={dir.id}>
                {"  ".repeat(depth)}
                {dir.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          OCR
          {doc.ocr_status === "failed" && (
            <button onClick={() => api.retryOcr(id).then(() => api.doc(id)).then(apply)}>{t("retry")}</button>
          )}
          <textarea readOnly value={doc.ocr_status === "pending" ? "…" : doc.ocr_text} rows={8} />
        </label>
      </div>
    </div>
  );
}

function CornerEditor(props: {
  src: string;
  initial: Pt[];
  busy: boolean;
  onApply: (c: Pt[]) => void;
  onAuto: () => void;
  onCancel: () => void;
}) {
  const [pts, setPts] = useState<Pt[]>(props.initial);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<number | null>(null);

  const move = (e: React.PointerEvent) => {
    if (drag.current === null || !box.current) return;
    const r = box.current.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    const i = drag.current;
    setPts((p) => p.map((q, k) => (k === i ? ([x, y] as Pt) : q)));
  };

  return (
    <>
      <div className="panel-head">
        <button disabled={props.busy} title={t("apply")} aria-label={t("apply")} onClick={() => props.onApply(pts)}>
          <Icon name="check" />
        </button>
        <button disabled={props.busy} onClick={props.onAuto} title={t("auto")} aria-label={t("auto")}><Icon name="wand" /></button>
        <button disabled={props.busy} onClick={() => setPts(FULL)}>
          {t("whole")}
        </button>
        <button disabled={props.busy} onClick={props.onCancel} title={t("cancel")} aria-label={t("cancel")}><Icon name="x" /></button>
      </div>
      <div className="editor" ref={box} onPointerMove={move} onPointerUp={() => (drag.current = null)} onPointerCancel={() => (drag.current = null)}>
        <img className="full" src={props.src} alt="" draggable={false} />
        <svg viewBox="0 0 1 1" preserveAspectRatio="none">
          <polygon points={pts.map((p) => p.join(",")).join(" ")} />
        </svg>
        {pts.map((p, i) => (
          <div
            key={i}
            className="handle"
            style={{ left: `${p[0] * 100}%`, top: `${p[1] * 100}%` }}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = i;
            }}
          />
        ))}
      </div>
    </>
  );
}

function SettingsPanel(props: { value: Settings; onChange: (v: Settings) => void; onClose: () => void }) {
  const { value, onChange, onClose } = props;
  const [ver, setVer] = useState<VersionInfo | null>(null);
  const [updating, setUpdating] = useState(false);
  const [verError, setVerError] = useState("");

  useEffect(() => {
    api.version().then(setVer).catch(() => {});
  }, []);

  const recheck = () => api.checkVersion().then(setVer).catch((e) => setVerError(String(e.message ?? e)));

  const startUpdate = async () => {
    if (!ver?.latest) return;
    try {
      setVerError("");
      await api.update();
      setUpdating(true);
      // 再起動を待ち、バージョンが変わったら読み込み直す
      const started = Date.now();
      const t = setInterval(async () => {
        try {
          const v = await api.version();
          if (v.current === ver.latest) {
            clearInterval(t);
            location.reload();
          }
        } catch {
          // 再起動中は接続できない
        }
        if (Date.now() - started > 15 * 60 * 1000) {
          clearInterval(t);
          setUpdating(false);
          setVerError("timeout");
        }
      }, 5000);
    } catch (e) {
      setVerError(e instanceof Error ? e.message : String(e));
    }
  };
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => onChange({ ...value, [k]: v });
  return (
    <div className="modal" onClick={onClose}>
      <div className="panel" onClick={(e) => e.stopPropagation()}>
        <div className="panel-head">
          <button onClick={onClose} title={t("close")} aria-label={t("close")}><Icon name="x" /></button>
        </div>
        <label>
          {t("detect")}
          <select value={value.detect} onChange={(e) => set("detect", e.target.value as Settings["detect"])}>
            <option value="server">{t("server")}</option>
            <option value="device">{t("device")}</option>
          </select>
        </label>
        <label className="row">
          <input type="checkbox" checked={value.auto} onChange={(e) => set("auto", e.target.checked)} />
          {t("auto_shutter")}
        </label>
        <label className="row">
          <input type="checkbox" checked={value.continuous} onChange={(e) => set("continuous", e.target.checked)} />
          {t("continuous")}
        </label>
        <div className="field">
          <span>{t("color")}</span>
          <div className="seg">
            {(Object.keys(COLORS) as Color[]).map((c) => (
              <button key={c} className={value.color === c ? "on" : ""} onClick={() => set("color", c)}>
                {t(c)}
              </button>
            ))}
          </div>
        </div>
        <label>
          {t("language")}
          <select value={value.lang} onChange={(e) => set("lang", e.target.value as Settings["lang"])}>
            <option value="auto">{t("lang_auto")}</option>
            <option value="ja">日本語</option>
            <option value="en">English</option>
          </select>
        </label>
        <div className="version">
          <span>v{ver?.current ?? ""}</span>
          <button onClick={recheck} disabled={updating}>
            確認
          </button>
          {ver?.update_available && ver.can_update && (
            <button className="primary" onClick={startUpdate} disabled={updating}>
              {updating ? "…" : t("update_to")(ver.latest ?? "")}
            </button>
          )}
          {ver?.update_available && !ver.can_update && <span>v{ver.latest}</span>}
        </div>
        {verError && <div className="error">{verError}</div>}
      </div>
    </div>
  );
}
