# AGENTS.md

Read this before changing anything in this repo. It is the contract every change is checked against. `spec/SPEC.md` describes today's wire protocol; where the two disagree, this file states the target and SPEC states what currently runs.

## The problem, without the domain

The repo reconciles a source description (A: Figma) onto an existing target (B: Unity Prefabs) that people also edit by hand. The mapping between the two is data that artists and agents edit. Nothing the system did not create, or was not told to touch, is overwritten.

Every part of the repo is one of five maps:

| Map | Job | Knows the domain? | Lives in |
|---|---|---|---|
| λ frontend lowering | A → SourceIR: flatten overrides and inheritance into `set`/`unset` facts and `from` (derivation) edges; give every node a stable id and ordered names | A only | `figma-adapter/`, `frontend/figma/` |
| ρ target adapter | B → TargetIR: nodes, parents, order, `from` edges, parts | B only | `backend/unity/` (`unityfile.mjs`, `view.mjs`, `yaml.mjs`, `cells.mjs`, `ids.mjs`), and the editor's `Apply.cs` |
| κ kernel | (SourceIR, TargetIR, Rules, Ownership) → Plan + Faults | **nothing** | `core/reconcile.mjs` and `core/rows.mjs`, and nothing else in `core/` |
| μ backend lowering | Plan → target edits: coordinate frames, value codecs, validation, diff | B only | `unity/Editor/` (`Land.cs`, companions), `backend/unity/value.mjs`; today also `valueAt`/`frameOf`/`composed` in `shell/mu.mjs` |
| apply | perform the edits | B only | `unity/Editor/` |

`shell/` composes the stages: `cli.mjs` is the process surface. Every command that pairs (`sync`, `add`, `tree`, `preview`, the pairs in `fields`) runs κ: `shell/unity-sync.mjs` wires λ, ρ and μ around `core/reconcile.mjs`. `shell/context.mjs` reads a request's rows, records and documents; `shell/mu.mjs` holds the μ helpers (`valueAt`, `previewLeaves`) and the `fields` refs. κ is the only engine: a request naming another (`engine`, `F2U_ENGINE`) is refused.

## The reconciliation algebra

`core/reconcile.mjs` states the signature in its header. The axioms:

- **Ax1 Stratification.** `apply ∘ μ ∘ κ ∘ (λ × ρ)`. Data flows one way; domain types appear only in λ, ρ, μ and apply.
- **Ax2 Zero domain.** κ treats every key, attribute, part name and value as an opaque label. It may compare them for equality, read rule-table order and name order, and look inside `{ $ref }`. Nothing else. *Law: relabelling commutes with κ.*
- **Ax3 Totality.** Parsers and κ are total. Bad input becomes a fault, never an exception. Recursion follows the parent and derivation relations, never a depth limit. A partial target yields `needs`. *Law: totality on corrupted worlds.*
- **Ax4 Pairing.** Explicit rule > record > derivation. Derivation pairs a node to the unbound target under its parent's counterpart whose derivation chain (δ⁺, one step or more) reaches its master's counterpart in the fewest steps. It pairs only when that nearest target is unique, the node is the only such source among its siblings, and no other node derives to the same target. A target bound by a rule or record is never derived to, and the search does not enter it. Ties are faults (`conflict`, `ambiguous`), never guesses. Nothing pairs by name or shape. Pair rows, like `none` rows, match only a node's specific names.
- **Ax5 Coverage.** Every node that is not excluded is paired, created, or blocked by a reported fault. Creates are seeded by source id and carry their parts (a whole `./p` row declares a part). A `none` row excludes only at the node's own (specific) name. *Laws: coverage, part declaration.*
- **Ax6 Ownership.** The system owns targets whose record still matches the current pairing, plus their copied members. Rules matched through a generic name (type, shared component key) write only owned targets. Claims are never written. *Laws: no clobbering, claims, rebind.*
- **Ax7 Resolution.** Per slot: best rank wins (name position, then table index). Different values at equal rank are a `conflict`. `unset` clears. A row with an explicit target (`=t`) writes even from a node with no counterpart. *Laws: order, precedence, retraction, explicit target.*
- **Ax8 Convergence.** μ compares values through a canonicaliser in source terms, never as raw target bytes. One apply reaches the fixpoint: the next run creates nothing, changes nothing, and still asserts every write. *Law: fixpoint through the identity backend.*
- **Ax9 Parity.** Humans, the GUI and agents use the same commands over the same plain-data files. *Law: serialisation.*
- **Ax10 External root of trust.** No command, agent or code change can weaken the checks. Guard changes go through the owner (see "Hard constraints").

The laws are in `core/reconcile.laws.test.mjs`. Each runs on seeded random brownfield worlds and asserts it is not vacuous.

## Where a new mapping goes

