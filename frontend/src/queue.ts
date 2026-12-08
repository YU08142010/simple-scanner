import { api, Doc } from "./api";

/** 通信できないときに撮った画像を端末(IndexedDB)に溜め、つながったときに順に送る。 */
export type Shot = {
  file: Blob;
  name: string;
  directory_id: number | null;
  corners?: [number, number][] | null;
  saturation?: number;
  contrast?: number;
  group: string | null; // 同じ書類の複数ページは同じ値
  docId: number | null; // 追加先の書類(分かっているとき)
};

const DB = "simple-scanner";
const STORE = "queue";
const GROUPS = "simple-scanner.groups"; // 溜めた分のグループ → 作られた書類のID
const listeners = new Set<(n: number) => void>();

const open = () =>
  new Promise<IDBDatabase>((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: "key", autoIncrement: true });
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });

const tx = async <T,>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) => {
  const db = await open();
  return new Promise<T>((res, rej) => {
    const r = fn(db.transaction(STORE, mode).objectStore(STORE));
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
};

type Item = Shot & { key: number };
const all = () => tx<Item[]>("readonly", (s) => s.getAll());
const notify = async () => {
  const n = (await all()).length;
  listeners.forEach((f) => f(n));
  return n;
};

export const onQueueChange = (f: (n: number) => void) => {
  listeners.add(f);
  void notify();
  return () => void listeners.delete(f);
};

const groups = (): Record<string, number> => JSON.parse(localStorage.getItem(GROUPS) ?? "{}");

const send = (s: Shot, docId: number | null): Promise<Doc> => {
  const file = new File([s.file], s.name, { type: s.file.type || "image/jpeg" });
  const o = { corners: s.corners, saturation: s.saturation, contrast: s.contrast };
  return docId ? api.addPage(docId, file, o) : api.upload(file, s.directory_id, o);
};

/** 通信の失敗(HTTP のエラーではないもの)か。 */
const isNetwork = (e: unknown) => e instanceof TypeError;

/** 送る。通信できなければ溜めて queued: true を返す。 */
export async function submit(s: Shot): Promise<{ doc?: Doc; queued: boolean }> {
  const pending = (await all()).some((i) => i.group && i.group === s.group);
  if (!pending) {
    try {
      return { doc: await send(s, s.docId), queued: false };
    } catch (e) {
      if (!isNetwork(e)) throw e;
    }
  }
  await tx("readwrite", (st) => st.add(s));
  await notify();
  return { queued: true };
}

let flushing = false;

/** 溜めた分を古い順に送る。送れた件数を返す。 */
export async function flush(): Promise<number> {
  if (flushing) return 0;
  flushing = true;
  let sent = 0;
  try {
    for (const item of await all()) {
      const map = groups();
      const target = item.docId ?? (item.group ? map[item.group] ?? null : null);
      try {
        const doc = await send(item, target);
        if (item.group && !target) localStorage.setItem(GROUPS, JSON.stringify({ ...map, [item.group]: doc.id }));
      } catch (e) {
        if (isNetwork(e)) break; // まだつながらない
        // 画像として受け付けられないものは捨てる
      }
      await tx("readwrite", (st) => st.delete(item.key));
      sent++;
    }
  } finally {
    flushing = false;
    const n = await notify();
    if (n === 0) localStorage.removeItem(GROUPS);
  }
  return sent;
}
