import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AiConfig, api, Dir, Doc, Page, StorageInfo, UpdateProgress, VersionInfo } from "./api";
import Camera from "./Camera";
import { resumeCamera } from "./paperTracker";
import Icon from "./Icon";
import { ask, askChoice, askText, ConfirmHost } from "./Confirm";
import Notices, { buildNotices, dueClass } from "./Notices";
import AiChat from "./AiChat";
import AiSettings from "./AiSettings";
import Preview from "./Preview";
import DocMenu, { MenuTarget } from "./DocMenu";
import FolderMenu, { FolderTarget } from "./FolderMenu";
import { useLongPress } from "./press";
import { Latest } from "./latest";
import { flush, onQueueChange, submit } from "./queue";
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
  // サイドバーのツリーに出す、全フォルダの書類。複数ページの書類は、開くとページが並ぶ
  const [treeDocs, setTreeDocs] = useState<Doc[]>([]);
  const [openDocs, setOpenDocs] = useState<Set<number>>(new Set());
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
  const [camera, setCamera] = useState<{ armed: boolean; mode: "single" | "multi"; docId?: number } | null>(null);
  const [trashView, setTrashView] = useState(false);
  const [showNotices, setShowNotices] = useState(false);
  const [ai, setAi] = useState<AiConfig | null>(null);
  const [showAi, setShowAi] = useState(false);
  useEffect(() => void api.aiConfig().then(setAi).catch(() => {}), []);
  const [view, setView] = useState<{ id: number; page?: number } | null>(null); // プレビュー
  const [storageWarn, setStorageWarn] = useState(false);
  const [updateLatest, setUpdateLatest] = useState<string | null>(null); // 更新できる新しい版があるとき、その版
  const [picked, setPicked] = useState<Set<number> | null>(null); // 選択中の書類(選択モードでないときは null)
  const [queued, setQueued] = useState(0);
  const [confirmMode, setConfirmMode] = useState<"single" | "multi">("single");
  const [shootDir, setShootDir] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<number | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [menuDoc, setMenuDoc] = useState<MenuTarget | null>(null);
  const [menuTree, setMenuTree] = useState(false); // メニューをサイドバーのツリーから開いたか(ゴミ箱の一覧ではない)
  const [menuDir, setMenuDir] = useState<FolderTarget | null>(null);
  const press = useLongPress();

  const changeSettings = (v: Settings) => {
    setLang(v.lang);
    setSettings(v);
    saveSettings(v);
  };

  const flat = useMemo(() => flatten(dirs), [dirs]);
  // サイドバーの開閉(開いているフォルダのID)。端末に覚えておく
  const [expanded, setExpanded] = useState<Set<number>>(() => {
    try {
      return new Set<number>(JSON.parse(localStorage.getItem("simple-scanner.expanded") ?? "[]"));
    } catch {
      return new Set();
    }
  });
  const setOpenDirs = (f: (s: Set<number>) => Set<number>) =>
    setExpanded((cur) => {
      const n = f(cur);
      localStorage.setItem("simple-scanner.expanded", JSON.stringify([...n]));
      return n;
    });
  const visible = useMemo(() => {
    const parent = new Map(dirs.map((d) => [d.id, d.parent_id]));
    return flat.filter(({ dir }) => {
      for (let p = dir.parent_id; p !== null && p !== undefined; p = parent.get(p) ?? null) if (!expanded.has(p)) return false;
      return true;
    });
  }, [flat, dirs, expanded]);
  // フォルダは、1回押すだけで選んで開閉を切り替える(選択中かどうかは関係ない)
  const clickDir = (id: number) => {
    select(id);
    setOpenDirs((cur) => {
      const n = new Set(cur);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  };
  // ツリーから書類(またはそのページ)を開く。スマホではサイドバーを閉じる
  const openFromTree = (id: number, pageId?: number) => {
    setView({ id, page: pageId });
    setMenu(false);
  };
  const curDir = dirs.find((d) => d.id === cur) ?? null;

  const run = useCallback(async <T,>(fn: () => Promise<T>) => {
    try {
      setError("");
      return await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  const treeRequest = useRef(new Latest());
  const listRequest = useRef(new Latest());
  const filter = useMemo(() => ({ directory_id: cur, q, tag, trash: trashView }), [cur, q, tag, trashView]);
  const activeFilter = useRef(filter);
  const loadDirs = useCallback(() => run(() => treeRequest.current.load(
    () => Promise.all([api.dirs(), api.allDocs()]),
    ([folders, documents]) => { setDirs(folders); setTreeDocs(documents); },
  )), [run]);
  const loadDocs = useCallback(() => run(() => listRequest.current.load(
    () => api.docs(activeFilter.current), setDocs,
  )), [run]);

  useEffect(() => void loadDirs(), [loadDirs]);
  useLayoutEffect(() => {
    activeFilter.current = filter;
    listRequest.current.cancel();
    setDocs([]);
    const timer = setTimeout(loadDocs, filter.q ? 250 : 0);
    return () => clearTimeout(timer);
  }, [loadDocs, filter]);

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

  // 新しい版があるか、サーバーが確認した結果を定期的に見る(サーバー自身は約1時間ごとにGitHubを確認する)
  useEffect(() => {
    const look = () =>
      api
        .version()
        .then((v) => {
          setUpdateLatest(v.update_available && v.can_update ? v.latest : null);
          api.storage().then((x) => setStorageWarn(x.warn)).catch(() => {});
          // 開いている画面がサーバーより古ければ、読み込み直す(同じ版では1回だけ)
          if (v.current !== __APP_VERSION__ && sessionStorage.getItem("simple-scanner.reloaded") !== v.current) {
            sessionStorage.setItem("simple-scanner.reloaded", v.current);
            location.reload();
          }
        })
        .catch(() => {});
    look();
    const t = setInterval(look, 5 * 60 * 1000);
    const vis = () => document.visibilityState === "visible" && look();
    document.addEventListener("visibilitychange", vis);
    return () => {
      clearInterval(t);
      document.removeEventListener("visibilitychange", vis);
    };
  }, []);

  // 通信できないときに溜めた画像を、つながったら送る
  useEffect(() => {
    const off = onQueueChange(setQueued);
    const go = () => flush().then((n) => n > 0 && reload.current());
    go();
    window.addEventListener("online", go);
    const t = setInterval(go, 30000);
    return () => {
      off();
      window.removeEventListener("online", go);
      clearInterval(t);
    };
  }, []);

  const onFiles = async (files: FileList | null) => {
    if (!files) return;
    for (const f of Array.from(files)) {
      await run(() => submit({ file: f, name: f.name, directory_id: cur, group: null, docId: null, ...strength(settings) }));
    }
    await loadDocs();
  };

  const toggle = (id: number) =>
    setPicked((p) => {
      const n = new Set(p);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });

  const bulk = async (label: string, fn: (id: number) => Promise<unknown>, confirmFirst = false) => {
    if (!picked || picked.size === 0) return;
    if (confirmFirst && !(await ask(label))) return;
    await run(async () => {
      for (const id of picked) await fn(id);
    });
    setPicked(null);
    await Promise.all([loadDocs(), loadDirs()]);
  };

  const startShoot = async () => {
    const pick = await askChoice([
      { icon: "page", label: t("one_page") },
      { icon: "pages", label: t("multi_page") },
    ]);
    if (pick === null) return;
    setShootDir(cur);
    setCamera({ armed: true, mode: pick === 0 ? "single" : "multi" });
  };

  const newDir = async (parent: number | null) => {
    const name = await askText(t("name"));
    if (!name) return;
    if (parent !== null) setOpenDirs((c) => new Set(c).add(parent));
    await run(() => api.createDir(name, parent));
    await loadDirs();
  };
  const renameDir = async (dir: Dir) => {
    const name = await askText(t("name"), dir.name);
    if (!name || name === dir.name) return;
    await run(() => api.renameDir(dir.id, name));
    await loadDirs();
  };
  const moveDir = async (dir: Dir, parent: number | null) => {
    await run(() => api.moveDir(dir.id, parent));
    await loadDirs();
  };
  const deleteDir = async (dir: Dir) => {
    if (!(await ask(t("delete_dir")(dir.name)))) return;
    const ok = await run(async () => (await api.deleteDir(dir.id), true));
    if (ok) {
      if (cur !== null && descendants(dirs, dir.id).has(cur)) setCur(dir.parent_id);
      await loadDirs();
    }
  };

  const select = (id: number | null) => {
    setPicked(null);
    setTrashView(false);
    setCur(id);
    setQ("");
    setTag("");
  };

  // スマホのサイドバー: 左へスワイプで閉じる(指が動いた時点で判定。画面のどこで始めてもよい)
  useEffect(() => {
    if (!menu) return;
    let s: { x: number; y: number } | null = null;
    const start = (e: TouchEvent) => (s = { x: e.touches[0].clientX, y: e.touches[0].clientY });
    const move = (e: TouchEvent) => {
      if (!s) return;
      const dx = e.touches[0].clientX - s.x;
      const dy = e.touches[0].clientY - s.y;
      if (dx < -40 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        s = null;
        setMenu(false);
      }
    };
    const end = () => (s = null);
    document.addEventListener("touchstart", start, { passive: true });
    document.addEventListener("touchmove", move, { passive: true });
    document.addEventListener("touchend", end);
    document.addEventListener("touchcancel", end);
    return () => {
      document.removeEventListener("touchstart", start);
      document.removeEventListener("touchmove", move);
      document.removeEventListener("touchend", end);
      document.removeEventListener("touchcancel", end);
    };
  }, [menu]);

  const blocked = curDir ? descendants(dirs, curDir.id) : new Set<number>();
  const searching = q !== "" || tag !== "";
  const notices = buildNotices(treeDocs, queued);
  const urgent = notices.some((n) => n.level === "over") ? "over" : notices.some((n) => n.level === "soon") ? "soon" : null;

  return (
    <div className="app">
      {menu && <div className="side-backdrop" onPointerDown={() => setMenu(false)} onClick={() => setMenu(false)} />}
      <aside
        className={menu ? "side open" : "side"}
        onClick={(e) => e.target === e.currentTarget && press.clicked() && select(null)}
        {...press.bind((x, y) => setMenuDir({ dir: null, x, y }))}
      >
        <button className="node side-back" onClick={() => setMenu(false)} title={t("back")} aria-label={t("back")}>
          <Icon name="back" size={18} />
        </button>
        <button
          className={cur === null && !searching && !trashView ? "node active" : "node"}
          onClick={() => press.clicked() && select(null)}
          title={t("root")}
          aria-label={t("root")}
          {...press.bind((x, y) => setMenuDir({ dir: null, x, y }), true)}
        >
          <Icon name="home" size={18} />
        </button>
        {visible.map(({ dir, depth }) => {
          const isOpen = expanded.has(dir.id);
          return (
            <Fragment key={dir.id}>
              <button
                className={cur === dir.id && !searching && !trashView ? "node active" : "node"}
                style={{ paddingLeft: 12 + depth * 16 }}
                onClick={() => press.clicked() && clickDir(dir.id)}
                {...press.bind((x, y) => setMenuDir({ dir, x, y }), true)}
              >
                <Icon name={isOpen ? "folderopen" : "folder"} size={18} />
                <span>{dir.name}</span>
              </button>
              {isOpen &&
                treeDocs
                  .filter((d) => d.directory_id === dir.id)
                  .map((d) => {
                    const many = d.pages.length > 1;
                    const pagesOpen = openDocs.has(d.id);
                    return (
                      <Fragment key={d.id}>
                        <div className="node-doc" style={{ paddingLeft: 12 + (depth + 1) * 16 }}>
                          {many ? (
                            <button
                              className="node-toggle"
                              onClick={() => setOpenDocs((c) => { const n = new Set(c); n.has(d.id) ? n.delete(d.id) : n.add(d.id); return n; })}
                              title={String(d.pages.length)}
                              aria-label={String(d.pages.length)}
                            >
                              <Icon name={pagesOpen ? "up" : "down"} size={14} />
                            </button>
                          ) : (
                            <span className="node-toggle" />
                          )}
                          <button
                            className="node doc"
                            onClick={() => press.clicked() && openFromTree(d.id)}
                            title={d.title}
                            {...press.bind((x, y) => (setMenuTree(true), setMenuDoc({ doc: d, x, y })), true)}
                          >
                            <img src={api.thumbUrl(d.id, d.rev)} alt="" loading="lazy" />
                            <span>{d.title}</span>
                            {many && <small>{d.pages.length}</small>}
                          </button>
                        </div>
                        {many &&
                          pagesOpen &&
                          d.pages.map((p, i) => (
                            <button
                              key={p.id}
                              className="node doc"
                              style={{ paddingLeft: 12 + (depth + 3) * 16 }}
                              onClick={() => press.clicked() && openFromTree(d.id, p.id)}
                              {...press.bind((x, y) => (setMenuTree(true), setMenuDoc({ doc: d, x, y })), true)}
                            >
                              <img src={api.pageThumbUrl(d.id, p.id, p.rev)} alt="" loading="lazy" />
                              <span>{i + 1}</span>
                            </button>
                          ))}
                      </Fragment>
                    );
                  })}
            </Fragment>
          );
        })}
        <button
          className={trashView ? "node trash active" : "node trash"}
          onClick={() => (setPicked(null), setTrashView(true), setQ(""), setTag(""))}
          title={t("trash")}
          aria-label={t("trash")}
        >
          <Icon name="trash" size={18} />
          <span>{t("trash")}</span>
        </button>
      </aside>

      <main>
        <header className={ai?.ready ? "has-ai" : ""}>
          <button className="icon menu-btn" onClick={() => setMenu(!menu)} aria-label="menu">
            <Icon name="menu" />
          </button>
          <input type="search" placeholder={t("search")} value={q} onChange={(e) => { setPicked(null); setQ(e.target.value); }} />
          <button
            onClick={startShoot}
            title={t("shoot")}
            aria-label={t("shoot")}
          >
            <Icon name="camera" />
          </button>
          <button className={picked ? "chip active" : ""} onClick={() => setPicked(picked ? null : new Set())} title={t("select")} aria-label={t("select")}>
            <Icon name="select" />
          </button>
          <button onClick={() => picker.current?.click()} title={t("add")} aria-label={t("add")}>
            <Icon name="plus" />
          </button>
          {queued > 0 && (
            <button onClick={() => flush().then(() => reload.current())} title={t("offline_n")(queued)} aria-label={t("offline_n")(queued)}>
              <Icon name="cloudoff" /> {queued}
            </button>
          )}
          <button className="withdot" onClick={() => setShowNotices(!showNotices)} title={t("notices")} aria-label={t("notices")}>
            <Icon name="bell" />
            {urgent && <span className={urgent === "over" ? "dot" : "dot warn"} />}
          </button>
          {ai?.ready && (
            <button className={showAi ? "chip active" : ""} onClick={() => setShowAi(!showAi)} title={t("ai")} aria-label={t("ai")}>
              <Icon name="ai" />
            </button>
          )}
          <button
            className="withdot"
            onClick={() => setShowSettings(true)}
            title={updateLatest ? t("update_to")(updateLatest) : t("settings")}
            aria-label={t("settings")}
          >
            <Icon name="gear" />
            {updateLatest ? <span className="dot" /> : storageWarn && <span className="dot warn" />}
          </button>
          <input ref={picker} type="file" accept="image/*" multiple hidden onChange={(e) => (onFiles(e.target.files), (e.target.value = ""))} />
        </header>

        <div className="bar">
          {tag && (
            <button className="chip active" onClick={() => { setPicked(null); setTag(""); }}>
              {tag} ×
            </button>
          )}
          {picked && (
            <>
              <span>{t("selected_n")(picked.size)}</span>
              <button onClick={() => setPicked(new Set(picked.size === docs.length ? [] : docs.map((d) => d.id)))}>{t("all")}</button>
              {trashView ? (
                <button onClick={() => bulk(t("restore"), (id) => api.restoreDoc(id))} title={t("restore")} aria-label={t("restore")}>
                  <Icon name="refresh" />
                </button>
              ) : (
                <>
                <button
                  disabled={picked.size < 2}
                  onClick={async () => {
                    const ids = docs.filter((d) => picked.has(d.id)).map((d) => d.id);
                    if (ids.length < 2) return;
                    await run(() => api.mergeDocs(ids));
                    setPicked(null);
                    await Promise.all([loadDocs(), loadDirs()]);
                  }}
                  title={t("merge")}
                  aria-label={t("merge")}
                >
                  <Icon name="merge" />
                </button>
                <span className="iconsel" title={t("move")}>
                  <Icon name="move" />
                  <select
                    aria-label={t("move")}
                    value=""
                    onChange={(e) => {
                      if (e.target.value === "") return;
                      const dir = e.target.value === "root" ? null : Number(e.target.value);
                      bulk(t("move"), (id) => api.patchDoc(id, { move: true, directory_id: dir }));
                    }}
                  >
                    <option value="">·</option>
                    <option value="root">/</option>
                    {flat.map(({ dir, depth }) => (
                      <option key={dir.id} value={dir.id}>
                        {"  ".repeat(depth)}
                        {dir.name}
                      </option>
                    ))}
                  </select>
                </span>
                </>
              )}
              <button
                className="danger"
                onClick={() => bulk(t(trashView ? "q_forever_n" : "q_delete_n")(picked.size), (id) => api.deleteDoc(id, trashView), true)}
                title={trashView ? t("delete_forever") : t("del")}
                aria-label={trashView ? t("delete_forever") : t("del")}
              >
                <Icon name="trash" />
              </button>
            </>
          )}
          {trashView && !picked && docs.length > 0 && (
            <button
              className="danger"
              onClick={async () => (await ask(t("q_empty"))) && run(async () => (await api.emptyTrash(), loadDocs()))}
              title={t("empty_trash")}
              aria-label={t("empty_trash")}
            >
              <Icon name="trash" /> {docs.length}
            </button>
          )}
        </div>

        {error && <div className="error">{error}</div>}

        <div className="grid">
          {docs.map((d) => (
            <button
              key={d.id}
              className={picked?.has(d.id) ? "card picked" : "card"}
              onClick={() => press.clicked() && (picked ? toggle(d.id) : setView({ id: d.id }))}
              {...press.bind((x, y) => (setMenuTree(false), setMenuDoc({ doc: d, x, y })))}
            >
              <img src={api.thumbUrl(d.id, d.rev)} alt="" loading="lazy" />
              <span className="title">{d.title}</span>
              {d.snippet && <span className="snippet">{d.snippet}</span>}
              {picked && <span className="check">{picked.has(d.id) && <Icon name="check" size={16} />}</span>}
              {d.pages.length > 1 && <span className="pages-badge">{d.pages.length}</span>}
              {d.due_date && <span className={`due ${dueClass(d.due_date)}`}><Icon name="clock" size={12} /> {d.due_date}</span>}
              {d.ocr_status === "pending" && <span className="badge">OCR</span>}
            </button>
          ))}
        </div>
      </main>

      <ConfirmHost />

      {menuDir && (
        <FolderMenu
          target={menuDir}
          folders={flat
            .filter(({ dir }) => menuDir.dir && !descendants(dirs, menuDir.dir.id).has(dir.id) && dir.id !== menuDir.dir.parent_id)
            .map(({ dir, depth }) => ({ id: dir.id, name: dir.name, depth }))}
          canRoot={menuDir.dir?.parent_id != null}
          onClose={() => setMenuDir(null)}
          onNew={() => newDir(menuDir.dir?.id ?? null)}
          onRename={() => menuDir.dir && renameDir(menuDir.dir)}
          onMove={(p) => menuDir.dir && moveDir(menuDir.dir, p)}
          onDelete={() => menuDir.dir && deleteDir(menuDir.dir)}
        />
      )}

      {menuDoc && (
        <DocMenu
          target={menuDoc}
          trash={trashView && !menuTree}
          onSelect={() => {
            if (menuTree) select(menuDoc.doc.directory_id); // 一覧に出ているフォルダで選ぶ
            setPicked(new Set([menuDoc.doc.id]));
          }}
          onRestore={() => run(async () => (await api.restoreDoc(menuDoc.doc.id), loadDocs()))}
          folders={flat.map(({ dir, depth }) => ({ id: dir.id, name: dir.name, depth }))}
          onClose={() => setMenuDoc(null)}
          onOpen={() => setView({ id: menuDoc.doc.id })}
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
            ask(t(trashView && !menuTree ? "q_forever" : "q_delete")(menuDoc.doc.title)).then((ok) => { if (ok) run(async () => (await api.deleteDoc(menuDoc.doc.id, trashView && !menuTree), loadDocs(), loadDirs())); });
          }}
        />
      )}

      {showSettings && <SettingsPanel value={settings} onChange={changeSettings} onAi={setAi} onClose={() => setShowSettings(false)} />}

      {ai?.ready && (
        // サービスやモデルを変えると会話の形式が変わるので、作り直す
        <AiChat key={`${ai.provider}:${ai.model}`} open={showAi} onClose={() => setShowAi(false)} onChanged={() => reload.current()} />
      )}

      {camera && (
        <Camera
          settings={settings}
          dirs={flat}
          folder={shootDir}
          armed={camera.armed}
          mode={camera.mode}
          docId={camera.docId}
          onFolder={setShootDir}
          onClose={() => {
            setCamera(null);
            loadDocs();
          }}
          onCaptured={(id) => {
            const add = camera.docId !== undefined;
            setConfirmMode(camera.mode);
            setCamera(null);
            if (add) setOpen(id);
            else setConfirm(id);
          }}
        />
      )}

      {confirm !== null && (
        <Detail
          id={confirm}
          dirs={flat}
          settings={settings}
          confirm={{
            onDone: (result) => {
              setConfirm(null);
              loadDocs();
              loadDirs();
              setCamera(resumeCamera(settings.continuous, confirmMode, result));
            },
          }}
          onClose={() => {}}
          onChanged={loadDocs}
          onTag={() => {}}
          onAddPage={() => (setShootDir(docs.find((d) => d.id === confirm)?.directory_id ?? cur), setCamera({ armed: true, mode: "multi", docId: confirm }), setConfirm(null))}
        />
      )}

      {showNotices && (
        <Notices
          notices={notices}
          onOpen={(n) => {
            setShowNotices(false);
            if (n.docId === null) void flush().then(() => reload.current());
            else setView({ id: n.docId });
          }}
          onClose={() => setShowNotices(false)}
        />
      )}

      {view && (
        <Preview
          id={view.id}
          folderName={flat.find((f) => f.dir.id === (docs.find((d) => d.id === view.id)?.directory_id ?? treeDocs.find((d) => d.id === view.id)?.directory_id))?.dir.name ?? "/"}
          focusPage={view.page}
          folders={flat.map(({ dir, depth }) => ({ id: dir.id, name: dir.name, depth }))}
          onMoved={() => {
            loadDocs();
            loadDirs();
          }}
          reloadKey={docs}
          onClose={() => setView(null)}
          onEdit={() => setOpen(view.id)}
          onDeleted={() => {
            setView(null);
            loadDocs();
            loadDirs();
          }}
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
            setPicked(null);
            setTag(t);
            setQ("");
            setOpen(null);
            setView(null);
          }}
          onAddPage={() => (setShootDir(docs.find((d) => d.id === open)?.directory_id ?? cur), setCamera({ armed: true, mode: "multi", docId: open }), setOpen(null), setView(null))}
        />
      )}
    </div>
  );
}

