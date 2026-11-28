import { DiscoveryNeedsConsole } from "@/components/admin/discovery-needs-console";

// Only synthetic API responses supplied by the local browser harness participate.
export default function DiscoveryRecoveryFixture() {
  return <main className="mx-auto max-w-7xl p-4">
    <DiscoveryNeedsConsole employerNeedsEntitlement={{ status: "ACTIVE", tier: "TEST", limit: 5, remaining: 5 }} />
  </main>;
}
