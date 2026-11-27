import type { DocumentSummary } from "@verbatim/core";
import { prisma } from "./client.js";
import { NEWEST_REVIEW, progressOf } from "./queries.js";

/** Every document with its current version. "Current" is the highest version number; it is never stored. */
export async function listDocuments(): Promise<DocumentSummary[]> {
  const documents = await prisma.document.findMany({
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: {
      versions: {
        orderBy: { version: "desc" },
        take: 1,
        // Named columns only, so the list never loads the PDF bytes.
        select: {
          version: true,
          status: true,
          error: true,
          // Only what a review state needs: the newest review's action and carry mark.
          values: {
            select: {
              reviews: {
                ...NEWEST_REVIEW,
                select: { action: true, carriedFromReviewId: true },
              },
            },
          },
        },
      },
    },
  });

  return documents.flatMap((document) => {
    const current = document.versions[0];
    // A document is always inserted together with its first version, so this only guards the type.
    if (!current) return [];
    return [
      {
        id: document.id,
        type: document.type,
        title: document.title,
        version: current.version,
        status: current.status,
        error: current.error,
        progress: progressOf(current.values),
      },
    ];
  });
}