function Detail(props: {
  id: number;
  dirs: Flat[];
  settings: Settings;
  confirm?: { onDone: (result: "saved" | "discarded") => void };
  onClose: () => void;
  onChanged: () => void;
  onTag: (t: string) => void;
  onAddPage: () => void;
}) {
  const { id, dirs, settings, confirm, onClose, onChanged, onTag, onAddPage } = props;
  const [doc, setDoc] = useState<Doc | null>(null);
  const [title, setTitle] = useState("");
  const [tags, setTags] = useState("");
  const [date, setDate] = useState("");
  const [error, setError] = useState("");
  const [showOrig, setShowOrig] = useState(false);
  const [editing, setEditing] = useState<number | null>(null); // 切り取り中のページID
  const [busy, setBusy] = useState(false);
  const [due, setDue] = useState("");
  const [split, setSplit] = useState<Set<number> | null>(null); // ページを抜き出すときの選択

  const apply = (d: Doc) => {
    setDoc(d);
    setTitle(d.title);
    setTags(d.tags.join(", "));
    setDate(d.doc_date ?? "");
    setDue(d.due_date ?? "");
  };

  useEffect(() => {
    api.doc(id).then(apply).catch((e) => setError(String(e.message ?? e)));
  }, [id]);

  const working = doc?.ocr_status === "pending" || doc?.scan_status === "pending";
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => api.doc(id).then(setDoc), 3000);
    return () => clearInterval(t);
  }, [working, id]);

  const attempt = async <T,>(fn: () => Promise<T>) => {
    try {
      setError("");
      return await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const save = async (body: Record<string, unknown>) => {
    const d = await attempt(() => api.patchDoc(id, body));
    if (d) {
      apply(d);
      onChanged();
    }
  };

  const pageOp = async (fn: () => Promise<Doc>) => {
    const d = await attempt(fn);
    if (d) {
      setDoc(d);
      onChanged();
    }
  };

  const rescan = async (pid: number, corners: Pt[] | null, source: "original" | "processed" = "original") => {
    setBusy(true);
    const d = await attempt(() => api.rescanPage(id, pid, corners, { ...strength(settings), source }));
    setBusy(false);
    if (d) {
      setDoc(d);
      setShowOrig(false);
      setEditing(null);
      onChanged();
    }
  };

  const move = (i: number, by: number) => {
    if (!doc) return;
    const ids = doc.pages.map((p) => p.id);
    [ids[i], ids[i + by]] = [ids[i + by], ids[i]];
    pageOp(() => api.reorderPages(id, ids));
  };

  const remove = async () => {
    if (!confirm && !(await ask(t("q_delete")(doc?.title ?? "")))) return;
    await api.deleteDoc(id, !!confirm); // 確認画面の「破棄」はゴミ箱に残さない
    onChanged();
    if (confirm) confirm.onDone("discarded");
    else onClose();
  };

  const doSplit = async () => {
    if (!split || split.size === 0) return;
    const d = await attempt(() => api.splitDoc(id, [...split]));
    if (d) {
      setSplit(null);
      const cur = await attempt(() => api.doc(id));
      if (cur) setDoc(cur);
      onChanged();
    }
  };

  if (!doc) return null;
  const tagList = () => tags.split(",").map((t) => t.trim()).filter(Boolean);
  const many = doc.pages.length > 1;
  const editPage = doc.pages.find((p) => p.id === editing);
  const ib = (name: string, label: string, onClick: () => void, o: { disabled?: boolean; danger?: boolean } = {}) => (
    <button className={o.danger ? "danger" : ""} disabled={o.disabled} onClick={onClick} title={label} aria-label={label}>
      <Icon name={name} />
    </button>
  );

  return (
    <div className="modal" onClick={confirm ? undefined : onClose}>
      <div className="panel detail" onClick={(e) => e.stopPropagation()}>
        <div className="panel-head detail-head">
          {confirm ? (
            <>
              <button className="primary" onClick={() => confirm.onDone("saved")} title={t("save")} aria-label={t("save")}><Icon name="check" /></button>
              {ib("camera", t("add_page"), onAddPage)}
              <button className="danger" onClick={remove} title={t("discard")} aria-label={t("discard")}><Icon name="trash" /></button>
            </>
          ) : (
            <>
              {ib("x", t("close"), onClose)}
              <span className="detail-title">{doc.title}</span>
              {ib("camera", t("add_page"), onAddPage)}
              {doc.pages.length > 1 && !editPage && (split ? (
                <>
                  <button className="primary" disabled={split.size === 0 || split.size >= doc.pages.length} onClick={doSplit} title={t("split")} aria-label={t("split")}><Icon name="check" /></button>
                  <button onClick={() => setSplit(null)} title={t("cancel")} aria-label={t("cancel")}><Icon name="x" /></button>
                </>
              ) : (
                ib("split", t("split"), () => setSplit(new Set()))
              ))}
              <a className="btn" href={api.pdfUrl(id)} title={t("pdf")} aria-label={t("pdf")}><Icon name="download" /></a>
              <button className="danger" onClick={remove} title={t("del")} aria-label={t("del")}><Icon name="trash" /></button>
            </>
          )}
        </div>
        {error && <div className="error">{error}</div>}
        <div className="detail-body">
        <div className="detail-main">
        {editPage ? (
          <CornerEditor
            page={editPage}
            docId={id}
            busy={busy}
            onApply={(c, source) => rescan(editPage.id, c, source)}
            onAuto={() => rescan(editPage.id, null)}
            onCancel={() => setEditing(null)}
          />
        ) : (
          <>
            {doc.pages.map((p, i) => (
              <div key={p.id} id={`page-${p.id}`} className="page">
                <div className="panel-head page-tools">
                  {many && <span className="pageno">{i + 1}/{doc.pages.length}</span>}
                  {p.has_processed && (
                    <span className="toggle-pair">
                      <button className={showOrig ? "" : "on"} onClick={() => setShowOrig(false)} title={t("processed")} aria-label={t("processed")}>
                        <Icon name="wand" />
                      </button>
                      <button className={showOrig ? "on" : ""} onClick={() => setShowOrig(true)} title={t("original")} aria-label={t("original")}>
                        <Icon name="image" />
                      </button>
                    </span>
                  )}
                  {many && ib("up", t("up"), () => move(i, -1), { disabled: i === 0 })}
                  {many && ib("down", t("down"), () => move(i, 1), { disabled: i === doc.pages.length - 1 })}
                  {ib("rotl", t("rotate_left"), () => pageOp(() => api.rotatePage(id, p.id, -90)), { disabled: p.scan_status === "pending" })}
                  {ib("rotr", t("rotate_right"), () => pageOp(() => api.rotatePage(id, p.id, 90)), { disabled: p.scan_status === "pending" })}
                  {ib("crop", t("crop"), () => setEditing(p.id), { disabled: p.scan_status === "pending" })}
                  <a className="btn" href={api.pageFileUrl(id, p.id, { download: true, original: showOrig })} title={t("download")} aria-label={t("download")}><Icon name="download" /></a>
                  {many && ib("trash", t("del"), async () => (await ask(t("q_page")(doc.title, i + 1))) && pageOp(() => api.deletePage(id, p.id)), { danger: true })}
                </div>
                <div className="page-view">
                {split ? (
                  <button
                    className={split.has(p.id) ? "split-pick on" : "split-pick"}
                    onClick={() => setSplit((c) => { const n = new Set(c); n.has(p.id) ? n.delete(p.id) : n.add(p.id); return n; })}
                  >
                    <img className="full" src={api.pageFileUrl(id, p.id, { original: showOrig, rev: p.rev })} alt="" />
                    <span className="check">{split.has(p.id) && <Icon name="check" size={16} />}</span>
                  </button>
                ) : (
                  <a href={api.pageFileUrl(id, p.id, { original: showOrig, rev: p.rev })} target="_blank" rel="noreferrer">
                    <img className="full" src={api.pageFileUrl(id, p.id, { original: showOrig, rev: p.rev })} alt="" />
                  </a>
                )}
                </div>
              </div>
            ))}
          </>
        )}
        </div>
        <div className="detail-side">
        <label>
          {t("title")}
          <input value={title} onChange={(e) => setTitle(e.target.value)} onBlur={() => title.trim() && title !== doc.title && save({ title })} />
        </label>
        {doc.suggest?.title && doc.suggest.title !== title && (
          <div className="chips">
            <button className="chip" onClick={() => (setTitle(doc.suggest!.title!), save({ title: doc.suggest!.title }))}>
              <Icon name="wand" size={14} /> {doc.suggest.title}
            </button>
          </div>
        )}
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
        {doc.suggest?.date && doc.suggest.date !== date && (
          <div className="chips">
            <button className="chip" onClick={() => (setDate(doc.suggest!.date!), save({ doc_date: doc.suggest!.date }))}>
              <Icon name="wand" size={14} /> {doc.suggest.date}
            </button>
          </div>
        )}
        <label>
          {t("due")}
          <input
            type="date"
            value={due}
            onChange={(e) => {
              setDue(e.target.value);
              save(e.target.value ? { due_date: e.target.value } : { clear_due: true });
            }}
          />
        </label>
        {doc.suggest?.due && doc.suggest.due !== due && (
          <div className="chips">
            <button className="chip" onClick={() => (setDue(doc.suggest!.due!), save({ due_date: doc.suggest!.due }))}>
              <Icon name="wand" size={14} /> {doc.suggest.due}
            </button>
          </div>
        )}
        <label>
          {t("tags")}
          <input value={tags} onChange={(e) => setTags(e.target.value)} onBlur={() => save({ tags: tagList() })} />
        </label>
        {doc.suggest && doc.suggest.tags.filter((x) => !doc.tags.includes(x)).length > 0 && (
          <div className="chips">
            {doc.suggest.tags
              .filter((x) => !doc.tags.includes(x))
              .map((x) => (
                <button key={x} className="chip" onClick={() => save({ tags: [...doc.tags, x] })}>
                  <Icon name="wand" size={14} /> {x}
                </button>
              ))}
          </div>
        )}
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
                {"  ".repeat(depth)}
                {dir.name}
              </option>
            ))}
          </select>
        </label>
        {doc.ocr_status === "failed" && (
          <button onClick={() => api.retryOcr(id).then(() => api.doc(id)).then(apply)}>OCR {t("retry")}</button>
        )}
        <details className="ocr">
          <summary>{t("ocr_label")}</summary>
          <textarea readOnly value={doc.ocr_status === "pending" ? "…" : doc.ocr_text} rows={10} />
        </details>
        </div>
        </div>
      </div>
    </div>
  );
}

