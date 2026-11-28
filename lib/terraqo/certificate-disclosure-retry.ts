import { Prisma } from "@prisma/client";

function isDisclosureTransactionConflict(error: unknown) {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return false;
  return error.code === "P2034" || error.code === "P2002" ||
    (error.code === "P2010" && (error.meta?.code === "40001" || error.meta?.code === "40P01"));
}

/** Retry only a whole, rolled-back transaction; never retry an individual query. */
export async function retryCertificateDisclosureTransaction<T>(
  attemptTransaction: () => Promise<T>,
  exhausted: () => Error,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try { return await attemptTransaction(); }
    catch (error) {
      if (!isDisclosureTransactionConflict(error)) throw error;
      // Three attempts total, including the original. No partial result escapes.
      if (attempt === 2) throw exhausted();
    }
  }
}
