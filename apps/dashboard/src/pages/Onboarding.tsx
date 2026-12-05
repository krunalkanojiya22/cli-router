import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { RiCheckLine, RiCloseLine } from "@remixicon/react";
import { adminApi } from "@/lib/api";
import { backendLabel } from "@/lib/format";
import { patchConfig } from "@/lib/configPatch";
import { Button } from "@/components/base/buttons/button";
import { Select, SelectItem } from "@/components/base/select/select";
import { ComboBox, ComboBoxItem } from "@/components/base/combobox/combobox";
import { toast } from "@/components/base/toast/toast";
import { Card, ErrorState, LoadingRows } from "@/components/ui/kit";
import type { BackendModelOption } from "@agent-router/schema";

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
          {backends.map((backend) => <SelectItem key={backend} id={backend} textValue={backendLabel(backend)}>{backendLabel(backend)}</SelectItem>)}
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
  const [choice, setChoice] = useState<Choice>();
  const [busy, setBusy] = useState(false);
  const found = detect.data ?? {};
  const installed = CLI_BACKENDS.filter((backend) => found[backend]?.ok);
  const primary = choice && installed.some((backend) => backend === choice.backend) ? choice : { backend: installed[0] ?? "", id: "" };
  const catalogs = useQueries({
    queries: installed.map((backend) => ({
      queryKey: ["backend-models", backend], queryFn: () => adminApi.backendModels(backend),
      staleTime: 5 * 60_000, retry: false,
    })),
  });
  const catalog = catalogs[installed.findIndex((backend) => backend === primary.backend)];
  const models = catalog?.data?.models ?? [];
  const suggested = models.find((model) => model.recommended) ?? models[0];
  const modelId = primary.id.trim() || suggested?.id;
  const hint = catalog?.isPending ? "Loading available models…" :
    suggested ? `Suggested model: ${suggested.label}` : "Model list unavailable. Enter an ID manually.";

  const save = async () => {
    if (!modelId) return;
    setBusy(true);
    try {
      const fresh = await adminApi.config();
      const result = await patchConfig(fresh.raw, (doc) => {
        const chosen = models.find((model) => model.id === modelId);
        const candidates = installed.flatMap((backend, index) => {
          const options = catalogs[index]?.data?.models ?? [];
          const recommended = options.find((model) => model.recommended) ?? options[0];
          const economy = options.find((model) => model.economy);
          return ([["recommended", recommended], ["economy", economy]] as const).flatMap(([tier, model]) =>
            model && (backend !== primary.backend || model.id !== modelId) ? [{
              alias: `auto-${backend}-${tier}`, backend, id: model.id, notes: model.description ?? model.label,
            }] : []);
        });
        for (const backend of [...CLI_BACKENDS, "fake"]) {
          const enabled = backend === primary.backend || candidates.some((m) => m.backend === backend);
          if (enabled || doc.hasIn(["backends", backend])) doc.setIn(["backends", backend, "enabled"], enabled);
        }
        const alias = "primary";
        if (!doc.has("models")) doc.set("models", doc.createNode({}));
        doc.setIn(["models", alias], doc.createNode({ backend: primary.backend, id: modelId, ...(chosen?.description ? { notes: chosen.description } : {}) }));
        for (const { alias: key, ...model } of candidates) doc.setIn(["models", key], doc.createNode(model));
        const profile = fresh.parsed.virtual_models.auto?.profile ?? "balanced";
        doc.setIn(["virtual_models", "auto"], doc.createNode({ profile }));
        const economy = candidates.find((model) => model.backend === primary.backend && model.alias.endsWith("-economy"));
        doc.setIn(["profiles", profile], doc.createNode({
          autoRouting: "primary",
          default: { route: alias, fallbacks: candidates.filter((model) => model !== economy).map((model) => model.alias) },
          ...(economy ? { economy: economy.alias } : {}),
        }));
        if (profile !== "speed" && doc.hasIn(["profiles", "speed"])) {
          doc.setIn(["profiles", "speed", "default"], doc.createNode({ route: alias }));
        }
      });
      if (!result.ok) throw new Error(result.issues[0]?.message);
      await qc.invalidateQueries({ queryKey: ["config"] });
      nav("/");
    } catch (error) {
      toast.error("Could not save Auto routing", { description: (error as Error).message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-6 bg-background-full p-8">
      <h1 className="text-title-1-medium text-text-primary">Welcome to Agent Router</h1>
      <Card title="Installed CLIs">
        {detect.isPending ? <LoadingRows rows={2} /> : detect.isError ? <ErrorState error={detect.error} onRetry={() => detect.refetch()} /> : (
          <div className="flex flex-col gap-3">
            {CLI_BACKENDS.map((id) => {
              const result = found[id];
              return (
                <div key={id} className="flex items-center gap-3 rounded-2xl border border-border-button-default p-3">
                  {result?.ok ? <RiCheckLine className="size-5 text-foreground-icon-primary" aria-label="found" /> :
                    <RiCloseLine className="size-5 text-foreground-icon-tertiary" aria-label="not found" />}
                  <div>
                    <p className="text-body-medium text-text-primary">{backendLabel(id)}</p>
                    <p className="text-caption-1-regular text-text-tertiary">{result?.ok ? result.version ?? "Installed" : result?.error ?? "Not found on PATH"}</p>
                  </div>
                </div>
              );
            })}
            {installed.length === 0 && <p role="status" className="text-body-regular text-text-secondary">Install Claude Code or Codex, then check again.</p>}
            <div><Button variant="secondary" disabled={busy || detect.isFetching} onClick={() => detect.refetch()}>Refresh installed CLIs</Button></div>
          </div>
        )}
      </Card>
      {installed.length > 0 && (
        <Card title="Primary model" description="Your primary model can choose among models discovered from the installed CLIs.">
          <ModelChoice choice={primary} backends={installed} models={models} hint={hint} onChange={setChoice} />
          <div className="mt-4">
            <Button disabled={busy || !modelId || catalogs.some((query) => query.isPending)} onClick={() => save()}>
              {busy ? "Saving…" : "Save & open dashboard"}
            </Button>
          </div>
        </Card>
      )}
    </main>
  );
}
