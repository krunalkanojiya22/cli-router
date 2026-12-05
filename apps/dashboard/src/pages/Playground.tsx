import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Simulation, Decision, ToolActivity } from "@agent-router/schema";
import { adminApi, apiBase, getToken, gatewayUrl, isDesktop } from "@/lib/api";
import { readSse } from "@/lib/sse";
import { copy, ms, num } from "@/lib/format";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Select, SelectItem } from "@/components/base/select/select";
import { SegmentedControl, SegmentedControlItem } from "@/components/base/segmented-control/segmented-control";
import { Switch } from "@/components/base/switch/switch";
import { Textarea } from "@/components/base/textarea/textarea";
import { Tabs, TabList, Tab, TabPanel } from "@/components/base/tabs/tabs";
import { Chip } from "@/components/base/badges/chip";
import { AgentThinking } from "@/components/application/agent-thinking/agent-thinking";
import { toast } from "@/components/base/toast/toast";
import { Card, EmptyState, ErrorState, Mono, PageHeader, StatusChip } from "@/components/ui/kit";

type Run = { simulation?: Simulation; decisionId?: string; text: string; tools: ToolActivity[]; decision?: Decision; fallbacks: { model: string; error: string }[]; error?: string; dry?: boolean; running: boolean };
const NONE = "__none__";

