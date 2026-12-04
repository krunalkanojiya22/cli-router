import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RiCheckLine, RiCloseLine } from "@remixicon/react";
import { adminApi, gatewayUrl } from "@/lib/api";
import { patchYaml } from "@/lib/configPatch";
import { copy } from "@/lib/format";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Select, SelectItem } from "@/components/base/select/select";
import { toast } from "@/components/base/toast/toast";
import { Card, ErrorState, LoadingRows } from "@/components/ui/kit";
import { SecretDialog } from "./Keys";
import type { KeyInfo } from "@agent-router/schema";

const STEPS = ["Detect CLIs", "Models", "Starter profile", "First API key", "Try it"];
type Choice = { backend: string; id: string };
const STARTERS: Record<string, { label: string; blurb: string; profile: (m: { heavy: string; fast: string; cheap: string }) => object }> = {
  balanced: { label: "Balanced", blurb: "Quick edits to the fast coder, hard multi-file work to the heavy reasoner, simple questions to the cheap model.",
    profile: (m) => ({ classifier: { llmFallback: true, confidenceThreshold: 0.6, model: m.cheap }, default: { route: m.fast, fallbacks: [m.heavy] }, rules: [
      { name: "hard multi-file agentic", when: { type: ["agentic-multifile", "refactor"], complexity: ["hard"] }, route: m.heavy, fallbacks: [m.fast] },
      { name: "quick edits", when: { type: ["code-edit", "debug"], complexity: ["trivial", "medium"] }, route: m.fast, fallbacks: [m.heavy] },
      { name: "simple Q&A", when: { type: ["qa", "explain"], complexity: ["trivial"] }, route: m.cheap } ] }) },
  speed: { label: "Speed", blurb: "Everything goes to the fast coder.", profile: (m) => ({ default: { route: m.fast, fallbacks: [] }, rules: [] }) },
  quality: { label: "Quality", blurb: "Everything goes to the heavy reasoner, falling back to the fast coder.", profile: (m) => ({ default: { route: m.heavy, fallbacks: [m.fast] }, rules: [] }) },
};

