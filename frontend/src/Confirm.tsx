import { useEffect, useState } from "react";
import Icon from "./Icon";
import { t } from "./i18n";

type Req = { message: string; resolve: (ok: boolean) => void };
let show: ((r: Req) => void) | null = null;

/** ブラウザの confirm の代わりに、サイト内の確認画面を出す。 */
export const ask = (message: string) => new Promise<boolean>((resolve) => (show ? show({ message, resolve }) : resolve(false)));

export function ConfirmHost() {
  const [req, setReq] = useState<Req | null>(null);
  useEffect(() => {
    show = setReq;
    return () => {
      show = null;
    };
  }, []);
  if (!req) return null;
  const done = (ok: boolean) => {
    req.resolve(ok);
    setReq(null);
  };
  return (
    <div className="dialog-back" onClick={() => done(false)}>
      <div className="dialog" role="alertdialog" onClick={(e) => e.stopPropagation()}>
        <p>{req.message}</p>
        <div className="dialog-actions">
          <button onClick={() => done(false)} autoFocus>
            <Icon name="x" /> {t("cancel")}
          </button>
          <button className="danger" onClick={() => done(true)}>
            <Icon name="trash" /> {t("del")}
          </button>
        </div>
      </div>
    </div>
  );
}
