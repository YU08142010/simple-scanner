export type Strength = { saturation?: number; contrast?: number };
export type VersionInfo = {
  current: string;
  latest: string | null;
  update_available: boolean;
  can_update: boolean;
  url: string | null;
  error: string | null;
};
export type StorageInfo = {
  disk_total: number;
  disk_used: number;
  disk_free: number;
  warn: boolean;
  documents: number;
  trashed: number;
  images_bytes: number;
};
export type UpdateProgress = {
  tag: string | null;
  stage: "none" | "fetch" | "build" | "restart" | "done" | "failed";
  percent: number;
  done: number;
  total: number;
};
export type AiProvider = "claude" | "openai" | "gemini";
export type AiConfig = {
  enabled: boolean;
  provider: AiProvider;
  keys: Record<AiProvider, boolean>;
  model: string;
  models: string[];
  pages: number;
  ready: boolean;
};
export type AiPlanItem = { tool: string; args: unknown; label: string; ref?: string };
export type AiResult = { label: string; status: "done" | "failed" | "skipped"; error: string };
export type Dir = { id: number; parent_id: number | null; name: string };
export type Page = {
  id: number;
  position: number;
  rev: number;
  has_processed: boolean;
  corners: [number, number][] | null;
  scan_status: "pending" | "done" | "failed" | "none";
  ocr_status: "pending" | "done" | "failed";
};
export type Doc = {
  id: number;
  directory_id: number | null;
  title: string;
  tags: string[];
  doc_date: string | null;
  original_name: string;
  ocr_status: "pending" | "done" | "failed";
  scan_status: "pending" | "done" | "failed" | "none";
  rev: number;
  created_at: string;
  deleted_at: string | null;
  pages: Page[];
  ocr_text: string;
  snippet: string;
  due_date: string | null;
  suggest: { title: string | null; date: string | null; due: string | null; tags: string[] } | null;
};

