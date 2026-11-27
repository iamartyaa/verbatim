import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { prisma } from "./client.js";
import { readSeedDocuments } from "./manifest.js";

// Writes Postgres only. The worker's sweeper finds the queued rows and rings Redis.
// Safe to run twice: the document is an upsert, and version 1 goes in only when the
// document has no versions at all.
for (const seed of readSeedDocuments()) {
  const fileBytes = readFileSync(seed.file);

  const inserted = await prisma.$transaction(async (tx) => {
    await tx.document.upsert({
      where: { id: seed.id },
      create: { id: seed.id, type: seed.type, title: seed.title },
      update: {},
    });
    const versions = await tx.documentVersion.count({
      where: { documentId: seed.id },
    });
    if (versions > 0) return false;
    await tx.documentVersion.create({
      data: {
        documentId: seed.id,
        version: 1,
        fileName: path.basename(seed.file),
        fileBytes,
        sha256: createHash("sha256").update(fileBytes).digest("hex"),
        status: "queued",
      },
    });
    return true;
  });

  console.log(
    `${seed.id}: ${inserted ? "seeded version 1 as queued" : "already has versions, left alone"}`,
  );
}

await prisma.$disconnect();
