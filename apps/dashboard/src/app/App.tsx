import { lazy, Suspense, useEffect, useState } from "react";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Shell } from "./Shell";
import { Login } from "./Login";
import { getToken, setToken, subscribeUnauthorized, isDesktop } from "@/lib/api";
import { LoadingRows } from "@/components/ui/kit";

const Setup = lazy(() => import("@/pages/Setup"));
const Playground = lazy(() => import("@/pages/Playground"));
const Activity = lazy(() => import("@/pages/Activity"));
const Settings = lazy(() => import("@/pages/Settings"));

export function App() {
  const [authed, setAuthed] = useState(() => !!getToken());
  const qc = useQueryClient();
  useEffect(() => subscribeUnauthorized(() => { setToken(null); qc.clear(); setAuthed(false); }), [qc]);
  if (!authed && !isDesktop) return <Login onDone={() => setAuthed(true)} />;
  return (
    <HashRouter>
      <Suspense fallback={<div className="p-8"><LoadingRows /></div>}>
        <Routes>
          <Route element={<Shell />}>
            <Route index element={<Setup />} />
            <Route path="playground" element={<Playground />} />
            <Route path="activity" element={<Activity />} />
            <Route path="settings" element={<Settings />} />
            {/* Pages from earlier versions */}
            <Route path="chat" element={<Navigate to="/playground" replace />} />
            <Route path="live" element={<Navigate to="/activity" replace />} />
            <Route path="decisions" element={<Navigate to="/activity?tab=history" replace />} />
            <Route path="keys" element={<Navigate to="/settings?tab=keys" replace />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      </Suspense>
    </HashRouter>
  );
}