Try these in order and stop at the first that works:

1. **A rule row** in `unity/Templates/default.json` or a project table.
2. **The backend (μ):** a Unity companion (`IRoundtripCompanion` in `unity/Editor/`) or codec, when a Unity component needs its own value encoding, coordinate handling or validation.
3. **The frontend (λ):** `figma-adapter/`, when Figma does not export a fact you need. It emits the fact as data on the node.
4. **The kernel (κ):** only for a mechanism that is meaningful with every label replaced by a random string. Add it to `core/reconcile.mjs` as vocabulary, keep every law green, and add a law for it.

If you are about to write a Figma node type, a Unity class id, a script GUID, a property path, a coordinate formula or a value conversion into `core/reconcile.mjs`, stop: it belongs in steps 1–3. The naturality law will fail anyway.

## Never in `core/`

- Project component or script GUIDs, or Unity property paths beyond the engine serialization members listed in `core/guardrails.test.mjs` (stage folders only; the kernel files have none).
- Branches on Figma node types beyond the grandfathered entries in the guardrail allowlist.
- Pairing heuristics that guess a counterpart from names, sibling order or shape.
- Writing Unity assets, rasterizing, rendering, network access, or parsing Figma binaries.
- State that outlives one command. The editor runs one process per command.
- Anything but the kernel: `core/` holds `reconcile.mjs` and `rows.mjs` only, and they import nothing else. Stages import one way (frontend/ and backend/ → core/; shell/ → all). The adapter is loaded only by path in `shell/cli.mjs`.

## Verifying a change

- `npm test` on Node 22: the shell and SPEC tests, guardrails and the kernel laws.
- `npm run check:editor` (needs .NET 8+): compiles the engine-free editor sources at C# 9 and replays a real `sync` needs → objects transcript from each engine through them; the final leaves must match.
- `npm run check:adapter` (needs `npm install --no-save esbuild@0.28.2` in `figma-adapter/`): the committed adapter bundle must equal a fresh build of its sources.
- To see what a mapping does, send one JSON request to the CLI and read the answer: `node shell/cli.mjs < request.json`. `sync` returns `leaves` (planned writes), `facts` and `needs`. `add` plans a generation. `preview` returns exactly `add`'s plan plus the writes κ plans on the new objects.

## Hard constraints

These paths are guards: `AGENTS.md`, `CLAUDE.md`, `package.json`, `.github/`, `scripts/`, `core/guardrails.test.mjs`, `core/reconcile.laws.test.mjs` and `unity/Check~/` (the list is `GUARDS` in `scripts/check-guard-commits.mjs`).

- A commit changes guards or code, never both. CI (`guard-commits`) fails a pull request that has a mixed commit.
- The owner reviews every guard-only commit. Do not merge one yourself.
- Never weaken a law, an allowlist or a check to make code pass. Fix the code.
- Tests marked `todo` encode known bugs. Fix the code, then drop `todo` in a guard-only commit. Never delete them.
- Accepted residual risk: a guard weakened in one pull request and exploited in a later one is caught only by the owner's review of the guard-only commit.

## Every `core/` change

- Run `npm test`. Add a test; name it `SPEC <id>: …` if it enforces a SPEC invariant.
- Update `spec/SPEC.md` in the same change when behaviour, row semantics, identity or the request/answer shape changes.

## Owner decisions (settled)

- Records are ownership facts only. They live in their own files, not in rule tables, and never outrank an explicit rule.
- `structuralIn` (name and sibling-order pairing) leaves `core/`. Onboarding heuristics belong in a separate tool that proposes rows for a person to accept.
- Vector → sprite rasterization is a separate asset pipeline. `core/` sees only opaque asset references.
- Rule targets use an opaque `family:address` grammar. Only the Unity family has a backend; any other family is a fault until one exists.
- Convergence is judged by a canonicaliser in μ, never by raw byte equality.
- **Hierarchy mismatch inside an instance:** a master member with no target counterpart is created as a plain node under the instance (paired, or generated as a copy), with fault `underived`. Its members are not re-attached to an ancestor (no "elide" rule).
- **Sibling instances of one master** with no rule or record are `ambiguous`: reported, neither paired nor created. There is no ordinal fallback.
- **Reordering existing nodes** is deferred: only new nodes get `after`.
- **Table precedence is per Unity slot (Ax7).** A better-ranked table's row for a field does not hide a lower table's rows for that field that write other slots; each slot takes its own best row.
- **κ is the only engine.**
- **Derivation follows the chain (Ax4).** A member of a nested instance derives from its innermost master through every level of nesting (δ⁺), taking the nearest target, so a one-step match always wins where one exists. Creates implied by a copy follow the same chain.

## Open owner decisions (do not change behaviour until decided)

- None.
