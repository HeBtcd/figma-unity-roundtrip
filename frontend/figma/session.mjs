import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { identity } from "./identity.mjs";
import { unzip } from "./zip.mjs";

const read = (p) => JSON.parse(fs.readFileSync(p, "utf8").replace(/^\uFEFF/, ""));

export function documentDirectoryOf(outDirectory, sourcePath) {
  const base = path.basename(sourcePath).replace(/\.(json|zip|fig)$/i, "").replace(/[\\/:*?"<>|\x00-\u001f]+/g, "_").slice(0, 48) || "doc";
  let h = 2166136261;
  for (const ch of path.resolve(sourcePath)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return path.join(outDirectory, `${base}-${h.toString(16).padStart(8, "0")}`);
}

const stale = (out, ...inputs) =>
  !fs.existsSync(out) || inputs.some((p) => fs.existsSync(p) && fs.statSync(p).mtimeMs > fs.statSync(out).mtimeMs);
const sourceHash = p => {
  try {
    const s = fs.statSync(p);
    return `${s.size}:${s.mtimeMs}:${crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex")}`;
  } catch { return null; }
};
const hashFile = (dir, name) => path.join(dir, `${name}.sha1`);
const stampOf = (dir, name) => {
  try { return fs.readFileSync(hashFile(dir, name), "utf8"); } catch { return null; }
};
const stampWrite = (dir, name, stamp) => {
  if (!fs.existsSync(dir)) return;
  try {
    fs.writeFileSync(hashFile(dir, name), stamp);
  } catch (err) {
    if (!['EACCES', 'EPERM', 'EROFS', 'ENOENT'].includes(err?.code)) throw err;
  }
};
const UNZIP = fileURLToPath(new URL("./zip.mjs", import.meta.url));

export function designJsonOf(sourcePath, documentDirectory, opts = {}) {
  const lower = sourcePath.toLowerCase();
  let designPath = sourcePath;
  if (lower.endsWith(".fig"))
    throw new Error(`${sourcePath}: bare .fig is not a document source — import the plugin-exported .zip`);
  if (lower.endsWith(".zip")) {
    const documentSubdirectory = path.join(documentDirectory, "doc");
    designPath = path.join(documentSubdirectory, "design.json");
    const srcNow = sourceHash(sourcePath);
    const same = srcNow != null && fs.existsSync(designPath) && stampOf(documentDirectory, "doc") === srcNow;
    if (!same || stale(designPath, UNZIP)) {
      fs.rmSync(documentSubdirectory, { recursive: true, force: true });
      fs.mkdirSync(documentSubdirectory, { recursive: true });
      for (const [name, bytes] of unzip(fs.readFileSync(sourcePath))) {
        const to = path.join(documentSubdirectory, name);
        if (!to.startsWith(documentSubdirectory + path.sep)) throw new Error(`zip entry escapes the folder: ${name}`);
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.writeFileSync(to, bytes);
      }
      if (!fs.existsSync(designPath)) throw new Error(`${sourcePath} has no design.json`);
      if (srcNow != null) stampWrite(documentDirectory, "doc", srcNow);
    }
  }
  const own = path.join(path.dirname(designPath), "selection.fig");
  if (designPath !== sourcePath && fs.existsSync(own)) {
    const { fig2design, fig2designPath } = opts ?? {};
    if (typeof fig2design !== "function")
      throw new Error(`${sourcePath}: selection.fig requires opts.fig2design adapter`);
    const ownDesign = path.join(path.dirname(designPath), "selection.design.json");
    const inputs = fig2designPath ? [own, designPath, fig2designPath] : [own, designPath];
    if (stale(ownDesign, ...inputs)) {
      fig2design(own, ownDesign);
      const d = read(ownDesign), exported = read(designPath);
      d.images = { ...d.images, ...exported.images };
      d.rasters = { ...d.rasters, ...exported.rasters };
      if (exported.components) d.components = { ...d.components, ...exported.components };
      if (exported.componentSets) d.componentSets = { ...d.componentSets, ...exported.componentSets };
      if (exported.unsupported) d.unsupported = [...(d.unsupported ?? []), ...exported.unsupported];
      d._origin = exported._origin;
      d.document.name = exported.document?.name ?? d.document.name;
      fs.writeFileSync(ownDesign, JSON.stringify(d));
    }
    designPath = ownDesign;
  }
  return designPath;
}

export function documentOf(designJsonPath, opts = {}) {
  const design = read(designJsonPath);
  const meta = { origin: design._origin, figName: design._fig?.meta?.file_name, docName: design.document?.name };
  const resolveDesign = opts?.resolveDesign;
  if (typeof resolveDesign !== "function") return { document: design, meta };
  const restOverrides = new Map();
  const restOverriddenFields = new Map();
  if (!design._fig && design.document) {
    const ovByNodeId = new Map();
    const collectRestOvs = (node) => {
      if (!node || typeof node !== "object") return;
      if (node.type === "INSTANCE" && Array.isArray(node.overrides) && node.overrides.length > 0) {
        const wanted = new Map();
        for (const ov of node.overrides) {
          if (ov?.id && Array.isArray(ov.overriddenFields)) {
            wanted.set(ov.id, ov.overriddenFields);
            const prev = restOverriddenFields.get(ov.id) ?? [];
            restOverriddenFields.set(ov.id, [...new Set([...prev, ...ov.overriddenFields])]);
          }
        }
        if (Array.isArray(node.children)) {
          const scanKids = (c) => {
            if (!c || typeof c !== "object") return;
            const fields = c.id ? wanted.get(c.id) : null;
            if (fields) {
              const patch = {};
              for (const f of fields) {
                if (c[f] !== undefined) patch[f] = c[f];
                if (f === "characters" && c.textData !== undefined) patch.textData = c.textData;
              }
              if (Object.keys(patch).length > 0) ovByNodeId.set(c.id, patch);
            }
            for (const ch of c.children ?? []) scanKids(ch);
          };
          scanKids(node);
        }
      }
      for (const c of node.children ?? []) collectRestOvs(c);
    };
    collectRestOvs(design.document);
    for (const [k, v] of ovByNodeId) restOverrides.set(k, v);
  }
  const resolvedDoc = resolveDesign(design);
  if (design.rasters && !resolvedDoc.rasters) resolvedDoc.rasters = design.rasters;
  if (design.unsupported && !resolvedDoc.unsupported) resolvedDoc.unsupported = design.unsupported;
  if (restOverrides.size > 0 && resolvedDoc.document) {
    const applyRest = (node) => {
      if (!node || typeof node !== "object") return;
      const ov = node.id ? restOverrides.get(node.id) : null;
      if (ov) Object.assign(node, ov);
      for (const c of node.children ?? []) applyRest(c);
    };
    applyRest(resolvedDoc.document);
  }
  if (restOverriddenFields.size > 0) {
    resolvedDoc._restOverrides = Object.fromEntries(
      [...restOverriddenFields.entries()].map(([id, fields]) => [id, { fields, values: restOverrides.get(id) ?? {} }])
    );
  }
  if (design.components && !resolvedDoc.components) resolvedDoc.components = design.components;
  if (design.componentSets && !resolvedDoc.componentSets) resolvedDoc.componentSets = design.componentSets;
  return { document: resolvedDoc, meta };
}

export function documentIdOf(documentDirectory, sourcePath, { originFileKey = null, fileKey = null, documentId = null } = {}) {
  const key = originFileKey ?? (fileKey || null);
  if (documentId) return { fileKey: key, documentId: String(documentId), documentIdSource: "explicit" };
  if (key) return { fileKey: key, documentId: key, documentIdSource: originFileKey ? "origin" : "explicit-fileKey" };
  throw new Error(`no documentId available for ${sourcePath}: pass opts.documentId`);
}

export function previewsOf(meta, designDirectory, ident) {
  const previews = {};
  for (const [id, rel] of Object.entries(meta.origin?.previews ?? {})) {
    const abs = path.join(designDirectory, rel);
    if (fs.existsSync(abs)) previews[ident.address(id)] = abs;
  }
  return previews;
}

export function open(sourcePath, outDirectory, fileKey = null, opts = {}) {
  const directory = documentDirectoryOf(outDirectory, sourcePath);
  fs.mkdirSync(directory, { recursive: true });
  const designPath = designJsonOf(sourcePath, directory, opts);
  const { document, meta } = documentOf(designPath, opts);
  const id = documentIdOf(directory, sourcePath, {
    originFileKey: meta.origin?.fileKey ?? null,
    fileKey,
    documentId: opts?.documentId ?? null,
  });
  const ident = identity(document, id.fileKey);
  const fileName = path.basename(sourcePath).replace(/\.(json|zip)$/i, "");
  const file = meta.figName ?? meta.docName ?? fileName;
  return {
    source: sourcePath,
    outDirectory: directory,
    document,
    ident,
    previews: previewsOf(meta, path.dirname(designPath), ident),
    file,
    fileKey: id.fileKey,
    documentId: id.documentId,
    documentIdSource: id.documentIdSource,
  };
}
