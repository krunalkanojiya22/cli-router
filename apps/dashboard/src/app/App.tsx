import { lazy, Suspense, useEffect, useState } from "react";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Shell } from "./Shell";
import { Login } from "./Login";
import { getToken, setToken, subscribeUnauthorized, isDesktop } from "@/lib/api";
import { LoadingRows } from "@/components/ui/kit";

const Overview = lazy(() => import("@/pages/Overview"));
const Live = lazy(() => import("@/pages/Live"));
const Decisions = lazy(() => import("@/pages/Decisions"));
const Rules = lazy(() => import("@/pages/Rules"));
const Models = lazy(() => import("@/pages/Models"));
const Chat = lazy(() => import("@/pages/Chat"));
const Keys = lazy(() => import("@/pages/Keys"));
const Settings = lazy(() => import("@/pages/Settings"));
const Onboarding = lazy(() => import("@/pages/Onboarding"));

export function App() {
  const [authed, setAuthed] = useState(() => !!getToken());
  const qc = useQueryClient();
  useEffect(() => subscribeUnauthorized(() => { setToken(null); qc.clear(); setAuthed(false); }), [qc]);
  if (!authed && !isDesktop) return <Login onDone={() => setAuthed(true)} />;
  return (
    <HashRouter>
      <Suspense fallback={<div className="p-8"><LoadingRows /></div>}>
        <Routes>
          <Route path="/onboarding" element={<Onboarding />} />
          <Route element={<Shell />}>
            <Route index element={<Overview />} />
            <Route path="live" element={<Live />} />
            <Route path="decisions" element={<Decisions />} />
            <Route path="rules" element={<Rules />} />
            <Route path="models" element={<Models />} />
            <Route path="chat" element={<Chat />} />
            <Route path="playground" element={<Navigate to="/chat" replace />} />
            <Route path="keys" element={<Keys />} />
            <Route path="settings" element={<Settings />} />
          </Route>
        </Routes>
      </Suspense>
    </HashRouter>
  );
}
