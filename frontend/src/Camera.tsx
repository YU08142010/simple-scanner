import Icon from "./Icon";
import { submit } from "./queue";
import { t } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { Detection, Pt, detectWithCv, loadCv } from "./detect";
import { Settings, strength } from "./settings";

const TICK_MS = 200; // 検出の間隔
const STABLE_MS = 700; // 四隅が止まっているとみなして撮影するまでの時間
const MOVE_TOL = 0.015; // 「止まっている」とみなす四隅の動き(画像に対する割合)
const FOCUS_RATIO = 0.85; // 直近の最高値に対して、ピントが合っているとみなす比率
const REARM_GONE_MS = 800; // 紙が見えなくなってから、次の自動撮影を許可するまでの時間
const REARM_MOVE = 0.08; // 撮影済みの位置から動いたら、次の自動撮影を許可する
const CHANGE_T = 0.15; // 紙が同じ位置のままでも、撮影済みの中身と(1 - 相関)がこれを超えたら別のページとみなす
const SIG = 32; // 中身の比較に使う縮小画像の一辺
const CANDIDATES = 3; // シャッターの前に溜めておく候補の最大数(一番ピントの合ったものを使う)
const CANDIDATE_FROM = 0.4; // 止まっている時間の割合がこれを超えたら、候補を溜め始める

const sigCanvas = document.createElement("canvas");
sigCanvas.width = sigCanvas.height = SIG;

/** 紙の範囲を小さく縮め、明るさの並びを平均0・分散1にそろえたもの。ほぼ白紙のときは null。 */
function signature(src: HTMLCanvasElement, cs: Pt[]): Float32Array | null {
  const xs = cs.map((p) => p[0] * src.width);
  const ys = cs.map((p) => p[1] * src.height);
  const x0 = Math.max(0, Math.min(...xs));
  const y0 = Math.max(0, Math.min(...ys));
  const w = Math.min(src.width, Math.max(...xs)) - x0;
  const h = Math.min(src.height, Math.max(...ys)) - y0;
  if (w < 8 || h < 8) return null;
  const g = sigCanvas.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(src, x0, y0, w, h, 0, 0, SIG, SIG);
  const px = g.getImageData(0, 0, SIG, SIG).data;
  const v = new Float32Array(SIG * SIG);
  let mean = 0;
  for (let i = 0; i < v.length; i++) mean += v[i] = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
  mean /= v.length;
  let sd = 0;
  for (let i = 0; i < v.length; i++) sd += (v[i] -= mean) ** 2;
  sd = Math.sqrt(sd / v.length);
  if (sd < 3) return null;
  for (let i = 0; i < v.length; i++) v[i] /= sd;
  return v;
}

const sigDiff = (a: Float32Array, b: Float32Array) => {
  let c = 0;
  for (let i = 0; i < a.length; i++) c += a[i] * b[i];
  return 1 - c / a.length;
};

type Flat = { dir: { id: number; name: string }; depth: number };

const maxDelta = (a: Pt[], b: Pt[]) => Math.max(...a.map((p, i) => Math.max(Math.abs(p[0] - b[i][0]), Math.abs(p[1] - b[i][1]))));

const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

