import { useState } from "react";
import { Button } from "@/components/base/buttons/button";
import { Input } from "@/components/base/input/input";
import { Checkbox } from "@/components/base/checkbox/checkbox";
import { api, setToken } from "@/lib/api";

/** Web-only. The desktop app injects the token and never shows this. */
export function Login({ onDone }: { onDone: () => void }) {
  const [value, setValue] = useState(""), [remember, setRemember] = useState(false), [err, setErr] = useState<string | null>(null), [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy(true); setErr(null);
    setToken(value.trim(), remember);
    try { await api("/overview"); onDone(); }
    catch (x) { setToken(null); setErr(x instanceof Error && x.message !== "Unauthorized" ? x.message : "That token was not accepted."); }
    finally { setBusy(false); }
  };
  return (
    <main className="grid min-h-screen place-items-center bg-background-full p-6">
      <form onSubmit={submit} className="flex w-full max-w-sm flex-col gap-4 rounded-3xl border border-border-button-default bg-background-primary-default p-6">
        <h1 className="text-title-2-medium text-text-primary">Agent Router</h1>
        <p className="text-body-regular text-text-secondary">Enter the admin token printed when the gateway started. It is kept in memory only{remember ? " (and this tab's session)" : ""}.</p>
        <Input label="Admin token" type="password" value={value} onChange={setValue} isRequired autoFocus isInvalid={!!err} errorMessage={err ?? undefined} />
        <Checkbox isSelected={remember} onChange={setRemember}>Remember for this tab</Checkbox>
        <Button type="submit" disabled={!value || busy}>{busy ? "Checking…" : "Sign in"}</Button>
      </form>
    </main>
  );
}
