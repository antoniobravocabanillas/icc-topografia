import { createPrivateEvaluationSourceReader, privateEvaluationSourcePolicy } from "./evaluation-private-source";
import { authorizedEvaluationGrant } from "./scoped-sharing";
import { matchesDiscoveryFilters, type DiscoveryFilters } from "./discovery-filters";
import { authorizedSourceProjection } from "./evidence-analysis";
import { standalonePublicWorklogWhere } from "./public-cv";
import { publicCvEvidenceHref } from "./public-cv-permalink";
import { publicationReviewEnabled } from "./publication-review";
import { loadPublicationProjections, readPublicationSource, publicSelectionPolicyWhere } from "./publication-projection";
import { createHash } from "node:crypto";
import { Prisma, type TerraqoEvaluationSourceAccessKind } from "@prisma/client";
import type { z } from "zod";
import { prisma } from "@/lib/prisma";
import { workspaceAdminMemberRoles } from "./workspace-roles";
import { isWorkspaceReplay } from "@/lib/terraqo/idempotency-scope";
import { constrainAllowedFields, type EvaluationSourceFieldPolicy } from "@/lib/terraqo/evaluation-source-policy";
import type {
  terraqoEvaluationAssessmentSchema,
  terraqoEvaluationDossierCreateSchema,
  terraqoEvaluationNoteSchema,
  terraqoEvaluationQuestionSchema,
  terraqoWorkNeedCreateSchema,
  terraqoWorkNeedRevisionSchema,
} from "@/lib/validations/terraqo";

type NeedCreate = z.infer<typeof terraqoWorkNeedCreateSchema>;
type NeedRevision = z.infer<typeof terraqoWorkNeedRevisionSchema>;
type DossierCreate = z.infer<typeof terraqoEvaluationDossierCreateSchema>;
type AssessmentInput = z.infer<typeof terraqoEvaluationAssessmentSchema>;
type NoteInput = z.infer<typeof terraqoEvaluationNoteSchema>;
type QuestionInput = z.infer<typeof terraqoEvaluationQuestionSchema>;

export class DiscoveryNeedsError extends Error {
  constructor(message: string, public readonly status = 400) {
    super(message);
    this.name = "DiscoveryNeedsError";
  }
}

const needInclude = {
  currentRevision: {
    include: { requirements: { orderBy: [{ priority: "asc" }, { sortOrder: "asc" }] } },
  },
} satisfies Prisma.TerraqoWorkNeedInclude;

const STOP_WORDS = new Set([
  "para", "como", "con", "del", "las", "los", "una", "uno", "por", "que", "se", "sin", "sobre",
  "trabajo", "servicio", "requiere", "necesita", "debe", "desde", "hasta", "entre", "esta", "este",
]);