export default function Playground() {
  const cfg = useQuery({ queryKey: ["config"], queryFn: adminApi.config });
  const [vm, setVm] = useState(""), [mode, setMode] = useState("readonly"), [workdir, setWorkdir] = useState(""), [override, setOverride] = useState(NONE);
  const [system, setSystem] = useState(""), [user, setUser] = useState("Explain what this project does in two sentences."), [stream, setStream] = useState(true);
  const [run, setRun] = useState<Run | null>(null);
  const [wdMsg, setWdMsg] = useState<string | null>(null);
  const ac = useRef<AbortController | null>(null);

  const c = cfg.data?.parsed;
  const vms = Object.keys(c?.virtual_models ?? {});
  const models: [string, any][] = Object.entries(c?.models ?? {});
  const vmSel = vms.includes(vm) ? vm : vms.includes("auto") ? "auto" : vms[0] ?? "";
  const roots: string[] = c?.workdir.allowedRoots ?? [];

  const messages = () => [...(system.trim() ? [{ role: "system", content: system }] : []), { role: "user", content: user }];
  const body = (dry: boolean) => ({
    virtual_model: vmSel, messages: messages(), mode, workdir: workdir || undefined, dry_run: dry,
    ...(override !== NONE ? { model: override } : {}),
  });

  const execute = async (dry: boolean) => {
    ac.current?.abort(); const a = (ac.current = new AbortController());
    setRun({ text: "", tools: [], fallbacks: [], running: true, dry });
    try {
      const res = await fetch(apiBase() + "/playground/run", { method: "POST", signal: a.signal, headers: { Authorization: `Bearer ${getToken()}`, "Content-Type": "application/json" }, body: JSON.stringify(body(dry)) });
      if (dry) { const j = await res.json(); if (!res.ok) throw new Error(j?.error?.message ?? `HTTP ${res.status}`); setRun({ simulation: j.simulation, text: "", tools: [], fallbacks: [], running: false, dry: true }); return; }
      if (!res.ok) { const j = await res.json().catch(() => ({})); throw new Error(j?.error?.message ?? `HTTP ${res.status}`); }
      let buffered = "";
      await readSse(res, (ev, data) => {
        const d = JSON.parse(data);
        if (ev === "routed") setRun((r) => ({ ...r!, simulation: d.simulation, decisionId: d.decisionId }));
        else if (ev === "text") { buffered += d.text; if (stream) setRun((r) => ({ ...r!, text: buffered })); }
        else if (ev === "done") setRun((r) => ({ ...r!, text: buffered, running: false, decision: d.decision, tools: d.toolActivity, fallbacks: d.fallbacksTried }));
        else if (ev === "error") setRun((r) => ({ ...r!, text: buffered, running: false, error: d.message, decision: d.decision, fallbacks: d.decision?.details?.fallbacksTried ?? [] }));
      }, a.signal);
      setRun((r) => (r ? { ...r, text: buffered, running: false } : r));
    } catch (e) {
      if (!a.signal.aborted) setRun((r) => ({ ...(r ?? { text: "", tools: [], fallbacks: [] }), running: false, error: (e as Error).message }));
    }
  };
  const stop = () => { ac.current?.abort(); if (run?.decisionId) void adminApi.cancel(run.decisionId).catch(() => {}); setRun((r) => (r ? { ...r, running: false, error: "Stopped" } : r)); };

  const checkWd = async () => { if (!workdir) return setWdMsg(null); try { const r = await adminApi.checkWorkdir(workdir); setWdMsg(r.ok ? `✓ ${r.resolved}` : `✗ ${r.message}`); } catch (e) { setWdMsg(`✗ ${(e as Error).message}`); } };
  const pickDir = async () => { const p = await window.agentRouter?.pickDirectory?.(); if (p) { setWorkdir(p); setWdMsg(null); } };

  const base = gatewayUrl() + "/v1";
  const snippets = {
    curl: `curl ${base}/chat/completions \\\n  -H "Authorization: Bearer $ROUTER_API_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '${JSON.stringify({ model: vmSel, messages: messages() })}'`,
    python: `from openai import OpenAI\n\nclient = OpenAI(base_url="${base}", api_key="YOUR_ROUTER_KEY")\nres = client.chat.completions.create(\n    model="${vmSel}",\n    messages=${JSON.stringify(messages())},\n)\nprint(res.choices[0].message.content)`,
    js: `import OpenAI from "openai";\n\nconst client = new OpenAI({ baseURL: "${base}", apiKey: process.env.ROUTER_API_KEY });\nconst res = await client.chat.completions.create({\n  model: "${vmSel}",\n  messages: ${JSON.stringify(messages())},\n});\nconsole.log(res.choices[0].message.content);`,
  };
  const r = run?.simulation?.route;

  if (cfg.isError) return <ErrorState error={cfg.error} onRetry={() => cfg.refetch()} />;
  return (
    <>
      <PageHeader title="Playground" description="Runs through the real pipeline — against the fake backend if that is what your models use." />
      <div className="grid gap-4 xl:grid-cols-2">
        <Card title="Request">
          <div className="flex flex-col gap-4">
            <div className="grid grid-cols-2 gap-3">
              <Select label="Virtual model" selectedKey={vmSel || null} onSelectionChange={(k) => setVm(String(k))} triggerClassName="w-full" popoverClassName="w-(--trigger-width)">{vms.map((v) => <SelectItem key={v} id={v} textValue={v}>{v}</SelectItem>)}</Select>
              <Select label="Override model (optional)" selectedKey={override} onSelectionChange={(k) => setOverride(String(k))} triggerClassName="w-full" popoverClassName="w-(--trigger-width)">
                {[<SelectItem key={NONE} id={NONE} textValue="Let the router decide">Let the router decide</SelectItem>, ...models.map(([a, m]) => <SelectItem key={a} id={a} textValue={a}>{a} · {m.backend}</SelectItem>)]}
              </Select>
            </div>
            <div className="flex flex-col gap-1.5"><span className="text-body-medium text-text-primary">Mode</span>
              <SegmentedControl aria-label="Mode" selectedKeys={new Set([mode])} onSelectionChange={(s) => setMode([...s][0] as string)}>
                <SegmentedControlItem id="readonly">Read-only</SegmentedControlItem><SegmentedControlItem id="edit">Edit</SegmentedControlItem></SegmentedControl>
              {mode === "edit" && <p role="status" className="text-caption-1-regular text-text-secondary">Edit mode lets the agent modify files in the workdir.</p>}</div>
            <div className="flex flex-col gap-1.5">
              <div className="flex items-end gap-2"><Input label="Workdir" value={workdir} onChange={(v) => { setWorkdir(v); setWdMsg(null); }} onBlur={checkWd} placeholder={c?.workdir.default} className="flex-1" hint={roots.length ? `Allowed roots: ${roots.join(", ")}` : "No allowed roots configured"} />
                {isDesktop && <Button variant="secondary" onClick={pickDir}>Browse…</Button>}</div>
              {wdMsg && <p role="status" className="text-caption-1-regular text-text-secondary">{wdMsg}</p>}</div>
            <Textarea label="System message (optional)" value={system} onChange={setSystem} rows={2} />
            <Textarea label="User message" value={user} onChange={setUser} rows={5} />
            <Switch isSelected={stream} onChange={setStream}>Stream output</Switch>
            <div className="flex flex-wrap gap-2">
              {run?.running ? <Button variant="danger" onClick={stop}>Stop</Button> : <Button onClick={() => execute(false)} disabled={!user.trim() || !vmSel}>Run</Button>}
              <Button variant="secondary" onClick={() => execute(true)} disabled={!user.trim() || !vmSel || run?.running}>Dry run (simulate only)</Button>
            </div>
          </div>
        </Card>

        <div className="flex flex-col gap-4">
          <Card title="Output" bodyClassName="min-h-40">
            {!run ? <EmptyState title="Nothing yet" description="Run a prompt, or do a dry run to see only the routing decision." /> : (
              <div className="flex flex-col gap-3">
                {run.running && !run.text && <AgentThinking label="Working" />}
                {run.dry ? <p className="text-body-regular text-text-secondary">Dry run — no backend was executed.</p> : <pre aria-live="polite" className="max-h-96 overflow-auto whitespace-pre-wrap break-words text-body-regular text-text-primary">{run.text}</pre>}
                {run.error && <p role="alert" className="rounded-2xl bg-background-secondary-default p-3 text-body-regular text-text-primary">{run.error}</p>}
              </div>)}
          </Card>
          {r && run && (
            <Card title="Routing decision">
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-body-regular">
                <dt className="text-text-tertiary">Profile</dt><dd>{run.simulation!.profile}</dd>
                <dt className="text-text-tertiary">Matched rule</dt><dd>{r.matchedRule ?? <span className="text-text-tertiary">none (profile default)</span>}</dd>
                <dt className="text-text-tertiary">Backend / model</dt><dd>{(run.decision?.backend ?? r.backend)} / <Mono>{run.decision?.modelId ?? r.modelId}</Mono></dd>
                <dt className="text-text-tertiary">Classification</dt><dd>{run.simulation!.classification.type} · {run.simulation!.classification.complexity} · {run.simulation!.classification.confidence}{run.simulation!.llmClassifierUsed ? " (LLM consulted)" : ""}</dd>
                <dt className="text-text-tertiary">Fallback chain</dt><dd>{r.fallbacks.length ? r.fallbacks.join(" → ") : "none"}</dd>
                {run.fallbacks.length > 0 && <><dt className="text-text-tertiary">Fallbacks tried</dt><dd>{run.fallbacks.map((f) => `${f.model} (${f.error})`).join("; ")}</dd></>}
                {run.decision && <><dt className="text-text-tertiary">Latency</dt><dd>{ms(run.decision.latencyMs)}</dd>
                  <dt className="text-text-tertiary">Tokens</dt><dd>{num(run.decision.promptTokens)} in / {num(run.decision.completionTokens)} out {run.decision.usageEstimated && <Chip variant="caption" color="gray">estimated</Chip>}</dd>
                  <dt className="text-text-tertiary">Status</dt><dd><StatusChip status={run.decision.status} /></dd></>}
              </dl>
              {run.tools.length > 0 && <div className="mt-3"><p className="text-body-medium">Tool activity</p><ul className="text-caption-1-regular text-text-secondary">{run.tools.map((t, i) => <li key={i}><Mono>{t.tool}</Mono> {t.summary}</li>)}</ul></div>}
            </Card>)}
        </div>
      </div>
      <Card title="Code snippets" description="Prefilled with your gateway URL and the selected virtual model.">
        <Tabs><TabList aria-label="Snippet language"><Tab id="curl">curl</Tab><Tab id="python">OpenAI Python</Tab><Tab id="js">OpenAI JS</Tab></TabList>
          {(["curl", "python", "js"] as const).map((k) => (
            <TabPanel key={k} id={k} className="pt-3"><pre tabIndex={0} className="overflow-auto rounded-2xl bg-background-secondary-default p-3 font-mono text-caption-1-regular text-text-secondary focus-visible:ring-2 focus-visible:ring-border-focus-ring">{snippets[k]}</pre>
              <Button className="mt-2" variant="secondary" size="small" onClick={async () => toast((await copy(snippets[k])) ? "Copied" : "Copy failed")}>Copy</Button></TabPanel>))}
        </Tabs>
      </Card>
    </>
  );
}
