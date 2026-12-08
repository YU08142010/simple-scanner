import { useEffect, useState } from "react";
import Icon from "./Icon";
import { t } from "./i18n";

type Req = { message: string; input?: string; resolve: (v: boolean | string | null) => void };
let show: ((r: Req) => void) | null = null;

/** ブラウザの confirm の代わりに、サイト内の確認画面を出す。 */
export const ask = (message: string) =>
  new Promise<boolean>((resolve) => (show ? show({ message, resolve: (v) => resolve(v === true) }) : resolve(false)));

/** ブラウザの prompt の代わりに、サイト内の入力画面を出す。キャンセルは null。 */
export const askText = (label: string, initial = "") =>
  new Promise<string | null>((resolve) =>
    show ? show({ message: label, input: initial, resolve: (v) => resolve(typeof v === "string" ? v : null) }) : resolve(null),
  );

export function ConfirmHost() {
  const [req, setReq] = useState<Req | null>(null);
  const [text, setText] = useState("");
  useEffect(() => {
    show = (r) => {
      setText(r.input ?? "");
      setReq(r);
    };
    return () => {
      show = null;
    };
  }, []);
  if (!req) return null;
  const isInput = req.input !== undefined;
  const done = (ok: boolean) => {
    req.resolve(isInput ? (ok ? text.trim() : null) : ok);
    setReq(null);
  };
  return (
    <div className="dialog-back" onClick={() => done(false)}>
      <div className="dialog" role="alertdialog" onClick={(e) => e.stopPropagation()}>
        {isInput ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (text.trim()) done(true);
            }}
          >
            <label>
              {req.message}
              <input value={text} onChange={(e) => setText(e.target.value)} autoFocus onFocus={(e) => e.target.select()} />
            </label>
            <div className="dialog-actions">
              <button type="button" onClick={() => done(false)} title={t("cancel")} aria-label={t("cancel")}>
                <Icon name="x" /> {t("cancel")}
              </button>
              <button type="submit" className="primary" disabled={!text.trim()} title={t("save")} aria-label={t("save")}>
                <Icon name="check" /> {t("save")}
              </button>
            </div>
          </form>
        ) : (
          <>
            <p>{req.message}</p>
            <div className="dialog-actions">
              <button onClick={() => done(false)} autoFocus>
                <Icon name="x" /> {t("cancel")}
              </button>
              <button className="danger" onClick={() => done(true)}>
                <Icon name="trash" /> {t("del")}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