export function normalizeDiscoveryTerms(values: Array<string | null | undefined>) {
  return [...new Set(values
    .flatMap((value) => (value ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("es-PE").split(/[^a-z0-9]+/))
    .filter((token) => token.length >= 3 && !STOP_WORDS.has(token)))];
}

export function explainDiscoveryMatch(input: {
  need: {
    title: string;
    problem: string;
    context?: string | null;
    activities: string[];
    requiredTools: string[];
    locationLabel?: string | null;
    requirements: Array<{ label: string; priority: "REQUIRED" | "DESIRED" }>;
  };
  evidence: {
    title: string;
    summary: string;
    outcome?: string | null;
    responsibilities: string[];
    methods: string[];
    tools: string[];
    skills: string[];
    locationLabel?: string | null;
  };
}) {
  const evidenceTerms = new Set(normalizeDiscoveryTerms([
    input.evidence.title,
    input.evidence.summary,
    input.evidence.outcome,
    ...input.evidence.responsibilities,
    ...input.evidence.methods,
    ...input.evidence.tools,
    ...input.evidence.skills,
    input.evidence.locationLabel,
  ]));
  const matches = (values: string[]) => normalizeDiscoveryTerms(values).filter((term) => evidenceTerms.has(term));
  const required = input.need.requirements
    .filter((requirement) => requirement.priority === "REQUIRED")
    .map((requirement) => ({ label: requirement.label, terms: matches([requirement.label]) }))
    .filter((requirement) => requirement.terms.length > 0);
  const desirable = input.need.requirements
    .filter((requirement) => requirement.priority === "DESIRED")
    .map((requirement) => ({ label: requirement.label, terms: matches([requirement.label]) }))
    .filter((requirement) => requirement.terms.length > 0);
  const activityTerms = matches([input.need.title, input.need.problem, input.need.context ?? "", ...input.need.activities]);
  const toolTerms = matches(input.need.requiredTools);
  const locationTerms = matches([input.need.locationLabel ?? ""]);

  return {
    required,
    desirable,
    activityTerms,
    toolTerms,
    locationTerms,
    hasEvidence: required.length + desirable.length + activityTerms.length + toolTerms.length + locationTerms.length > 0,
  };
}

type DiscoveryEvidenceFields = {
  title: string;
  summary: string;
  outcome: string | null;
  responsibilities: string[];
  methods: string[];
  tools: string[];
  skills: string[];
  locationLabel: string | null;
};

export function projectDiscoveryEvidenceFields(
  evidence: DiscoveryEvidenceFields,
  allowedFields: string[] | null,
) {
  const allowed = allowedFields === null ? null : new Set(allowedFields);
  const canRead = (field: string) => allowed === null || allowed.has(field);
  return {
    title: canRead("title") ? evidence.title : "",
    summary: canRead("summary") ? evidence.summary : "",
    outcome: canRead("outcome") ? evidence.outcome : null,
    responsibilities: canRead("responsibilities") ? evidence.responsibilities : [],
    methods: canRead("methods") ? evidence.methods : [],
    tools: canRead("tools") ? evidence.tools : [],
    skills: allowed === null ? evidence.skills : [],
    locationLabel: canRead("locationLabel") ? evidence.locationLabel : null,
  };
}

function fingerprint(payload: unknown) {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function criterionKey(input: { requirementId?: string; criterionLabel: string }) {
  if (input.requirementId) return `requirement:${input.requirementId}`;
  return `custom:${normalizeDiscoveryTerms([input.criterionLabel]).join("-") || fingerprint(input.criterionLabel).slice(0, 16)}`;
}

function revisionContentHash(payload: NeedCreate) {
  return fingerprint({
    ...payload,
    activities: [...payload.activities],
    requiredTools: [...payload.requiredTools],
    requirements: payload.requirements.map((requirement) => ({ ...requirement })),
  });
}

function revisionData(payload: NeedCreate, userId: string, revisionNo: number, operationKey: string) {
  return {
    revisionNo,
    title: payload.title,
    problem: payload.problem,
    activities: payload.activities,
    context: payload.context,
    locationLabel: payload.locationLabel,
    availableFrom: payload.availableFrom ? new Date(payload.availableFrom) : null,
    availableUntil: payload.availableUntil ? new Date(payload.availableUntil) : null,
    requiredTools: payload.requiredTools,
    endorsementNeeded: payload.endorsementNeeded,
    contentHash: revisionContentHash(payload),
    createdById: userId,
    operationKey,
    operationFingerprint: fingerprint(payload),
    requirements: {
      create: payload.requirements.map((requirement, sortOrder) => ({ ...requirement, sortOrder })),
    },
  };
}

export async function listWorkspaceNeeds(workspaceId: string) {
  return prisma.terraqoWorkNeed.findMany({
    where: { workspaceId, lifecycle: { not: "ARCHIVED" } },
    include: needInclude,
    orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
  });
}

export async function createWorkspaceNeed(input: {
  userId: string;
  workspaceId: string;
  operationKey: string;
  payload: NeedCreate;
  monthlyLimit?: number;
}) {
  const operationFingerprint = fingerprint(input.payload);
  const replay = async () => {
    const existing = await prisma.terraqoWorkNeed.findUnique({
      where: { createdById_operationKey: { createdById: input.userId, operationKey: input.operationKey } },
      include: needInclude,
    });
    if (!existing) return null;
    if (!isWorkspaceReplay(existing, { workspaceId: input.workspaceId, operationFingerprint }))
      throw new DiscoveryNeedsError("La clave de reintento ya fue usada con otra necesidad.", 409);
    return existing;
  };

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(async (tx) => {
        await tx.$queryRaw(Prisma.sql`SELECT id FROM icc."TerraqoWorkspace" WHERE id=${input.workspaceId} FOR UPDATE`);
        const existing = await tx.terraqoWorkNeed.findUnique({
          where: { createdById_operationKey: { createdById: input.userId, operationKey: input.operationKey } },
          include: needInclude,
        });
        if (existing) {
          if (!isWorkspaceReplay(existing, { workspaceId: input.workspaceId, operationFingerprint }))
            throw new DiscoveryNeedsError("La clave de reintento ya fue usada con otra necesidad.", 409);
          return existing;
        }
        if (input.monthlyLimit) {
          const now = new Date();
          const since = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
          const used = await tx.terraqoWorkNeed.count({ where: { workspaceId: input.workspaceId, createdAt: { gte: since } } });
          if (used >= input.monthlyLimit) throw new DiscoveryNeedsError("Alcanzaste el límite operativo del piloto. El historial permanece disponible.", 429);
        }
        const need = await tx.terraqoWorkNeed.create({
          data: {
            workspaceId: input.workspaceId,
            createdById: input.userId,
            operationKey: input.operationKey,
            operationFingerprint,
            revisions: { create: revisionData(input.payload, input.userId, 1, input.operationKey) },
          },
          include: { revisions: { select: { id: true, revisionNo: true } } },
        });
        const revision = need.revisions.find((item) => item.revisionNo === 1);
        if (!revision) throw new DiscoveryNeedsError("No se pudo fijar la primera versión.", 500);
        return tx.terraqoWorkNeed.update({
          where: { id: need.id },
          data: { currentRevisionId: revision.id },
          include: needInclude,
        });
      }, { isolationLevel: "Serializable" });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === "P2002" || error.code === "P2034")
      ) {
        const existing = await replay();
        if (existing) return existing;
        if (error.code === "P2034" && attempt < 2) {
          await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
          continue;
        }
      }
      throw error;
    }
  }
  throw new DiscoveryNeedsError("No se pudo completar la operación concurrente.", 503);
}

export async function reviseWorkspaceNeed(input: {
  userId: string;
  workspaceId: string;
  needId: string;
  operationKey: string;
  payload: NeedRevision;
}) {
  const { expectedVersion, ...content } = input.payload;
  const operationFingerprint = fingerprint(content);
  return prisma.$transaction(async (tx) => {
    const [locked] = await tx.$queryRaw<Array<{ id: string; version: number }>>(Prisma.sql`SELECT id, version FROM icc."TerraqoWorkNeed"
      WHERE id=${input.needId} AND "workspaceId"=${input.workspaceId} AND lifecycle <> 'ARCHIVED' FOR UPDATE`);
    if (!locked) throw new DiscoveryNeedsError("Necesidad no disponible.", 404);
    const replay = await tx.terraqoWorkNeedRevision.findUnique({
      where: { createdById_operationKey: { createdById: input.userId, operationKey: input.operationKey } },
      select: { needId: true, operationFingerprint: true },
    });
    if (replay) {
      if (replay.operationFingerprint !== operationFingerprint || replay.needId !== input.needId)
        throw new DiscoveryNeedsError("La clave de reintento ya fue usada con otra versión.", 409);
      const replayedNeed = await tx.terraqoWorkNeed.findFirst({
        where: { id: input.needId, workspaceId: input.workspaceId },
        include: needInclude,
      });
      if (!replayedNeed) throw new DiscoveryNeedsError("Necesidad no disponible.", 404);
      return replayedNeed;
    }
    if (locked.version !== expectedVersion)
      throw new DiscoveryNeedsError("La necesidad cambió en otra sesión. Recarga antes de editar.", 409);
    const revision = await tx.terraqoWorkNeedRevision.create({
      data: { needId: locked.id, ...revisionData(content, input.userId, locked.version + 1, input.operationKey) },
      select: { id: true },
    });
    return tx.terraqoWorkNeed.update({
      where: { id: locked.id },
      data: { currentRevisionId: revision.id, version: { increment: 1 } },
      include: needInclude,
    });
  }, { isolationLevel: "ReadCommitted" });
}

const publicWorkContext = {
  workspaceId: true, projectId: true, project: { select: { isPublic: true, deletedAt: true } },
} as const;