export class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type ShotOptions = Strength & {
  corners?: [number, number][] | null;
  uploadId?: string;
  group?: string | null;
};

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  if (!r.ok) {
    let msg = r.statusText;
    try {
      msg = (await r.json()).detail ?? msg;
    } catch {}
    throw new HttpError(r.status, String(msg) || String(r.status));
  }
  return r.status === 204 ? (undefined as T) : r.json();
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const api = {
  aiConfig: () => req<AiConfig>("/api/ai/config"),
  aiPatch: (b: { enabled?: boolean; provider?: AiProvider; model?: string; pages?: number }) => req<AiConfig>("/api/ai/config", json("PATCH", b)),
  aiRefreshModels: () => req<AiConfig>("/api/ai/models/refresh", { method: "POST" }),
  aiSetKey: (provider: AiProvider, key: string) => req<AiConfig>("/api/ai/key", json("PUT", { provider, key })),
  aiKey: (provider: AiProvider) => req<{ key: string }>(`/api/ai/key/${provider}`),
  aiDeleteKey: (provider: AiProvider) => req<AiConfig>(`/api/ai/key/${provider}`, { method: "DELETE" }),
  aiChat: (message: string, history: unknown[], note: string, lang: string) =>
    req<{ history: unknown[]; text: string; plan: AiPlanItem[] }>("/api/ai/chat", json("POST", { message, history, note, lang })),
  aiExecute: (plan: AiPlanItem[]) =>
    req<{ results: AiResult[]; note: string }>("/api/ai/execute", json("POST", { plan })),
  dirs: () => req<Dir[]>("/api/directories"),
  createDir: (name: string, parent_id: number | null) =>
    req<Dir>("/api/directories", json("POST", { name, parent_id })),
  renameDir: (id: number, name: string) => req<Dir>(`/api/directories/${id}`, json("PATCH", { name })),
  moveDir: (id: number, parent_id: number | null) =>
    req<Dir>(`/api/directories/${id}`, json("PATCH", { move: true, parent_id })),
  deleteDir: (id: number) => req<void>(`/api/directories/${id}`, { method: "DELETE" }),

  allDocs: () => req<Doc[]>("/api/documents"),
  docs: (p: { directory_id?: number | null; q?: string; tag?: string; trash?: boolean }) => {
    const s = new URLSearchParams();
    if (p.trash) {
      s.set("trash", "true");
      return req<Doc[]>(`/api/documents?${s}`);
    }
    if (p.q) s.set("q", p.q);
    if (p.tag) s.set("tag", p.tag);
    if (!p.q && !p.tag) {
      if (p.directory_id == null) s.set("root", "true");
      else s.set("directory_id", String(p.directory_id));
    }
    return req<Doc[]>(`/api/documents?${s}`);
  },
  doc: (id: number) => req<Doc>(`/api/documents/${id}`),
  upload: (file: File, directory_id: number | null, o: ShotOptions = {}) => {
    const f = new FormData();
    f.append("file", file);
    if (o.group) f.append("capture_group", o.group);
    if (directory_id != null) f.append("directory_id", String(directory_id));
    if (o.uploadId) f.append("upload_id", o.uploadId);
    if (o.corners) f.append("corners", JSON.stringify(o.corners));
    if (o.saturation != null) f.append("saturation", String(o.saturation));
    if (o.contrast != null) f.append("contrast", String(o.contrast));
    return req<Doc>("/api/documents", { method: "POST", body: f });
  },
  patchDoc: (id: number, body: Record<string, unknown>) =>
    req<Doc>(`/api/documents/${id}`, json("PATCH", body)),
  mergeDocs: (ids: number[]) => req<Doc>("/api/documents/merge", json("POST", { ids })),
  splitDoc: (id: number, page_ids: number[]) => req<Doc>(`/api/documents/${id}/split`, json("POST", { page_ids })),
  storage: () => req<StorageInfo>("/api/storage"),
  duplicateDoc: (id: number) => req<Doc>(`/api/documents/${id}/duplicate`, { method: "POST" }),
  retryOcr: (id: number) => req<Doc>(`/api/documents/${id}/ocr`, { method: "POST" }),
  deleteDoc: (id: number, permanent = false) =>
    req<void>(`/api/documents/${id}${permanent ? "?permanent=true" : ""}`, { method: "DELETE" }),
  restoreDoc: (id: number) => req<Doc>(`/api/documents/${id}/restore`, { method: "POST" }),
  emptyTrash: () => req<void>("/api/documents/trash/empty", { method: "POST" }),
  addPage: (id: number, file: File, o: ShotOptions = {}) => {
    const f = new FormData();
    f.append("file", file);
    if (o.uploadId) f.append("upload_id", o.uploadId);
    if (o.corners) f.append("corners", JSON.stringify(o.corners));
    if (o.saturation != null) f.append("saturation", String(o.saturation));
    if (o.contrast != null) f.append("contrast", String(o.contrast));
    return req<Doc>(`/api/documents/${id}/pages`, { method: "POST", body: f });
  },
  deletePage: (id: number, pid: number) => req<Doc>(`/api/documents/${id}/pages/${pid}`, { method: "DELETE" }),
  rotatePage: (id: number, pid: number, degrees: number) =>
    req<Doc>(`/api/documents/${id}/pages/${pid}/rotate`, json("POST", { degrees })),
  reorderPages: (id: number, ids: number[]) => req<Doc>(`/api/documents/${id}/pages/order`, json("POST", { ids })),
  rescanPage: (id: number, pid: number, corners: [number, number][] | null, o: Strength & { source?: "original" | "processed" } = {}) =>
    req<Doc>(`/api/documents/${id}/pages/${pid}/scan`, json("POST", { corners, ...o })),
  pdfUrl: (id: number) => `/api/documents/${id}/pdf`,
  pageFileUrl: (id: number, pid: number, o: { download?: boolean; original?: boolean; rev?: number } = {}) => {
    const s = new URLSearchParams();
    if (o.download) s.set("download", "true");
    if (o.original) s.set("original", "true");
    if (o.rev) s.set("v", String(o.rev));
    const q = s.toString();
    return `/api/documents/${id}/pages/${pid}/file${q ? `?${q}` : ""}`;
  },
  pageThumbUrl: (id: number, pid: number, rev = 0) => `/api/documents/${id}/pages/${pid}/thumb?v=${rev}`,
  rescan: (id: number, corners: [number, number][] | null, o: Strength = {}) =>
    req<Doc>(`/api/documents/${id}/scan`, json("POST", { corners, ...o })),
  version: () => req<VersionInfo>("/api/version"),
  checkVersion: () => req<VersionInfo>("/api/version/check", { method: "POST" }),
  updateProgress: () => req<UpdateProgress>("/api/update/progress"),
  update: () => req<{ updating_to: string }>("/api/update", { method: "POST" }),
  detect: async (blob: Blob) => {
    const f = new FormData();
    f.append("file", blob, "frame.jpg");
    return req<{ corners: [number, number][] | null; sharpness: number }>("/api/detect", { method: "POST", body: f });
  },
  fileUrl: (id: number, o: { download?: boolean; original?: boolean; rev?: number } = {}) => {
    const s = new URLSearchParams();
    if (o.download) s.set("download", "true");
    if (o.original) s.set("original", "true");
    if (o.rev) s.set("v", String(o.rev));
    const q = s.toString();
    return `/api/documents/${id}/file${q ? `?${q}` : ""}`;
  },
  thumbUrl: (id: number, rev = 0) => `/api/documents/${id}/thumb?v=${rev}`,
};
