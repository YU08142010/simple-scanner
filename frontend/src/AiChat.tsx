import { useEffect, useRef, useState } from "react";
import { AiPlanItem, AiResult, api } from "./api";
import Icon from "./Icon";
import { currentLang, t } from "./i18n";

type Item =
  | { kind: "user" | "ai" | "error"; text: string }
  | { kind: "plan"; id: number; plan: AiPlanItem[]; state: "wait" | "running" | "done" | "cancelled"; results?: AiResult[] };

const notRun = (plan: AiPlanItem[]) =>
  `The user did not approve. Nothing was run:\n${plan.map((p) => `- ${p.label}`).join("\n")}`;

/**
 * AI チャット。閉じても会話は残る(ページを読み込み直すと消える)。
 * history はサーバーが作った会話そのもので、毎回そのまま送り返すことで前後関係が伝わる。
 */
export default function AiChat(props: { open: boolean; onClose: () => void; onChanged: () => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const history = useRef<unknown[]>([]);
  const notes = useRef<string[]>([]); // 確認画面の結果。次の依頼と一緒に AI へ伝える
  const chat = useRef(0); // 「新しい会話」の前に送った依頼の返事は捨てる
  const nextId = useRef(1);
  const end = useRef<HTMLDivElement>(null);

  // 新しい発言が見えるようにする(scrollIntoView の戻り値を useEffect に返さない)
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
  }, [items, busy, props.open]);

  if (!props.open) return null;

  const setPlan = (id: number, patch: { state: "running" | "done" | "cancelled"; results?: AiResult[] }) =>
    setItems((cur) => cur.map((i) => (i.kind === "plan" && i.id === id ? { ...i, ...patch } : i)));

  const cancel = (id: number, plan: AiPlanItem[]) => {
    notes.current.push(notRun(plan));
    setPlan(id, { state: "cancelled" });
  };

  const approve = async (id: number, plan: AiPlanItem[]) => {
    setPlan(id, { state: "running" });
    try {
      const r = await api.aiExecute(plan);
      notes.current.push(r.note);
      setPlan(id, { state: "done", results: r.results });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      notes.current.push(`The user approved, but running failed: ${msg}. Check the current state before retrying.`);
      setPlan(id, { state: "done" });
      setItems((cur) => [...cur, { kind: "error", text: msg }]);
    }
    props.onChanged();
  };

  const send = async () => {
    const message = text.trim();
    if (!message || busy) return;
    // 確認を待っている提案があるまま次を送ったら、承認しなかったことにする
    for (const i of items) if (i.kind === "plan" && i.state === "wait") cancel(i.id, i.plan);
    const mine = chat.current;
    const sentNotes = notes.current.length;
    setItems((cur) => [...cur, { kind: "user", text: message }]);
    setText("");
    setBusy(true);
    try {
      const r = await api.aiChat(message, history.current, notes.current.join("\n\n"), currentLang());
      if (chat.current !== mine) return;
      history.current = r.history;
      notes.current = notes.current.slice(sentNotes);
      setItems((cur) => [
        ...cur,
        ...(r.text ? [{ kind: "ai", text: r.text } as Item] : []),
        ...(r.plan.length ? [{ kind: "plan", id: nextId.current++, plan: r.plan, state: "wait" } as Item] : []),
      ]);
    } catch (e) {
      if (chat.current !== mine) return;
      setItems((cur) => [...cur, { kind: "error", text: e instanceof Error ? e.message : String(e) }]);
      setText(message); // もう一度送れるように戻す
    } finally {
      if (chat.current === mine) setBusy(false);
    }
  };

  const reset = () => {
    chat.current++;
    history.current = [];
    notes.current = [];
    setItems([]);
    setBusy(false);
  };

  const running = items.some((i) => i.kind === "plan" && i.state === "running");

  return (
    <div className="ai-chat" role="dialog" aria-label={t("ai")}>
      <div className="ai-head">
        <button onClick={props.onClose} title={t("close")} aria-label={t("close")}><Icon name="x" /></button>
        <h2>{t("ai")}</h2>
        <button onClick={reset} disabled={running || items.length === 0} title={t("new_chat")} aria-label={t("new_chat")}>
          <Icon name="plus" />
        </button>
      </div>

      <div className="ai-log">
        {items.map((i, n) =>
          i.kind === "plan" ? (
            <div key={n} className="ai-plan">
              <p>{t("ai_plan")}</p>
              <ol>
                {i.plan.map((p, k) => {
                  const r = i.results?.[k];
                  return (
                    <li key={k} className={r?.status ?? ""}>
                      <span>{p.label}</span>
                      {r?.status === "done" && <Icon name="check" size={16} />}
                      {r?.status === "failed" && <small>{t("ai_error")(r.error)}</small>}
                      {r?.status === "skipped" && <small>{t("ai_skipped")}</small>}
                    </li>
                  );
                })}
              </ol>
              {i.state === "wait" && (
                <div className="dialog-actions">
                  <button onClick={() => cancel(i.id, i.plan)}><Icon name="x" /> {t("cancel")}</button>
                  <button className="primary" onClick={() => approve(i.id, i.plan)} disabled={busy}>
                    <Icon name="check" /> {t("ai_run")}
                  </button>
                </div>
              )}
              {i.state === "running" && <div className="ai-wait"><span /><span /><span /></div>}
              {i.state === "cancelled" && <small className="muted">{t("ai_cancelled")}</small>}
            </div>
          ) : (
            <div key={n} className={i.kind === "error" ? "error" : `ai-msg ${i.kind}`}>{i.text}</div>
          ),
        )}
        {busy && <div className="ai-wait" aria-label="…"><span /><span /><span /></div>}
        <div ref={end} />
      </div>

      <form className="ai-input" onSubmit={(e) => (e.preventDefault(), send())}>
        <textarea
          value={text}
          rows={2}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // PCは Enter で送信(Shift+Enter で改行)。日本語の変換中の Enter は無視する
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && matchMedia("(pointer: fine)").matches) {
              e.preventDefault();
              send();
            }
          }}
          placeholder={t("ai_input")}
          aria-label={t("ai_input")}
          autoFocus
        />
        <button type="submit" className="primary" disabled={busy || running || !text.trim()} title={t("send")} aria-label={t("send")}>
          <Icon name="send" />
        </button>
      </form>
    </div>
  );
}
