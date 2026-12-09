import React, { useEffect, useState } from "react";
import {
  activateProvider,
  createProvider,
  deleteProvider,
  fetchProviders,
  newProviderDraft,
  presetOf,
  PROVIDER_PRESETS,
  testProvider,
  testProviderDraft,
  updateProvider,
  validateProvider,
  type ProviderConfig,
  type ProviderRegistry,
  type ProviderVendor,
} from "../config/modelProviders";

type TestState =
  | { status: "idle" }
  | { status: "testing" }
  | { status: "done"; ok: boolean; message: string; durationMs?: number };

type EditableProvider = Omit<ProviderConfig, "id" | "createdAt" | "updatedAt">;

interface EditorState {
  mode: "create" | "edit";
  id?: string;
  draft: EditableProvider;
}

function Field({
  label,
  error,
  children,
}: {
  label: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="oaix-field">
      <span>{label}</span>
      {children}
      {error && <em>{error}</em>}
    </label>
  );
}

function hostOf(baseURL: string): string {
  try {
    return new URL(baseURL).host;
  } catch {
    return baseURL || "尚未填写地址";
  }
}

export default function ModelServices() {
  const [registry, setRegistry] = useState<ProviderRegistry>({ providers: [], activeId: "" });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busyId, setBusyId] = useState("");
  const [deleteId, setDeleteId] = useState("");
  const [tests, setTests] = useState<Record<string, TestState>>({});
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [errors, setErrors] = useState<Partial<Record<keyof EditableProvider, string>>>({});
  const [saving, setSaving] = useState(false);
  const [modalTest, setModalTest] = useState<TestState>({ status: "idle" });

  const active = registry.providers.find((provider) => provider.id === registry.activeId) ?? null;

  async function refresh() {
    setLoading(true);
    setError("");
    try {
      setRegistry(await fetchProviders());
    } catch (err) {
      setError(err instanceof Error ? err.message : "无法读取模型服务配置");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  function openCreate() {
    setEditor({ mode: "create", draft: newProviderDraft("openai") });
    setErrors({});
    setModalTest({ status: "idle" });
  }

  function openEdit(provider: ProviderConfig) {
    const { id, createdAt, updatedAt, ...draft } = provider;
    void id;
    void createdAt;
    void updatedAt;
    setEditor({ mode: "edit", id: provider.id, draft });
    setErrors({});
    setModalTest({ status: "idle" });
  }

  function closeEditor() {
    if (saving) return;
    setEditor(null);
    setErrors({});
  }

  function updateDraft<K extends keyof EditableProvider>(key: K, value: EditableProvider[K]) {
    setEditor((prev) => (prev ? { ...prev, draft: { ...prev.draft, [key]: value } } : prev));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  }

  function chooseVendor(vendor: ProviderVendor) {
    const blank = newProviderDraft(vendor);
    setEditor((prev) =>
      prev
        ? {
            ...prev,
            draft: {
              ...prev.draft,
              vendor,
              name: blank.name,
              protocol: blank.protocol,
              baseURL: blank.baseURL,
              model: blank.model,
              apiKey: vendor === "ollama" ? "" : prev.draft.apiKey,
            },
          }
        : prev
    );
    setErrors({});
    setModalTest({ status: "idle" });
  }

  async function handleTest(provider: ProviderConfig) {
    setBusyId(provider.id);
    setTests((prev) => ({ ...prev, [provider.id]: { status: "testing" } }));
    const result = await testProvider(provider.id);
    setTests((prev) => ({ ...prev, [provider.id]: { status: "done", ...result } }));
    setBusyId("");
  }

  async function handleActivate(provider: ProviderConfig) {
    if (provider.id === registry.activeId) return;
    setBusyId(provider.id);
    try {
      const next = await activateProvider(provider.id);
      setRegistry(next);
      window.dispatchEvent(new Event("oaix:model-config"));
      setNotice(`已切换到「${provider.name}」`);
      setDeleteId("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "切换失败");
    } finally {
      setBusyId("");
    }
  }

  async function handleDelete(provider: ProviderConfig) {
    setBusyId(provider.id);
    try {
      const next = await deleteProvider(provider.id);
      setRegistry(next);
      window.dispatchEvent(new Event("oaix:model-config"));
      setDeleteId("");
      const nextActive = next.providers.find((item) => item.id === next.activeId);
      setNotice(
        next.providers.length === 0
          ? "已删除最后一个模型服务，请添加一个新的服务再开始对话"
          : nextActive
            ? `已删除「${provider.name}」，当前使用「${nextActive.name}」`
            : `已删除「${provider.name}」`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setBusyId("");
    }
  }

  async function handleModalTest() {
    if (!editor) return;
    const fieldErrors = validateProvider(editor.draft);
    setErrors(fieldErrors);
    if (Object.keys(fieldErrors).length) return;
    setModalTest({ status: "testing" });
    const result = await testProviderDraft({
      ...editor.draft,
      id: editor.mode === "edit" ? editor.id : undefined,
    });
    setModalTest({ status: "done", ...result });
  }

  async function handleSave() {
    if (!editor) return;
    const fieldErrors = validateProvider(editor.draft);
    setErrors(fieldErrors);
    if (Object.keys(fieldErrors).length) return;

    setSaving(true);
    setError("");
    try {
      let created: ProviderConfig | null = null;
      if (editor.mode === "create") {
        created = await createProvider(editor.draft);
      } else if (editor.id) {
        await updateProvider(editor.id, editor.draft);
      }
      let next = await fetchProviders();
      if (created && !next.activeId) {
        next = await activateProvider(created.id);
      }
      setRegistry(next);
      window.dispatchEvent(new Event("oaix:model-config"));
      setEditor(null);
      setNotice(created ? `已添加「${created.name}」` : "模型服务已保存");
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  const preset = editor ? presetOf(editor.draft.vendor) : null;

  return (
    <>
      <div className="oaix-settings-section-head oaix-provider-head-actions">
        <div>
          <h2>模型服务</h2>
          <p>可以添加多个服务实例，同一个供应商也能建多份；密钥只保存在本机。</p>
        </div>
        <div className="oaix-provider-head-right">
          {notice && <span className="oaix-provider-notice">{notice}</span>}
          <span className="oaix-settings-badge">
            {registry.providers.length} 个服务 · {active ? 1 : 0} 个使用中
          </span>
          <button type="button" className="oaix-settings-btn primary" onClick={openCreate}>
            ＋ 添加服务
          </button>
        </div>
      </div>

      {error && <div className="oaix-settings-banner">{error}</div>}

      {loading ? (
        <div className="oaix-provider-empty">正在读取模型服务…</div>
      ) : registry.providers.length === 0 ? (
        <div className="oaix-provider-empty">
          <b>还没有模型服务</b>
          <span>添加一个 Ollama 本地服务，或填入 OpenAI 兼容 / Anthropic 服务地址。</span>
          <button type="button" className="oaix-settings-btn primary" onClick={openCreate}>
            添加第一个服务
          </button>
        </div>
      ) : (
        <div className="oaix-provider-grid">
          {registry.providers.map((provider) => {
            const providerPreset = presetOf(provider.vendor);
            const isActive = provider.id === registry.activeId;
            const result = tests[provider.id];
            const isBusy = busyId === provider.id;
            return (
              <div
                key={provider.id}
                className={`oaix-provider${isActive ? " is-active" : ""}${
                  deleteId === provider.id ? " is-confirming" : ""
                }`}
              >
                <div className="oaix-provider-head">
                  <span className={`oaix-provider-mono ${providerPreset.tone}`}>
                    {providerPreset.mono}
                  </span>
                  <div>
                    <b>{provider.name}</b>
                    <span>{providerPreset.desc}</span>
                  </div>
                  <span className={`oaix-provider-status${isActive ? " on" : ""}`}>
                    {isActive ? "当前使用" : "未启用"}
                  </span>
                </div>

                <div className="oaix-provider-meta">
                  <span>{provider.model}</span>
                  <span>{hostOf(provider.baseURL)}</span>
                </div>

                <div className="oaix-provider-foot">
                  <span className="oaix-provider-vendor">
                    {provider.vendor === "custom" ? "自定义" : providerPreset.name}
                  </span>
                  {deleteId === provider.id ? (
                    <div className="oaix-provider-confirm">
                      <span>删除后不可恢复</span>
                      <button
                        type="button"
                        className="oaix-settings-link danger"
                        disabled={isBusy}
                        onClick={() => handleDelete(provider)}
                      >
                        确认删除
                      </button>
                      <button
                        type="button"
                        className="oaix-settings-link"
                        onClick={() => setDeleteId("")}
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <div className="oaix-provider-actions">
                      <button
                        type="button"
                        className="oaix-settings-link"
                        disabled={isBusy || result?.status === "testing"}
                        onClick={() => handleTest(provider)}
                      >
                        {result?.status === "testing" ? "测试中…" : "测试"}
                      </button>
                      <button
                        type="button"
                        className="oaix-settings-link"
                        onClick={() => openEdit(provider)}
                      >
                        编辑
                      </button>
                      {!isActive && (
                        <button
                          type="button"
                          className="oaix-settings-link"
                          disabled={isBusy}
                          onClick={() => handleActivate(provider)}
                        >
                          设为当前
                        </button>
                      )}
                      <button
                        type="button"
                        className="oaix-settings-link danger"
                        onClick={() => setDeleteId(provider.id)}
                      >
                        删除
                      </button>
                    </div>
                  )}
                </div>

                {result?.status === "done" && (
                  <div className={`oaix-provider-result ${result.ok ? "ok" : "fail"}`}>
                    {result.ok ? "连接正常" : result.message}
                    {typeof result.durationMs === "number" && `（${result.durationMs}ms）`}
                  </div>
                )}
                {provider.vendor === "anthropic" && provider.protocol === "anthropic" && (
                  <div className="oaix-provider-note">
                    Anthropic Messages 协议（/messages）
                  </div>
                )}
                {provider.vendor === "anthropic" && provider.protocol === "openai" && (
                  <div className="oaix-provider-note">按 OpenAI 兼容协议调用</div>
                )}
                {provider.vendor === "custom" && !provider.baseURL && (
                  <div className="oaix-provider-note">还没有填写服务地址</div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {editor && (
        <div className="oaix-provider-modal-backdrop" onClick={closeEditor}>
          <div className="oaix-provider-modal" onClick={(event) => event.stopPropagation()}>
            <div className="oaix-provider-modal-head">
              <div>
                <h2>{editor.mode === "create" ? "添加模型服务" : "编辑模型服务"}</h2>
                <p>选择供应商预设，或直接填写服务地址与模型名。</p>
              </div>
              <button type="button" className="oaix-provider-modal-close" onClick={closeEditor}>
                ×
              </button>
            </div>

            <div className="oaix-provider-modal-body">
              <div className="oaix-provider-modal-top">
                <Field label="供应商">
                  <select
                    value={editor.draft.vendor}
                    onChange={(event) => chooseVendor(event.target.value as ProviderVendor)}
                  >
                    {PROVIDER_PRESETS.map((item) => (
                      <option key={item.vendor} value={item.vendor}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="服务名称" error={errors.name}>
                  <input
                    value={editor.draft.name}
                    onChange={(event) => updateDraft("name", event.target.value)}
                  />
                </Field>
              </div>

              {preset?.note && <div className="oaix-provider-modal-note">{preset.note}</div>}

              <div className="oaix-model-grid">
                <Field label="接口协议">
                  <select
                    value={editor.draft.protocol}
                    onChange={(event) =>
                      updateDraft("protocol", event.target.value as ProviderConfig["protocol"])
                    }
                  >
                    <option value="openai">OpenAI 兼容 · /chat/completions</option>
                    <option value="anthropic">Anthropic Messages · /messages</option>
                  </select>
                </Field>
                <Field label="服务地址 baseURL" error={errors.baseURL}>
                  <input
                    value={editor.draft.baseURL}
                    placeholder="https://example.com/v1"
                    onChange={(event) => updateDraft("baseURL", event.target.value)}
                  />
                </Field>
                <Field label="模型名" error={errors.model}>
                  <input
                    value={editor.draft.model}
                    placeholder="model-name"
                    onChange={(event) => updateDraft("model", event.target.value)}
                  />
                </Field>
                <Field label="API Key">
                  <input
                    type="password"
                    value={editor.draft.apiKey}
                    placeholder={preset?.keyHint ?? "sk-..."}
                    onChange={(event) => updateDraft("apiKey", event.target.value)}
                  />
                </Field>
                <Field label="温度 temperature" error={errors.temperature}>
                  <input
                    type="number"
                    step="0.1"
                    min={0}
                    max={2}
                    value={editor.draft.temperature}
                    onChange={(event) => updateDraft("temperature", Number(event.target.value))}
                  />
                </Field>
                <Field label="topP" error={errors.topP}>
                  <input
                    type="number"
                    step="0.05"
                    min={0.01}
                    max={1}
                    value={editor.draft.topP}
                    onChange={(event) => updateDraft("topP", Number(event.target.value))}
                  />
                </Field>
                <Field label="最大 token" error={errors.maxTokens}>
                  <input
                    type="number"
                    min={1}
                    value={editor.draft.maxTokens}
                    onChange={(event) => updateDraft("maxTokens", Number(event.target.value))}
                  />
                </Field>
                <Field label="超时（毫秒）" error={errors.timeoutMs}>
                  <input
                    type="number"
                    min={1000}
                    step={1000}
                    value={editor.draft.timeoutMs}
                    onChange={(event) => updateDraft("timeoutMs", Number(event.target.value))}
                  />
                </Field>
              </div>

              <Field label="系统提示词">
                <textarea
                  rows={4}
                  value={editor.draft.systemPrompt}
                  onChange={(event) => updateDraft("systemPrompt", event.target.value)}
                />
              </Field>

              {modalTest.status === "done" && (
                <p className={`oaix-settings-test ${modalTest.ok ? "ok" : "fail"}`}>
                  {modalTest.ok ? "连接正常" : modalTest.message}
                  {typeof modalTest.durationMs === "number" && `（${modalTest.durationMs}ms）`}
                </p>
              )}
            </div>

            <div className="oaix-provider-modal-foot">
              <button type="button" className="oaix-settings-btn" onClick={closeEditor} disabled={saving}>
                取消
              </button>
              <button
                type="button"
                className="oaix-settings-btn"
                onClick={handleModalTest}
                disabled={modalTest.status === "testing" || saving}
              >
                {modalTest.status === "testing" ? "测试中…" : "测试连接"}
              </button>
              <button
                type="button"
                className="oaix-settings-btn primary"
                onClick={handleSave}
                disabled={saving}
              >
                {saving ? "保存中…" : editor.mode === "create" ? "添加服务" : "保存修改"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