function hasStandaloneScope(row: {
  visibility: string; workspaceId: string | null; projectId: string | null;
  project: { isPublic: boolean; deletedAt: Date | null } | null;
}) {
  return row.visibility === "PUBLIC" && row.workspaceId === null &&
    (row.projectId === null || (row.project?.isPublic === true && row.project.deletedAt === null));
}

const candidateSelect = {
  id: true,
  title: true,
  summary: true,
  outcome: true,
  responsibilities: true,
  methods: true,
  tools: true,
  worklog: {
    select: {
      id: true,
      ...publicWorkContext,
      visibility: true,
      deletedAt: true,
      lifecycle: true,
      skills: true,
      locationLabel: true,
      occurredAt: true,
      currentRevisionId: true,
      professionalProfile: {
        select: {
          id: true,
          headline: true, username: true, status: true, visibility: true, liveCvVisibility: true,
          liveCvEnabled: true,
          user: { select: { name: true, image: true } },
        },
      },
      media: { where: { contentType: "image/webp" }, orderBy: [{ sortOrder: "asc" }, { id: "asc" }], take: 1, select: { id: true } },
      workCaseLinks: { where: { relationshipStatus: "CONFIRMED" }, select: { workCaseId: true }, orderBy: { workCaseId: "asc" }, take: 1 },
    },
  },
  shareItems: {
    where: { collection: { publicProjection: { ...publicSelectionPolicyWhere() }, lifecycle: { not: "ARCHIVED" } } },
    select: {
      id: true,
      allowedFields: true,
      collection: { select: { publicProjection: { select: { id: true, slug: true } } } },
    },
    orderBy: { id: "asc" },
  },
} satisfies Prisma.TerraqoWorklogRevisionSelect;

export async function discoverEvidenceForNeed(workspaceId: string, needId: string, filters: DiscoveryFilters = {}) {
  const need = await prisma.terraqoWorkNeed.findFirst({
    where: { id: needId, workspaceId, lifecycle: { not: "ARCHIVED" } },
    include: needInclude,
  });
  if (!need?.currentRevision) throw new DiscoveryNeedsError("La necesidad no tiene una versión activa.", 409);
  const revision = need.currentRevision;
  const publicProfile = {
    liveCvEnabled: true,
    ...(filters.availability ? { visibility: "PUBLIC" as const, liveCvVisibility: "PUBLIC" as const,
      username: { not: null }, status: filters.availability } : {}),
  };
  const eligible = {
    currentFor: { isNot: null },
    worklog: { deletedAt: null, lifecycle: "PUBLISHED", professionalProfile: publicProfile },
    OR: [
      { worklog: { ...standalonePublicWorklogWhere, professionalProfile: { liveCvVisibility: "PUBLIC" } } },
      { shareItems: { some: { collection: { lifecycle: { not: "ARCHIVED" }, publicProjection: publicSelectionPolicyWhere() } } } },
    ],
  } satisfies Prisma.TerraqoWorklogRevisionWhereInput;

  async function page(after?: string) {
    return prisma.terraqoWorklogRevision.findMany({
      where: after ? { ...eligible, id: { gt: after } } : eligible,
      orderBy: { id: "asc" }, select: candidateSelect, take: 150,
    });
  }

  async function project(candidates: Awaited<ReturnType<typeof page>>) {
    const pinnedProjections = publicationReviewEnabled() ? await loadPublicationProjections(prisma,
      candidates.flatMap(candidate => candidate.shareItems.flatMap(item => item.collection.publicProjection ? [item.collection.publicProjection.id] : []))) : null;
    return candidates.flatMap((candidate) => {
      const workKey = `${candidate.worklog.professionalProfile.id}:${candidate.worklog.workCaseLinks[0]?.workCaseId ?? candidate.worklog.id}`;
      const standalone = hasStandaloneScope(candidate.worklog) && candidate.worklog.professionalProfile.liveCvVisibility === "PUBLIC";
      const exposures = standalone
        ? [{ accessKind: "PUBLIC_CV" as const, accessReferenceId: candidate.worklog.id, allowedFields: null }]
        : candidate.shareItems.flatMap((item) => item.collection.publicProjection
          ? [{
              accessKind: "PUBLIC_SELECTION" as const,
              accessReferenceId: item.collection.publicProjection.id,
              allowedFields: item.allowedFields,
            }]
          : []);

      return exposures.flatMap((exposure) => {
        const publication = exposure.accessKind === "PUBLIC_SELECTION" ? pinnedProjections?.get(exposure.accessReferenceId) : undefined;
        const index = publication?.items.findIndex(item => item.revisionId === candidate.id) ?? -1;
        const pinned = index >= 0 ? publication?.items[index] : undefined;
        if (exposure.accessKind === "PUBLIC_SELECTION" && pinnedProjections && !pinned) return [];
        const allowedFields = pinned ? Object.keys(pinned.fields) : exposure.allowedFields;
        const data = pinned ? {
          title: pinned.fields.title ?? "", summary: pinned.fields.summary ?? "", outcome: pinned.fields.outcome ?? null,
          responsibilities: pinned.fields.responsibilities ?? [], methods: pinned.fields.methods ?? [], tools: pinned.fields.tools ?? [],
          skills: [], locationLabel: pinned.fields.locationLabel ?? null,
        } : {
          title: candidate.title,
          summary: candidate.summary,
          outcome: candidate.outcome,
          responsibilities: candidate.responsibilities,
          methods: candidate.methods,
          tools: candidate.tools,
          skills: candidate.worklog.skills,
          locationLabel: standalone ? null : candidate.worklog.locationLabel,
        };
        const visible = projectDiscoveryEvidenceFields(data, allowedFields);
        const reasons = explainDiscoveryMatch({ need: revision, evidence: visible });
        if (!reasons.hasEvidence) return [];
        const allowed = allowedFields === null ? null : new Set(allowedFields);
        const occurredAt = pinned ? (pinned.fields.occurredAt ? new Date(pinned.fields.occurredAt) : undefined)
          : (!allowed || allowed.has("occurredAt") ? candidate.worklog.occurredAt : undefined);
        const profile = candidate.worklog.professionalProfile;
        const identityPublic = profile.visibility === "PUBLIC" && profile.liveCvVisibility === "PUBLIC" && Boolean(profile.username);
        const availability = identityPublic ? profile.status : null;
        if (!matchesDiscoveryFilters(filters, visible, availability, occurredAt)) return [];
        const professionalHref = identityPublic ? "/cv/" + encodeURIComponent(profile.username!) : null;
        const slug = candidate.shareItems.find(item => item.collection.publicProjection?.id === exposure.accessReferenceId)?.collection.publicProjection?.slug;
        const evidenceHref = exposure.accessKind === "PUBLIC_CV"
          ? (professionalHref ? publicCvEvidenceHref(profile.username!, candidate.worklog.id) : null)
          : (slug ? "/selecciones/" + encodeURIComponent(slug) + (publication && publication.items.length > 1 && index >= 0 ? "?registro=" + (index + 1) : "") : null);
        const photo = standalone ? candidate.worklog.media[0]?.id : pinned?.mediaIds[0];
        const previewHref = photo && standalone && professionalHref
          ? "/api/public/cv/" + encodeURIComponent(profile.username!) + "/worklogs/" + encodeURIComponent(photo)
          : photo && !standalone && slug ? "/api/v1/public/selections/" + encodeURIComponent(slug) + "/media/" + encodeURIComponent(photo) : null;
        const result = {
          previewHref,
          needRevisionId: revision.id, professionalHref, evidenceHref, availability,
          missingRequired: revision.requirements.filter(item => item.priority === "REQUIRED" &&
            !reasons.required.some(match => match.label === item.label)).map(item => item.label),
          revisionId: candidate.id,
          worklogId: candidate.worklog.id,
          professionalProfileId: profile.id,
          professionalName: (identityPublic && profile.user.name) || "Profesional Terraqo",
          professionalImage: identityPublic ? profile.user.image : null,
          headline: identityPublic ? profile.headline : null,
          ...(allowed === null || allowed.has("title") ? { title: data.title } : {}),
          ...(allowed === null || allowed.has("summary") ? { summary: data.summary } : {}),
          ...(occurredAt ? { occurredAt } : {}),
          ...(visible.locationLabel ? { locationLabel: visible.locationLabel } : {}),
          accessKind: exposure.accessKind,
          accessReferenceId: exposure.accessReferenceId,
          reasons,
        };
        return [{ workKey, result }];
      });
    });
  }
  type Row = Awaited<ReturnType<typeof project>>[number]["result"];
  function compare(left: Row, right: Row) {
    return right.reasons.required.length - left.reasons.required.length ||
      (right.occurredAt?.getTime() ?? 0) - (left.occurredAt?.getTime() ?? 0) ||
      left.revisionId.localeCompare(right.revisionId);
  }
  // Retain the best authorized representative per work. Media count is never a ranking input.
  const groups = new Map<string, Row>();
  let cursor: string | undefined;
  while (true) {
    const batch = await page(cursor);
    for (const { workKey, result } of await project(batch)) {
      const previous = groups.get(workKey);
      if (!previous || compare(result, previous) < 0) groups.set(workKey, result);
    }
    if (batch.length < 150) break;
    cursor = batch[batch.length - 1].id;
    // A discarded group can re-enter later through a better matching revision.
    if (groups.size > 80) {
      for (const [key] of [...groups.entries()].sort((a,b) => compare(a[1], b[1])).slice(80)) groups.delete(key);
    }
  }
  return [...groups.values()].sort(compare).slice(0, 80);
}