function CornerEditor(props: {
  page: Page;
  docId: number;
  busy: boolean;
  onApply: (c: Pt[], source: "original" | "processed") => void;
  onAuto: () => void;
  onCancel: () => void;
}) {
  const { page, docId } = props;
  // 既定は、向き・角度・色が整った補正済みの画像の全体。元画像からやり直すこともできる
  const [source, setSource] = useState<"original" | "processed">(page.has_processed ? "processed" : "original");
  const initial = (src: "original" | "processed"): Pt[] => (src === "original" ? (page.corners as Pt[] | null) ?? FULL : FULL);
  const [pts, setPts] = useState<Pt[]>(initial(source));
  const [active, setActive] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<number | null>(null);

  const pick = (src: "original" | "processed") => {
    setSource(src);
    setPts(initial(src));
  };

  const move = (e: React.PointerEvent) => {
    if (drag.current === null || !box.current) return;
    const r = box.current.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    const i = drag.current;
    setPts((p) => p.map((q, k) => (k === i ? ([x, y] as Pt) : q)));
  };
  const release = () => {
    drag.current = null;
    setActive(null);
  };
  const ring = pts.map((p) => p.join(",")).join(" ");
  const src = api.pageFileUrl(docId, page.id, { original: source === "original", rev: page.rev });

  return (
    <>
      <div className="panel-head">
        <button disabled={props.busy} title={t("apply")} aria-label={t("apply")} onClick={() => props.onApply(pts, source)}>
          <Icon name="check" />
        </button>
        <button disabled={props.busy} onClick={props.onAuto} title={t("auto")} aria-label={t("auto")}><Icon name="wand" /></button>
        <button disabled={props.busy} onClick={() => setPts(FULL)} title={t("whole")} aria-label={t("whole")}><Icon name="frame" /></button>
        {page.has_processed && (
          <>
            <button className={source === "processed" ? "chip active" : ""} onClick={() => pick("processed")} title={t("processed")} aria-label={t("processed")}>
              <Icon name="wand" />
            </button>
            <button className={source === "original" ? "chip active" : ""} onClick={() => pick("original")} title={t("original")} aria-label={t("original")}>
              <Icon name="image" />
            </button>
          </>
        )}
        <button disabled={props.busy} onClick={props.onCancel} title={t("cancel")} aria-label={t("cancel")}><Icon name="x" /></button>
      </div>
      <div className="editor-pad">
        <div className="editor" ref={box} onPointerMove={move} onPointerUp={release} onPointerCancel={release}>
          <img className="full" src={src} alt="" draggable={false} key={src} />
          <svg viewBox="0 0 1 1" preserveAspectRatio="none">
            <path className="shade" fillRule="evenodd" d={`M0 0H1V1H0Z M${pts.map((p) => p.join(" ")).join(" L")} Z`} />
            <polygon className="edge-under" points={ring} />
            <polygon className="edge" points={ring} />
          </svg>
          {pts.map((p, i) => (
            <div
              key={i}
              className={active === i ? "handle active" : "handle"}
              style={{ left: `${p[0] * 100}%`, top: `${p[1] * 100}%` }}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = i;
                setActive(i);
              }}
            />
          ))}
        </div>
      </div>
    </>
  );
}

