// Never serialize an exception: Prisma/Playwright messages can contain credentials,
// request headers, connection strings, HTML and fixture data.
export function safeHostedFailure(error: unknown) {
  const codes = new Set<string>();
  const names = new Set<string>();
  const visited = new Set<object>();
  let current = error;
  for (let depth = 0; depth < 4 && current && typeof current === "object"; depth++) {
    if (visited.has(current)) break;
    visited.add(current);
    const row = current as Record<string, unknown>;
    const meta = row.meta && typeof row.meta === "object" ? row.meta as Record<string, unknown> : undefined;
    for (const code of [row.code, meta?.code]) {
      if (typeof code === "string" && /^(?:P\d{4}|[0-9][A-Z0-9]{4}|ERR_ASSERTION|ECONNRESET|UND_ERR_SOCKET)$/.test(code)) codes.add(code);
    }
    if (typeof row.name === "string" && /^(?:AssertionError|TimeoutError|AbortError|PrismaClientKnownRequestError|PrismaClientUnknownRequestError|PrismaClientInitializationError)$/.test(row.name)) names.add(row.name);
    current = row.cause;
  }
  return { codes: [...codes], names: [...names] };
}
