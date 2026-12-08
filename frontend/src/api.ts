export type Strength = { saturation?: number; contrast?: number };
export type VersionInfo = {
  current: string;
  latest: string | null;
  update_available: boolean;
  can_update: boolean;
  url: string | null;
  error: string | null;
};
export type Dir = { id: number; parent_id: number | null; name: string };
export type Doc = {
  id: number;
  directory_id: number | null;
  title: string;
  tags: string[];
  doc_date: string | null;
  original_name: string;
  ocr_status: "pending" | "done" | "failed";
  scan_status: "pending" | "done" | "failed" | "none";
  has_processed: boolean;
  corners: [number, number][] | null;
  rev: number;
  created_at: string;
  ocr_text: string;
};

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, init);
  if (!r.ok) {
    let msg = r.statusText;
    try {
      msg = (await r.json()).detail ?? msg;
    } catch {}
    throw new Error(String(msg));
  }
  return r.status === 204 ? (undefined as T) : r.json();
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const api = {
  dirs: () => req<Dir[]>("/api/directories"),
  createDir: (name: string, parent_id: number | null) =>
    req<Dir>("/api/directories", json("POST", { name, parent_id })),
  renameDir: (id: number, name: string) => req<Dir>(`/api/directories/${id}`, json("PATCH", { name })),
  moveDir: (id: number, parent_id: number | null) =>
    req<Dir>(`/api/directories/${id}`, json("PATCH", { move: true, parent_id })),
  deleteDir: (id: number) => req<void>(`/api/directories/${id}`, { method: "DELETE" }),

  docs: (p: { directory_id?: number | null; q?: string; tag?: string }) => {
    const s = new URLSearchParams();
    if (p.q) s.set("q", p.q);
    if (p.tag) s.set("tag", p.tag);
    if (!p.q && !p.tag) {
      if (p.directory_id == null) s.set("root", "true");
      else s.set("directory_id", String(p.directory_id));
    }
    return req<Doc[]>(`/api/documents?${s}`);
  },
  doc: (id: number) => req<Doc>(`/api/documents/${id}`),
  upload: (file: File, directory_id: number | null, o: Strength & { corners?: [number, number][] | null } = {}) => {
    const f = new FormData();
    f.append("file", file);
    if (directory_id != null) f.append("directory_id", String(directory_id));
    if (o.corners) f.append("corners", JSON.stringify(o.corners));
    if (o.saturation != null) f.append("saturation", String(o.saturation));
    if (o.contrast != null) f.append("contrast", String(o.contrast));
    return req<Doc>("/api/documents", { method: "POST", body: f });
  },
  patchDoc: (id: number, body: Record<string, unknown>) =>
    req<Doc>(`/api/documents/${id}`, json("PATCH", body)),
  duplicateDoc: (id: number) => req<Doc>(`/api/documents/${id}/duplicate`, { method: "POST" }),
  retryOcr: (id: number) => req<Doc>(`/api/documents/${id}/ocr`, { method: "POST" }),
  deleteDoc: (id: number) => req<void>(`/api/documents/${id}`, { method: "DELETE" }),
  rescan: (id: number, corners: [number, number][] | null, o: Strength = {}) =>
    req<Doc>(`/api/documents/${id}/scan`, json("POST", { corners, ...o })),
  version: () => req<VersionInfo>("/api/version"),
  checkVersion: () => req<VersionInfo>("/api/version/check", { method: "POST" }),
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
