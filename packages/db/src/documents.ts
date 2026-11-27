import type { DocumentSummary } from "@verbatim/core";
import { prisma } from "./client.js";

/** Every document with its current version. "Current" is the highest version number; it is never stored. */
export async function listDocuments(): Promise<DocumentSummary[]> {
  const documents = await prisma.document.findMany({
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    include: {
      versions: {
        orderBy: { version: "desc" },
        take: 1,
        // Named columns only, so the list never loads the PDF bytes.
        select: { version: true, status: true, error: true },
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
        // Placeholder until the progress query lands with the review work.
        progress: {
          total: 0,
          pending: 0,
          approved: 0,
          corrected: 0,
          carried_over: 0,
        },
      },
    ];
  });
}
