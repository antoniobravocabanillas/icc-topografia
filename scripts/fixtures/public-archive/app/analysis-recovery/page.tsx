import { DiscoveryNeedsConsole } from "@/components/admin/discovery-needs-console";

// Local isolated fixture: the browser intercepts every API request.
export default function AnalysisRecoveryFixture() {
  return <main className="mx-auto max-w-7xl p-4">
    <DiscoveryNeedsConsole evidenceAnalysisEnabled employerNeedsEntitlement={{ status: "ACTIVE", tier: "TEST", limit: 5, remaining: 5 }} />
  </main>;
}
