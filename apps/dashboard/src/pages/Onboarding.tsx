import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RiCheckLine, RiCloseLine } from "@remixicon/react";
import { adminApi, gatewayUrl } from "@/lib/api";
import { patchConfig } from "@/lib/configPatch";
import { cx } from "@/utils/cx";
import { copy } from "@/lib/format";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Select, SelectItem } from "@/components/base/select/select";
import { ComboBox, ComboBoxItem } from "@/components/base/combobox/combobox";
import { toast } from "@/components/base/toast/toast";
import { Card, ErrorState, LoadingRows } from "@/components/ui/kit";
import { SecretDialog } from "./Keys";
import type { BackendModelOption, KeyInfo } from "@agent-router/schema";

const STEPS = ["Detect CLIs", "Primary model", "First API key", "Try it"];
const CLI_BACKENDS = ["claude-code", "codex"] as const;
type Choice = { backend: string; id: string };

function ModelChoice({ choice, backends, models, hint, onChange }: {
  choice: Choice;
  backends: readonly string[];
  models: BackendModelOption[];
  hint?: string;
  onChange: (choice: Choice) => void;
}) {
  const setId = (id: string) => onChange({ ...choice, id });
  return (
    <div>
      <div className="grid grid-cols-[160px_minmax(0,1fr)] items-end gap-3">
        <Select label="Backend" selectedKey={choice.backend} onSelectionChange={(key) => {
          if (typeof key === "string" && key !== choice.backend) onChange({ backend: key, id: "" });
        }} triggerClassName="w-full" popoverClassName="w-(--trigger-width)">
          {backends.map((backend) => <SelectItem key={backend} id={backend} textValue={backend}>{backend}</SelectItem>)}
        </Select>
        <ComboBox aria-label="Primary model ID" placeholder="Choose or enter a model ID" className="min-w-0"
          defaultItems={models} allowsCustomValue inputValue={choice.id}
          value={models.some(({ id }) => id === choice.id) ? choice.id : null}
          onInputChange={setId} onChange={(key) => { if (typeof key === "string") setId(key); }}
          emptyMessage={hint ?? "No matching model IDs"}>
          {(model) => <ComboBoxItem id={model.id} textValue={model.id}>
            <span className="min-w-0 flex-1">
              <span className="block truncate">{model.label}</span>
              {model.label !== model.id && <span className="block truncate text-caption-1-regular text-text-secondary">{model.id}</span>}
            </span>
          </ComboBoxItem>}
        </ComboBox>
      </div>
      {hint && <p role="status" className="mt-1 text-caption-1-regular text-text-secondary">{hint}</p>}
    </div>
  );
}

