import policy from "./lib/capability-hosting.cjs";
const mode = process.argv[2];
try {
  if (mode === "web") policy.assertWebEnvironment(process.env);
  else if (mode === "service") policy.assertServiceEnvironment(process.env);
  else throw new Error("Expected web or service deployment mode");
  console.log(`PASS ${mode} capability environment boundary; no acceptance runner executed.`);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Capability environment check failed");
  process.exitCode = 1;
}