export default function Onboarding() {
  const nav = useNavigate(), qc = useQueryClient();
  const detect = useQuery({ queryKey: ["detect"], queryFn: adminApi.detect });
  const cfg = useQuery({ queryKey: ["config"], queryFn: adminApi.config });
  const [step, setStep] = useState(0);
  const [demo, setDemo] = useState(false);
  const [heavy, setHeavy] = useState<Choice>({ backend: "claude-code", id: "" }), [fast, setFast] = useState<Choice>({ backend: "codex", id: "" }), [cheap, setCheap] = useState<Choice>({ backend: "claude-code", id: "" });
  const [starter, setStarter] = useState("balanced");
  const [keyName, setKeyName] = useState("my-first-key");
  const [created, setCreated] = useState<{ key: KeyInfo; secret: string } | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const found = detect.data ?? {};
  const anyCli = Object.values(found).some((d) => d.ok);
  const useDemo = demo || (detect.isSuccess && !anyCli && demo);

  const applyModels = async () => {
    if (!cfg.data) return;
    setBusy(true);
    const pick = useDemo ? { heavy: { backend: "fake", id: "demo-heavy" }, fast: { backend: "fake", id: "demo-fast" }, cheap: { backend: "fake", id: "demo-cheap" } } : { heavy, fast, cheap };
    const next = patchYaml(cfg.data.raw, (doc) => {
      for (const b of ["claude-code", "codex", "fake"]) { const used = Object.values(pick).some((p) => p.backend === b); if (doc.hasIn(["backends", b])) doc.setIn(["backends", b, "enabled"], used); }
      doc.setIn(["models", "heavy-reasoner"], doc.createNode({ backend: pick.heavy.backend, id: pick.heavy.id }));
      doc.setIn(["models", "fast-coder"], doc.createNode({ backend: pick.fast.backend, id: pick.fast.id }));
      doc.setIn(["models", "cheap-qa"], doc.createNode({ backend: pick.cheap.backend, id: pick.cheap.id }));
    });
    const r = await adminApi.saveConfig(next);
    setBusy(false);
    if (!r.ok) return void toast.error("Could not save models", { description: r.issues[0]?.message });
    await qc.invalidateQueries({ queryKey: ["config"] }); setStep(2);
  };
  const applyStarter = async () => {
    const fresh = await adminApi.config();
    setBusy(true);
    const r = await adminApi.saveConfig(patchYaml(fresh.raw, (doc) => { doc.setIn(["profiles", "balanced"], doc.createNode(STARTERS[starter]!.profile({ heavy: "heavy-reasoner", fast: "fast-coder", cheap: "cheap-qa" }))); }));
    setBusy(false);
    if (!r.ok) return void toast.error("Could not save profile", { description: r.issues[0]?.message });
    await qc.invalidateQueries({ queryKey: ["config"] }); setStep(3);
  };
  const makeKey = async () => { setBusy(true); try { const r = await adminApi.createKey({ name: keyName.trim() || "my-first-key" }); setCreated(r); setSecret(r.secret); } catch (e) { toast.error("Could not create key", { description: (e as Error).message }); } finally { setBusy(false); } };

  const cmd = `curl ${gatewayUrl()}/v1/chat/completions \\\n  -H "Authorization: Bearer ${secret ?? "<your key>"}" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"auto","messages":[{"role":"user","content":"Say hello"}]}'`;

  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col gap-6 bg-background-full p-8">
      <header><h1 className="text-title-1-medium text-text-primary">Welcome to Agent Router</h1><p className="text-body-regular text-text-secondary">Five quick steps. You can change everything later.</p></header>
      <ol className="flex flex-wrap gap-2" aria-label="Progress">{STEPS.map((s, i) => (
        <li key={s} aria-current={i === step ? "step" : undefined} className={`rounded-full border px-3 py-1 text-caption-1-medium ${i === step ? "border-accent-600 text-text-primary" : "border-border-button-default text-text-tertiary"}`}>{i + 1}. {s}</li>))}</ol>

      {step === 0 && (
        <Card title="Which agent CLIs are installed?">
          {detect.isLoading ? <LoadingRows rows={2} /> : detect.isError ? <ErrorState error={detect.error} onRetry={() => detect.refetch()} /> : (
            <div className="flex flex-col gap-3">
              {(["claude-code", "codex"] as const).map((id) => { const d = found[id]; return (
                <div key={id} className="flex items-center gap-3 rounded-2xl border border-border-button-default p-3">
                  {d?.ok ? <RiCheckLine className="size-5 text-foreground-icon-primary" aria-label="found" /> : <RiCloseLine className="size-5 text-foreground-icon-tertiary" aria-label="not found" />}
                  <div><p className="text-body-medium text-text-primary">{id === "claude-code" ? "Claude Code (claude)" : "Codex CLI (codex)"}</p><p className="text-caption-1-regular text-text-tertiary">{d?.ok ? d.version : d?.error ?? "not found on PATH"}</p></div></div>); })}
              {!anyCli && <p role="status" className="text-body-regular text-text-secondary">No CLIs found. You can still explore everything in demo mode, which uses a built-in fake backend.</p>}
              <div className="flex gap-2">
                {anyCli && <Button onClick={() => { setDemo(false); setStep(1); }}>Continue</Button>}
                <Button variant={anyCli ? "secondary" : "primary"} onClick={() => { setDemo(true); setStep(1); }}>Use demo mode</Button>
                <Button variant="ghost" onClick={() => detect.refetch()}>Re-scan</Button></div>
            </div>)}
        </Card>)}

      {step === 1 && (
        <Card title={useDemo ? "Demo models" : "Pick your models"} description={useDemo ? "Three fake models, no CLI needed." : "Enter the exact model ids your CLIs accept. They are saved in router.yaml, never in code."}>
          {useDemo ? <p className="text-body-regular text-text-secondary">heavy-reasoner, fast-coder and cheap-qa will all run on the fake backend.</p> : (
            <div className="flex flex-col gap-4">
              {([["Heavy reasoner", heavy, setHeavy], ["Fast coder", fast, setFast], ["Cheap Q&A", cheap, setCheap]] as const).map(([label, v, set]) => (
                <div key={label} className="grid grid-cols-[160px_1fr] items-end gap-3">
                  <Select label={label} selectedKey={v.backend} onSelectionChange={(k) => set({ ...v, backend: String(k) })} triggerClassName="w-full" popoverClassName="w-(--trigger-width)">
                    {["claude-code", "codex"].filter((b) => found[b]?.ok || !anyCli).map((b) => <SelectItem key={b} id={b} textValue={b}>{b}</SelectItem>)}</Select>
                  <Input aria-label={`${label} model id`} value={v.id} onChange={(id) => set({ ...v, id })} placeholder="model id as accepted by --model" /></div>))}
              <p className="text-caption-1-regular text-text-tertiary">Tip: run <code>claude --help</code> / <code>codex --help</code> to see accepted names. You can verify each one later in Models & backends.</p>
            </div>)}
          <div className="mt-4 flex gap-2"><Button variant="secondary" onClick={() => setStep(0)}>Back</Button>
            <Button disabled={busy || (!useDemo && !(heavy.id && fast.id && cheap.id))} onClick={applyModels}>{busy ? "Saving…" : "Save & continue"}</Button></div>
        </Card>)}

      {step === 2 && (
        <Card title="Choose a starter profile">
          <div role="radiogroup" aria-label="Starter profile" className="flex flex-col gap-2">{Object.entries(STARTERS).map(([k, v]) => (
            <label key={k} className={`flex cursor-pointer gap-3 rounded-2xl border p-3 ${starter === k ? "border-accent-600" : "border-border-button-default"}`}>
              <input type="radio" name="starter" checked={starter === k} onChange={() => setStarter(k)} className="mt-1" /><span><span className="block text-body-medium text-text-primary">{v.label}</span><span className="text-caption-1-regular text-text-secondary">{v.blurb}</span></span></label>))}</div>
          <div className="mt-4 flex gap-2"><Button variant="secondary" onClick={() => setStep(1)}>Back</Button><Button disabled={busy} onClick={applyStarter}>{busy ? "Saving…" : "Save & continue"}</Button></div>
        </Card>)}

      {step === 3 && (
        <Card title="Create your first API key" description="Clients like Cursor use this to talk to the gateway.">
          <Input label="Key name" value={keyName} onChange={setKeyName} />
          <div className="mt-4 flex gap-2"><Button variant="secondary" onClick={() => setStep(2)}>Back</Button><Button disabled={busy} onClick={makeKey}>{busy ? "Creating…" : "Create key"}</Button></div>
        </Card>)}
      <SecretDialog value={created} onClose={() => { setCreated(null); setStep(4); }} />

      {step === 4 && (
        <Card title="Try it" description="Paste this into a terminal.">
          <pre className="overflow-auto rounded-2xl bg-background-secondary-default p-3 font-mono text-caption-1-regular text-text-secondary">{cmd}</pre>
          <div className="mt-4 flex gap-2"><Button variant="secondary" onClick={async () => toast((await copy(cmd)) ? "Copied" : "Copy failed")}>Copy command</Button><Button onClick={() => nav("/")}>Open dashboard</Button></div>
        </Card>)}
    </main>
  );
}
