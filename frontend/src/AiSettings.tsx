import { useEffect, useState } from "react";
import { AiConfig, AiProvider, api } from "./api";
import { ask } from "./Confirm";
import Icon from "./Icon";
import { t } from "./i18n";

const NAMES: Record<AiProvider, string> = { claude: "Claude", openai: "ChatGPT", gemini: "Gemini" };

/** 設定画面の「AI」グループ。キーはサーバーに保存する。 */
export default function AiSettings(props: { onChange: (c: AiConfig) => void }) {
  const [config, setConfig] = useState<AiConfig | null>(null);
  const [input, setInput] = useState("");
  const [shown, setShown] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const apply = (c: AiConfig) => {
    setConfig(c);
    props.onChange(c);
  };
  const run = async (fn: () => Promise<void>) => {
    try {
      setError("");
      setBusy(true);
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    run(async () => apply(await api.aiConfig()));
  }, []);

  // 設定を開いたときとサービスを切り替えたときに、モデル一覧を裏で取り直す(新しいモデルに対応するため)
  const refreshFor = config?.enabled && config.keys[config.provider] ? config.provider : null;
  useEffect(() => {
    if (refreshFor) api.aiRefreshModels().then(apply).catch(() => {});
  }, [refreshFor]);

  if (!config) return null;
  const provider = config.provider;
  const saved = config.keys[provider];

  const pick = (p: AiProvider) => {
    setInput("");
    setShown(null);
    run(async () => apply(await api.aiPatch({ provider: p })));
  };
  const verify = () =>
    run(async () => {
      apply(await api.aiSetKey(provider, input));
      setInput("");
    });
  const reveal = () =>
    run(async () => setShown(shown === null ? (await api.aiKey(provider)).key : null));
  const remove = async () => {
    if (!(await ask(t("q_delete_key")(NAMES[provider])))) return;
    setShown(null);
    run(async () => apply(await api.aiDeleteKey(provider)));
  };

  return (
    <section>
      <h3>{t("ai")}</h3>
      <div className="group">
        <label className="srow">
          <span>{t("ai_enable")}</span>
          <input
            type="checkbox"
            className="switch"
            checked={config.enabled}
            onChange={(e) => run(async () => apply(await api.aiPatch({ enabled: e.target.checked })))}
          />
        </label>
        {config.enabled && (
          <>
            <div className="srow">
              <div className="seg">
                {(Object.keys(NAMES) as AiProvider[]).map((p) => (
                  <button key={p} className={p === provider ? "on" : ""} onClick={() => pick(p)} disabled={busy}>
                    {NAMES[p]}
                  </button>
                ))}
              </div>
            </div>
            {saved ? (
              <>
                <div className="srow">
                  <code className="ai-key">{shown ?? "••••••••••••••••"}</code>
                  <span className="actions">
                    <button onClick={reveal} title={t(shown === null ? "show_key" : "hide_key")} aria-label={t(shown === null ? "show_key" : "hide_key")}>
                      <Icon name={shown === null ? "eye" : "eyeoff"} />
                    </button>
                    <button className="danger" onClick={remove} title={t("del")} aria-label={t("del")}>
                      <Icon name="trash" />
                    </button>
                  </span>
                </div>
                <label className="srow">
                  <span>{t("model")}</span>
                  <select value={config.model} onChange={(e) => run(async () => apply(await api.aiPatch({ model: e.target.value })))}>
                    {config.models.map((m) => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </select>
                </label>
                <div className="srow">
                  <span>{t("ai_pages")}</span>
                  <div className="seg">
                    {[1, 3, 5, 10, 0].map((n) => (
                      <button key={n} className={n === config.pages ? "on" : ""} onClick={() => run(async () => apply(await api.aiPatch({ pages: n })))} disabled={busy}>
                        {n || t("ai_all_pages")}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <form className="srow" onSubmit={(e) => (e.preventDefault(), input.trim() && verify())}>
                <input
                  className="ai-key-input"
                  type="password"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  placeholder={t("api_key")}
                  aria-label={t("api_key")}
                  autoComplete="off"
                />
                <button type="submit" className="primary" disabled={busy || !input.trim()}>
                  {busy ? "…" : t("verify")}
                </button>
              </form>
            )}
          </>
        )}
      </div>
      {error && <div className="error">{error}</div>}
    </section>
  );
}
