import "server-only";
import { notFound, redirect } from "next/navigation";
import type { ViewResult } from "./s24-view-contract";

export async function resolveCapabilityView<T>(path: string, local: () => Promise<ViewResult<T>>): Promise<T> {
  let result: ViewResult<T>;
  if (process.env.TERRAQO_CAPABILITY_MODE === "web") {
    const { getCapabilityView } = await import("./view-client");
    const response = await getCapabilityView(path);
    if (response.status === 404) notFound();
    if (!response.ok) throw new Error("No se pudo cargar la vista autorizada.");
    result = await response.json() as ViewResult<T>;
  } else {
    result = await local();
  }
  if (result.kind === "not-found") notFound();
  if (result.kind === "redirect") {
    if (!result.location.startsWith("/") || result.location.startsWith("//") || /[\\\r\n]/.test(result.location))
      throw new Error("Destino de navegación no válido.");
    redirect(result.location);
  }
  if (result.kind !== "data") throw new Error("Respuesta de vista no válida.");
  return result.data;
}
