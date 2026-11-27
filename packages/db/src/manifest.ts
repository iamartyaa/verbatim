import { readFileSync } from "node:fs";
import path from "node:path";

// The same relative path from src/ (tests) and from dist/ (the compiled seed).
export const FIXTURES_DIR = path.join(import.meta.dirname, "../../../fixtures");

type ManifestDocument = {
  id: string;
  type: string;
  title: string;
  versions: { version: number; file: string }[];
};

export type SeedDocument = {
  id: string;
  type: string;
  title: string;
  /** Absolute path of the version 1 PDF. */
  file: string;
};

/**
 * What the seed inserts: every manifest document, version 1 only.
 * Later versions (the invoice's v2) are for a person to upload, to exercise re-extraction.
 */
export function readSeedDocuments(fixturesDir = FIXTURES_DIR): SeedDocument[] {
  const manifest: ManifestDocument[] = JSON.parse(
    readFileSync(path.join(fixturesDir, "documents.json"), "utf8"),
  );
  return manifest.map((document) => {
    const first = document.versions.find((v) => v.version === 1);
    if (!first)
      throw new Error(`${document.id} has no version 1 in documents.json`);
    return {
      id: document.id,
      type: document.type,
      title: document.title,
      file: path.join(fixturesDir, first.file),
    };
  });
}
