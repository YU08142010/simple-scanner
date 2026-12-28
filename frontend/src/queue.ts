import { api, type Doc, HttpError } from "./api.ts";

/** 通信できないときに撮った画像を端末(IndexedDB)に溜め、つながったときに順に送る。 */
export type Shot = {
  uploadId?: string;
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
    const transaction = db.transaction(STORE, mode);
    const r = fn(transaction.objectStore(STORE));
    transaction.oncomplete = () => res(r.result);
    transaction.onabort = () => rej(transaction.error);
    db.close();
  });
};

type Item = Shot & { key: number };
const all = () => tx<Item[]>("readonly", (s) => s.getAll());
const notify = async () => {
  const n = await tx("readonly", (s) => s.count());
  listeners.forEach((f) => f(n));
  return n;
};

export const onQueueChange = (f: (n: number) => void) => {
  listeners.add(f);
  void notify();
  return () => void listeners.delete(f);
};

const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");

const send = async (s: Shot, docId: number | null): Promise<Doc> => {
  const file = new File([s.file], s.name, { type: s.file.type || "image/jpeg" });
  const o = { uploadId: s.uploadId, group: s.group, corners: s.corners, saturation: s.saturation, contrast: s.contrast };
  const doc = await (docId ? api.addPage(docId, file, o) : api.upload(file, s.directory_id, o));
  if (!Number.isInteger(doc?.id)) throw new TypeError("Missing upload confirmation");
  return doc;
};

const retryable = (e: unknown) => e instanceof TypeError || e instanceof SyntaxError ||
  (e instanceof HttpError && (e.status >= 500 || e.status === 408 || e.status === 429));

export async function submit(shot: Shot): Promise<{ doc?: Doc; queued: boolean }> {
  const s = { ...shot, uploadId: shot.uploadId ?? newId() };
  const pending = s.group && (await all()).some((i) => i.group === s.group);
  if (!pending) {
    try {
      return { doc: await send(s, s.docId), queued: false };
    } catch (e) {
      if (!retryable(e)) throw e;
    }
  }
  await tx("readwrite", (st) => st.add(s));
  await notify();
  return { queued: true };
}

// 旧バージョンの未送信分にも、初回の再送前に一意なIDを永続化する。
async function upgradeItem(key: number) {
  return tx<Item | undefined>("readwrite", (store) => {
    const request = store.get(key);
    request.onsuccess = () => {
      if (request.result && !request.result.uploadId) {
        request.result.uploadId = newId();
        store.put(request.result);
      }
    };
    return request;
  });
}

async function drain() {
  let sent = 0;
  const blocked = new Set<string>();
  // v2.7以前に一部だけ送信済みだった書類の追加先。
  const legacy: Record<string, number> = JSON.parse(localStorage.getItem(GROUPS) ?? "{}");
  for (const queued of await all()) {
    if (queued.group && blocked.has(queued.group)) continue;
    const item = queued.uploadId ? queued : await upgradeItem(queued.key);
    if (!item) continue;
    const target = item.docId ?? (item.group ? legacy[item.group] ?? null : null);
    try {
      await send(item, target);
    } catch (e) {
      // 同じ書類の後続ページだけを止め、他の書類は送信できるようにする。
      if (e instanceof TypeError) break;
      if (item.group) blocked.add(item.group);
      continue;
    }
    await tx("readwrite", (st) => st.delete(item.key));
    sent++;
  }
  if (await notify() === 0) localStorage.removeItem(GROUPS);
  return sent;
}

let flushing = false;
export async function flush(): Promise<number> {
  if (flushing) return 0;
  flushing = true;
  try {
    // Web Locks がない環境でもサーバーが upload_id の重複を防ぐ。
    return await (navigator.locks ? navigator.locks.request("simple-scanner.queue", drain) : drain());
  } finally {
    flushing = false;
  }
}