export default function Onboarding() {
  const nav = useNavigate(), qc = useQueryClient();
  const detect = useQuery({ queryKey: ["detect"], queryFn: adminApi.detect });
  const cfg = useQuery({ queryKey: ["config"], queryFn: adminApi.config });
  const [step, setStep] = useState(0);
  const [demo, setDemo] = useState(false);
  const [primary, setPrimary] = useState<Choice>({ backend: "claude-code", id: "" });
  const [keyName, setKeyName] = useState("my-first-key");
  const [created, setCreated] = useState<{ key: KeyInfo; secret: string } | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const found = detect.data ?? {};
  const installed = CLI_BACKENDS.filter((backend) => found[backend]?.ok);
  const anyCli = installed.length > 0;
  const catalog = useQuery({
    queryKey: ["backend-models", primary.backend],
    queryFn: () => adminApi.backendModels(primary.backend),
    enabled: step === 1 && !demo,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const models = catalog.data?.models ?? [];
  const suggested = models.find((model) => model.recommended) ?? models[0];
  const modelId = primary.id.trim() || suggested?.id;
  const economy = suggested?.recommended && modelId === suggested.id
    ? models.find((model) => model.economy && model.id !== modelId) : undefined;
  const hint = catalog.isPending ? "Loading available models…" :
    suggested ? `Suggested model: ${suggested.label}` : "Model list unavailable. Enter an ID manually.";

  const continueToModels = () => {
    if (!installed.some((backend) => backend === primary.backend)) setPrimary({ backend: installed[0]!, id: "" });
    setDemo(false);
    setStep(1);
  };

  const applyModels = async () => {
    if (!cfg.data || (!demo && !modelId)) return;
    setBusy(true);
    try {
      const fresh = await adminApi.config();
      const result = await patchConfig(fresh.raw, (doc) => {
        const backend = demo ? "fake" : primary.backend;
        for (const name of [...CLI_BACKENDS, "fake"]) {
          if (name === backend || doc.hasIn(["backends", name])) doc.setIn(["backends", name, "enabled"], name === backend);
        }
        const alias = demo ? "heavy-reasoner" : "primary";
        if (!demo) doc.setIn(["models", alias], doc.createNode({ backend, id: modelId }));
        if (!demo && economy) doc.setIn(["models", "auto-economy"], doc.createNode({ backend, id: economy.id }));
        const profile = fresh.parsed.virtual_models.auto?.profile ?? "balanced";
        doc.setIn(["virtual_models", "auto"], doc.createNode({ profile }));
        doc.setIn(["profiles", profile], doc.createNode({
          default: { route: alias },
          ...(!demo && economy ? { economy: "auto-economy" } : {}),
          ...(demo ? { economy: "cheap-qa", rules: [{
            name: "Coding tasks", when: { type: ["code-edit", "debug", "review"], complexity: ["trivial", "medium"] }, route: "fast-coder",
          }] } : {}),
        }));
        if (profile !== "speed" && doc.hasIn(["profiles", "speed"])) {
          doc.setIn(["profiles", "speed", "default"], doc.createNode({ route: demo ? "fast-coder" : alias }));
        }
      });
      if (!result.ok) throw new Error(result.issues[0]?.message);
      await qc.invalidateQueries({ queryKey: ["config"] });
      setStep(2);
    } catch (error) {
      toast.error("Could not save Auto routing", { description: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const makeKey = async () => { setBusy(true); try { const r = await adminApi.createKey({ name: keyName.trim() || "my-first-key" }); setCreated(r); setSecret(r.secret); } catch (e) { toast.error("Could not create key", { description: (e as Error).message }); } finally { setBusy(false); } };

  const cmd = `curl ${gatewayUrl()}/v1/chat/completions \\\n  -H "Authorization: Bearer ${secret ?? "<your key>"}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"auto","messages":[{"role":"user","content":"Say hello"}]}'`;

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-6 bg-background-full p-8">
      <header><h1 className="text-title-1-medium text-text-primary">Welcome to Agent Router</h1><p className="text-body-regular text-text-secondary">Set up Auto routing for your CLI models.</p></header>
      <ol className="flex flex-wrap gap-2" aria-label="Progress">{STEPS.map((s, i) => (
        <li key={s} aria-current={i === step ? "step" : undefined} className={cx("rounded-full border px-3 py-1 text-caption-1-medium", i === step ? "border-accent-600 text-text-primary" : "border-border-button-default text-text-tertiary")}>{i + 1}. {s}</li>))}</ol>

      {step === 0 && (
        <Card title="Which agent CLIs are installed?">
          {detect.isLoading ? <LoadingRows rows={2} /> : detect.isError ? <ErrorState error={detect.error} onRetry={() => detect.refetch()} /> : (
            <div className="flex flex-col gap-3">
              {CLI_BACKENDS.map((id) => { const d = found[id]; return (
                <div key={id} className="flex items-center gap-3 rounded-2xl border border-border-button-default p-3">
                  {d?.ok ? <RiCheckLine className="size-5 text-foreground-icon-primary" aria-label="found" /> : <RiCloseLine className="size-5 text-foreground-icon-tertiary" aria-label="not found" />}
                  <div><p className="text-body-medium text-text-primary">{id === "claude-code" ? "Claude Code (claude)" : "Codex CLI (codex)"}</p><p className="text-caption-1-regular text-text-tertiary">{d?.ok ? d.version : d?.error ?? "not found on PATH"}</p></div></div>); })}
              {!anyCli && <p role="status" className="text-body-regular text-text-secondary">No CLIs found. You can still explore everything in demo mode, which uses a built-in fake backend.</p>}
              <div className="flex gap-2">
                {anyCli && <Button onClick={continueToModels}>Continue</Button>}
                <Button variant={anyCli ? "secondary" : "primary"} onClick={() => { setDemo(true); setStep(1); }}>Use demo mode</Button>
                <Button variant="ghost" onClick={() => detect.refetch()}>Re-scan</Button></div>
            </div>)}
        </Card>)}

      {step === 1 && (
        <Card title={demo ? "Try Auto in demo mode" : "Choose a primary model"}
          description={demo ? "Auto routes between simulated models." : "Use the suggested model, choose one from your CLI, or enter a custom ID. You can add an economy model later in Models & backends."}>
          {!demo && <ModelChoice choice={primary} backends={installed} models={models} hint={hint} onChange={setPrimary} />}
          {!demo && economy && <p className="mt-2 text-body-regular text-text-secondary">
            Auto will use {economy.label} for lightweight tasks. You can change this in Models &amp; backends.
          </p>}
          <div className="mt-4 flex gap-2"><Button variant="secondary" disabled={busy} onClick={() => setStep(0)}>Back</Button>
            <Button disabled={busy || !cfg.data || (!demo && !modelId)} onClick={applyModels}>{busy ? "Saving…" : "Save & continue"}</Button></div>
        </Card>)}

      {step === 2 && (
        <Card title="Create your first API key" description="Clients like Cursor use this to talk to the gateway.">
          <Input label="Key name" value={keyName} onChange={setKeyName} />
          <div className="mt-4 flex gap-2"><Button variant="secondary" onClick={() => setStep(1)}>Back</Button><Button disabled={busy} onClick={makeKey}>{busy ? "Creating…" : "Create key"}</Button></div>
        </Card>)}
      <SecretDialog value={created} onClose={() => { setCreated(null); setStep(3); }} />

      {step === 3 && (
        <Card title="Try it" description="Paste this into a terminal.">
          <pre className="overflow-auto rounded-2xl bg-background-secondary-default p-3 font-mono text-caption-1-regular text-text-secondary">{cmd}</pre>
          <div className="mt-4 flex gap-2"><Button variant="secondary" onClick={async () => toast((await copy(cmd)) ? "Copied" : "Copy failed")}>Copy command</Button><Button onClick={() => nav("/")}>Open dashboard</Button></div>
        </Card>)}
    </main>
  );
}
