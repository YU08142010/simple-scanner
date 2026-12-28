import Icon from "./Icon";
import { t } from "./i18n";
import type { Doc } from "./api";

/** 期限の近さ: 過ぎている=over、7日以内=soon */
export function dueClass(due: string): string {
  const days = Math.ceil((new Date(due + "T00:00:00").getTime() - new Date().setHours(0, 0, 0, 0)) / 86400000);
  return days < 0 ? "over" : days <= 7 ? "soon" : "";
}

export type Notice = {
  key: string;
  icon: string;
  level: "over" | "soon" | ""; // ベルの点の色は、一番急ぐ知らせで決まる
  title: string;
  detail: string;
  docId: number | null; // 押すと開く書類
};

/** 知らせの一覧を作る。種類を増やすときは、ここに足す */
export function buildNotices(docs: Doc[], queued: number): Notice[] {
  const notices: Notice[] = docs
    .filter((d) => d.due_date)
    .sort((a, b) => a.due_date!.localeCompare(b.due_date!))
    .map((d) => ({
      key: `due-${d.id}`,
      icon: "clock",
      level: dueClass(d.due_date!) as Notice["level"],
      title: d.title,
      detail: `${t("due")} ${d.due_date}`,
      docId: d.id,
    }));
  if (queued) notices.unshift({
    key: "unsent", icon: "cloudoff", level: "soon", title: t("offline_n")(queued),
    detail: t("retry_upload"), docId: null,
  });
  return notices;
}

export default function Notices(props: { notices: Notice[]; onOpen: (n: Notice) => void; onClose: () => void }) {
  return (
    <>
      <div className="notice-backdrop" onClick={props.onClose} />
      <div className="notices" role="dialog" aria-label={t("notices")}>
        {props.notices.length === 0 && <p className="notice-empty">{t("no_notices")}</p>}
        {props.notices.map((n) => (
          <button key={n.key} className={`notice ${n.level}`} onClick={() => props.onOpen(n)}>
            <Icon name={n.icon} size={18} />
            <span className="notice-title">{n.title}</span>
            <small>{n.detail}</small>
          </button>
        ))}
      </div>
    </>
  );
}