async function resolveDossierSources(tx: Prisma.TransactionClient, actorId: string, revisionIds: string[], profileId: string, sourceRefs?: DossierCreate["sourceRefs"]) {
  const selected = new Map(sourceRefs?.map(ref => [ref.revisionId, ref]));
  if (sourceRefs && (selected.size !== sourceRefs.length || selected.size !== revisionIds.length || revisionIds.some(id => !selected.has(id))))
    throw new DiscoveryNeedsError("Cada evidencia requiere una referencia de acceso válida.", 422);
  const rows = await tx.terraqoWorklogRevision.findMany({
    where: { id: { in: revisionIds } },
    select: {
      id: true,
      contentHash: true,
      worklog: { select: { ...publicWorkContext, id: true, professionalProfileId: true, visibility: true, deletedAt: true, lifecycle: true, currentRevisionId: true, professionalProfile: { select: { liveCvEnabled: true, liveCvVisibility: true } } } },
      shareItems: {
        where: { collection: { lifecycle: { not: "ARCHIVED" } } },
        select: {
          allowedFields: true,
          collection: {
            select: {
              publicProjection: { select: { id: true, revokedAt: true } },
              grants: {
                where: { subjectUserId: actorId, inviteEmail: null, evaluationDossierId: null, lifecycle: "ACTIVE", revokedAt: null, expiresAt: { gt: new Date() }, scopes: { has: "VIEW_COLLECTION" } },
                select: { id: true, expiresAt: true },
                take: 1,
              },
            },
          },
        },
      },
    },
  });
  const byId = new Map(rows.map(row => [row.id, row]));
  const projectionIds = [...new Set(rows.flatMap(row => {
    return row.shareItems.flatMap(item => item.collection.publicProjection && !item.collection.publicProjection.revokedAt
      ? [item.collection.publicProjection.id] : []);
  }))];
  const enforceReview = publicationReviewEnabled();
  const snapshots = enforceReview ? await loadPublicationProjections(tx, projectionIds) : undefined;
  const legacyIds = new Set(!enforceReview && projectionIds.length ? (await tx.terraqoPublicProjection.findMany({
    where: { id: { in: projectionIds }, ...publicSelectionPolicyWhere() }, select: { id: true },
  })).map(projection => projection.id) : []);
  return revisionIds.map(revisionId => {
    const revision = byId.get(revisionId);
    if (!revision || revision.worklog.deletedAt || revision.worklog.lifecycle !== "PUBLISHED" || revision.worklog.currentRevisionId !== revision.id)
      throw new DiscoveryNeedsError("La evidencia seleccionada ya no está vigente.", 409);
    let accessKind: TerraqoEvaluationSourceAccessKind | null = null;
    let accessReferenceId: string | null = null;
    let allowedFields: EvaluationSourceFieldPolicy = null;
    const ref = selected.get(revisionId);
    const privateItem = ref ? undefined : revision.shareItems.find((item) => item.collection.grants.length > 0);
    const publicItem = revision.shareItems.find(item => {
      const projection = item.collection.publicProjection;
      return projection && !projection.revokedAt && (!ref || (ref.accessKind === "PUBLIC_SELECTION" && ref.accessReferenceId === projection.id))
        && (enforceReview ? snapshots?.get(projection.id)?.items.some(pinned => pinned.revisionId === revision.id) : legacyIds.has(projection.id));
    });
    if (hasStandaloneScope(revision.worklog) && revision.worklog.professionalProfile.liveCvEnabled && revision.worklog.professionalProfile.liveCvVisibility === "PUBLIC" && (!ref || (ref.accessKind === "PUBLIC_CV" && ref.accessReferenceId === revision.worklog.id))) {
      accessKind = "PUBLIC_CV";
      accessReferenceId = revision.worklog.id;
    } else if (privateItem?.collection.grants[0]) {
      // A direct grant remains valid even when the professional withdraws their
      // public CV. Never let an ineligible public path mask the actor's private
      // authorization.
      accessKind = "PRIVATE_GRANT";
      accessReferenceId = privateItem.collection.grants[0].id;
      allowedFields = privateItem.allowedFields;
    } else if (publicItem?.collection.publicProjection && revision.worklog.professionalProfile.liveCvEnabled) {
      accessKind = "PUBLIC_SELECTION";
      accessReferenceId = publicItem.collection.publicProjection.id;
      if (enforceReview) {
        const pinned = snapshots?.get(accessReferenceId)?.items.find(item => item.revisionId === revision.id);
        if (!pinned) throw new DiscoveryNeedsError("No existe autorización vigente para esta evidencia.", 403);
        allowedFields = Object.keys(pinned.fields);
      } else {
        if (!legacyIds.has(accessReferenceId)) throw new DiscoveryNeedsError("No existe autorización vigente para esta evidencia.", 403);
        allowedFields = publicItem.allowedFields;
      }
    }
    if (!accessKind || !accessReferenceId) throw new DiscoveryNeedsError("No existe autorización vigente para esta evidencia.", 403);
    if (revision.worklog.professionalProfileId !== profileId) throw new DiscoveryNeedsError("Todas las evidencias deben pertenecer al profesional evaluado.", 422);
    return {
      worklogRevisionId: revision.id,
      accessKind,
      accessReferenceId,
      accessSnapshot: {
        checkedAt: new Date().toISOString(),
        revisionHash: revision.contentHash,
        accessKind,
        accessReferenceId,
        allowedFields,
      },
    };
  });
}

