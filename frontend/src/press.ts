import { useRef } from "react";

/** 右クリック(PC)と長押し(スマホ、約0.5秒)でメニューを開くためのイベントをまとめる。 */
export function useLongPress() {
  const st = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null);

  const cancel = () => {
    if (st.current) clearTimeout(st.current.timer);
  };

  const bind = (open: (x: number, y: number) => void, stop = false) => ({
    onPointerDown: (e: React.PointerEvent) => {
      if (stop) e.stopPropagation();
      if (e.pointerType === "mouse") return;
      cancel();
      const s = { timer: 0, x: e.clientX, y: e.clientY, fired: false };
      s.timer = window.setTimeout(() => {
        s.fired = true;
        open(s.x, s.y);
      }, 500);
      st.current = s;
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (stop) e.stopPropagation();
      const s = st.current;
      if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 10) cancel();
    },
    onPointerUp: (e: React.PointerEvent) => {
      if (stop) e.stopPropagation();
      cancel();
    },
    onPointerCancel: cancel,
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      if (stop) e.stopPropagation();
      cancel();
      if (st.current) st.current.fired = false;
      open(e.clientX, e.clientY);
    },
  });

  /** クリック時に呼ぶ。長押しの直後のクリックなら false を返して打ち消す。 */
  const clicked = () => {
    if (st.current?.fired) {
      st.current.fired = false;
      return false;
    }
    return true;
  };

  return { bind, clicked };
}
