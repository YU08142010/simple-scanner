import { advanceOutline, captureCorners, outlineTarget } from "./paperOutline";
import { flowFrame } from "./opticalFlow";
import { nextTick, maxDelta, PaperTracker, PageTurn, retryCapture } from "./paperTracker";
import Icon from "./Icon";
import { submit } from "./queue";
import { t } from "./i18n";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { Detection, Pt, detectWithCv, loadCv } from "./detect";
import { Settings, strength } from "./settings";

const REARM_GONE_MS = 800; // 紙が見えなくなってから、次の自動撮影を許可するまでの時間
const REARM_MOVE = 0.08; // 撮影済みの位置から動いたら、次の自動撮影を許可する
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

type Flat = { dir: { id: number; name: string }; depth: number };


const stamp = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

function PaperOutline({ corners, status }: { corners: Pt[]; status: string }) {
  const polygon = useRef<SVGPolygonElement>(null);
  const displayed = useRef(corners);
  const target = useRef(corners);
  useLayoutEffect(() => {
    const node = polygon.current!;
    target.current = outlineTarget(target.current, corners);
    let last = performance.now();
    let id = 0;
    const draw = (now: number) => {
      displayed.current = advanceOutline(displayed.current, target.current, Math.max(0, now - last));
      node.setAttribute("points", displayed.current.map((p) => p.join(",")).join(" "));
      last = now;
      if (displayed.current !== target.current) id = requestAnimationFrame(draw);
    };
    draw(last);
    return () => cancelAnimationFrame(id);
  }, [corners]);
  return (
    <svg viewBox="0 0 1 1" preserveAspectRatio="none">
      <polygon ref={polygon} className={status === "idle" ? "" : status} />
    </svg>
  );
}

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
  const flowCanvas = useMemo(() => document.createElement("canvas"), []);
  const work = useMemo(() => document.createElement("canvas"), []);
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
    tracker: new PaperTracker(),
    gone: 0,
    armed: props.armed,
    captured: null as Pt[] | null,
    busy: false,
    last: null as Pt[] | null,
    turn: new PageTurn(),
    retryAfter: 0,
    cands: [] as { blob: Blob; s: number; cs: Pt[] }[], // 撮影前に溜めた、ピントの合った候補
    grabbing: false,
    gen: 0,
  });
  const [status, setStatus] = useState<"idle" | "ok" | "blur">("idle");
  const [flash, setFlash] = useState(false);

  const snapshot = (c = document.createElement("canvas")) => {
    const v = video.current;
    if (!v || !v.videoWidth) return null;
    if (c.width !== v.videoWidth) c.width = v.videoWidth;
    if (c.height !== v.videoHeight) c.height = v.videoHeight;
    c.getContext("2d")!.drawImage(v, 0, 0);
    return c;
  };

  const grab = async (c = snapshot()) => {
    if (!c) return null;
    return new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", 0.92));
  };

  const preview = (full: HTMLCanvasElement, w: HTMLCanvasElement) => {
    const k = Math.min(1, 800 / Math.max(full.width, full.height));
    const width = Math.round(full.width * k), height = Math.round(full.height * k);
    if (w.width !== width) w.width = width;
    if (w.height !== height) w.height = height;
    w.getContext("2d")!.drawImage(full, 0, 0, width, height);
  };

  const detectFrame = async (w: HTMLCanvasElement): Promise<Detection> => {
    if (cfg.current.detect === "device") return detectWithCv(await loadCv(), w);
    const blob = await new Promise<Blob | null>((r) => w.toBlob(r, "image/jpeg", 0.7));
    return blob ? api.detect(blob) : { corners: null, sharpness: 0 };
  };
  const capture = async (cs: Pt[] | null, pre?: Blob, full?: HTMLCanvasElement) => {
    const v = video.current;
    const s = st.current;
    if (!v || !v.videoWidth || s.busy) return;
    let capturedSig = cs ? signature(work, cs) : null;
    const targetFolder = folderRef.current;
    s.busy = true;
    setBusy(true);
    try {
      // 手動シャッターも直前のプレビューの座標を流用せず、保存する画像で検出する。
      const manual = !full && !pre;
      if (manual) full = snapshot() ?? undefined;
      if (!full && !pre) throw new Error("capture failed");
      const blob = pre ?? (await grab(full));
      if (!blob) throw new Error("capture failed");
      setFlash(true);
      setTimeout(() => setFlash(false), 150);
      if (manual && full) {
        const frame = document.createElement("canvas");
        preview(full, frame);
        // 検出に失敗しても原本を送る。オフライン時は再送後にサーバーで検出する。
        cs = (await detectFrame(frame).catch(() => null))?.corners ?? null;
        capturedSig = cs ? signature(frame, cs) : null;
      }
      const r = await submit({
        file: blob,
        name: `${stamp()}.jpg`,
        directory_id: targetFolder,
        corners: cs,
        group: multi ? group.current : null,
        docId: docRef.current,
        ...strength(cfg.current),
      });
      setError("");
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
      s.turn = new PageTurn(capturedSig);
      s.tracker = new PaperTracker();
      s.cands = [];
      s.gen++;
      s.busy = false;
      setBusy(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      retryCapture(s, performance.now());
      setProgress(0);
      s.busy = false;
      setBusy(false);
    }
  };

  const finish = () => {
    if (multi && docRef.current && !queuedRef.current) onCaptured(docRef.current);
    else onClose();
  };

  const handle = (det: Detection, frame: HTMLCanvasElement, full: HTMLCanvasElement) => {
    const s = st.current;
    const now = performance.now();
    const gray = flowFrame(flowCanvas, frame);
    let tracked = s.tracker.update(det, now, gray);
    // ページ比較にも安定化した枠を使い、四隅の誤検出による待ち直しを避ける。
    const turn = det.corners && tracked.shown && !tracked.moving && s.captured
      ? s.turn.update(signature(frame, tracked.shown)) : null;
    if (turn?.changed) {
      s.tracker = new PaperTracker();
      tracked = s.tracker.update(det, now, gray);
    }
    const { shown, reset, moving, blurry, progress: frac } = tracked;
    const cs = det.corners && shown ? captureCorners(shown, det.corners) : null;
    setCorners(shown);
    if (reset || moving || turn?.changed || !cs) {
      s.gen++;
      s.cands = [];
    }
    s.last = cs;
    if (!cs) {
      s.gone ||= now;
      if (now - s.gone >= REARM_GONE_MS) s.armed = true;
      if (!shown) setProgress(0);
      setStatus("idle");
      return;
    }
    s.gone = 0;
    if (s.captured && maxDelta(cs, s.captured) > REARM_MOVE) s.armed = true;
    const auto = cfg.current.auto && now >= s.retryAfter && (s.armed || !!turn?.turned);
    setProgress(auto ? frac : 0);
    setStatus(!auto ? "idle" : blurry ? "blur" : "ok");
    if (!auto || moving) {
      s.cands = [];
      return;
    }
    if (frac < 1 && !blurry && frac >= CANDIDATE_FROM && !s.grabbing && s.cands.length < CANDIDATES) {
      s.grabbing = true;
      const gen = s.gen;
      void grab(full)
        .then((blob) => blob && gen === s.gen && s.cands.push({ blob, s: det.sharpness, cs }))
        .finally(() => (s.grabbing = false));
    }
    if (frac >= 1) {
      const best = s.cands.filter((c) => c.s >= det.sharpness).reduce<(typeof s.cands)[number] | null>((a, c) => (!a || c.s > a.s ? c : a), null);
      void capture(best?.cs ?? cs, best?.blob, full);
    }
  };

  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let stream: MediaStream | undefined;

    const buffer = document.createElement("canvas");
    const tick = async () => {
      if (stopped) return;
      const started = performance.now();
      const v = video.current;
      if (v && v.videoWidth && !st.current.busy) {
        // 判定の応答を待つ間に映像が動いても、検出したフレームそのものを保存する。
        const full = snapshot(buffer)!;
        const gen = st.current.gen;
        const w = work;
        preview(full, w);
        try {
          const det = await detectFrame(w);
          if (!stopped && !st.current.busy && gen === st.current.gen) handle(det, w, full);
        } catch {
          // 通信が途切れた間はゲージを進めず、古い枠を残し続けない。
          if (!stopped && !st.current.busy && gen === st.current.gen) {
            const s = st.current;
            const lost = s.tracker.update({ corners: null, sharpness: 0 }, performance.now());
            s.gen++;
            s.cands = [];
            s.last = null;
            s.gone = 0;
            setCorners(lost.shown);
            if (!lost.shown) setProgress(0);
            setStatus("idle");
          }
        }
      }
      if (!stopped) timer = window.setTimeout(tick, nextTick(performance.now() - started));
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
        {corners && <PaperOutline corners={corners} status={status} />}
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
          <button className="shutter" disabled={busy} onClick={() => capture(null)} aria-label={t("shutter")} />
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
