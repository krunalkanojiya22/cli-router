import { useSearchParams } from "react-router-dom";
import { Tabs, TabList, Tab, TabPanel } from "@/components/base/tabs/tabs";
import { PageHeader } from "@/components/ui/kit";
import { LiveRequests } from "./Live";
import { DecisionHistory } from "./Decisions";

const TABS = ["live", "history"] as const;
type TabId = (typeof TABS)[number];

/** What the router is doing now (Live) and what it has done (History). */
export default function Activity() {
  const [params, setParams] = useSearchParams();
  const tab: TabId = TABS.find((t) => t === params.get("tab")) ?? "live";
  return (
    <>
      <PageHeader title="Activity" description="Every request, which model the router chose, and why." />
      <Tabs selectedKey={tab} onSelectionChange={(key) => setParams(key === "live" ? {} : { tab: String(key) }, { replace: true })}>
        <TabList aria-label="Activity sections"><Tab id="live">Live</Tab><Tab id="history">History</Tab></TabList>
        <TabPanel id="live" className="flex flex-col gap-4 pt-4"><LiveRequests /></TabPanel>
        <TabPanel id="history" className="flex flex-col gap-4 pt-4"><DecisionHistory /></TabPanel>
      </Tabs>
    </>
  );
}
