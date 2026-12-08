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
  });

  const capture = async (cs: Pt[] | null) => {
    const v = video.current;
    const s = st.current;
    if (!v || !v.videoWidth || s.busy) return;
    s.busy = true;
    setBusy(true);
    try {
      const c = document.createElement("canvas");
      c.width = v.videoWidth;
      c.height = v.videoHeight;
      c.getContext("2d")!.drawImage(v, 0, 0);
      const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.92));
      if (!blob) throw new Error("capture failed");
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

  const handle = (det: Detection) => {
    const s = st.current;
    const now = performance.now();
    const cs = det.corners;
    setCorners(cs);
    s.last = cs;
    if (!cs) {
      s.gone ||= now;
      if (now - s.gone >= REARM_GONE_MS) s.armed = true;
      s.ref = null;
      setProgress(0);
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
    if (det.sharpness < FOCUS_RATIO * peak) s.since = now; // ピントが合うまで待つ
    const frac = Math.min(1, (now - s.since) / STABLE_MS);
    const auto = cfg.current.auto && s.armed;
    setProgress(auto ? frac : 0);
    if (auto && frac >= 1) {
      s.armed = false;
      s.captured = cs;
      void capture(cs);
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
          if (!stopped) handle(det);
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
            <polygon points={corners.map((p) => p.join(",")).join(" ")} className={progress > 0 ? "ok" : ""} />
          </svg>
        )}
      </div>
      {error && <div className="error">{error}</div>}
      <div className="progress">
        <div style={{ width: `${progress * 100}%` }} />
      </div>
      <div className="controls">
        <button onClick={count > 0 ? finish : onClose} title={t("close")} aria-label={t("close")}>
          <Icon name="x" />
        </button>
        {count > 0 && (
          <button className="primary" onClick={finish} title={t("save")} aria-label={t("save")}>
            <Icon name="check" /> {count}
          </button>
        )}
        <button className="shutter" disabled={busy} onClick={() => capture(st.current.last)} aria-label={t("shutter")} />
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