// The HTTP session selects the workspace. Recheck live authority inside the
// transaction before returning private records, including idempotent replays.
async function requireDossierAdministrator(tx: Prisma.TransactionClient, actor: { userId: string; workspaceId: string }) {
  const user = await tx.user.findUnique({ where: { id: actor.userId }, select: { role: true } });
  const workspace = user && await tx.terraqoWorkspace.findFirst({
    where: {
      id: actor.workspaceId, active: true, deletedAt: null,
      ...(user.role === "SUPER_ADMIN" ? {} : { members: { some: { userId: actor.userId, active: true, role: { in: workspaceAdminMemberRoles } } } }),
    },
    select: { id: true },
  });
  if (!workspace) throw new DiscoveryNeedsError("No tienes acceso a las evaluaciones de este workspace.", 403);
}

export async function createEvaluationDossier(input: {
  userId: string;
  workspaceId: string;
  operationKey: string;
  payload: DossierCreate;
}) {
  if (new Set(input.payload.worklogRevisionIds).size !== input.payload.worklogRevisionIds.length)
    throw new DiscoveryNeedsError("Cada evidencia puede incorporarse una sola vez.", 422);
  const operationFingerprint = fingerprint(input.payload);
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw(Prisma.sql`SELECT id FROM icc."TerraqoWorkspace" WHERE id=${input.workspaceId} FOR UPDATE`);
    await requireDossierAdministrator(tx, input);
    const existing = await tx.terraqoEvaluationDossier.findUnique({
      where: { createdById_operationKey: { createdById: input.userId, operationKey: input.operationKey } },
      include: { sources: true },
    });
    if (existing) {
      if (!isWorkspaceReplay(existing, {
        workspaceId: input.workspaceId,
        operationFingerprint,
      }))
        throw new DiscoveryNeedsError("La clave de reintento ya fue usada con otro expediente.", 409);
      if (existing.lifecycle === "ARCHIVED") throw new DiscoveryNeedsError("Expediente no disponible.", 404);
      const available = await Promise.all(existing.sources.map(source => evaluationSourceIsAccessible(tx, input.userId, source)));
      if (available.some(access => !access)) throw new DiscoveryNeedsError("Alguna fuente perdió autorización.", 409);
      return existing;
    }
    const needRevision = await tx.terraqoWorkNeedRevision.findFirst({
      where: { id: input.payload.needRevisionId, need: { workspaceId: input.workspaceId, lifecycle: { not: "ARCHIVED" } } },
      select: { id: true },
    });
    if (!needRevision) throw new DiscoveryNeedsError("La versión de la necesidad no está disponible.", 404);
    const profile = await tx.terraqoProfessionalProfile.findUnique({ where: { id: input.payload.professionalProfileId }, select: { id: true } });
    if (!profile) throw new DiscoveryNeedsError("El perfil profesional no está disponible.", 404);
    const sources = await resolveDossierSources(tx, input.userId, input.payload.worklogRevisionIds, profile.id, input.payload.sourceRefs);
    return tx.terraqoEvaluationDossier.create({
      data: {
        workspaceId: input.workspaceId,
        needRevisionId: needRevision.id,
        professionalProfileId: profile.id,
        privateSummary: input.payload.privateSummary,
        createdById: input.userId,
        operationKey: input.operationKey,
        operationFingerprint,
        sources: { createMany: { data: sources.map(source => ({ ...source, addedById: input.userId })) } },
      },
      include: { sources: true },
    });
  }, { isolationLevel: "Serializable", maxWait: 10_000, timeout: 20_000 });
}

/** Attach only the frozen revisions covered by an explicit, named permission.
 * Persist retry identity on the immutable source rows, never replace an older
 * source's provenance, and reauthorize before returning an idempotent replay. */