function bytes(n: number): string {
  return n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(0, Math.round(n / 1e3))} KB`;
}

const REPO_URL = "https://github.com/YU08142010/simple-scanner";

function SettingsPanel(props: { value: Settings; onChange: (v: Settings) => void; onAi: (c: AiConfig) => void; onClose: () => void }) {
  const { value, onChange, onClose } = props;
  const [ver, setVer] = useState<VersionInfo | null>(null);
  // 更新中の版。閉じても、開き直したときに続きを見られるよう端末に覚える
  const [target, setTarget] = useState<string | null>(() => {
    try {
      const j = JSON.parse(localStorage.getItem("simple-scanner.updating") ?? "null");
      return j && Date.now() - j.at < 15 * 60 * 1000 ? String(j.v) : null;
    } catch {
      return null;
    }
  });
  const updating = target !== null;
  const [checking, setChecking] = useState(false);
  const [progress, setProgress] = useState<UpdateProgress | null>(null);
  const [offline, setOffline] = useState(false); // 再起動中で、サーバーに接続できない
  const [verError, setVerError] = useState("");
  const [store, setStore] = useState<StorageInfo | null>(null);

  useEffect(() => {
    api.version().then(setVer).catch(() => {});
    api.storage().then(setStore).catch(() => {});
  }, []);

  const recheck = async () => {
    setChecking(true);
    setVerError("");
    await api.checkVersion().then(setVer).catch((e) => setVerError(String(e.message ?? e)));
    setChecking(false);
  };

  // 更新中は、バージョンが変わるまで見続ける(再起動中は接続できない)。変わったら読み込み直す
  useEffect(() => {
    if (target === null) return;
    const timer = setInterval(async () => {
      try {
        const v = await api.version();
        setVer(v);
        if (v.current === target) {
          localStorage.removeItem("simple-scanner.updating");
          location.reload();
        }
      } catch {
        // 再起動中は接続できないのが普通なので、直前の表示のまま待つ
      }
      const j = JSON.parse(localStorage.getItem("simple-scanner.updating") ?? "null");
      if (!j || Date.now() - j.at > 15 * 60 * 1000) {
        localStorage.removeItem("simple-scanner.updating");
        setTarget(null);
        setVerError("timeout");
      }
    }, 3000);
    return () => clearInterval(timer);
  }, [target]);

  // 実際の進み具合(サーバーが更新のログから数える)を、1秒ごとに取る
  useEffect(() => {
    if (target === null) return;
    setProgress(null);
    const look = async () => {
      try {
        const p = await api.updateProgress();
        setOffline(false);
        if (p.tag !== `v${target}`) return; // 前回の更新の記録は使わない
        setProgress(p);
        if (p.stage === "failed") {
          localStorage.removeItem("simple-scanner.updating");
          setTarget(null);
          setVerError(t("up_failed"));
        }
      } catch {
        setOffline(true); // 直前の値のまま待つ
      }
    };
    look();
    const timer = setInterval(look, 1000);
    return () => clearInterval(timer);
  }, [target]);

  const stageLabel = () => {
    if (offline || progress?.stage === "restart" || progress?.stage === "done") return t("up_restart");
    if (progress?.stage === "build") return t("up_build")(progress.done, progress.total);
    return progress?.stage === "fetch" ? t("up_fetch") : t("up_wait");
  };

  const startUpdate = async () => {
    if (!ver?.latest) return;
    try {
      setVerError("");
      await api.update();
      localStorage.setItem("simple-scanner.updating", JSON.stringify({ v: ver.latest, at: Date.now() }));
      setTarget(ver.latest);
    } catch (e) {
      setVerError(e instanceof Error ? e.message : String(e));
    }
  };
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => onChange({ ...value, [k]: v });
  const seg = <T extends string>(items: { v: T; label: string }[], cur: T, onPick: (v: T) => void) => (
    <div className="seg">
      {items.map((i) => (
        <button key={i.v} className={cur === i.v ? "on" : ""} onClick={() => onPick(i.v)}>
          {i.label}
        </button>
      ))}
    </div>
  );
  const toggle = (label: string, on: boolean, onPick: (v: boolean) => void) => (
    <label className="srow">
      <span>{label}</span>
      <input type="checkbox" className="switch" checked={on} onChange={(e) => onPick(e.target.checked)} />
    </label>
  );
  return (
    <div className="modal" onClick={onClose}>
      <div className="panel settings" onClick={(e) => e.stopPropagation()}>
        <div className="panel-head settings-head">
          <button onClick={onClose} title={t("close")} aria-label={t("close")}>
            <Icon name="x" />
          </button>
          <h2>{t("settings")}</h2>
        </div>

        <section>
          <h3>{t("shoot")}</h3>
          <div className="group">
            {toggle(t("auto_shutter"), value.auto, (v) => set("auto", v))}
            {toggle(t("continuous"), value.continuous, (v) => set("continuous", v))}
            <div className="srow">
              <span>{t("detect")}</span>
              {seg(
                [{ v: "server", label: t("server") }, { v: "device", label: t("device") }] as { v: Settings["detect"]; label: string }[],
                value.detect,
                (v) => set("detect", v),
              )}
            </div>
          </div>
        </section>

        <section>
          <h3>{t("color")}</h3>
          <div className="group">
            <div className="srow">
              {seg((Object.keys(COLORS) as Color[]).map((c) => ({ v: c, label: t(c) })), value.color, (v) => set("color", v))}
            </div>
          </div>
        </section>

        <section>
          <h3>{t("language")}</h3>
          <div className="group">
            <div className="srow">
              {seg(
                [{ v: "auto", label: t("lang_auto") }, { v: "ja", label: "日本語" }, { v: "en", label: "English" }] as { v: Settings["lang"]; label: string }[],
                value.lang,
                (v) => set("lang", v),
              )}
            </div>
          </div>
        </section>

        <AiSettings onChange={props.onAi} />

        {store && (
          <section>
            <h3>{t("storage")}</h3>
            <div className="group">
              <div className="srow col">
                <div className={store.warn ? "meter warn" : "meter"}>
                  <span style={{ width: `${Math.min(100, (store.disk_used / store.disk_total) * 100)}%` }} />
                </div>
                <div className="meter-label">
                  <span>{bytes(store.disk_used)} / {bytes(store.disk_total)}</span>
                  <span>{t("disk_free")(bytes(store.disk_free))}</span>
                </div>
              </div>
              <div className="srow">
                <span>{t("docs_n")(store.documents)}</span>
                <span className="muted">{t("images")} {bytes(store.images_bytes)}{store.trashed > 0 ? ` · ${t("trashed_n")(store.trashed)}` : ""}</span>
              </div>
            </div>
          </section>
        )}

        <section>
          <h3 className="wide-only">{t("version")}</h3>
          <div className="group">
            <div className="srow">
              <span className="ver">{ver ? `v${ver.current}` : updating ? "" : t("no_connection")}</span>
              <span className="actions">
                {updating && <span className="updating"><Icon name="refresh" size={16} /> {t("updating")}</span>}
                {!updating && ver?.update_available && ver.can_update && (
                  <button className="primary" onClick={startUpdate}>
                    {t("update_to")(ver.latest ?? "")}
                  </button>
                )}
                {!updating && ver?.update_available && !ver.can_update && <span>v{ver.latest}</span>}
                <button className={updating || checking ? "spinning" : ""} onClick={recheck} disabled={updating || checking} title={t("check")} aria-label={t("check")}>
                  <Icon name="refresh" />
                </button>
              </span>
            </div>
            {updating && (
              <div className="srow col">
                <div className="meter" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress?.percent ?? 0}>
                  <span style={{ width: `${progress?.percent ?? 0}%` }} />
                </div>
                <div className="meter-label">
                  <span>{stageLabel()}</span>
                  <span>{progress?.percent ?? 0}%</span>
                </div>
              </div>
            )}
          </div>
          {verError && <div className="error">{verError}</div>}
        </section>

        <section>
          <h3 className="wide-only">{t("about")}</h3>
          <div className="group">
            <a className="srow link" href={REPO_URL} target="_blank" rel="noopener noreferrer">
              <span>GitHub</span>
              <span className="muted">YU08142010/simple-scanner</span>
            </a>
            <a className="srow link" href={`${REPO_URL}/blob/main/LICENSE`} target="_blank" rel="noopener noreferrer">
              <span>License</span>
              <span className="muted">Apache 2.0</span>
            </a>
          </div>
        </section>
      </div>
    </div>
  );
}
