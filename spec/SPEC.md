# figma-unity-roundtrip Technical Specification

This document specifies the architecture, invariants, platform constraints, and data contracts of **figma-unity-roundtrip**.

## 1. Purpose and Scope

- **System boundary.** The system comprises a Unity Editor package (`unity/`), a dependency-free Node ESM kernel (`core/`), a Figma Desktop export plugin and `.fig`/design translator (`figma-adapter/`, mounted as a git submodule), and a deterministic render-IR normalizer (`render/`). The editor supplies live Unity object facts that the kernel cannot read from disk, and the kernel returns resolved writes and object-lookup requests (`needs`) back to the editor.
- **Two write modes: Generate and Sync.**
  - **Generate** materializes unbound Figma nodes into Unity GameObjects or nested Prefab instances and records generation ownership. Generation refuses any node that already has a counterpart (`already has a counterpart`).
  - **Sync** materializes leaf property writes for already paired or generated targets and converges Unity serialized state toward the rule-table interpretation of the Figma document.
- **Rule tables are project data, not kernel code.** Component and property mappings live in JSON rule tables (such as `default.json` and project-specific tables). The kernel consumes vocabulary tokens without owning project-specific component knowledge.
- **Document source.** The kernel ingests plugin-exported `.zip` archives containing `design.json`, image/raster assets, and optional embedded `selection.fig` (or an already extracted `.json`). Bare `.fig` files are rejected as direct document sources.
- **Explicit degradation.** Unsupported paint stacks, blend modes, or rich-text features degrade explicitly (`missing` sentinels, plain-text fallback, or explicit unsupported IR ops) rather than silently approximating values.
- **Isolated editor UX.** The Roundtrip window isolates itself from native Unity Hierarchy/Project/Selection/PingObject workflows; pairing uses in-window drag-and-drop and a dedicated picker.
- **Package immutability.** Objects under `Packages/` are never written. Writable targets and rule tables must reside under `Assets/`, and generation records files are strictly separated from rule tables.

## 2. Architecture and Axiomatic Design

The architecture is lower-triangular: upper layers constrain lower layers, and lower/display layers must not feed back into ownership, pairing, or write semantics.

| Functional Requirement (FR) | Design Parameter (DP) | Binding of FR to DP |
|---|---|---|
| **FR1 Bare-node construction** — unbound Figma nodes become plain generated GameObjects | Creation ownership (request `made` and records, Ax6) + `default.json` bare-type rules | Type-level rows write all field domains on plain objects the system owns. Generated objects carry deterministic fileIDs and baseline `type:224` (`RectTransform`). |
| **FR2 Prefab-instance placement & content** — bound `INSTANCE` nodes receive outer placement and internal content without structural leakage | Figma field-domain gate (`domainOf`: `placement`, `content`, `structure`) over native `default.json` | A type row `T` reaches a PrefabInstance root as `instance:T` for `placement` and `content` fields, and an object inside an instance as `member:T` for `content` fields only; `structure` rows reach only plain owned objects. Members are paired by rule, record or derivation (Ax4), never by name. Derivation follows the chain through every level of nested prefabs: a member pairs to the nearest target whose derivation chain reaches its master's counterpart, and a copy's implied members follow the same chain. |
| **FR3 Prefab-instance encapsulation** — the Unity source prefab owns internal layout and visual structure | Ownership (Ax6) + the role-keyed domain gate | Ownership is the record or `made` entry for the object itself, never inherited from an ancestor; `structure` and internal-member `placement` type rows never reach into PrefabInstances, while `content` rows and explicit component-member rows remain legal. |
| **FR4 Instance slot overrides** — explicit content slots plus `content` domain | Component-table explicit member rows + native `content` fallback | Explicit component-member rows (source-component targets folded into the instance) remain legal inside encapsulated prefabs alongside native `content` rows. |
| **FR5 Project-customizable mapping** — zero kernel hardcoding | Table-driven mechanism | Unity class IDs, script GUIDs, and serialized property paths are rule-table vocabulary (`type:<classId>` or `type:<classId>:<guid>`), project-orderable and overridable without kernel edits. |