export default function Camera(props: {
  settings: Settings;
  dirs: Flat[];
  folder: number | null;
  armed: boolean;
  mode: "single" | "multi";
  docId?: number;
  onFolder: (id: number | null) => void;
  onCaptured: (docId: number) => void;
  onClose: () => void;
}) {
  const { dirs, folder, onFolder, onCaptured, onClose } = props;
  const multi = props.mode === "multi";
  const group = useRef(Math.random().toString(36).slice(2) + Date.now().toString(36));
  const docRef = useRef<number | null>(props.docId ?? null);
  const queuedRef = useRef(false);
  const [count, setCount] = useState(0);
  const video = useRef<HTMLVideoElement>(null);
  const work = useRef<HTMLCanvasElement>(document.createElement("canvas"));
  const [corners, setCorners] = useState<Pt[] | null>(null);
  const [progress, setProgress] = useState(0);
  const [ratio, setRatio] = useState(3 / 4);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const cfg = useRef(props.settings);
  cfg.current = props.settings;
  const folderRef = useRef(folder);
  folderRef.current = folder;
  const st = useRef({
    ref: null as Pt[] | null,
    since: 0,
    gone: 0,
    armed: props.armed,
    captured: null as Pt[] | null,
    peaks: [] as { t: number; s: number }[],
    busy: false,
    last: null as Pt[] | null,
    sig: null as Float32Array | null, // 撮影済みの紙の中身
    cands: [] as { blob: Blob; s: number; cs: Pt[] }[], // 撮影前に溜めた、ピントの合った候補
    grabbing: false,
    gen: 0,
  });
  const [status, setStatus] = useState<"idle" | "ok" | "blur">("idle");
  const [flash, setFlash] = useState(false);

  const grab = async () => {
    const v = video.current;
    if (!v || !v.videoWidth) return null;
    const c = document.createElement("canvas");
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext("2d")!.drawImage(v, 0, 0);
    return new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.92));
  };

  const capture = async (cs: Pt[] | null, pre?: Blob) => {
    const v = video.current;
    const s = st.current;
    if (!v || !v.videoWidth || s.busy) return;
    s.busy = true;
    setBusy(true);
    try {
      const blob = pre ?? (await grab());
      if (!blob) throw new Error("capture failed");
      setFlash(true);
      setTimeout(() => setFlash(false), 150);
      const r = await submit({
        file: blob,
        name: `${stamp()}.jpg`,
        directory_id: folderRef.current,
        corners: cs,
        group: multi ? group.current : null,
        docId: docRef.current,
        ...strength(cfg.current),
      });
      if (r.doc) docRef.current = r.doc.id;
      if (r.queued) queuedRef.current = true;
      if (!multi && r.doc) {
        onCaptured(r.doc.id);
        return;
      }
      // 複数枚、または送信待ちのときは、そのまま次の撮影へ
      setCount((n) => n + 1);
      s.armed = false;
      s.captured = cs ?? s.last;
      s.ref = null;
      s.since = 0;
      s.peaks = [];
      s.cands = [];
      s.gen++;
      s.busy = false;
      setBusy(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      s.busy = false;
      setBusy(false);
    }
  };

  const finish = () => {
    if (multi && docRef.current && !queuedRef.current) onCaptured(docRef.current);
    else onClose();
  };

  const handle = (det: Detection, frame: HTMLCanvasElement) => {
    const s = st.current;
    const now = performance.now();
    const cs = det.corners;
    setCorners(cs);
    s.last = cs;
    if (!cs) {
      s.gone ||= now;
      if (now - s.gone >= REARM_GONE_MS) s.armed = true;
      s.ref = null;
      s.cands = [];
      setProgress(0);
      setStatus("idle");
      return;
    }
    s.gone = 0;
    if (s.captured && maxDelta(cs, s.captured) > REARM_MOVE) s.armed = true;
    if (!s.ref || maxDelta(cs, s.ref) > MOVE_TOL) {
      s.ref = cs;
      s.since = now;
    }
    s.peaks = [...s.peaks.filter((p) => now - p.t < 3000), { t: now, s: det.sharpness }];
    const peak = Math.max(...s.peaks.map((p) => p.s));
    const blurry = det.sharpness < FOCUS_RATIO * peak;
    if (blurry) s.since = now; // ピントが合うまで待つ
    const frac = Math.min(1, (now - s.since) / STABLE_MS);
    // 紙を外さなくても、中身が撮影済みと違えば(ページをめくった)次を撮れる
    const sig = signature(frame, cs);
    const turned = !!(s.captured && s.sig && sig && sigDiff(sig, s.sig) > CHANGE_T);
    const auto = cfg.current.auto && (s.armed || turned);
    setProgress(auto ? frac : 0);
    setStatus(!auto ? "idle" : blurry ? "blur" : "ok");
    if (!auto) {
      s.cands = [];
      return;
    }
    if (!blurry && frac >= CANDIDATE_FROM && !s.grabbing && s.cands.length < CANDIDATES) {
      s.grabbing = true;
      const gen = s.gen;
      void grab()
        .then((blob) => blob && gen === s.gen && s.cands.push({ blob, s: det.sharpness, cs }))
        .finally(() => (s.grabbing = false));
    }
    if (frac >= 1) {
      const best = s.cands.reduce<(typeof s.cands)[number] | null>((a, c) => (!a || c.s > a.s ? c : a), null);
      s.armed = false;
      s.captured = best?.cs ?? cs;
      s.sig = sig ?? s.sig;
      void capture(best?.cs ?? cs, best?.blob);
    }
  };

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let stream: MediaStream | undefined;

    const detectFrame = async (w: HTMLCanvasElement): Promise<Detection> => {
      if (cfg.current.detect === "device") return detectWithCv(await loadCv(), w);
      const blob = await new Promise<Blob | null>((r) => w.toBlob(r, "image/jpeg", 0.7));
      return blob ? api.detect(blob) : { corners: null, sharpness: 0 };
    };

    const tick = async () => {
      if (stopped) return;
      const v = video.current;
      if (v && v.videoWidth && !st.current.busy) {
        const k = 480 / Math.max(v.videoWidth, v.videoHeight);
        const w = work.current;
        w.width = Math.round(v.videoWidth * k);
        w.height = Math.round(v.videoHeight * k);
        w.getContext("2d")!.drawImage(v, 0, 0, w.width, w.height);
        try {
          const det = await detectFrame(w);
          if (!stopped) handle(det, w);
        } catch {
          // 一時的な失敗は次の周期で再試行する
        }
      }
      if (!stopped) timer = window.setTimeout(tick, TICK_MS);
    };

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError(t("camera_error"));
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } },
          audio: false,
        });
        if (stopped) return stream.getTracks().forEach((t) => t.stop());
        const v = video.current!;
        v.srcObject = stream;
        await v.play();
        setRatio(v.videoWidth / v.videoHeight);
        tick();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    })();

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="camera">
      <div className="stage" style={{ aspectRatio: String(ratio), width: `min(100%, calc((100dvh - 150px) * ${ratio}))` }}>
        <video ref={video} playsInline muted autoPlay />
        {corners && (
          <svg viewBox="0 0 1 1" preserveAspectRatio="none">
            <polygon points={corners.map((p) => p.join(",")).join(" ")} className={status === "idle" ? "" : status} />
          </svg>
        )}
        {flash && <div className="flash" />}
      </div>
      {error && <div className="error">{error}</div>}
      <div className="controls">
        <button onClick={count > 0 ? finish : onClose} title={t("close")} aria-label={t("close")}>
          <Icon name="x" />
        </button>
        {count > 0 && (
          <button className="primary" onClick={finish} title={t("save")} aria-label={t("save")}>
            <Icon name="check" /> {count}
          </button>
        )}
        <div className={`shutter-wrap ${status}`}>
          <svg viewBox="0 0 80 80" aria-hidden="true">
            <circle cx="40" cy="40" r="36" className="track" />
            <circle cx="40" cy="40" r="36" className="ring" strokeDasharray={`${progress * 226} 226`} transform="rotate(-90 40 40)" />
          </svg>
          <button className="shutter" disabled={busy} onClick={() => capture(st.current.last)} aria-label={t("shutter")} />
        </div>
        <select value={folder ?? ""} onChange={(e) => onFolder(e.target.value === "" ? null : Number(e.target.value))}>
          <option value="">/</option>
          {dirs.map(({ dir, depth }) => (
            <option key={dir.id} value={dir.id}>
              {"  ".repeat(depth)}
              {dir.name}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
