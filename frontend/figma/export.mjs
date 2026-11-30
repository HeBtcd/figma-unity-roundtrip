#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { open } from "./session.mjs";

const [source, outDirectory, documentId] = process.argv.slice(2);

try {
  if (!source) throw new Error("usage: node frontend/figma/export.mjs <source> <outDirectory> [documentId]");
  const doc = open(path.resolve(source), path.resolve(outDirectory ?? path.join(process.cwd(), "out")), null, { documentId: documentId ?? null });
  const documentJson = path.join(doc.outDirectory, "document.json");
  const payload = {
    file: doc.file,
    fileKey: doc.fileKey,
    documentId: doc.documentId,
    documentIdSource: doc.documentIdSource,
    previews: doc.previews,
    ...doc.document,
  };
  fs.writeFileSync(documentJson, JSON.stringify(payload));
  console.log(JSON.stringify({
    ok: true,
    outDirectory: doc.outDirectory,
    documentJson,
    file: doc.file,
    fileKey: doc.fileKey,
    documentId: doc.documentId,
    documentIdSource: doc.documentIdSource,
  }));
} catch (error) {
  console.log(JSON.stringify({ ok: false, error: String(error?.message ?? error) }));
  process.exitCode = 1;
}