**Dependency ordering axiom:** `ownership → pairing → explicit rules → type fallback → display`. Each layer depends only on layers above it.

This ordering governs authority and dependency direction—it does not suppress type rows when explicit key rows exist. Rows at every key in a node's name lattice emit independently, and one Figma field may fan out idempotently to multiple Unity targets.

## 3. Invariants

### 3.1 Kernel and Model Invariants

- **I-K1 Creation ownership and field-domain encapsulation.** The system owns an object whose record still matches the current pairing, or one listed in request `made` that a specific pair row binds (Ax6). Rows matched through a generic name (a Figma type, a shared component key) write only owned objects. Field domains come from `domainOf` in `frontend/figma/figma.mjs`:
  - `placement`: `name`, `visible`, `transform.m00`..`transform.m12`, `size.x`, `size.y`
  - `content`: `textData.characters`
  - `structure`: all other fields (e.g. `fillPaints`, `fontSize`, `layoutMode`, `cornerRadius`)
  Owned plain objects admit all domains; an owned PrefabInstance root admits `placement` and `content` (type rows reach it as `instance:T`); objects inside an instance admit `content` only (`member:T`). Explicit component-member rows remain legal inside instances; their source-component targets fold into the instance.
- **I-K2 Row emission independence.** Rows at every name emit independently: a row at the node's own key targeting an existing object does not shadow the type-level rows that write owned objects. Each Unity slot takes one value (I-K3), and fan-out of one Figma field to several slots is idempotent.
- **I-K3 Per-slot precedence.** Each Unity slot takes its best-ranked row: name position, then table index (Ax7). A better table's row for a field does not hide a lower table's rows for that field that write other slots. Different values at equal rank are a `conflict`.
- **I-K4 First whole-row decision.** The components a node has (the `fields` answer's `components`) come from the first name in its ordered lattice that has deciding whole rows (`field == ""` and `property == ""`): `none` wins at that name; object kind is recognized only at a component root (component key with no `/`); type rows other than `type:1` are component types. `type:1` is the anchor GameObject itself.
- **I-K5 `none` excludes a subtree.** A `none` row matches only a node's own (specific) names (Ax5). It excludes that node and every descendant from pairing, sync and generation; `tree` reports the excluding key as `skip` on each of them.
- **I-K6 Generation requires no counterpart.** `add` throws `already has a counterpart` when the node is already paired, and `marked not to generate` when it is excluded.
- **I-K7 Single ownership record channel.** Generation ownership records have the exact shape `[key, "", generatedGid, ""]`. Ownership comes only from records and request `made`; deleting a record removes generation ownership even if the Unity object still exists, and no heuristic may re-infer it.
- **I-K8 Kernel component agnosticism.** Kernel vocabulary is limited to `GlobalObjectId` grammar, `type:` grammar, `none`, and Figma field domains (`placement`/`content`/`structure`). Concrete project component GUIDs and serialized property paths belong strictly in rule tables (baseline `type:224` for plain UI generation and `type:1` anchor handling are engine mechanics, not project whitelists).
- **I-K9 Single-funnel leaf resolution.** Resolution and faults are materialized once in `Land.Materialize`. UI rendering and sync read `LeafResolution`/`LandedResolution` directly without re-validating gids or properties. Domain mismatches inherited from type-level rows are non-applicability rather than user-facing errors (`Land.VisibleFault`).
- **I-K10 Zip path containment.** Archive extraction verifies every output path stays inside the target `doc/` subdirectory and throws `zip entry escapes the folder` before writing any escaping path.
- **I-K11 Global component-token uniqueness.** All loaded documents share one component-token namespace; duplicate definitions throw `component X is defined in both A and B` rather than shadowing.
- **I-K12 Explicit misses for unsupported values.** Unsupported gradient, blend, or crop paint stacks return explicit `missing` sentinels (`miss('figma')`); unsupported rich-text styles fall back to plain text rather than fabricating approximations.

### 3.2 Editor and Write-Path Invariants

- **I-E1 Bulk writes bypass per-property Undo.** `RoundtripActions.UndoBatchLimit` is `64`. Passes with `leaves.Count <= 64` record Undo; larger batches execute via `Apply.Batch(..., useUndo: false)` using `ApplyModifiedPropertiesWithoutUndo()` to avoid Unity's native `PropertyUndoManager::Flush` overflow crash.
- **I-E2 File mutations funnel through `Workspace.Change`.** Unity Undo tracks only the singleton workspace object; before/after file content is replayed through cache keys in `Journal.edits` and `Workspace.OnUndoRedo`. Direct writes outside `Workspace.Change` are undo-invisible.
- **I-E3 Parent-first transform writes with per-target flush.** Placed transform leaves sort by ascending hierarchy depth, and `batch.Flush(last)` runs whenever the target transform changes so child anchor calculations observe updated parent state.
- **I-E4 Persistent PrefabInstance writes become explicit overrides.** Writes to persistent prefab-instance objects are injected into the instance's `PropertyModification` list (via `PrefabUtility.Get/SetPropertyModifications`), keyed by source object and bucketed by instance handle. Values matching the source prefab are reverted to keep instances override-clean.
- **I-E5 Driven properties are skipped.** Driven `RectTransform` properties and TextMeshPro `m_fontSize` when `m_enableAutoSizing` is enabled are never written as ordinary leaves.
- **I-E6 Unresolved raw nested-member gids never fall through to native resolution.** Unity's native `GlobalObjectId` resolver falls back to the source prefab object when no loaded instance context exists; writing there would corrupt the library prefab. Unresolved raw-pair member gids are skipped instead.
- **I-E7 Single writable rule target.** Rule edits write exclusively to `WriteTargetOf(CurrentDoc)`. Inherited tables are read-only; the built-in default document writes to `defaultPairs`.
- **I-E8 Mutation reentrancy guard.** Every mutating operation increments `RoundtripWindow.held`; asset-postprocessor reloads run only when `held == 0`.
- **I-E9 `Packages/` immutability.** Objects under `Packages/` are never modified.
- **I-E10 Inline resolution faults.** Every visible leaf resolution fault is rendered inline directly beneath its field row; tooltips may assist overflow but are never the sole fault channel.
- **I-E11 Explicit gestures only.** Passive loading, rendering, or inspecting a document produces zero rule, record, or scene mutations.
- **I-E12 Records files are not rule tables.** Generation records files cannot enter the rule chain (`Tables()`/`PairsRequest`) and are rejected as rule write targets. The editor sends their live rows in the request's `records` field; the kernel ranks them below every rule table, so an explicit row always outranks a record. A record that is not `[key, "", gid, ""]` is a `bad-record` fault.

## 4. Platform and Engine Constraints

### 4.1 Unity Engine and Serialization

- **Bulk Undo limit.** `SerializedObject.ApplyModifiedProperties()` registers Undo per property write; hundreds of writes in one pass can crash native `PropertyUndoManager::Flush`.
- **MonoScript filename binding.** Unity binds a `ScriptableSingleton` script reference only when the class name matches its `.cs` filename (`RoundtripSettings` lives in `RoundtripSettings.cs`, serialized to `ProjectSettings/Roundtrip.asset`).
- **Undo of generated files.** Because Unity Undo cannot track filesystem creation/deletion, generation undo parks prefabs/folders/meta files under `Library/RoundtripUndone/<group>/` and redo restores them; the parking directory clears once per editor session via `SessionState`.
- **ScriptableSingleton resave.** Undoing a `ScriptableSingleton` restores memory without marking the asset dirty; `RoundtripSettings` re-saves on every `Undo.undoRedoPerformed`.
- **64-bit fileIDs in JavaScript.** Unity fileIDs are signed 64-bit integers that can exceed `Number.MAX_SAFE_INTEGER`. Both `backend/unity/unityfile.mjs` and `backend/unity/yaml.mjs` preserve `fileID` and `guid` values as strings; other integer scalars convert to JS numbers only when `Number.isSafeInteger`. Minted fileIDs are masked to nonzero positive int63.
- **Nested prefab member XOR folding.** Nested prefab member fileIDs follow `(prefabInstanceFileID XOR sourceObjectFileID) & 0x7fffffffffffffff`, folded hop-by-hop across nesting levels. The folded `GlobalObjectId_V1-1-<guid>-<folded>-0` form is a shared kernel/editor convention resolved through `MemberMap`.
- **Live scene-object facts.** Unsaved or scene-instantiated objects (type-2 gids) cannot be read completely from `.unity`/`.prefab` files on disk, making editor-supplied `objects` facts and `needs` roundtrips mandatory.
- **Stripped YAML blocks.** A `stripped` block in Unity YAML carries identity through `m_CorrespondingSourceObject` and `m_PrefabInstance`; prefab variants inherit their root from source when no local parent exists.
- **Prefab-stage and preview-scene resolution.** Objects inside prefab stages or throwaway preview scenes do not resolve via standard asset-database gids and are resolved by stage traversal.
- **FileID tracking on move/save.** `Apply.Move` rewrites old/new folded member and instance IDs when Unity save hooks fire (`Workspace.Follow`); external edits outside Unity can invalidate rows if fileIDs change.
- **Optional uGUI/TMP reflection.** `RectTransform.drivenProperties` and TMP layout/mesh forcing use reflection to avoid brittle internal dependencies; generation attempts a one-time import of TMP Essential Resources if `TMP_Settings` is absent.
- **Preview render pipelines.** Preview capture branches on SRP (`RenderPipeline.SubmitRenderRequest`) vs Built-in (`Camera.Render`), using layer 31 (`1 << 31`), near plane `-1000`, and two canvas/layout force-update passes.

### 4.2 Kernel Process Model

- **One process per command.** `shell/cli.mjs` reads all stdin as one JSON request and writes one JSON response (`{ok:true,...}` or `{ok:false,error}`). The editor starts a fresh process for every command (`Kernel.ServeOnce`); there is no persistent server.
- **Timeouts and serialization.** `Kernel.cs` serializes requests through a `SemaphoreSlim` (`Turn`), enforces a 30 s async write timeout (`WriteTimeoutSeconds = 30`) and 120 s read timeout, and kills the process on timeout. `RenderIr` runs `render/figma-render.mjs` per call with a 30 s timeout and mtime+frameId caching.
- **Single-workspace memo.** `shell/model.mjs` keeps a single-entry workspace memo keyed by work directory and document stamps; refreshing or switching inputs rebuilds the workspace.
- **Sanitized error paths.** `ENOENT` errors reduce to `missing file: <basename>` by default; setting `F2U_DEBUG` returns full stack traces.

### 4.3 Figma, TextMeshPro, and Deterministic Render

- **Figma identity.** `.fig` node IDs use `sessionID:localID` with `0xffffffff` as unset. Dependency-canvas/internal/orphan nodes carrying `componentKey` are treated as remote library components; synthetic master canvas ID is `0:dependencies`; instance segment `I` prefixes not followed by `:` are stripped.
- **REST override preservation.** `frontend/figma/session.mjs` re-applies `overrides[].overriddenFields` (including `characters` → `textData` coupling) after `resolveDesign`.
- **Paint stack ordering.** Figma paints composite bottom-to-top; `fillPaints.N` addresses single layer `N` (0 at the bottom).
- **TextMeshPro rich-text mapping.** Uppercase, lowercase, underline, and strikethrough map to TMP tags (`TITLE`/`SMALL_CAPS` are unsupported); pixel letter spacing emits raw `cspace`, percent emits `em` (`value / 100`), and literal `<` escapes to `<noparse><</noparse>`. Enum writes target exact TMP member names (`Normal`, `NoWrap`, `Left`/`Center`/`Right`/`Justified`, `Top`/`Middle`/`Bottom`).
- **Render determinism.** `render/figma-render.mjs` produces byte-identical output for identical input bytes: no clock, randomness, or filesystem ordering; recursively sorted object keys; IR numbers fixed to `1e-6`.

## 5. Vocabulary and Data Contracts

### 5.1 Identity, Keys, and Object Addressing

- **GlobalObjectId wire form:** `GlobalObjectId_V1-<type>-<guid32hex>-<objectFileID>-<prefabFileID>`
  - `type = 1`: asset-file object (counts as a GameObject target when the asset path ends in `.prefab`)
  - `type = 2`: scene object
  - `type = 3`: `$ref` reference encoding
- **Zero-GUID sentinels:** `GlobalObjectId_V1-0-00000000000000000000000000000000-0-0` represents unsaved/no persistent identity; `GlobalObjectId_V1-2-00000000000000000000000000000000-0-0` is the virtual root container used during preview generation. Any `V1-` gid with an all-zero GUID is treated as non-persistent.
- **Fold arithmetic:** `Fold(a, b) = (a ^ b) & 0x7fffffffffffffff`. Nested asset members emit as `GlobalObjectId_V1-1-<guid>-<Fold(prefabId, objectId)>-0`; editor `MemberMap` accepts both raw `<objectId>/<prefabId>` and folded `f<folded>` keys. Identity is always `(asset guid, object fileID, prefab-instance context)` because copied prefabs can reuse fileIDs.
- **Figma node name lattice (`names`):** Ordered from most specific to most general:
  1. `own`: full node address (`fileKey;seg;seg`)
  2. `component`: component token (`token` at root, `token/relative;path` for members; includes component-set aliases when present). Components without a library key receive synthetic local token `~<documentId>/<nodeId>`.
  3. `type`: native Figma node type (`FRAME`, `TEXT`, `INSTANCE`, `VECTOR`, etc.)
  Nodes outside any component scope use `only` followed by `type`. When library metadata exists, `identity.mjs` canonicalizes node addresses via `overrideKey`/`componentKey` so instance members address canonical library keys rather than copy-local IDs.
- **Unity target type grammar:** `type:<classId>` or `type:<classId>:<scriptGuid32hex>`. Core Unity class IDs: `1` = GameObject, `4` = Transform, `224` = RectTransform, `223` = Canvas, `114` = MonoBehaviour (discriminated by script GUID), `1001` = PrefabInstance. Generated plain objects always include `type:224`.
- **Synthetic asset-reference keys:** `font:<family>/<style>` and `image:<hash>`, resolved via whole rows in rule tables.
- **Virtual package paths:** Unity packages are indexed under `Packages/<package.json name>/`.

### 5.2 Rule Rows, Tables, and Persistence

- **Row shape:** `[figmaKey, field, unityTarget, property]` — four strings with non-empty `unityTarget`. Whole rows have `field == ""` and `property == ""`.
- **Serialization:** Rule tables serialize as UTF-8 (no BOM) JSON with `"pairs"` placed last, rows sorted ordinally across all four columns, deduplicated, and formatted one row per line.
- **Rule-chain precedence:** Displayed lowest-to-highest (e.g. `default › project › Document.json`) and passed highest-to-lowest in `PairsRequest` so the document's writable table overrides project tables, which override `default.json`.
- **Upsert semantics (`SameSlot`):** Adding a row removes any existing row occupying the same `(figmaKey, field, property)` slot (and matching object-target-ness for whole rows).
- **Deterministic fileID minting:** `mintFileId` hashes seed strings `instance:<guid>/<key>`, `copy:<guid>/<key>`, or `plain:<parentGuid>/<key>` via SHA-256 truncated to nonzero positive int63, keeping regeneration IDs stable.
- **Built-in template vocabulary:** `unity/Templates/default.json` uses native Figma types only (no synthetic pseudo-types), referencing standard uGUI `Image` (`fe87c0e1cc204ed48ad3b37840f39efc`) and TextMeshPro `TMP_Text` (`f4688fdb7df04437aeb418b961361dc5`). Fan-out rules such as `transform.m00` → (`m_LocalEulerAnglesHint.z`, `m_LocalRotation`, `m_LocalScale.x`) and `fillPaints` → (`m_Color`, `m_Enabled`, `m_Sprite`) emit independently.
- **Versioned caches:** `backend/unity/view.mjs` persists `view-metas.json` (`v: 2`) and per-prefab caches (`PREFAB_CACHE_V = 2`) under `Library/Roundtrip`; extracted documents live under `<sanitized-name-max-48>-<fnv1a32>`. Any prefab change evicts the cross-linked prefab expansion cache globally.

### 5.3 Geometry and Value Conversion

- **Parent-box coordinate frame (`frameOf`):** Geometry is expressed in the bounding box of the Figma node corresponding to the Unity target's parent; intermediate Figma affine transforms are composed upward along that chain.
- **Root origin:** Root-level `transform.m02`/`transform.m12` are zeroed so generated trees position cleanly under their Unity parent.
- **Top-left template anchor:** Built-in generation templates use `anchorMin = anchorMax = pivot = (0, 1)` to align with Figma's y-down coordinate origin.
- **Placement solver:** RectTransform placement computes through real throwaway `f2u-parent`/`f2u-rect`/`f2u-plain` objects in a preview scene so Unity's own anchor/pivot math applies; values round to 4 decimal places. `m_LocalPosition` and `m_AnchoredPosition` are distinct and not interchangeable.
- **Rotation and mirroring:** 2×2 affine matrices decompose via `atan2`; negative determinant marks horizontal mirroring (`scale.x = -1`).
- **Figma field-kind vocabulary (`frontend/figma/figma.mjs`):** `paints`, `string`, `text.figma`, `bool`, `unit01`, `unit`, `rotation`, `px.left`, `px.top`, `px.width`, `px.height`, `px.font`, `font.name`, `ref.component`, `autoresize`, `align.h`, `align.v`, `styleids`, `styletable`, `text.runs`, and `any`.

### 5.4 Kernel/Editor RPC and Sync Loop

- **Request envelope:** `{ project, work, packages, docs, pairs, records, made, command }` where `work = <project>/Library/Roundtrip` and `command` is one of `status`, `tree`, `fields`, `sync`, `add`, or `preview`.
- **`sync` response shape:** `{ ok, leaves, facts, needs, faults }`. `faults` lists every rule row or record the kernel refused (`bad-row` with a `reason`, `bad-record`); a refused row never produces a leaf. `faults` also carries the kernel's pairing faults (`underived`, `ambiguous`, `conflict`, `missing-part`, …) and `awaits-create` for a node whose writes wait for `add` because `sync` never creates it, and `missing-target` for a target that cannot exist (its prefab file was read and lacks it, or the editor answered that it does not exist), which is then no longer asked for in `needs`.
- **`tree` response shape:** `{ nodes }`, one entry per non-internal frame node or master: `{ id, key, names, name, type, depth, parent, unity, pair, rect, visible, skip, role }`. The `nodes` array itself is the editor display order: depth-first with siblings in reverse Figma z order. Each `names` entry is `{ key, at, reach }`; `reach` is the authoritative kernel projection (`spec` or `gen`) for that wire name. `role` is `instance` for a rule-bound prefab-instance root, `member` inside one, and null otherwise. Under κ, `unity` is the node's counterpart in κ's plan (rule, record or derivation; `tree` has no object round, so scene objects named by rows are taken to exist), `pair` is the rule row (else the record) that pairs it, or null when it is derived, and `skip` is the specific name whose `none` row excludes the node or an ancestor. An excluded node is not paired.
- **`fields` response:** under κ, each field entry carries `path`, `value`, `kind` and display metadata `{ section, label, sectionOrder }` in addition to `pairs` and `refs`. Each field's `pairs` are the rows at the node's names that map it, one per slot (field, target, property), the best-ranked by name position then table (Ax7). A pair carries the target and value `sync` would write when κ resolves one (so the same object round assumptions as `tree`), and otherwise the row as declared, with no value: a target that cannot exist, a slot won by another row, or a generic row on a target the system does not own.
- **`preview` response shape:** `{ w, h, added, leaves }`, or `{ paired }` for a node with a counterpart, or `{ skipped: true }` for an excluded one. Under κ, `added` is exactly what `add` into the holder returns, and `leaves` (`{ index, type, field, property, value, box? }`) are the type-addressed writes κ plans on each new plain object, one row per slot (Ax7), in μ's values. A node `add` refuses is an error with `add`'s reason.
- **`add` response shape:** `{ ok, added, records }`; under κ also `faults` (those inside the generated subtree and on the masters its instances copy). Each `added` entry is `{ id, key, name, unity, parent }` plus one of `template` (a prefab guid to instantiate), `copy` + `members` (a scene object to clone), or `components` (a plain object). Under κ, `added` is the plan's creates under the node, parents first and siblings in source order: an instance root whose master is bound to a prefab root, or to an instance of one inside another prefab, instantiates that source prefab; a member the prefab lacks is a plain child with fault `underived`; a plain object carries every part its rows declare or write; nothing is planned under an object that already exists. `add` has no object round, so scene objects named by rows, records or `made` are taken to exist.
- **`fields` response shape:** `fields` answers exactly `{ ok, key, names, fields, components }` for one node — the node's first (most specific) name key, the ordered name lattice, per-cell entries with pair landings and reference rows, and the component decision. Raw node facts are not serialized as a flat map on this answer; per-node `facts` maps are carried exclusively by `sync` answers, keyed by the node's first name key.
- **Multi-pass sync:** Sync runs up to 3 passes (pass 0 reuses cache; subsequent passes refresh). Each pass runs up to 3 `needs`/`objects` resolution rounds, where the editor returns parent gid, outermost prefab source GUID, and component `{cls, object, script}` lists for requested gids. Sync terminates early once post-write readback matches pre-write state for every leaf. Setting `F2U_SYNC_TRACE` logs sync progress to `Library/roundtrip-sync-progress.jsonl`.
- **Prefab override encoding:** `PropertyModification` encodes bools as `"1"`/`"0"`, floats/doubles using invariant-culture `"R"`, vectors/colors/quaternions/rects per scalar component, and object references via `objectReference` with empty string value.
- **Editor state architecture:** `RoundtripWindow` is a thin UI shell over pure, UnityEngine-free `EditorFold` state and `EditorCmd` logs, with engine handles attached at the `Land` boundary. Async kernel requests use ticket-based superseding (`reloadQ`/`fieldsQ`/`unityQ`/`previewQ`) so stale responses are silently discarded.

### 5.5 Editor UI Contracts

- **Four-column workspace:** `[Figma Tree + Sketch]` | `[Figma Properties]` | `[Unity Inspector]` | `[Unity Target + Preview]`, with 62%/38% vertical splits on the outer columns.
- **BindSlot states:** Direct writable binding = clickable Linked icon (hover switches to Unlinked; click unbinds); inherited read-only binding = dimmed Linked icon (click navigates, never unbinds); fault = error icon + inline reason; unbound = hidden. 1:N bindings open a `GenericMenu` (escaping `/` as ` ∕ `).
- **Scope chips & legality:** Scope chips sort rarest-first by node count sharing the key; hovering a scope chip highlights affected rows (`f2u-row--lit`). Drop targets render lit (`f2u-droplit`) only when at least one legal scope produces a new `(key, field, target, prop)` tuple, and dim (`f2u-dropdim`) when legal but redundant. Non-own whole-object rows target asset identity (`assetGid`), never scene instance identity.
- **Type-level inspection:** Type-level rules inspect through hidden `HideAndDontSave` scratch objects (`TypeTarget`/`TypeComponentTarget`) in the preview scene so Unity's `SerializedObject`/`PropertyField` UI works uniformly.
- **Toolbar indicators:** The active write-target rule breadcrumb is bold; unsaved rule files show `*`; `default.json` may be disabled but not removed.

### 5.6 Export Archive and Render Pipeline Contracts

- **Plugin export archive (`figma-adapter`):** `plugin/manifest.json` registers **Roundtrip Export** (`documentAccess: "dynamic-page"`, no network access). Exported `.zip` files use stored (method 0) or raw-deflate (method 8) entries containing `design.json`, sniffed image binaries, 2× PNG rasters under `rasters/` for vector/filled shapes, capped-width previews, and optional `selection.fig`.
- **Translator (`figma-adapter/translator/translator.bundle.mjs`):** Unified ESM bundle exporting `{ fig2design, resolveDesign }`. Parses binary `fig-kiwi` or JSON `.fig`, decodes `_carry.` pluginData, resolves component masters/overrides/rescales, and retains uncovered wire fields under `_fig.uncovered`.
- **Render IR (`render/figma-render.mjs`):** Accepts `pages`, REST `document.children`, or single-node inputs; skips `internalOnly` / `0:dependencies` canvases; outputs `ir: "figma-render/1"` in document preorder (paint order) with local and composed visibility/opacity/transforms, explicit unsupported ops/warnings, and bounded instance expansion (max depth 16, cycle-guarded).

## 6. Design Rationale and Rejected Approaches

1. **No display-time validation.** Re-validating gids or properties during UI rendering creates a second truth path that can diverge from `Land.Materialize`. All fault decisions flow through `Land.VisibleFault` and display inline.
2. **No hardcoded component whitelists in the kernel.** Component types and property paths are project data; hardcoding them in `core/` breaks project customizability (FR5).
3. **No ancestor-climbing generation ownership.** Inheriting ownership from ancestors lets type-level `structure` rules penetrate nested PrefabInstances and corrupt source-owned internals. Ownership belongs to the object itself (its record or `made` entry), paired with field-domain gating (`domainOf`).
4. **No native-resolver fallback for raw nested-member gids.** Unity's native resolver silently falls back to the source prefab asset when an instance context is unloaded, risking library-prefab corruption.
5. **Use `PrefabUtility.Get/SetPropertyModifications` for prefab-asset instances.** `PrefabUtility.ApplyPropertyOverride` is unsupported in prefab-asset contexts and hand-editing serialized `m_Modifications` arrays does not persist reliably across `SaveAssets`.
6. **No generic `INSTANCE.fillPaints` type rules in `default.json`.** Figma `INSTANCE` nodes almost always carry empty top-level fills (visuals live on child layers); generic fill rules would disable or wipe template root `Image` components.
7. **No bare `.fig` as a direct document source.** Plugin-exported `.zip` archives bundle resolved `design.json`, image bytes, rasters, and metadata needed for deterministic ingestion.
8. **No silent lossy approximation.** Unsupported paints, blend modes, or text styles emit explicit misses/unsupported ops rather than silently diverging from Figma.
9. **No coupling to native Unity selection/ping hooks.** Keeping the Roundtrip window self-contained prevents inspector clicks and drags from mutating global Unity editor selection state.

## 7. Known Edge Cases and Open Areas

- **No pairing by name.** Instance members pair only through explicit rows, records, or prefab correspondence of an explicitly paired master member. Matching by node name or sibling order (`structuralIn`) was removed by owner decision; onboarding heuristics belong in a separate tool that proposes rows.
- **Multi-writer variant aliasing.** Multiple Figma variant keys targeting the same shared Unity prefab root or property can contend during sync unless explicitly scoped or separated into distinct prefabs.
- **Fixed-raster vs scaled-vector artwork.** Decorative assets authored as fixed-width Unity sprites conflict with per-variant Figma width scaling; teams should explicitly omit or bind such sub-elements per project convention.
- **External rule-file edits while Editor is open.** Saving from in-memory Roundtrip UI state can overwrite external edits to a rule JSON file; reload before editing in the Unity window.
- **`textAutoResize` vs TextMeshPro wrapping.** `default.json` maps `TEXT.textAutoResize` to `m_enableWordWrapping`; projects using newer TMP `m_TextWrappingMode` enums should override that row in a project rule table.
- **Sync second-pass sensitivity.** Layout-driven components or floating-point round-trip differences can cause leaves to report changes across consecutive sync passes; use `F2U_SYNC_TRACE` to diagnose non-converging properties.
