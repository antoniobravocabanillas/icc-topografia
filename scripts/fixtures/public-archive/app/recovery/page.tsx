import { CollaborationPanel } from "@/components/terraqo/collaboration-panel";

// Isolated browser fixture only; never part of the deployed application's routes.
export default function RecoveryFixture() {
  return <main className="mx-auto max-w-4xl p-4">
    <CollaborationPanel mode="workspace" basePath="/admin/mensajes" conversations={[
      { id: "synthetic-conversation", label: "Conversación de prueba", professionalName: "Profesional de prueba" },
    ]} />
  </main>;
}
