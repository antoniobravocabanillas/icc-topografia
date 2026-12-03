"use client";

import { useRef, useState } from "react";
import { sharingRequest } from "./sharing-composer-operation";

export function EvaluationGrantAction({ grant }: { grant: { id: string; evaluationDossierId: string; revisionIds: string[] } }) {
  const operation = useRef("");
  const locked = useRef(false);
  const [state, setState] = useState<"ready" | "pending" | "done">("ready");
  const [message, setMessage] = useState("");
  async function attach() {
    if (locked.current) return;
    locked.current = true;
    operation.current ||= crypto.randomUUID();
    setState("pending");
    try {
      await sharingRequest(`/api/v1/evaluation-dossiers/${encodeURIComponent(grant.evaluationDossierId)}/sources`, {
        method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": operation.current },
        body: JSON.stringify({ grantId: grant.id, worklogRevisionIds: grant.revisionIds }),
      });
      setState("done");
      setMessage("Selección incorporada al expediente.");
    } catch (error) {
      setState("ready");
      setMessage(error instanceof Error ? error.message : "No se pudo incorporar la selección.");
      locked.current = false;
    }
  }
  return <section className="rounded-xl border border-slate-700 bg-slate-950 p-4 text-slate-100">
    <p className="break-all text-sm">Expediente autorizado · {grant.evaluationDossierId}</p>
    <button type="button" className="mt-2 rounded-lg bg-sky-200 px-4 py-2 font-semibold text-slate-950" disabled={state !== "ready"} onClick={attach}>
      {state === "pending" ? "Incorporando…" : state === "done" ? "Selección incorporada" : "Incorporar selección al expediente"}
    </button><p role="status" className="mt-2 text-sm">{message}</p>
  </section>;
}
