import { prisma } from "@/lib/prisma";
import { publicCvArchiveProfileSelect, publicCvProfileSelect, publishedCvProfileWhere, redactPrivateProjects } from "@/lib/terraqo/public-cv";
import { getPublicCvSeoProfile, publicCvJsonLd, publicCvSeoFacts } from "@/lib/terraqo/public-cv-seo";
import { publicWorkCase, publicWorkCaseCards } from "@/lib/terraqo/public-work-case";
import { listedCvSelections } from "@/lib/terraqo/publication-projection";
import { absoluteUrl } from "@/lib/utils";
import { declaredAvailabilityDate } from "@/lib/terraqo/professional-availability";

export const publicViews = {
  async seo(username: string) {
    const profile = await getPublicCvSeoProfile(username);
    return profile && { facts: publicCvSeoFacts(profile, username), updated: profile.updatedAt.getTime(), jsonLd: publicCvJsonLd(profile, username, absoluteUrl("/cv/"+username)) };
  },
  async summary(username: string) {
    const profile = await prisma.terraqoProfessionalProfile.findUnique({where: publishedCvProfileWhere(username), select: publicCvProfileSelect});
    if (!profile) return null;
    const [cases, selections, availabilityUpdatedAt] = await Promise.all([publicWorkCaseCards(username, 2), listedCvSelections(prisma,profile.id), declaredAvailabilityDate(profile)]);
    return {profile:redactPrivateProjects(profile), cases:cases.cards, selections, availabilityUpdatedAt};
  },
  async archive(username: string, record: string) {
    const profile = await prisma.terraqoProfessionalProfile.findUnique({where: publishedCvProfileWhere(username), select: {
      ...publicCvArchiveProfileSelect, worklogs: { ...publicCvArchiveProfileSelect.worklogs, ...(record ? {where:{...publicCvArchiveProfileSelect.worklogs.where,id:record},take:1}: {}) }
    }});
    return profile && redactPrivateProjects(profile);
  },
  async cases(username: string, after: string) {
    if (!await prisma.terraqoProfessionalProfile.findUnique({where:publishedCvProfileWhere(username),select:{id:true}})) return null;
    return publicWorkCaseCards(username, 12, after || undefined);
  },
  case: publicWorkCase,
};
