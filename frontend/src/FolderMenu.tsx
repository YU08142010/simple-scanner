import { useState } from "react";
import { Dir } from "./api";
import Icon from "./Icon";
import { t } from "./i18n";

export type FolderTarget = { dir: Dir | null; x: number; y: number };
export type MenuFolder = { id: number; name: string; depth: number };

type Props = {
  target: FolderTarget;
  folders: MenuFolder[]; // 移動先にできるフォルダ
  canRoot: boolean;
  onClose: () => void;
  onNew: () => void;
  onRename: () => void;
  onMove: (parent: number | null) => void;
  onDelete: () => void;
};

export default function FolderMenu(p: Props) {
  const [moving, setMoving] = useState(false);
  const x = Math.max(8, Math.min(p.target.x, window.innerWidth - 208));
  const y = Math.max(8, Math.min(p.target.y, window.innerHeight - 280));
  const act = (f: () => void) => () => {
    p.onClose();
    f();
  };
  return (
    <div className="menu-back" onClick={p.onClose} onContextMenu={(e) => (e.preventDefault(), p.onClose())}>
      <div className="menu" style={{ left: x, top: y }} onClick={(e) => e.stopPropagation()}>
        {moving ? (
          <>
            <button onClick={() => setMoving(false)}>
              <Icon name="back" size={18} /> {t("move")}
            </button>
            {p.canRoot && <button onClick={act(() => p.onMove(null))}>/</button>}
            {p.folders.map((f) => (
              <button key={f.id} style={{ paddingLeft: 12 + f.depth * 14 }} onClick={act(() => p.onMove(f.id))}>
                {f.name}
              </button>
            ))}
          </>
        ) : (
          <>
            <button onClick={act(p.onNew)}>
              <Icon name="folderplus" size={18} /> {t("new_folder")}
            </button>
            {p.target.dir && (
              <>
                <button onClick={act(p.onRename)}>
                  <Icon name="pencil" size={18} /> {t("rename")}
                </button>
                <button onClick={() => setMoving(true)}>
                  <Icon name="move" size={18} /> {t("move")}
                </button>
                <button className="danger" onClick={act(p.onDelete)}>
                  <Icon name="trash" size={18} /> {t("del")}
                </button>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
