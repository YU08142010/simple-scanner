import { useState } from "react";
import { Doc } from "./api";
import { t } from "./i18n";

export type MenuTarget = { doc: Doc; x: number; y: number };
export type MenuFolder = { id: number; name: string; depth: number };

type Props = {
  target: MenuTarget;
  folders: MenuFolder[];
  onClose: () => void;
  onOpen: () => void;
  onDuplicate: () => void;
  onRename: () => void;
  onMove: (dir: number | null) => void;
  onDownload: () => void;
  onDelete: () => void;
};

export default function DocMenu(p: Props) {
  const [moving, setMoving] = useState(false);
  const x = Math.max(8, Math.min(p.target.x, window.innerWidth - 208));
  const y = Math.max(8, Math.min(p.target.y, window.innerHeight - 320));
  const act = (f: () => void) => () => {
    p.onClose();
    f();
  };
  return (
    <div className="menu-back" onClick={p.onClose} onContextMenu={(e) => (e.preventDefault(), p.onClose())}>
      <div className="menu" style={{ left: x, top: y }} onClick={(e) => e.stopPropagation()}>
        {moving ? (
          <>
            <button onClick={() => setMoving(false)}>‹ {t("move")}</button>
            <button onClick={act(() => p.onMove(null))}>/</button>
            {p.folders.map((f) => (
              <button
                key={f.id}
                disabled={f.id === p.target.doc.directory_id}
                style={{ paddingLeft: 12 + f.depth * 14 }}
                onClick={act(() => p.onMove(f.id))}
              >
                {f.name}
              </button>
            ))}
          </>
        ) : (
          <>
            <button onClick={act(p.onOpen)}>{t("open")}</button>
            <button onClick={act(p.onDuplicate)}>{t("duplicate")}</button>
            <button onClick={act(p.onRename)}>{t("rename")}</button>
            <button onClick={() => setMoving(true)}>{t("move")} ›</button>
            <button onClick={act(p.onDownload)}>{t("download")}</button>
            <button className="danger" onClick={act(p.onDelete)}>
              {t("del")}
            </button>
          </>
        )}
      </div>
    </div>
  );
}
