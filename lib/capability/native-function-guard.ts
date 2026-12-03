/** Native Netlify invocations do not pass through the Next middleware boundary. */
export function isolatedNativeFunctionResponse(): Response | null {
  const mode = process.env.TERRAQO_CAPABILITY_MODE;
  if (mode !== "web" && mode !== "service") return null;
  return new Response(null, {
    status: 404,
    headers: { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" },
  });
}