export async function addGrantedEvaluationSources(input: {
  userId: string; dossierId: string; operationKey: string;
  payload: { grantId: string; worklogRevisionIds: string[] };
}) {
  const revisionIds = [...input.payload.worklogRevisionIds].sort();
  if (!revisionIds.length || revisionIds.length > 100 || new Set(revisionIds).size !== revisionIds.length)
    throw new DiscoveryNeedsError("Selecciona entre 1 y 100 evidencias distintas.", 422);
  const operationFingerprint = fingerprint({ dossierId: input.dossierId, grantId: input.payload.grantId, revisionIds });
  return prisma.$transaction(async tx => {
    // Serialize retry keys per actor across dossiers without locking User before
    // workspace authority locks. The dossier advisory lock excludes source races.
    await tx.$queryRaw(Prisma.sql`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${input.userId}, 2418))`);
    await tx.$queryRaw(Prisma.sql`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtextextended(${input.dossierId}, 2419))`);
    const grant = await authorizedEvaluationGrant(tx, { userId: input.userId, grantId: input.payload.grantId, dossierId: input.dossierId });
    if (!grant) throw new DiscoveryNeedsError("No existe autorización vigente para usar esta selección en el expediente.", 403);
    const items = revisionIds.map(id => grant.collection.items.find(item => item.revisionId === id));
    if (items.some(item => !item || item.revision.worklog.deletedAt || item.revision.worklog.lifecycle !== "PUBLISHED"
      || item.revision.worklog.currentRevisionId !== item.revisionId
      || item.revision.worklog.professionalProfileId !== grant.collection.professionalProfileId))
      throw new DiscoveryNeedsError("Alguna evidencia no está vigente o no pertenece a la autorización.", 409);
    const replay = await tx.terraqoEvaluationSource.findMany({
      where: { addedById: input.userId, accessSnapshot: { path: ["attachmentOperationKey"], equals: input.operationKey } },
      orderBy: { worklogRevisionId: "asc" },
    });
    if (replay.length) {
      if (replay.length !== revisionIds.length || replay.some((source, index) => source.dossierId !== input.dossierId
        || source.worklogRevisionId !== revisionIds[index] || source.accessReferenceId !== grant.id
        || (source.accessSnapshot as Prisma.JsonObject).attachmentOperationFingerprint !== operationFingerprint))
        throw new DiscoveryNeedsError("La clave de reintento ya fue usada con otra incorporación.", 409);
      const checks = await Promise.all(replay.map(source => evaluationSourceIsAccessible(tx, input.userId, source)));
      if (checks.some(access => !access)) throw new DiscoveryNeedsError("Alguna fuente perdió autorización.", 409);
      return { sources: replay, replayed: true };
    }
    const existing = await tx.terraqoEvaluationSource.count({ where: { dossierId: input.dossierId, worklogRevisionId: { in: revisionIds } } });
    if (existing) throw new DiscoveryNeedsError("Alguna evidencia ya está incorporada al expediente.", 409);
    const checkedAt = new Date().toISOString();
    await tx.terraqoEvaluationSource.createMany({ data: items.map(item => ({
      dossierId: input.dossierId, worklogRevisionId: item!.revisionId, accessKind: "PRIVATE_GRANT",
      accessReferenceId: grant.id, addedById: input.userId,
      accessSnapshot: { checkedAt, revisionHash: item!.revision.contentHash, accessKind: "PRIVATE_GRANT", accessReferenceId: grant.id,
        allowedFields: item!.allowedFields, evaluationDossierId: input.dossierId,
        attachmentOperationKey: input.operationKey, attachmentOperationFingerprint: operationFingerprint },
    })) });
    const sources = await tx.terraqoEvaluationSource.findMany({
      where: { dossierId: input.dossierId, worklogRevisionId: { in: revisionIds } }, orderBy: { worklogRevisionId: "asc" },
    });
    return { sources, replayed: false };
  }, { isolationLevel: "Serializable", maxWait: 10_000, timeout: 20_000 });
}

export async function evaluationSourceIsAccessible(
  tx: Prisma.TransactionClient,
  actorId: string,
  source: { dossierId?: string; accessKind: TerraqoEvaluationSourceAccessKind; accessReferenceId: string | null; worklogRevisionId: string; accessSnapshot: Prisma.JsonValue },
) {
  if (source.accessKind === "PUBLIC_CV") {
    const revision = await tx.terraqoWorklogRevision.findFirst({
      where: { id: source.worklogRevisionId, currentFor: { ...standalonePublicWorklogWhere, professionalProfile: { liveCvEnabled: true, liveCvVisibility: "PUBLIC" } } },
      select: { id: true },
    });
    return revision ? { allowedFields: constrainAllowedFields(null, source.accessSnapshot) } : null;
  }
  if (source.accessKind === "PUBLIC_SELECTION") {
    if (publicationReviewEnabled()) {
      const current = await tx.terraqoWorklogRevision.findFirst({ where: { id: source.worklogRevisionId,
        currentFor: { deletedAt: null, lifecycle: "PUBLISHED", professionalProfile: { liveCvEnabled: true } } }, select: { id: true } });
      if (!current) return null;
      const pinned = await readPublicationSource(tx, source.accessReferenceId ?? "", source.worklogRevisionId);
      return pinned ? { allowedFields: constrainAllowedFields(Object.keys(pinned.fields), source.accessSnapshot) } : null;
    }
    const item = await tx.terraqoShareCollectionItem.findFirst({
      where: {
        revisionId: source.worklogRevisionId,
        revision: { worklog: { professionalProfile: { liveCvEnabled: true } } },
        collection: { lifecycle: { not: "ARCHIVED" }, publicProjection: { id: source.accessReferenceId ?? "", ...publicSelectionPolicyWhere() } },
      },
      select: { allowedFields: true },
    });
    return item ? { allowedFields: constrainAllowedFields(item.allowedFields, source.accessSnapshot) } : null;
  }
  return privateEvaluationSourcePolicy(tx, actorId, source);
}

