export type Dir = { id: number; parent_id: number | null; name: string };
export type Doc = {
  id: number;
  directory_id: number | null;
  title: string;
  tags: string[];
  doc_date: string | null;
  original_name: string;
  ocr_status: "pending" | "done" | "failed";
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
  upload: (file: File, directory_id: number | null) => {
    const f = new FormData();
    f.append("file", file);
    if (directory_id != null) f.append("directory_id", String(directory_id));
    return req<Doc>("/api/documents", { method: "POST", body: f });
  },
  patchDoc: (id: number, body: Record<string, unknown>) =>
    req<Doc>(`/api/documents/${id}`, json("PATCH", body)),
  retryOcr: (id: number) => req<Doc>(`/api/documents/${id}/ocr`, { method: "POST" }),
  deleteDoc: (id: number) => req<void>(`/api/documents/${id}`, { method: "DELETE" }),
  fileUrl: (id: number, download = false) => `/api/documents/${id}/file${download ? "?download=true" : ""}`,
  thumbUrl: (id: number) => `/api/documents/${id}/thumb`,
};