export async function readEvaluationSource(input: {
  userId: string; workspaceId: string; dossierId: string; sourceId: string;
}) {
  return prisma.$transaction(async (tx) => {
    await requireDossierAdministrator(tx, input);
    const source = await tx.terraqoEvaluationSource.findFirst({
      where: { id: input.sourceId, dossierId: input.dossierId,
        dossier: { workspaceId: input.workspaceId, lifecycle: { not: "ARCHIVED" } } },
      include: { worklogRevision: { select: { contentHash: true } } },
    });
    if (!source) throw new DiscoveryNeedsError("Fuente no disponible.", 404);
    // The original exposure and its frozen field selection govern every read.
    const projection = await authorizedSourceProjection(input.userId, {
      ...source, evaluationSourceId: source.id, contentHash: source.worklogRevision.contentHash,
    }, tx);
    if (!projection) throw new DiscoveryNeedsError("La fuente perdió autorización.", 410);
    return projection;
  }, { isolationLevel: "RepeatableRead" });
}

export async function listEvaluationDossiers(input: { userId: string; workspaceId: string }) {
  return prisma.$transaction(async (tx) => {
    await requireDossierAdministrator(tx, input);
    const dossiers = await tx.terraqoEvaluationDossier.findMany({
      where: { workspaceId: input.workspaceId, lifecycle: { not: "ARCHIVED" } },
      include: {
        needRevision: {
          select: {
            id: true,
            title: true,
            revisionNo: true,
            requirements: { orderBy: [{ priority: "asc" }, { sortOrder: "asc" }] },
          },
        },
        professionalProfile: { select: { id: true, headline: true, visibility: true, liveCvVisibility: true, liveCvEnabled: true, user: { select: { name: true, image: true } } } },
        sources: {
          include: { worklogRevision: { select: { id: true, title: true, contentHash: true } } },
          orderBy: { createdAt: "asc" },
        },
        assessments: {
          where: { current: true },
          include: { sourceLinks: { select: { sourceId: true } } },
          orderBy: { createdAt: "asc" },
        },
        notes: {
          include: { createdBy: { select: { name: true } } },
          orderBy: { createdAt: "desc" },
          take: 100,
        },
        questions: { where: { current: true, lifecycle: "DRAFT" }, orderBy: { createdAt: "asc" } },
      },
      orderBy: [{ updatedAt: "desc" }, { id: "desc" }],
    });

    // Interactive transactions use one connection: Promise.all alone cannot
    // eliminate repeated permission queries. Share pending reads per grant only
    // within this snapshot, then intersect every source's own frozen fields.
    const readPrivateSource = createPrivateEvaluationSourceReader(tx, input.userId);
    const publicAccess = new Map<string, ReturnType<typeof evaluationSourceIsAccessible>>();
    const readSource = async (source: (typeof dossiers)[number]["sources"][number]) => {
      if (source.accessKind === "PRIVATE_GRANT") return readPrivateSource(source);
      const key = JSON.stringify([source.accessKind, source.accessReferenceId, source.worklogRevisionId]);
      if (!publicAccess.has(key)) publicAccess.set(key, evaluationSourceIsAccessible(tx, input.userId, { ...source, accessSnapshot: null }));
      const current = await publicAccess.get(key)!;
      return current ? { allowedFields: constrainAllowedFields(current.allowedFields, source.accessSnapshot) } : null;
    };
    return Promise.all(dossiers.map(async (dossier) => {
      const accessibility = new Map<string, { allowedFields: EvaluationSourceFieldPolicy } | null>();
      await Promise.all(dossier.sources.map(async (source) => {
        accessibility.set(source.id, await readSource(source));
      }));
      const sources = dossier.sources
        .filter((source) => accessibility.get(source.id))
        .map((source) => {
          const policy = accessibility.get(source.id)!;
          const titleAllowed = policy.allowedFields === null || policy.allowedFields.includes("title");
          return {
            ...source,
            accessState: "ACTIVE" as const,
            worklogRevision: {
              id: source.worklogRevision.id,
              contentHash: source.worklogRevision.contentHash,
              ...(titleAllowed ? { title: source.worklogRevision.title } : {}),
            },
          };
        });
      const assessments = dossier.assessments.filter(assessment => assessment.sourceLinks.every(link => accessibility.get(link.sourceId))).map((assessment) => {
        const activeSourceIds = assessment.sourceLinks.map((link) => link.sourceId).filter((sourceId) => Boolean(accessibility.get(sourceId)));
        return {
          ...assessment,
          sourceIds: activeSourceIds,
          sourceState: activeSourceIds.length === assessment.sourceLinks.length ? "ACTIVE" as const : "SOURCE_REVOKED" as const,
          sourceLinks: undefined,
        };
      });
      const revokedCount = dossier.sources.length - sources.length;
      return {
        ...dossier,
        privateSummary: revokedCount ? null : dossier.privateSummary,
        professionalProfile: dossier.professionalProfile.liveCvEnabled && dossier.professionalProfile.visibility === "PUBLIC" &&
          dossier.professionalProfile.liveCvVisibility === "PUBLIC"
          ? { id: dossier.professionalProfile.id, headline: dossier.professionalProfile.headline, user: dossier.professionalProfile.user }
          : { id: dossier.professionalProfile.id, headline: null, user: { name: null, image: null } },
        sources,
        assessments,
        effectiveAnalysisStatus: revokedCount > 0 ? "SOURCE_REVOKED" as const : sources.length === 0 ? "INSUFFICIENT" as const : dossier.analysisStatus,
        revokedSourceCount: revokedCount,
      };
    }));
  }, { isolationLevel: "RepeatableRead", maxWait: 10_000, timeout: 30_000 });
}

export async function saveEvaluationAssessment(input: {
  userId: string;
  workspaceId: string;
  dossierId: string;
  operationKey: string;
  payload: AssessmentInput;
}) {
  const operationFingerprint = fingerprint(input.payload);
  const key = criterionKey(input.payload);
  return prisma.$transaction(async (tx) => {
    await requireDossierAdministrator(tx, input);
    const dossier = await tx.terraqoEvaluationDossier.findFirst({
      where: { id: input.dossierId, workspaceId: input.workspaceId, lifecycle: { not: "ARCHIVED" } },
      select: { id: true, needRevisionId: true },
    });
    if (!dossier) throw new DiscoveryNeedsError("Expediente no disponible.", 404);
    const sourceIds = [...new Set(input.payload.sourceIds)];
    const sources = sourceIds.length ? await tx.terraqoEvaluationSource.findMany({
      where: { id: { in: sourceIds }, dossierId: dossier.id },
      select: { id: true, dossierId: true, accessKind: true, accessReferenceId: true, worklogRevisionId: true, accessSnapshot: true },
    }) : [];
    if (sources.length !== sourceIds.length) throw new DiscoveryNeedsError("Alguna fuente no pertenece al expediente.", 422);
    const accessChecks = await Promise.all(sources.map((source) => evaluationSourceIsAccessible(tx, input.userId, source)));
    if (accessChecks.some((accessible) => !accessible)) throw new DiscoveryNeedsError("Alguna fuente fue retirada o perdió autorización.", 409);
    const replay = await tx.terraqoEvaluationAssessment.findUnique({
      where: { createdById_operationKey: { createdById: input.userId, operationKey: input.operationKey } },
    });
    if (replay) {
      if (replay.operationFingerprint !== operationFingerprint || replay.dossierId !== input.dossierId)
        throw new DiscoveryNeedsError("La clave de reintento ya fue usada con otra evaluación.", 409);
      return replay;
    }
    await tx.$queryRaw(Prisma.sql`SELECT id FROM icc."TerraqoEvaluationDossier" WHERE id=${dossier.id} FOR UPDATE`);
    if (input.payload.requirementId) {
      const requirement = await tx.terraqoNeedRequirement.findFirst({
        where: { id: input.payload.requirementId, revisionId: dossier.needRevisionId },
        select: { id: true },
      });
      if (!requirement) throw new DiscoveryNeedsError("El criterio no pertenece a la versión evaluada.", 422);
    }
    const current = await tx.terraqoEvaluationAssessment.findFirst({
      where: { dossierId: dossier.id, criterionKey: key, current: true },
      orderBy: { revisionNo: "desc" },
    });
    const currentRevisionNo = current?.revisionNo ?? 0;
    if (currentRevisionNo !== input.payload.expectedRevisionNo)
      throw new DiscoveryNeedsError("El criterio cambió en otra sesión. Recarga antes de guardar.", 409);
    if (current) await tx.terraqoEvaluationAssessment.update({ where: { id: current.id }, data: { current: false } });
    return tx.terraqoEvaluationAssessment.create({
      data: {
        dossierId: dossier.id,
        requirementId: input.payload.requirementId,
        criterionKey: key,
        criterionLabel: input.payload.criterionLabel,
        claimState: input.payload.claimState,
        rationale: input.payload.rationale,
        revisionNo: currentRevisionNo + 1,
        supersedesId: current?.id,
        createdById: input.userId,
        operationKey: input.operationKey,
        operationFingerprint,
        sourceLinks: { create: sourceIds.map((sourceId) => ({ sourceId })) },
      },
      include: { sourceLinks: true },
    });
  }, { isolationLevel: "Serializable" });
}

export async function addEvaluationNote(input: {
  userId: string;
  workspaceId: string;
  dossierId: string;
  operationKey: string;
  payload: NoteInput;
}) {
  const operationFingerprint = fingerprint(input.payload);
  return prisma.$transaction(async (tx) => {
    await requireDossierAdministrator(tx, input);
    const dossier = await tx.terraqoEvaluationDossier.findFirst({
      where: { id: input.dossierId, workspaceId: input.workspaceId, lifecycle: { not: "ARCHIVED" } },
      select: { id: true },
    });
    if (!dossier) throw new DiscoveryNeedsError("Expediente no disponible.", 404);
    const replay = await tx.terraqoEvaluationNote.findUnique({
      where: { createdById_operationKey: { createdById: input.userId, operationKey: input.operationKey } },
    });
    if (replay) {
      if (replay.operationFingerprint !== operationFingerprint || replay.dossierId !== input.dossierId)
        throw new DiscoveryNeedsError("La clave de reintento ya fue usada con otra nota.", 409);
      return replay;
    }
    return tx.terraqoEvaluationNote.create({
      data: {
        dossierId: dossier.id,
        body: input.payload.body,
        createdById: input.userId,
        operationKey: input.operationKey,
        operationFingerprint,
      },
    });
  }, { isolationLevel: "Serializable" });
}

export async function saveEvaluationQuestion(input: {
  userId: string;
  workspaceId: string;
  dossierId: string;
  operationKey: string;
  payload: QuestionInput;
}) {
  const operationFingerprint = fingerprint(input.payload);
  return prisma.$transaction(async (tx) => {
    await requireDossierAdministrator(tx, input);
    const dossier = await tx.terraqoEvaluationDossier.findFirst({
      where: { id: input.dossierId, workspaceId: input.workspaceId, lifecycle: { not: "ARCHIVED" } },
      select: { id: true },
    });
    if (!dossier) throw new DiscoveryNeedsError("Expediente no disponible.", 404);
    const replay = await tx.terraqoEvaluationQuestion.findUnique({
      where: { createdById_operationKey: { createdById: input.userId, operationKey: input.operationKey } },
    });
    if (replay) {
      if (replay.operationFingerprint !== operationFingerprint || replay.dossierId !== input.dossierId)
        throw new DiscoveryNeedsError("La clave de reintento ya fue usada con otra pregunta.", 409);
      return replay;
    }
    const current = input.payload.questionId ? await tx.terraqoEvaluationQuestion.findFirst({
      where: { id: input.payload.questionId, dossierId: dossier.id, current: true, lifecycle: "DRAFT" },
    }) : null;
    if (input.payload.questionId && !current) throw new DiscoveryNeedsError("La pregunta cambió o ya no es editable.", 409);
    const currentRevisionNo = current?.revisionNo ?? 0;
    if (currentRevisionNo !== input.payload.expectedRevisionNo)
      throw new DiscoveryNeedsError("La pregunta cambió en otra sesión. Recarga antes de guardar.", 409);
    if (current) await tx.terraqoEvaluationQuestion.update({ where: { id: current.id }, data: { current: false } });
    return tx.terraqoEvaluationQuestion.create({
      data: {
        dossierId: dossier.id,
        text: input.payload.text,
        revisionNo: currentRevisionNo + 1,
        supersedesId: current?.id,
        createdById: input.userId,
        operationKey: input.operationKey,
        operationFingerprint,
      },
    });
  }, { isolationLevel: "Serializable" });
}
