using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using UnityEditor;
using UnityEngine;
using Object = UnityEngine.Object;

namespace F2U
{
    sealed partial class RoundtripActions
    {
        readonly Workspace w;
        readonly EditorState state;
        readonly Func<Dictionary<string, object>, Dictionary<string, object>> reqFactory;
        readonly Func<string, string> figmaKindOf;
        readonly Action<string> onError;
        readonly Func<bool, Task> reloadCallback;
        readonly Action<List<Leaf>> onSyncLeaves;
        readonly Action<List<List<object>>, List<List<object>>> onRulesMutated;

        public List<SuppressedEntry> LastSuppressed { get; private set; } = new List<SuppressedEntry>();
        public List<SwapPlan> LastReplaces { get; private set; } = new List<SwapPlan>();
        public event Action<List<SuppressedEntry>, List<SwapPlan>> SyncDiagnosticsUpdated;
        public event Action<string, string, Object> Completed;
        int lastWrites;
        string lastSyncIssue;
        readonly List<(int pass, int planned, int issues, string note)> outsidePlans = new List<(int, int, int, string)>();
        readonly List<string> generationWarnings = new List<string>();
        readonly Dictionary<Object, List<RenderNotice>> renderLimits = new Dictionary<Object, List<RenderNotice>>();
        public List<RenderNotice> LastRenderNotices { get; private set; } = new List<RenderNotice>();
        public string LastResultIssue { get; private set; }
        public Object LastOutput { get; private set; }
        public List<object> LastFontIssues { get; private set; } = new List<object>();

        void ReportResult(string label, Object output = null)
        {
            var path = output != null ? AssetDatabase.GetAssetPath(output) : null;
            var limits = LastRenderNotices = renderLimits.Where(kv => kv.Key != null).SelectMany(kv => kv.Value).ToList();
            var notes = "";
            if (output != null && generationWarnings.Count > 0)
            {
                notes += "\n\nDuring generation (before sync)\n" + string.Join("\n", generationWarnings);
            }
            notes += RenderNotice.Block(limits);
            if (outsidePlans.Count > 0)
            {
                var peak = outsidePlans.Max(x => x.planned);
                var issues = outsidePlans.Max(x => x.issues);
                if (peak > 0) label += " (includes plans outside selection)";
                var scope = new List<string>();
                if (peak > 0) scope.Add($"{peak} planned writes");
                if (issues > 0) scope.Add($"{issues} issues");
                // Plans can repeat as the document settles. Group identical reports and never add their counts.
                notes += "\n\nElsewhere in the document, " + string.Join(", ", scope) + " (peak per pass)\n"
                    + string.Join("\n", outsidePlans.GroupBy(x => x.note).Select(g =>
                        (g.Count() == 1 ? "Pass " : "Passes ") + string.Join(", ", g.Select(x => x.pass)) + "\n" + g.Key));
            }
            if (limits.Count > 0 || (output != null && generationWarnings.Count > 0)) label += " with warnings";
            var detail = string.IsNullOrEmpty(path) ? label : label + "\n" + path;
            LastOutput = output;
            LastResultIssue = null;
            if (!string.IsNullOrEmpty(lastSyncIssue))
            {
                LastResultIssue = label + ". " + lastSyncIssue + (string.IsNullOrEmpty(path) ? "" : "\n" + path) + notes;
                onError?.Invoke(LastResultIssue);
                return;
            }
            Completed?.Invoke(label, detail + notes, output);
        }

        public RoundtripActions(
            Workspace w,
            EditorState state,
            Func<Dictionary<string, object>, Dictionary<string, object>> reqFactory,
            Func<string, string> figmaKindOf,
            Action<string> onError,
            Func<bool, Task> reloadCallback,
            Action<List<Leaf>> onSyncLeaves,
            Action<List<List<object>>, List<List<object>>> onRulesMutated = null)
        {
            this.w = w;
            this.state = state;
            this.reqFactory = reqFactory;
            this.figmaKindOf = figmaKindOf;
            this.onError = onError;
            this.reloadCallback = reloadCallback;
            this.onSyncLeaves = onSyncLeaves;
            this.onRulesMutated = onRulesMutated;
        }

        static bool Whole(List<object> r) => r[1] as string == "" && r[3] as string == "";
        static bool ComponentRow(List<object> r) => Whole(r) && r[2] is string u && u.StartsWith("type:", StringComparison.Ordinal) && u != "type:1";
        static bool IsRow(List<object> r) => r != null && r.Count == 4 && r.All(x => x is string) && ((string)r[2]).Length > 0;
        static bool ObjectTarget(string gid) =>
            gid != null && (gid.StartsWith("GlobalObjectId_V1-2-", StringComparison.Ordinal)
                || (gid.StartsWith("GlobalObjectId_V1-1-", StringComparison.Ordinal) && (AssetPathOf(gid) ?? "").EndsWith(".prefab", StringComparison.OrdinalIgnoreCase)));

        static string AssetPathOf(string gid) =>
            gid != null && GlobalObjectId.TryParse(gid, out var id) ? AssetDatabase.GUIDToAssetPath(id.assetGUID) : null;

        static bool WholeSentinel(string u) =>
            string.Equals(u, "none", StringComparison.Ordinal) || string.Equals(u, "pass", StringComparison.Ordinal);

        static bool IsConstField(string f) => !string.IsNullOrEmpty(f) && f[0] == '=';

        static bool SameSlot(List<object> r, List<object> pair)
        {
            if (r[0] as string != pair[0] as string || r[3] as string != pair[3] as string)
                return false;
            var rf = r[1] as string;
            var pf = pair[1] as string;
            if (IsConstField(rf) && IsConstField(pf))
                return string.Equals(r[2] as string, pair[2] as string, StringComparison.Ordinal);
            if (rf != pf) return false;
            if (pf != "" || pair[3] as string != "")
            {
                // A property can fan out to same-named fields on distinct template members.
                var left = r[2] as string;
                var right = pair[2] as string;
                if (left?.StartsWith("GlobalObjectId_", StringComparison.Ordinal) == true
                    && right?.StartsWith("GlobalObjectId_", StringComparison.Ordinal) == true) return left == right;
                return true;
            }
            if (ComponentRow(r) || ComponentRow(pair))
                return ComponentRow(r) && ComponentRow(pair) && string.Equals(r[2] as string, pair[2] as string, StringComparison.Ordinal);
            return (ObjectTarget(r[2] as string) || WholeSentinel(r[2] as string))
                == (ObjectTarget(pair[2] as string) || WholeSentinel(pair[2] as string));
        }

        public Task<bool> SetPair(List<object> pair, bool on, string label)
        {
            RoundtripWindow.LogGesture(on ? "pair" : "unpair", pair);
            if (!IsRow(pair)) return Task.FromResult(false);
            return on ? SetRows(label, new List<List<object>> { pair }, null)
                      : SetRows(label, null, new List<List<object>> { pair });
        }

        internal static List<TreeNode> TopMostNodes(IReadOnlyList<TreeNode> nodes, Func<string, TreeNode> findNode)
        {
            var result = new List<TreeNode>();
            if (nodes == null || nodes.Count == 0) return result;
            var selected = new HashSet<string>(StringComparer.Ordinal);
            foreach (var n in nodes)
                if (n != null && !string.IsNullOrEmpty(n.id)) selected.Add(n.id);
            foreach (var n in nodes)
            {
                if (n == null || string.IsNullOrEmpty(n.id)) continue;
                var hasSelectedAncestor = false;
                if (findNode != null)
                {
                    for (var p = n.parent != null ? findNode(n.parent) : null; p != null; p = p.parent != null ? findNode(p.parent) : null)
                    {
                        if (selected.Contains(p.id)) { hasSelectedAncestor = true; break; }
                    }
                }
                if (!hasSelectedAncestor) result.Add(n);
            }
            return result;
        }

        internal static List<TreeNode> GeneratableRoots(IReadOnlyList<TreeNode> nodes, Func<string, TreeNode> findNode)
            => TopMostNodes(nodes, findNode).FindAll(FigmaTreePane.CanGenerateNode);

        public Task<bool> SetBulkWholeRule(IReadOnlyList<TreeNode> nodes, string sentinel, bool on, string label, Func<string, TreeNode> findNode)
        {
            if (nodes == null || nodes.Count == 0) return Task.FromResult(false);
            var effective = on ? TopMostNodes(nodes, findNode) : nodes;
            var rows = new List<List<object>>();
            var seenKeys = new HashSet<string>(StringComparer.Ordinal);
            foreach (var n in effective)
            {
                if (n == null) continue;
                var key = on
                    ? (n.names != null && n.names.Count > 0 ? n.names[0] : null)
                    : string.Equals(sentinel, "none", StringComparison.Ordinal)
                        ? FigmaTreePane.ResolveExcludeKey(n)
                        : string.Equals(sentinel, "pass", StringComparison.Ordinal)
                            ? FigmaTreePane.ResolvePassKey(n)
                            : (n.names != null && n.names.Count > 0 ? n.names[0] : null);
                if (string.IsNullOrEmpty(key) || !seenKeys.Add(key)) continue;
                rows.Add(new List<object> { key, "", sentinel, "" });
            }
            if (rows.Count == 0) return Task.FromResult(false);
            RoundtripWindow.LogGesture(on ? "bulk-" + sentinel : "bulk-un-" + sentinel, rows.Count);
            return on ? SetRows(label, rows, null) : SetRows(label, null, rows);
        }

        static void AddScopeRow(List<List<object>> list, HashSet<string> seen, string key, string sentinel)
        {
            if (string.IsNullOrEmpty(key) || string.IsNullOrEmpty(sentinel)) return;
            if (!seen.Add(key + "\v" + sentinel)) return;
            list.Add(new List<object> { key, "", sentinel, "" });
        }

        public Task<bool> SetNodeScope(TreeNode n, string targetScope) =>
            n == null ? Task.FromResult(false) : SetBulkScope(new[] { n }, targetScope, null);

        public Task<bool> SetBulkScope(IReadOnlyList<TreeNode> nodes, string targetScope, Func<string, TreeNode> findNode)
        {
            if (nodes == null || nodes.Count == 0 || string.IsNullOrEmpty(targetScope))
                return Task.FromResult(false);

            var add = new List<List<object>>();
            var remove = new List<List<object>>();
            var seenAdd = new HashSet<string>(StringComparer.Ordinal);
            var seenRemove = new HashSet<string>(StringComparer.Ordinal);

            if (string.Equals(targetScope, "pass", StringComparison.Ordinal))
            {
                foreach (var n in nodes)
                {
                    if (n == null) continue;
                    var ownKey = n.names != null && n.names.Count > 0 ? n.names[0] : null;
                    var isContainer = n.children != null && n.children.Count > 0;
                    if (isContainer)
                    {
                        if (FigmaTreePane.IsExcluded(n))
                            AddScopeRow(remove, seenRemove, FigmaTreePane.ResolveExcludeKey(n), "none");
                        if (!FigmaTreePane.IsPassThrough(n))
                            AddScopeRow(add, seenAdd, ownKey, "pass");
                    }
                    else
                    {
                        if (FigmaTreePane.IsPassThrough(n))
                            AddScopeRow(remove, seenRemove, FigmaTreePane.ResolvePassKey(n), "pass");
                        if (!FigmaTreePane.IsExcluded(n))
                            AddScopeRow(add, seenAdd, ownKey, "none");
                    }
                }
            }
            else if (string.Equals(targetScope, "none", StringComparison.Ordinal))
            {
                foreach (var n in nodes)
                {
                    if (n == null) continue;
                    if (FigmaTreePane.IsPassThrough(n))
                        AddScopeRow(remove, seenRemove, FigmaTreePane.ResolvePassKey(n), "pass");
                }
                var roots = findNode != null ? TopMostNodes(nodes, findNode) : nodes;
                foreach (var n in roots)
                {
                    if (n == null) continue;
                    var ownKey = n.names != null && n.names.Count > 0 ? n.names[0] : null;
                    if (!FigmaTreePane.IsExcluded(n))
                        AddScopeRow(add, seenAdd, ownKey, "none");
                }
            }
            else if (string.Equals(targetScope, "normal", StringComparison.Ordinal))
            {
                foreach (var n in nodes)
                {
                    if (n == null) continue;
                    if (FigmaTreePane.IsExcluded(n))
                        AddScopeRow(remove, seenRemove, FigmaTreePane.ResolveExcludeKey(n), "none");
                    if (FigmaTreePane.IsPassThrough(n))
                        AddScopeRow(remove, seenRemove, FigmaTreePane.ResolvePassKey(n), "pass");
                }
            }
            else
            {
                return Task.FromResult(false);
            }

            if (add.Count == 0 && remove.Count == 0) return Task.FromResult(false);

            var label = targetScope == "pass" ? "Pass-through"
                : targetScope == "none" ? "Exclude"
                : "Include";
            RoundtripWindow.LogGesture(nodes.Count > 1 ? "bulk-scope-" + targetScope : "scope-" + targetScope, add.Count + remove.Count);
            return SetRows(label, add, remove);
        }

        public Task<bool> UnpairBulk(IReadOnlyList<TreeNode> nodes, Func<List<object>, bool> isWritable)
        {
            if (nodes == null || nodes.Count == 0) return Task.FromResult(false);
            var remove = new List<List<object>>();
            foreach (var n in nodes)
            {
                if (n?.pair == null || !IsRow(n.pair)) continue;
                if (isWritable != null && !isWritable(n.pair)) continue;
                if (!remove.Any(x => Workspace.Same(x, n.pair)))
                    remove.Add(n.pair);
            }
            if (remove.Count == 0) return Task.FromResult(false);
            RoundtripWindow.LogGesture("bulk-unpair", remove.Count);
            return SetRows("Unpair", null, remove);
        }

        public async Task<int> GenerateBulk(IReadOnlyList<TreeNode> nodes, Func<string, TreeNode> findNode)
        {
            using var hold = RoundtripWindow.Hold();
            if (nodes == null || nodes.Count == 0 || string.IsNullOrEmpty(w.CurrentDoc)) return 0;

            var eligible = GeneratableRoots(nodes, findNode);
            var skipped = TopMostNodes(nodes, findNode).Where(n => !FigmaTreePane.CanGenerateNode(n))
                .Select(n => n.name ?? n.id).ToList();
            if (eligible.Count == 0)
            {
                if (skipped.Count > 0) onError?.Invoke("Skipped (ineligible): " + string.Join(", ", skipped));
                return 0;
            }

            using var busy = state.EnterBusy("Generating", BusyDomain.Rule, BusyDomain.Unity, BusyDomain.Preview);
            await YieldFrame();
            await EnsureTmp();
            Undo.IncrementCurrentGroup();
            var group = Undo.GetCurrentGroup();
            w.SweepDead();
            var made = new List<Object>(eligible.Count);
            var generatedRoots = new List<object>(eligible.Count);
            var seen = new HashSet<string>();
            var failed = new List<string>();
            generationWarnings.Clear();
            lastSyncIssue = null;

            for (var i = 0; i < eligible.Count; i++)
            {
                var n = eligible[i];
                busy.SetLabel($"Generating ({i + 1}/{eligible.Count})");
                var beforeCount = made.Count;
                var into = n.parent != null ? findNode?.Invoke(n.parent)?.unity : null;
                try
                {
                    await GenerateOne(n, made, seen, RoundtripSettings.Generated, group, into, label => busy.SetLabel(label));
                    if (made.Count == beforeCount) skipped.Add(n.name ?? n.id ?? "?");
                    else generatedRoots.Add(n.id);
                }
                catch (Exception ex)
                {
                    Debug.LogException(ex);
                    failed.Add($"{n.name ?? n.id ?? "?"}: {ex.Message}");
                }
            }

            if (made.Count > 0)
            {
                RoundtripWindow.LogGesture("bulk-generate", made.Count);
                busy.SetLabel("Syncing document");
                await YieldFrame();
                await Sync(group, true, label => busy.SetLabel(label), generationRoots: generatedRoots);
                w.WritePending(RoundtripSettings.Records);
                Undo.CollapseUndoOperations(group);
                Journal.Collapse(group);
                busy.SetLabel("Reloading");
                if (reloadCallback != null) await reloadCallback(true);
            }

            var summary = $"Generated {made.Count} ({lastWrites} writes)";
            if (failed.Count > 0 || skipped.Count > 0)
            {
                var parts = new List<string>(2);
                if (failed.Count > 0) parts.Add("Failed: " + string.Join("; ", failed));
                if (skipped.Count > 0) parts.Add("Skipped: " + string.Join(", ", skipped));
                if (made.Count == 0)
                {
                    if (!string.IsNullOrEmpty(lastSyncIssue)) parts.Add(lastSyncIssue);
                    onError?.Invoke(string.Join(" | ", parts));
                    return 0;
                }
                // Keep font rows directly under the issue heading for the result popover.
                if (!string.IsNullOrEmpty(lastSyncIssue)) parts.Insert(0, lastSyncIssue);
                lastSyncIssue = string.Join("\n", parts);
            }
            ReportResult(summary, made.LastOrDefault());
            return made.Count;
        }

        public async Task<bool> SetRows(string label, List<List<object>> add, List<List<object>> remove, bool exact = false)
        {
            using var hold = RoundtripWindow.Hold();
            add = (add ?? new List<List<object>>()).Where(IsRow).ToList();
            remove = (remove ?? new List<List<object>>()).Where(IsRow).ToList();
            if (add.Count == 0 && remove.Count == 0) return false;

            var file = EditorState.CurrentWriteTarget(w, out var reason);
            if (file == null)
            {
                onError?.Invoke(reason);
                return false;
            }

            Undo.IncrementCurrentGroup();
            var group = Undo.GetCurrentGroup();
            Undo.SetCurrentGroupName(label);

            var rows = w.RowsAt(file);
            var touched = rows.RemoveAll(r => remove.Any(x => Workspace.Same(r, x))) > 0;
            foreach (var pair in add)
                touched |= rows.RemoveAll(r => exact ? Workspace.Same(r, pair) : SameSlot(r, pair)) > 0;
            foreach (var pair in add)
            {
                rows.Add(pair);
                touched = true;
            }

            if (!touched)
            {
                onError?.Invoke("Not in current document rule table: " + Path.GetFileName(file));
                return false;
            }

            w.Change(label, file, w.EditedRulesText(file, rows, add));
            Undo.CollapseUndoOperations(group);
            Journal.Collapse(group);
            if (onRulesMutated != null)
            {
                onRulesMutated(add, remove);
                return true;
            }
            if (reloadCallback != null) await reloadCallback(false);
            return true;
        }

        public Task AddComponentType(TreeNode n, string key, string addr)
        {
            return AddComponentTypes(new[] { (node: n, key) }, addr);
        }

        public async Task AddComponentTypes(IEnumerable<(TreeNode node, string key)> choices, string addr)
        {
            var selected = choices.Where(c => c.node != null && !string.IsNullOrEmpty(c.key))
                .GroupBy(c => c.key).Select(g => g.First()).ToList();
            if (selected.Count == 0) return;
            var current = w.CurrentDoc;
            var version = w.WorkspaceVersion;
            using var busy = state.EnterBusy("Adding component", BusyDomain.Rule);
            try
            {
                var query = new Dictionary<string, object> {
                    ["node"] = selected[0].node.id, ["projection"] = "component-rules",
                    ["selection"] = selected.Select(c => (object)new List<object> { c.node.id, c.key }).ToList(),
                };
                var reply = Checked(await Kernel.Run("fields", reqFactory(query)));
                if (!reply.At("ok").Flag()) return;
                if (current != w.CurrentDoc || version != w.WorkspaceVersion)
                {
                    onError?.Invoke("The document changed while adding the component. Select the layers again.");
                    return;
                }
                var add = new List<List<object>>();
                foreach (var entry in reply.At("groups").Arr())
                {
                    var key = entry.At("key").Str();
                    RoundtripWindow.LogGesture("add-component", new List<object> { key, addr });
                    foreach (var type in entry.At("types").Arr().Select(x => x.Str()).Append(addr).Distinct())
                        add.Add(new List<object> { key, "", type, "" });
                }
                if (add.Count == 0) throw new InvalidDataException("Could not read the existing component rules.");
                await SetRows("Add Component", add, null);
            }
            catch (Exception e) { onError?.Invoke(e.Message); }
        }

        public Task RemoveComponentType(List<object> row)
        {
            RoundtripWindow.LogGesture("remove-component", row);
            return SetRows("Remove Component", null, new List<List<object>> { row });
        }

        public bool SaveRules()
        {
            var paths = EditorState.PendingRulePaths();
            if (paths.Count == 0) return true;
            var wrote = false;
            try
            {
                foreach (var path in paths)
                {
                    var reason = EditorState.SaveBlockReason(path);
                    if (reason != null) throw new InvalidOperationException(path + "\n" + reason);
                }
                foreach (var path in paths) wrote |= w.WritePending(path);
                w.FlushPendingToDisk();
                if (EditorState.HasRulePending())
                    throw new IOException("Some rule tables are still pending. Check file permissions.");
            }
            catch (Exception ex)
            {
                onError?.Invoke("Could not save rules. " + ex.Message);
                return false;
            }
            finally
            {
                if (wrote) AssetDatabase.Refresh();
            }
            RoundtripWindow.RulesSaved();
            Completed?.Invoke($"Saved {paths.Count} rule " + (paths.Count == 1 ? "table" : "tables"), string.Join("\n", paths), null);
            return true;
        }

        public void DiscardPending()
        {
            var discarded = EditorState.PendingRulePaths();
            if (discarded.Count == 0) return;
            foreach (var path in discarded) w.SetPending(path, null);
            Journal.instance.edits.RemoveAll(e => e != null && discarded.Any(p => RoundtripSettings.SamePath(p, e.path)));
            w.Commit();
            _ = reloadCallback?.Invoke(false);
            Completed?.Invoke($"Discarded edits to {discarded.Count} rule " + (discarded.Count == 1 ? "table" : "tables"), string.Join("\n", discarded), null);
        }

        static Task YieldFrame()
        {
            var tcs = new TaskCompletionSource<bool>();
            EditorApplication.CallbackFunction tick = null;
            tick = () =>
            {
                EditorApplication.update -= tick;
                tcs.TrySetResult(true);
            };
            EditorApplication.update += tick;
            return tcs.Task;
        }

        public async Task<Object> GeneratePrefab(TreeNode n, string folder = null, string into = null)
        {
            using var hold = RoundtripWindow.Hold();
            if (n == null || string.IsNullOrEmpty(w.CurrentDoc)) return null;
            using var busy = state.EnterBusy("Generating", BusyDomain.Rule, BusyDomain.Unity, BusyDomain.Preview);
            await YieldFrame();
            await EnsureTmp();
            Undo.IncrementCurrentGroup();
            var group = Undo.GetCurrentGroup();
            w.SweepDead();
            var made = new List<Object>();
            generationWarnings.Clear();
            lastSyncIssue = null;
            // Programmatic generation can bypass the UI's "already linked"
            // guard. Only reuse the current document's own generation record.
            var record = w.RowsReadOnlyAt(RoundtripSettings.RecordsFile(w.CurrentDoc))
                .FirstOrDefault(row => IsRow(row) && Whole(row) && row[0].Str() == n.key
                    && (string.IsNullOrEmpty(n.unity) || row[2].Str() == n.unity));
            var existing = record != null ? ResolveGeneratedObject(record[2].Str()) : null;
            if (existing != null) made.Add(existing);
            else await GenerateOne(n, made, new HashSet<string>(), folder ?? RoundtripSettings.Generated, group, into, label => busy.SetLabel(label));
            if (made.Count == 0)
            {
                if (string.IsNullOrEmpty(lastSyncIssue)) onError?.Invoke("No object generated for " + n.name + ". Check the layer and its rules.");
                return null;
            }
            busy.SetLabel("Syncing document");
            await YieldFrame();
            var usedUndo = await Sync(group, true, label => busy.SetLabel(label), generationRoots: new List<object> { n.id });
            w.WritePending(RoundtripSettings.Records);
            if (usedUndo) Undo.CollapseUndoOperations(group);
            Journal.Collapse(group);
            busy.SetLabel("Reloading");
            if (reloadCallback != null) await reloadCallback(true);
            var output = made[made.Count - 1];
            ReportResult((record != null && existing != null ? "Synced " : string.IsNullOrEmpty(into) ? "Generated " : "Added ") + n.name + $" ({lastWrites} writes)", output);
            return output;
        }

        public async Task RunSync(int group = -1, bool fresh = false)
        {
            generationWarnings.Clear();
            using var busy = state.EnterBusy("Syncing", BusyDomain.Rule, BusyDomain.Unity, BusyDomain.Preview);
            try
            {
                await YieldFrame();
                w.SweepDead();
                await Sync(group, fresh, label => busy.SetLabel(label));
                busy.SetLabel("Reloading");
                if (reloadCallback != null) await reloadCallback(false);
                ReportResult(lastWrites == 0 && string.IsNullOrEmpty(lastSyncIssue) ? "No changes" : $"Synced {lastWrites} properties");
            }
            catch (Exception e)
            {
                Debug.LogException(e);
                onError?.Invoke("Sync failed: " + e.Message);
            }
        }

        public async Task<bool> ConfirmSwap(string nodeId)
        {
            if (string.IsNullOrEmpty(nodeId)) return false;
            using var busy = state.EnterBusy("Swapping Prefab", BusyDomain.Rule, BusyDomain.Unity, BusyDomain.Preview);
            try
            {
                await YieldFrame();
                w.SweepDead();
                var confirm = new HashSet<string>(StringComparer.Ordinal) { nodeId };
                await Sync(-1, true, label => busy.SetLabel(label), confirm);
                busy.SetLabel("Reloading");
                if (reloadCallback != null) await reloadCallback(true);
                ReportResult("Prefab swap, " + lastWrites + " writes");
                return string.IsNullOrEmpty(lastSyncIssue);
            }
            catch (Exception e)
            {
                Debug.LogException(e);
                onError?.Invoke("Prefab swap failed: " + e.Message);
                return false;
            }
        }

        static string DroppedReport(List<(string why, Leaf leaf)> dropped, IReadOnlyDictionary<string, Object> resolved)
        {
            if (dropped.Count == 0) return null;
            string Location(Leaf leaf)
            {
                var id = leaf.Unity;
                if (!string.IsNullOrEmpty(id) && resolved.TryGetValue(id, out var target) && target != null)
                {
                    var node = target is Component component ? component.transform : (target as GameObject)?.transform;
                    if (node != null)
                        return AnimationUtility.CalculateTransformPath(node, null) + " / " + leaf.Property;
                }
                return (leaf.at ?? id) + " / " + leaf.Property;
            }
            var lines = dropped.GroupBy(d => d.why).OrderByDescending(g => g.Count()).Select(g =>
                g.Key + "\n" + string.Join("\n", g.Take(3).Select(d => "  " + Location(d.leaf))) +
                (g.Count() > 3 ? "\n  " + (g.Count() - 3) + " more" : ""));
            return "Figma Unity Roundtrip sync: " + dropped.Count + " planned write(s) not made in Unity\n" + string.Join("\n", lines);
        }

        Dictionary<string, object> Checked(Dictionary<string, object> answer)
        {
            if (!answer.At("ok").Flag() && !answer.At("superseded").Flag())
            {
                lastSyncIssue = answer.At("error").Str() ?? Json.Write(answer);
                onError?.Invoke(lastSyncIssue);
            }
            return answer;
        }

        sealed class SyncTrace : IDisposable
        {
#if F2U_SYNC_TRACE
            readonly List<string> lines = new List<string>();
            static string TraceFile => Path.Combine(Directory.GetCurrentDirectory(), "Library", "roundtrip-sync-progress.jsonl");
#endif
            [System.Diagnostics.Conditional("F2U_SYNC_TRACE")]
            public void Mark(string phase, int pass = -1, int count = -1)
            {
#if F2U_SYNC_TRACE
                lines.Add(Json.Write(new Dictionary<string, object>
                {
                    ["time"] = DateTime.UtcNow.ToString("o"),
                    ["phase"] = phase,
                    ["pass"] = pass,
                    ["count"] = count,
                }));
#endif
            }

            public void Dispose()
            {
#if F2U_SYNC_TRACE
                try { File.WriteAllLines(TraceFile, lines); } catch { }
#endif
            }
        }

        static int WriteImageAssets(List<object> imageAssets)
        {
            if (imageAssets == null) return 0;
            var written = 0;
            foreach (var item in imageAssets)
            {
                var sourcePath = item.At("sourcePath").Str();
                var assetPath = item.At("assetPath").Str();
                var hash = item.At("hash").Str();
                try
                {
                    if (string.IsNullOrEmpty(sourcePath) || string.IsNullOrEmpty(assetPath) || !File.Exists(sourcePath))
                    {
                        Debug.LogWarning("Figma Unity Roundtrip write-image: missing source image " + (hash ?? ""));
                        continue;
                    }
                    assetPath = assetPath.Replace('\\', '/');
                    if (!assetPath.StartsWith("Assets/", StringComparison.Ordinal) || assetPath.Split('/').Any(x => x == ".."))
                    {
                        Debug.LogWarning("Figma Unity Roundtrip write-image: refused path " + assetPath);
                        continue;
                    }
                    if (File.Exists(assetPath)) continue;

                    var dir = Path.GetDirectoryName(assetPath)?.Replace('\\', '/');
                    var newFolders = new List<string>();
                    for (var d = dir; !string.IsNullOrEmpty(d) && !AssetDatabase.IsValidFolder(d); d = Path.GetDirectoryName(d)?.Replace('\\', '/'))
                        newFolders.Insert(0, d);
                    foreach (var d in newFolders)
                    {
                        var slash = d.LastIndexOf('/');
                        if (slash > 0 && AssetDatabase.IsValidFolder(d.Substring(0, slash)))
                            AssetDatabase.CreateFolder(d.Substring(0, slash), d.Substring(slash + 1));
                        else
                        {
                            Directory.CreateDirectory(d);
                            AssetDatabase.ImportAsset(d);
                        }
                    }

                    File.WriteAllBytes(assetPath, File.ReadAllBytes(sourcePath));
                    AssetDatabase.ImportAsset(assetPath, ImportAssetOptions.ForceSynchronousImport);

                    var importer = AssetImporter.GetAtPath(assetPath) as TextureImporter;
                    if (importer != null)
                    {
                        importer.textureType = TextureImporterType.Sprite;
                        importer.spriteImportMode = SpriteImportMode.Single;
                        // Figma's image matrix addresses the full bitmap, transparent margins included.
                        var settings = new TextureImporterSettings();
                        importer.ReadTextureSettings(settings);
                        settings.spriteMeshType = SpriteMeshType.FullRect;
                        importer.SetTextureSettings(settings);
                        importer.maxTextureSize = Mathf.Max(importer.maxTextureSize, 4096);
                        importer.SaveAndReimport();
                    }
                    written++;
                }
                catch (Exception ex)
                {
                    Debug.LogWarning("Figma Unity Roundtrip write-image " + (hash ?? "") + ": " + ex.Message);
                }
            }
            return written;
        }

        static bool MatchesSwap(HashSet<string> confirmSwaps, TargetOp op)
        {
            if (confirmSwaps == null || confirmSwaps.Count == 0 || op == null) return false;
            foreach (var id in confirmSwaps)
            {
                if (string.IsNullOrEmpty(id)) continue;
                if (op.seed == id || op.key == id || op.target == id) return true;
                if (!string.IsNullOrEmpty(op.seed) && op.seed.EndsWith(";" + id, StringComparison.Ordinal)) return true;
                if (!string.IsNullOrEmpty(op.key) && op.key.EndsWith(";" + id, StringComparison.Ordinal)) return true;
            }
            return false;
        }

        static IEnumerable<string> OpTargetGids(IEnumerable<TargetOp> ops)
        {
            foreach (var op in ops)
            {
                if (op == null) continue;
                if (!string.IsNullOrEmpty(op.target)) yield return op.target;
                if (!string.IsNullOrEmpty(op.parent)) yield return op.parent;
                if (!string.IsNullOrEmpty(op.unity)) yield return op.unity;
            }
        }

        int ExtendGeneratedPrefabs(IEnumerable<TargetOp> ops, Dictionary<string, Object> resolved)
        {
            var targets = new List<(string path, GameObject go, Type type, float? alpha)>();
            foreach (var op in ops)
            {
                // Materialize clipping in the asset before saving. OnValidate's delayed
                // callback may run only after the prefab contents have been unloaded.
                if (op?.kind == "set-prop" && op.property == "frameMaskDisabled" &&
                    op.value is bool disabled && !disabled && resolved.TryGetValue(op.target, out var targetClip) &&
                    targetClip is Component clip && clip is IFigmaGroupOpacity &&
                    !clip.GetComponent<UnityEngine.UI.RectMask2D>() && !PrefabUtility.IsPartOfPrefabInstance(clip))
                {
                    var pathClip = AssetDatabase.GetAssetPath(clip);
                    if (pathClip.StartsWith(RoundtripSettings.Generated.TrimEnd('/') + "/", StringComparison.Ordinal)
                        && pathClip.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase))
                        targets.Add((pathClip, clip.gameObject, typeof(UnityEngine.UI.RectMask2D), null));
                }

                if (op?.composite == true && op.kind == "set-prop" && op.value is double opacity &&
                    opacity >= 0 && opacity <= 1 && resolved.TryGetValue(op.target, out var objOpacity) &&
                    objOpacity is Component graphic && graphic is IFigmaGroupOpacity surface &&
                    surface.NeedsGroupOpacity((float)opacity))
                {
                    var owner = graphic.gameObject;
                    var asset = AssetDatabase.GetAssetPath(owner);
                    if (asset.StartsWith("Assets/", StringComparison.Ordinal) &&
                        asset.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase) &&
                        !PrefabUtility.IsPartOfPrefabInstance(owner))
                        targets.Add((asset, owner, graphic.GetType(), (float)opacity));
                }
                if (op == null || op.kind != "add-components") continue;
                if (!resolved.TryGetValue(op.target, out var obj) || !(obj is GameObject go))
                    throw new InvalidDataException($"Component target is no longer available: {op.target}");
                var path = AssetDatabase.GetAssetPath(go);
                if (string.IsNullOrEmpty(path) || !path.StartsWith("Assets/", StringComparison.Ordinal) ||
                    !path.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase) ||
                    PrefabUtility.IsPartOfPrefabInstance(go))
                    throw new InvalidOperationException($"Cannot extend a nested or read-only target: {go.name}");
                foreach (var addr in op.components ?? new List<object>())
                {
                    var type = Apply.TypeOf(addr.Str());
                    if (type == null || type.IsAbstract || !typeof(Component).IsAssignableFrom(type))
                        throw new InvalidDataException($"Unknown component type {addr} on {go.name}");
                    if (go.GetComponent(type) == null) targets.Add((path, go, type, null));
                }
            }
            if (targets.Count == 0) return 0;
            // Preserve pending property edits before opening the prefab asset.
            AssetDatabase.SaveAssets();
            const string label = "Figma Unity Roundtrip Add Components";
            var added = 0;
            foreach (var group in targets.GroupBy(t => t.path))
            {
                var path = group.Key;
                var original = AssetDatabase.LoadAssetAtPath<GameObject>(path);
                var before = File.ReadAllText(path);
                var contents = PrefabUtility.LoadPrefabContents(path);
                int count = 0;
                try
                {
                    var extended = new HashSet<GameObject>();
                    // Explicitly requested components always take precedence.
                    foreach (var item in group.OrderBy(item => item.alpha.HasValue))
                    {
                        var target = Apply.Counterpart(original.transform, item.go.transform, contents.transform);
                        if (target == null || target.name != item.go.name || PrefabUtility.IsPartOfPrefabInstance(target))
                            throw new InvalidOperationException($"Component target changed in {path}: {item.go.name}");
                        if (item.alpha.HasValue)
                        {
                            if (target.GetComponent(item.type) is IFigmaGroupOpacity surface &&
                                surface.NeedsGroupOpacity(item.alpha.Value))
                            {
                                surface.SetGroupOpacity(item.alpha.Value);
                                count++;
                            }
                            continue;
                        }
                        if (target.GetComponent(item.type) != null) continue;
                        if (Apply.AddComponentSafe(target.gameObject, item.type) == null)
                            throw new InvalidOperationException($"Could not add {item.type.Name} to {item.go.name} in {path}");
                        extended.Add(target.gameObject);
                        count++;
                    }
                    foreach (var go in extended) Apply.ConfigureGeneratedInput(go, false);
                    if (count == 0) continue;
                    PrefabUtility.SaveAsPrefabAsset(contents, path, out var saved);
                    if (!saved) throw new IOException("Could not save " + path);
                }
                finally { PrefabUtility.UnloadPrefabContents(contents); }
                w.Change(label, path, File.ReadAllText(path), before: before);
                added += count;
            }
            return added;
        }

        async Task<bool> Sync(int group = -1, bool fresh = false, Action<string> setStatus = null, HashSet<string> confirmSwaps = null,
            List<object> generationRoots = null, string componentRoot = null, string componentPath = null,
            List<object> componentSlots = null, List<object> additiveTypes = null, string refreshMaster = null)
        {
            Dictionary<string, object> SyncRequest(Dictionary<string, object> extra)
            {
                var request = reqFactory(extra);
                if (!string.IsNullOrEmpty(componentRoot))
                {
                    request["componentRoot"] = componentRoot;
                    if (refreshMaster != null) request["refreshMaster"] = refreshMaster;
                    if (componentSlots != null) request["componentSlots"] = componentSlots;
                    if (additiveTypes != null) request["additiveTypes"] = additiveTypes;
                }
                return request;
            }

            using var hold = RoundtripWindow.Hold();
            using var trace = new SyncTrace();
            lastWrites = 0;
            lastSyncIssue = null;
            outsidePlans.Clear();
            renderLimits.Clear();
            LastFontIssues = new List<object>();
            generationRoots ??= new List<object>();
            trace.Mark("sync-start");
            string masterIssues = null;
            if (componentRoot == null && generationRoots.Count == 0 && confirmSwaps == null)
            {
                fresh |= await SyncStructures(group, setStatus);
                masterIssues = lastSyncIssue;
            }
            List<Leaf> leaves = null;
            var lastSuppressed = new List<SuppressedEntry>();
            var lastReplaces = new List<SwapPlan>();
            string faultReport = null;
            var allPassesUsedUndo = true;
            for (var pass = 0; pass < 3; pass++)
            {
                setStatus?.Invoke(pass == 0 ? "Syncing document" : $"Syncing document {pass + 1}/3");
                trace.Mark("pass-start", pass);
                var resolveRequest = new Dictionary<string, object> { ["projection"] = "targets" };
                // A newly generated dependency only invalidates its own file.
                // Let the sidecar reindex it instead of walking the project for
                // each component. Image writes still request a full refresh.
                if (componentPath != null) Kernel.NotifyPathsInvalidated(new[] { componentPath });
                else if (fresh || pass > 0) resolveRequest["refresh"] = true;
                var first = Checked(await Kernel.Run("sync", SyncRequest(resolveRequest)));
                if (!first.At("ok").Flag()) return allPassesUsedUndo;
                var needs = first.At("needs").Arr().Select(x => x.Str()).ToList();
                var resolved = Apply.ResolveAll(needs);
                Dictionary<string, object> ApplyRequest(bool refresh = false)
                {
                    var request = new Dictionary<string, object>
                    {
                        ["objects"] = Apply.Objects(resolved),
                        ["generationRoots"] = generationRoots,
                        ["projection"] = "apply",
                    };
                    if (refresh) request["refresh"] = true;
                    return SyncRequest(request);
                }
                var answer = Checked(await Kernel.Run("sync", ApplyRequest()));
                if (!answer.At("ok").Flag()) return allPassesUsedUndo;
                for (var ask = 0; ask < 3; ask++)
                {
                    var moreOps = answer.At("ops").Arr().Select(TargetOp.Read).Where(x => x != null).ToList();
                    var more = Apply.ResolveAll(answer.At("needs").Arr().Select(x => x.Str())
                        .Concat(answer.At("leaves").Arr().Select(x => Leaf.Read(x).Unity))
                        .Concat(OpTargetGids(moreOps))
                        .Where(g => g != null && !resolved.ContainsKey(g)).Distinct());
                    if (more.Count == 0) break;
                    foreach (var kv in more) resolved[kv.Key] = kv.Value;
                    answer = Checked(await Kernel.Run("sync", ApplyRequest()));
                    if (!answer.At("ok").Flag()) return allPassesUsedUndo;
                }

                var additions = ExtendGeneratedPrefabs(answer.At("ops").Arr().Select(TargetOp.Read), resolved);
                if (additions != 0)
                {
                    lastWrites += additions;
                    w.Commit();
                    if (pass == 2) throw new InvalidOperationException("New components need another sync to resolve their properties.");
                    // Saving an asset invalidates references to its old objects.
                    // Re-read the pairs and replan before writing any properties.
                    continue;
                }
                var imageWrites = WriteImageAssets(answer.At("imageAssets").Arr());
                if (imageWrites > 0)
                {
                    answer = Checked(await Kernel.Run("sync", ApplyRequest(true)));
                    if (!answer.At("ok").Flag()) return allPassesUsedUndo;
                }

                leaves = answer.At("leaves").Arr().ConvertAll(Leaf.Read);
                var ops = answer.At("ops").Arr().Select(TargetOp.Read).Where(x => x != null).ToList();
                var suppressed = answer.At("suppressed").Arr().Select(SuppressedEntry.Read).Where(x => x != null).ToList();
                var replaces = answer.At("replaces").Arr().Select(SwapPlan.Read).Where(x => x != null).ToList();
                faultReport = FaultReport.Generation(answer, out var outside, out var fonts);
                if (!string.IsNullOrEmpty(outside))
                {
                    var report = answer.At("generationReport");
                    outsidePlans.Add((pass + 1, report.At("outsideWrites").Int(), report.At("outside").Arr().Count, outside));
                }
                LastFontIssues = fonts;
                var factsByNode = answer.At("facts") as Dictionary<string, object>;
                var passUndo = true;
                var passGroup = group;
                if (passGroup < 0) { Undo.IncrementCurrentGroup(); passGroup = Undo.GetCurrentGroup(); }
                Undo.SetCurrentGroupName("Figma Unity Roundtrip Sync");

                var overrideWrites = new List<(Object target, List<(string key, string val, Object obj)> entries, List<string> arrayPrefixes)>();
                var preWrite = new Dictionary<Leaf, object>();
                var writtenLeaves = new HashSet<Leaf>();
                var dropped = new List<(string why, Leaf leaf)>();
                var dynamicChecks = new List<(Object target, string path, object pre)>();
                var clears = new List<(Object target, string path, Leaf leaf, WrittenOverride consume)>();
                var writtenAdd = new List<WrittenOverride>();
                var writtenRemove = new List<WrittenOverride>();
                var invalidatedTargetGids = new HashSet<string>(StringComparer.Ordinal);
                var structuralChanges = 0;
                var cleared = 0;
                var materializedLeaves = leaves;
                var dynamicChanged = 0;

                var writtenDelta = answer.At("writtenDelta");
                if (writtenDelta is Dictionary<string, object>)
                {
                    foreach (var wAdd in writtenDelta.At("add").Arr().Select(WrittenOverride.Read).Where(x => x != null))
                        writtenAdd.Add(wAdd);
                    foreach (var wRem in writtenDelta.At("remove").Arr().Select(WrittenOverride.Read).Where(x => x != null))
                        writtenRemove.Add(wRem);
                }

                AssetDatabase.StartAssetEditing();
                try
                {
                    using (var batch = new Apply.Batch(resolved, passUndo))
                    using (var scratch = new Land.Scratch())
                    {
                        if (ops.Count > 0)
                        {
                            var bySeed = new Dictionary<string, GameObject>(StringComparer.Ordinal);
                            var propOps = new List<TargetOp>();
                            foreach (var op in ops)
                            {
                                switch (op.kind)
                                {
                                    case "create-go":
                                    {
                                        var parentGo = ResolveGo(op.parent, bySeed, resolved);
                                        if (parentGo == null) { suppressed.Add(new SuppressedEntry { kind = "unplaced", source = op.seed, reason = "parent not found: " + op.parent }); break; }
                                        var go = new GameObject(op.name ?? "node", typeof(RectTransform));
                                        go.transform.SetParent(parentGo.transform, false);
                                        if (op.siblingIndex >= 0) go.transform.SetSiblingIndex(op.siblingIndex);
                                        Apply.AddParts(go, op.components, false, Debug.LogWarning);
                                        if (passUndo) Undo.RegisterCreatedObjectUndo(go, "Figma Unity Roundtrip Sync");
                                        if (!string.IsNullOrEmpty(op.unity)) { bySeed[op.unity] = go; resolved[op.unity] = go; }
                                        if (!string.IsNullOrEmpty(op.seed)) bySeed[op.seed] = go;
                                        structuralChanges++;
                                        break;
                                    }
                                    case "instantiate-prefab":
                                    {
                                        var parentGo = ResolveGo(op.parent, bySeed, resolved);
                                        var assetPath = !string.IsNullOrEmpty(op.template) ? AssetDatabase.GUIDToAssetPath(op.template) : null;
                                        var asset = !string.IsNullOrEmpty(assetPath) ? AssetDatabase.LoadAssetAtPath<GameObject>(assetPath) : null;
                                        if (parentGo == null || asset == null)
                                        {
                                            suppressed.Add(new SuppressedEntry { kind = "unplaced", source = op.seed, reason = parentGo == null ? "parent not found" : "prefab asset not found" });
                                            break;
                                        }
                                        var go = (GameObject)PrefabUtility.InstantiatePrefab(asset, parentGo.transform);
                                        if (op.siblingIndex >= 0) go.transform.SetSiblingIndex(op.siblingIndex);
                                        Apply.AddParts(go, op.components, true, Debug.LogWarning);
                                        if (!string.IsNullOrEmpty(op.unity)) { bySeed[op.unity] = go; resolved[op.unity] = go; }
                                        if (!string.IsNullOrEmpty(op.seed)) bySeed[op.seed] = go;
                                        if (op.places != null)
                                        {
                                            var sources = Apply.ResolveAll(op.places.Select(place => place.At("source").Str()));
                                            foreach (var place in op.places)
                                            {
                                                sources.TryGetValue(place.At("source").Str() ?? "", out var srcPart);
                                                var mine = srcPart is GameObject source ? Apply.Counterpart(asset.transform, source.transform, go.transform) : null;
                                                var placeUnity = place.At("unity").Str();
                                                if (mine != null && !string.IsNullOrEmpty(placeUnity))
                                                {
                                                    Apply.AddParts(mine.gameObject, place.At("components") as List<object>, true, Debug.LogWarning);
                                                    bySeed[placeUnity] = mine.gameObject;
                                                    resolved[placeUnity] = mine.gameObject;
                                                }
                                            }
                                        }
                                        if (passUndo) Undo.RegisterCreatedObjectUndo(go, "Figma Unity Roundtrip Sync");
                                        structuralChanges++;
                                        break;
                                    }
                                    case "swap-prefab":
                                    {
                                        if (!MatchesSwap(confirmSwaps, op))
                                            break;
                                        if (ExecuteSwapPrefab(op, resolved, passUndo, invalidatedTargetGids, out var swappedGo, out var swapErr))
                                        {
                                            if (swappedGo != null)
                                            {
                                                if (!string.IsNullOrEmpty(op.seed)) bySeed[op.seed] = swappedGo;
                                                var newGid = Apply.Gid(swappedGo);
                                                if (!string.IsNullOrEmpty(newGid)) resolved[newGid] = swappedGo;
                                            }
                                            structuralChanges++;
                                        }
                                        else if (!string.IsNullOrEmpty(swapErr))
                                        {
                                            Debug.LogWarning("Figma Unity Roundtrip swap-prefab: " + swapErr);
                                        }
                                        break;
                                    }
                                    case "remove-go":
                                    {
                                        var targetGo = ResolveGo(op.target, bySeed, resolved);
                                        if (targetGo == null || EditorUtility.IsPersistent(targetGo)) break;
                                        CollectSubtreeGids(targetGo, invalidatedTargetGids);
                                        if (passUndo) Undo.DestroyObjectImmediate(targetGo);
                                        else Object.DestroyImmediate(targetGo);
                                        structuralChanges++;
                                        break;
                                    }
                                    case "reorder":
                                    {
                                        var targetGo = ResolveGo(op.target, bySeed, resolved);
                                        if (targetGo == null) break;
                                        if (!string.IsNullOrEmpty(op.parent))
                                        {
                                            var newParent = ResolveGo(op.parent, bySeed, resolved);
                                            if (newParent != null && targetGo.transform.parent != newParent.transform)
                                            {
                                                if (passUndo) Undo.SetTransformParent(targetGo.transform, newParent.transform, "Figma Unity Roundtrip Reorder");
                                                else targetGo.transform.SetParent(newParent.transform, false);
                                            }
                                        }
                                        if (op.siblingIndex >= 0 && targetGo.transform.GetSiblingIndex() != op.siblingIndex)
                                        {
                                            targetGo.transform.SetSiblingIndex(op.siblingIndex);
                                            structuralChanges++;
                                        }
                                        break;
                                    }
                                    case "set-prop":
                                    case "set-mod":
                                    case "revert-mod":
                                        propOps.Add(op);
                                        break;
                                }
                            }

                            var opLeaves = new List<Leaf>(propOps.Count);
                            var opByLeaf = new Dictionary<Leaf, TargetOp>(propOps.Count);
                            foreach (var op in propOps)
                            {
                                var l = new Leaf
                                {
                                    pair = new List<object> { op.source ?? "", op.field ?? "", op.target ?? "", op.property ?? "" },
                                    declared = op.declared,
                                    at = op.source,
                                    value = op.value,
                                    box = op.box,
                                    frame = op.frame,
                                    clear = op.kind == "revert-mod",
                                };
                                opLeaves.Add(l);
                                opByLeaf[l] = op;
                            }
                            if (leaves.Count == 0 && opLeaves.Count > 0) leaves = opLeaves;

                            materializedLeaves = opLeaves;
                            ExecutePropertyLeaves(opLeaves, opByLeaf, factsByNode, resolved, batch, scratch,
                                preWrite, writtenLeaves, dropped, dynamicChecks, clears, overrideWrites,
                                suppressed, writtenAdd, writtenRemove);
                        }
                        else
                        {
                            ExecutePropertyLeaves(leaves, null, factsByNode, resolved, batch, scratch,
                                preWrite, writtenLeaves, dropped, dynamicChecks, clears, overrideWrites,
                                suppressed, writtenAdd, writtenRemove);
                        }

                        batch.Done();
                    }

                    ApplyOverrides(overrideWrites);
                    RevertOverrides(clears.Select(c => (c.target, c.path)).ToList());
                    foreach (var (target, path, leaf, consume) in clears)
                    {
                        if (Apply.IsOverridden(target, path)) dropped.Add(("clear did not take", leaf));
                        else
                        {
                            cleared++;
                            if (consume != null) writtenRemove.Add(consume);
                        }
                    }

                    // Only materialized leaves carry the Unity target. Recheck each touched mirror
                    // once per pass, replacing earlier limits if a later pass resolves them.
                    foreach (var g in materializedLeaves.GroupBy(l => (l.resolution as Land.LandedResolution)?.target))
                    {
                        if (g.Key == null) continue;
                        var cause = g.First();
                        RenderNotice Note(string why)
                        {
                            var tr = (g.Key as Component)?.transform;
                            return new RenderNotice {
                                layer = g.Key.name, source = cause.at ?? cause.Key, target = cause.Unity, reason = why,
                                context = tr?.parent != null && tr.parent != tr.root ? tr.parent.name + " / " + g.Key.name : g.Key.name,
                                root = tr?.root.name, asset = tr != null ? tr.root.GetInstanceID() : g.Key.GetInstanceID(),
                            };
                        }
                        if (g.Key is IFigmaMirror mirror)
                            renderLimits[g.Key] = mirror.Unsupported().Select(Note).ToList();
                        else if (g.Any(l => l.Property == "m_fontColor" &&
                            PaintExtractPure.TryTextGradient(l.value, out _, out _, out _, out _)))
                            renderLimits[g.Key] = new List<RenderNotice> { Note("Linear text gradient reduced to its average color") };
                    }

                    var verifyPool = new Dictionary<Object, SerializedObject>();
                    try
                    {
                        SerializedObject VerifySo(Object target)
                        {
                            if (target == null) return null;
                            if (!verifyPool.TryGetValue(target, out var so))
                                verifyPool[target] = so = new SerializedObject(target);
                            return so;
                        }

                        foreach (var l in writtenLeaves.ToList())
                        {
                            var o = (l.resolution as Land.LandedResolution)?.target;
                            var rp = VerifySo(o)?.FindProperty(l.Property);
                            var now = rp != null ? Apply.Read(rp) : null;
                            if (Json.Write(now) == Json.Write(preWrite[l])) { writtenLeaves.Remove(l); dropped.Add(("write did not take", l)); }
                        }

                        foreach (var (t, path, pre) in dynamicChecks)
                        {
                            var rp = VerifySo(t)?.FindProperty(path);
                            var now = rp != null ? Apply.Read(rp) : null;
                            if (Json.Write(now) != Json.Write(pre)) dynamicChanged++;
                        }
                    }
                    finally
                    {
                        foreach (var so in verifyPool.Values) so.Dispose();
                    }

                    dynamicChanged += ApplyDesignLinks(answer, resolved, passUndo, msg =>
                    {
                        if (!generationWarnings.Contains(msg)) generationWarnings.Add(msg);
                    });
                    UpdateWrittenOverridesLedger(writtenAdd, writtenRemove, invalidatedTargetGids, passUndo);
                }
                finally
                {
                    AssetDatabase.StopAssetEditing();
                }

                lastSuppressed = suppressed;
                lastReplaces = replaces;

                faultReport = string.Join("\n", new[] { faultReport, DroppedReport(dropped, resolved) }.Where(x => x != null));
                if (faultReport.Length == 0) faultReport = null;

                var passWritten = imageWrites + structuralChanges + writtenLeaves.Count + dynamicChanged + cleared;
                trace.Mark("write-summary", pass, passWritten);

                if (passUndo)
                {
                    if (group < 0) Undo.CollapseUndoOperations(passGroup);
                    Journal.Collapse(passGroup);
                }
                w.Commit();

                if (passWritten == 0) break;
                lastWrites += passWritten;
            }

            if (lastWrites > 0)
                AssetDatabase.SaveAssets();

            LastSuppressed = lastSuppressed;
            LastReplaces = lastReplaces;
            SyncDiagnosticsUpdated?.Invoke(LastSuppressed, LastReplaces);

            lastSyncIssue = masterIssues == null ? faultReport : faultReport == null ? masterIssues : masterIssues + "\n" + faultReport;
            trace.Mark("sync-end", count: lastWrites);
            if (faultReport != null) Debug.LogWarning(faultReport);
            onSyncLeaves?.Invoke(leaves);
            return allPassesUsedUndo;
        }

        void ExecutePropertyLeaves(
            List<Leaf> targetLeaves,
            Dictionary<Leaf, TargetOp> opByLeaf,
            Dictionary<string, object> factsByNode,
            Dictionary<string, Object> resolved,
            Apply.Batch batch,
            Land.Scratch scratch,
            Dictionary<Leaf, object> preWrite,
            HashSet<Leaf> writtenLeaves,
            List<(string why, Leaf leaf)> dropped,
            List<(Object target, string path, object pre)> dynamicChecks,
            List<(Object target, string path, Leaf leaf, WrittenOverride consume)> clears,
            List<(Object target, List<(string key, string val, Object obj)> entries, List<string> arrayPrefixes)> overrideWrites,
            List<SuppressedEntry> suppressed,
            List<WrittenOverride> writtenAdd,
            List<WrittenOverride> writtenRemove)
        {
            var placed = Land.Materialize(targetLeaves, figmaKindOf, resolved, scratch, factsByNode);
            var order = targetLeaves.Where(l => !placed.Contains(l))
                .Concat(scratch.Objects.SelectMany(t => targetLeaves.Where(l => placed.Contains(l) && (l.resolution as Land.LandedResolution)?.target == (Object)t)));
            Transform last = null;
            var seenTargets = new HashSet<(Object target, string at)>();
            var claimedMaterials = new HashSet<string>(targetLeaves.Where(l => l.Property == "m_sharedMaterial").Select(l => l.Unity));
            foreach (var l in order.ToList())
            {
                var r = l.resolution as Land.LandedResolution;
                TargetOp op = null;
                opByLeaf?.TryGetValue(l, out op);

                if (r != null && !r.typeRule && !r.Broken && r.target != null && !string.IsNullOrEmpty(l.at))
                    seenTargets.Add((r.target, l.at));
                if (r == null || r.typeRule) continue;
                if (r.Broken)
                {
                    if (Land.VisibleFault(l))
                    {
                        var gradient = r.fault == LeafFault.Value && l.Property == "m_fontColor" &&
                            l.value.At("layers").Arr().Any(p => p.At("visible") as bool? != false &&
                                p.At("type").Str()?.StartsWith("GRADIENT_", StringComparison.Ordinal) == true);
                        dropped.Add((gradient ? "A text gradient cannot be written to a single font color" :
                            r.fault + (string.IsNullOrEmpty(r.detail) ? "" : ": " + r.detail), l));
                    }
                    continue;
                }
                if (r.driven)
                {
                    suppressed.Add(new SuppressedEntry
                    {
                        kind = "claimed",
                        source = op?.source ?? l.at ?? l.Key,
                        attr = op?.field ?? l.FieldPath,
                        target = op?.target ?? l.Unity,
                        tattr = op?.property ?? l.Property,
                        reason = r.drivenReason ?? "Locked by Unity companion",
                    });
                    continue;
                }
                if (!r.Landed || r.matches)
                {
                    if (op != null && op.kind == "revert-mod" && op.consumeWritten != null)
                        writtenRemove.Add(op.consumeWritten);
                    continue;
                }

                var o = r.target;
                if (o is Transform t && placed.Contains(l) && t != last)
                {
                    if (last != null) batch.Flush(last);
                    last = t;
                }
                if (r.clear)
                {
                    clears.Add((o, l.Property, l, op?.consumeWritten));
                    continue;
                }

                var p = batch.Find(l.Unity, l.Property);
                if (p == null) { dropped.Add(("no writable property", l)); continue; }
                preWrite[l] = Apply.Read(p);
                if (l.Property == "m_fontAsset" && !claimedMaterials.Contains(l.Unity))
                {
                    var material = TmpCompanion.DefaultMaterialChange(p, r.value, out var replacement);
                    if (material != null)
                    {
                        dynamicChecks.Add((p.serializedObject.targetObject, material.propertyPath, Apply.Read(material)));
                        material.objectReferenceValue = replacement;
                    }
                }
                p.serializedObject.CopyFromSerializedProperty(r.value);
                var targetObject = p.serializedObject.targetObject;
                var isPrefabMod = op != null ? op.kind == "set-mod" : (targetObject != null && PrefabUtility.IsPartOfPrefabInstance(targetObject));
                if (targetObject != null
                    && PrefabUtility.IsPartOfPrefabInstance(targetObject)
                    && EditorUtility.IsPersistent(targetObject)
                    && TryOverrideEntries(p, out var ovEntries, out var arrPrefixes))
                {
                    overrideWrites.Add((targetObject, ovEntries, arrPrefixes));
                }
                if (isPrefabMod)
                {
                    if (op?.recordWritten != null) writtenAdd.Add(op.recordWritten);
                    else if (!string.IsNullOrEmpty(l.at ?? l.Key) && !string.IsNullOrEmpty(l.Unity) && !string.IsNullOrEmpty(l.Property))
                        writtenAdd.Add(new WrittenOverride { source = l.at ?? l.Key, target = l.Unity, property = l.Property });
                }
                writtenLeaves.Add(l);
            }

            foreach (var (targetObj, atKey) in seenTargets)
            {
                IReadOnlyDictionary<string, object> nodeFacts = null;
                if (factsByNode != null && factsByNode.TryGetValue(atKey, out var rawFacts))
                    nodeFacts = rawFacts as IReadOnlyDictionary<string, object>;
                foreach (var wWrite in RoundtripCompanions.CollectDynamicWrites(targetObj, nodeFacts))
                {
                    if (wWrite?.Target == null || string.IsNullOrEmpty(wWrite.PropertyPath) || wWrite.ApplyValue == null) continue;
                    if (RoundtripCompanions.IsLocked(wWrite.Target, wWrite.PropertyPath, nodeFacts, out var dynLockReason))
                    {
                        suppressed.Add(new SuppressedEntry
                        {
                            kind = "claimed",
                            source = atKey,
                            target = Apply.Gid(wWrite.Target),
                            tattr = wWrite.PropertyPath,
                            reason = dynLockReason ?? "Locked by Unity companion",
                        });
                        continue;
                    }
                    var gid = Apply.Gid(wWrite.Target);
                    if (string.IsNullOrEmpty(gid)) continue;
                    resolved[gid] = wWrite.Target;
                    var wp = batch.Find(gid, wWrite.PropertyPath);
                    if (wp == null) continue;
                    dynamicChecks.Add((wWrite.Target, wWrite.PropertyPath, Apply.Read(wp)));
                    wWrite.ApplyValue(wp);
                    var wt = wp.serializedObject.targetObject;
                    if (wt != null && PrefabUtility.IsPartOfPrefabInstance(wt) && EditorUtility.IsPersistent(wt)
                        && TryOverrideEntries(wp, out var ovEntries, out var arrPrefixes))
                    {
                        overrideWrites.Add((wt, ovEntries, arrPrefixes));
                    }
                }
            }
        }

        static GameObject ResolveGo(string gid, Dictionary<string, GameObject> bySeed, Dictionary<string, Object> resolved)
        {
            if (string.IsNullOrEmpty(gid)) return null;
            if (bySeed.TryGetValue(gid, out var seeded) && seeded != null) return seeded;
            var obj = resolved != null && resolved.TryGetValue(gid, out var rObj) ? rObj : Apply.Resolve(gid);
            return obj as GameObject ?? (obj as Component)?.gameObject;
        }

        static void CollectSubtreeGids(GameObject root, HashSet<string> outGids)
        {
            if (root == null) return;
            foreach (var t in root.GetComponentsInChildren<Transform>(true))
            {
                var goGid = Apply.Gid(t.gameObject);
                if (!string.IsNullOrEmpty(goGid)) outGids.Add(goGid);
                foreach (var c in t.GetComponents<Component>())
                {
                    if (c == null) continue;
                    var cg = Apply.Gid(c);
                    if (!string.IsNullOrEmpty(cg)) outGids.Add(cg);
                }
            }
        }

        bool ExecuteSwapPrefab(TargetOp op, Dictionary<string, Object> resolved, bool passUndo, HashSet<string> invalidatedGids, out GameObject newGo, out string error)
        {
            newGo = null;
            error = null;
            if (op == null || string.IsNullOrEmpty(op.target) || string.IsNullOrEmpty(op.toAssetGuid))
            {
                error = "swap-prefab missing target or toAssetGuid";
                return false;
            }
            var oldObj = resolved != null && resolved.TryGetValue(op.target, out var rObj) ? rObj : Apply.Resolve(op.target);
            var oldGo = oldObj as GameObject ?? (oldObj as Component)?.gameObject;
            if (oldGo == null) { error = "swap-prefab target not found: " + op.target; return false; }
            if (EditorUtility.IsPersistent(oldGo)) { error = "swap-prefab on persistent prefab asset requires prefab stage: " + op.target; return false; }
            var newPath = AssetDatabase.GUIDToAssetPath(op.toAssetGuid);
            var newAsset = !string.IsNullOrEmpty(newPath) ? AssetDatabase.LoadAssetAtPath<GameObject>(newPath) : null;
            if (newAsset == null) { error = "swap-prefab target asset not found: " + op.toAssetGuid; return false; }

            var parent = oldGo.transform.parent;
            var sib = oldGo.transform.GetSiblingIndex();
            var scene = oldGo.scene;
            CollectSubtreeGids(oldGo, invalidatedGids);

            newGo = (GameObject)PrefabUtility.InstantiatePrefab(newAsset, parent);
            if (newGo == null) { error = "failed to instantiate prefab: " + newPath; return false; }
            newGo.transform.SetSiblingIndex(sib);
            newGo.name = oldGo.name;

            var remapWarn = Apply.RemapSwapOverrides(oldGo, newGo, op.keepOverrides, out _);
            if (!string.IsNullOrEmpty(remapWarn)) Debug.LogWarning("Figma Unity Roundtrip swap-prefab: " + remapWarn);

            var newGid = Apply.Gid(newGo);
            if (passUndo)
            {
                Undo.RegisterCreatedObjectUndo(newGo, "Figma Unity Roundtrip Swap Prefab");
                Undo.DestroyObjectImmediate(oldGo);
            }
            else
            {
                Object.DestroyImmediate(oldGo);
            }
            if (scene.IsValid())
                UnityEditor.SceneManagement.EditorSceneManager.MarkSceneDirty(scene);

            var recordsFile = !string.IsNullOrEmpty(w.CurrentDoc) ? RoundtripSettings.RecordsFile(w.CurrentDoc) : null;
            if (!string.IsNullOrEmpty(recordsFile) && !string.IsNullOrEmpty(newGid))
            {
                var oldText = w.TextOf(recordsFile);
                if (!string.IsNullOrEmpty(oldText))
                {
                    var movedText = Apply.Move(oldText, op.target, newGid, newGo);
                    if (movedText != oldText)
                        w.WriteRecordsAtomic(recordsFile, movedText, useUndo: passUndo, label: "Figma Unity Roundtrip Swap Prefab");
                }
            }
            return true;
        }

        void UpdateWrittenOverridesLedger(
            List<WrittenOverride> add,
            List<WrittenOverride> remove,
            HashSet<string> invalidatedGids,
            bool passUndo)
        {
            if (add.Count == 0 && remove.Count == 0 && invalidatedGids.Count == 0) return;
            var doc = w.CurrentDoc;
            if (string.IsNullOrEmpty(doc)) return;
            var recordsFile = RoundtripSettings.RecordsFile(doc);
            var existing = w.WrittenOverridesAt(recordsFile) ?? new List<List<string>>();

            var keyOf = new Func<string, string, string, string>((s, t, p) => (s ?? "") + "\u001f" + (t ?? "") + "\u001f" + (p ?? ""));
            var map = new Dictionary<string, List<string>>(StringComparer.Ordinal);
            foreach (var entry in existing)
            {
                if (entry == null || entry.Count < 3) continue;
                var k = keyOf(entry[0], entry[1], entry[2]);
                map[k] = new List<string> { entry[0] ?? "", entry[1] ?? "", entry[2] ?? "" };
            }

            var changed = false;
            if (invalidatedGids.Count > 0)
            {
                foreach (var k in map.Keys.ToList())
                {
                    if (invalidatedGids.Contains(map[k][1]))
                    {
                        map.Remove(k);
                        changed = true;
                    }
                }
            }
            foreach (var rem in remove)
            {
                if (rem == null) continue;
                var k = keyOf(rem.source, rem.target, rem.property);
                if (map.Remove(k)) changed = true;
            }
            foreach (var ins in add)
            {
                if (ins == null || string.IsNullOrEmpty(ins.target) || string.IsNullOrEmpty(ins.property)) continue;
                var k = keyOf(ins.source, ins.target, ins.property);
                if (!map.ContainsKey(k))
                {
                    map[k] = ins.ToTuple();
                    changed = true;
                }
            }
            if (!changed) return;

            var nextWritten = map.Values
                .OrderBy(x => x[0], StringComparer.Ordinal)
                .ThenBy(x => x[1], StringComparer.Ordinal)
                .ThenBy(x => x[2], StringComparer.Ordinal)
                .ToList();
            var rows = w.RowsAt(recordsFile);
            var table = Workspace.TableOf(w.TextOf(recordsFile));
            var nextText = Workspace.RecordsText(rows, nextWritten, table);
            w.WriteRecordsAtomic(recordsFile, nextText, useUndo: passUndo, label: "Figma Unity Roundtrip Sync");
        }

        // Children added to an instance are addressed in the containing
        // prefab. Their folded ids need the same member index used by Sync.
        static GameObject ResolveGeneratedObject(string id) =>
            !string.IsNullOrEmpty(id) && Apply.ResolveAll(new[] { id }).TryGetValue(id, out var obj) ? obj as GameObject : null;

        async Task<Dictionary<string, object>> GenerateInto(int doc, string id, string name, string into, List<Object> made)
        {
            var target = ResolveGeneratedObject(into);
            if (target == null) throw new InvalidOperationException($"{name}: its parent's counterpart {into} does not exist");
            var (answer, recordsFile, recordsText) = await AskAdd(doc, id, name, into, made.Count > 0);
            if (recordsText == null) return answer;

            if (!EditorUtility.IsPersistent(target))
            {
                var content = Apply.Add(answer, recordsText, target.transform, out var objects, out var kernels, out var problem,
                    new Dictionary<string, GameObject> { [into] = target });
                if (objects.Count == 0) throw new InvalidOperationException(problem ?? "add failed");
                if (problem != null) Debug.LogWarning($"add {name}:\n{problem}");
                foreach (var o in objects.Where(o => o.transform.parent == null || !objects.Contains(o.transform.parent.gameObject)))
                    Undo.RegisterCreatedObjectUndo(o, "Figma Unity Roundtrip Generate");
                UnityEditor.SceneManagement.EditorSceneManager.MarkSceneDirty(target.scene);
                var places = Apply.Placeholders(objects, kernels);
                w.Change("Figma Unity Roundtrip Generate", recordsFile, Apply.ToScene(content, places), made: places.Select(p => (GameObject)p.part).ToList());
                made.Add(objects[0]);
                return answer;
            }

            var path = AssetDatabase.GetAssetPath(target);
            var before = File.ReadAllText(path);
            var assetRoot = AssetDatabase.LoadAssetAtPath<GameObject>(path);
            var contents = PrefabUtility.LoadPrefabContents(path);
            string text;
            List<int[]> at;
            List<string> ids;
            try
            {
                var host = Apply.Counterpart(assetRoot.transform, target.transform, contents.transform);
                if (host == null) throw new InvalidOperationException($"{name}: {into} was not found in {path}");
                text = Apply.Add(answer, recordsText, host, out var objects, out var kernels, out var problem, new Dictionary<string, GameObject> { [into] = host.gameObject });
                if (objects.Count == 0) throw new InvalidOperationException(problem ?? "add failed");
                if (problem != null) Debug.LogWarning($"add {name}:\n{problem}");
                at = objects.Select(o => PathOf(contents.transform, o.transform)).ToList();
                ids = kernels;
                PrefabUtility.SaveAsPrefabAsset(contents, path);
            }
            finally { PrefabUtility.UnloadPrefabContents(contents); }
            assetRoot = AssetDatabase.LoadAssetAtPath<GameObject>(path);
            for (var i = 0; i < at.Count; i++)
            {
                var o = Walk(assetRoot.transform, at[i]);
                if (o != null && ids[i] != null) text = text.Replace("\"" + ids[i] + "\"", "\"" + Apply.Gid(o.gameObject) + "\"");
            }
            w.Change("Figma Unity Roundtrip Generate", path, File.ReadAllText(path), before: before);
            w.Change("Figma Unity Roundtrip Generate", recordsFile, text);
            CheckSavedPlacements(answer, recordsFile, path);
            made.Add(assetRoot);
            return answer;
        }

        // A slot is an added child, not a replacement of an inherited
        // object. Verify the saved instance via its new host id, because
        // the temporary hierarchy may differ from the imported prefab.
        void CheckSavedPlacements(Dictionary<string, object> answer, string recordsFile, string path)
        {
            var entries = answer.At("added").Arr().Where(e => TargetOp.SiblingIndex(e) >= 0).ToList();
            if (entries.Count == 0) return;
            var ids = entries.ToDictionary(e => e.At("key").Str(), e => (string)null);
            foreach (var row in w.RowsReadOnlyAt(recordsFile))
                if (IsRow(row) && Whole(row) && ids.ContainsKey(row[0].Str())) ids[row[0].Str()] = row[2].Str();
            var resolved = Apply.ResolveAll(ids.Values);
            foreach (var entry in entries)
            {
                var key = entry.At("key").Str();
                var expected = entry.At("template").Str();
                if (ids[key] != null && resolved.TryGetValue(ids[key], out var saved) && saved is GameObject go
                    && AssetPathOf(ids[key]) == path && go.transform.GetSiblingIndex() == TargetOp.SiblingIndex(entry)
                    && (expected == null || PrefabUtility.GetPrefabAssetPathOfNearestInstanceRoot(go) == AssetDatabase.GUIDToAssetPath(expected)))
                    continue;
                generationWarnings.Add($"Could not verify saved placement {key} at sibling index {TargetOp.SiblingIndex(entry)} in {path}");
            }
        }

        static int[] PathOf(Transform root, Transform t)
        {
            var path = new List<int>();
            for (; t != null && t != root; t = t.parent) path.Insert(0, t.GetSiblingIndex());
            return path.ToArray();
        }

        static Transform Walk(Transform root, int[] path)
        {
            var t = root;
            foreach (var i in path) { if (i >= t.childCount) return null; t = t.GetChild(i); }
            return t;
        }

        async Task<(Dictionary<string, object> answer, string recordsFile, string recordsText)> AskAdd(int doc, string id, string name,
            string into, bool refresh, string componentRoot = null, List<object> componentSlots = null, List<object> additiveTypes = null)
        {
            var docs = w.KernelDocs();
            var docPath = doc >= 0 && doc < docs.Count ? docs[doc] as string : w.CurrentDoc;
            var recordsFile = RoundtripSettings.RecordsFile(docPath);
            var ask = new Dictionary<string, object> { ["doc"] = (double)doc, ["node"] = id, ["into"] = into, ["refresh"] = refresh };
            if (!string.IsNullOrEmpty(componentRoot))
            {
                ask["componentRoot"] = componentRoot;
                if (componentSlots != null) ask["componentSlots"] = componentSlots;
                if (additiveTypes != null) ask["additiveTypes"] = additiveTypes;
            }
            RoundtripWindow.LogGesture("add", ask);
            var answer = Checked(await Kernel.Run("add", reqFactory(ask)));
            if (!answer.At("ok").Flag()) return (null, recordsFile, null);
            var addFaults = FaultReport.Of(answer, "add " + name);
            if (addFaults != null)
            {
                generationWarnings.Add(addFaults);
                Debug.LogWarning(addFaults);
            }
            if (answer.At("added").Arr().Count == 0) return (answer, recordsFile, null);
            var records = w.RowsAt(recordsFile);
            var fresh = answer.At("records").Arr().Select(r => r.Arr()).Where(r => r.Count == 4).ToList();
            records.RemoveAll(r => fresh.Any(f => SameSlot(r, f)));
            records.AddRange(fresh);
            var table = Workspace.TableOf(w.TextOf(recordsFile)) ?? new Dictionary<string, object>();
            if (componentRoot == null)
                foreach (var plan in answer.At("structures").Arr()) RememberStructure(table, plan, id => id);
            return (answer, recordsFile, Workspace.PairsText(records, table));
        }

        // Script type knowledge belongs in Unity. A pointer handler alone
        // cannot take over drawing or clipping the generated component.
        List<object> AdditiveInputTypes() => w.Tables().SelectMany(w.RowsReadOnlyAt)
            .Where(r => IsRow(r) && Whole(r))
            .Select(r => r[2].Str()).Where(a => a.StartsWith("type:", StringComparison.Ordinal))
            .Distinct().Where(a => Apply.IsInputOnly(Apply.TypeOf(a))).Cast<object>().ToList();

        async Task GenerateOne(TreeNode node, List<Object> made, HashSet<string> seen, string folder, int group,
            string into, Action<string> status)
        {
            var recipe = w.PrefabRule("prefabExports", node.key);
            var components = recipe.At("components").Arr();
            List<object> additiveTypes = null;
            if (w.Tables().Any(RoundtripSettings.IsBuiltinDefault))
            {
                additiveTypes = AdditiveInputTypes();
                var query = new Dictionary<string, object> {
                    ["doc"] = 0.0, ["node"] = node.id, ["into"] = into ?? Apply.Holder,
                    ["planComponents"] = true, ["components"] = components,
                    ["expandedKeys"] = w.ExpandedPrefabKeys(),
                    ["additiveTypes"] = additiveTypes,
                };
                var plan = await Kernel.Run("add", reqFactory(query));
                if (!plan.At("ok").Flag() || !(plan.At("components") is List<object> ordered))
                    throw new InvalidOperationException(plan.At("error").Str() ?? "Missing prefab component plan.");
                components = ordered;
                foreach (var warning in plan.At("warnings").Arr())
                {
                    generationWarnings.Add(warning.Str() ?? Json.Write(warning));
                }
            }
            await GenerateDependencies(components, made, seen, folder, group, additiveTypes, status);
            status?.Invoke("Generating " + node.name);
            var beforeRoot = made.Count;
            if (!string.IsNullOrEmpty(into)) await GenerateInto(0, node.id, node.name, into, made);
            else await GenerateAsset(node.id, recipe.At("name").Str() ?? node.name, made, folder, group);
            if (made.Count == beforeRoot && components.Count > 0)
                throw new InvalidOperationException(lastSyncIssue ?? "Cannot generate " + node.name);
        }

        async Task GenerateDependencies(List<object> components, List<Object> made, HashSet<string> seen,
            string folder, int group, List<object> additiveTypes, Action<string> status)
        {
            // Manual recipes contain tokens. The planner returns dependency-
            // ordered descriptors, with inferred fields only as a fallback.
            for (var i = 0; i < components.Count; i++)
            {
                var item = components[i];
                var key = item.Str() ?? item.At("key").Str();
                if (string.IsNullOrEmpty(key) || seen.Contains(key)) continue;
                if (item is string && w.GeneratedBindings().Any(rows => rows.Any(r => r.Arr()[0].Str() == key))) continue;
                var configured = w.PrefabRule("prefabComponents", key);
                var automatic = configured == null;
                var fields = (configured ?? item.At("fields")) as List<object>;
                if (fields == null) throw new InvalidOperationException("Missing prefab component rule: " + key);
                status?.Invoke($"Generating components ({i + 1}/{components.Count})");
                await GenerateAsset(null, key, made, automatic ? folder.TrimEnd('/') + "/Components" : folder, group,
                    key, fields, automatic, item.At("setKey").Str(), item.At("slots") as List<object>,
                    automatic ? additiveTypes : null);
                seen.Add(key);
            }
        }

        /// <summary>
        /// 将组件成员和属性映射到本次保存的Unity对象，包含嵌套预制体中的成员
        /// </summary>
        List<object> BindGeneratedComponent(Dictionary<string, object> answer, string componentRoot, List<object> fields,
            Dictionary<string, GameObject> created, string path, bool automatic)
        {
            var members = new Dictionary<string, GameObject>();
            var required = new List<string>();
            foreach (var entry in answer.At("added").Arr())
            {
                required.Add(entry.At("bindingKey").Str());
                foreach (var part in new[] { entry }.Concat(entry.At("places").Arr()).Concat(entry.At("members").Arr()))
                {
                    var key = part.At("bindingKey").Str();
                    if (string.IsNullOrEmpty(key)) continue;
                    if (automatic && part != entry) required.Add(key);
                    if (!created.TryGetValue(part.At("unity").Str(), out var go)) continue;
                    var member = PrefabUtility.GetCorrespondingObjectFromSourceAtPath(go, path);
                    if (member != null)
                    {
                        members.Add(key, member);
                    }
                }
            }
            string ResolvePart(string key, string addr) =>
                members.TryGetValue(key, out var go) ? Apply.Gid(Apply.GetPartByAddr(go, addr)) : null;
            return GeneratedPrefab.Bindings(componentRoot, required, fields, ResolvePart, automatic ? generationWarnings.Add : null);
        }

        async Task GenerateAsset(string id, string name, List<Object> made, string folder, int group,
            string componentRoot = null, List<object> fields = null, bool automatic = false, string setKey = null,
            List<object> componentSlots = null, List<object> additiveTypes = null)
        {
            var (answer, recordsFile, recordsText) = await AskAdd(0, id, name, Apply.Holder, !automatic && made.Count > 0, componentRoot, componentSlots, additiveTypes);
            if (recordsText == null)
            {
                if (componentRoot != null)
                {
                    throw new InvalidOperationException("Cannot generate prefab component: " + componentRoot);
                }
                return;
            }
            Dictionary<string, GameObject> created = null;
            List<object> bindings = null;
            if (componentRoot != null)
            {
                name = answer.At("added").Arr()[0].At("name").Str() ?? name;
                created = new Dictionary<string, GameObject>();
            }

            var holder = new GameObject(name);
            string content, problem;
            List<GameObject> objects;
            List<string> kernels;
            try { content = Apply.Add(answer, recordsText, holder.transform, out objects, out kernels, out problem, created: created); }
            catch { Object.DestroyImmediate(holder); throw; }
            if (content == null || objects.Count == 0)
            {
                Object.DestroyImmediate(holder);
                throw new InvalidOperationException(problem ?? "add failed");
            }
            if (problem != null) Debug.LogWarning($"add {name}:\n{problem}");

            var dir = folder ?? RoundtripSettings.Generated;
            var newFolders = new List<string>();
            for (var d = dir; !string.IsNullOrEmpty(d) && !AssetDatabase.IsValidFolder(d); d = Path.GetDirectoryName(d).Replace('\\', '/'))
                newFolders.Insert(0, d);
            foreach (var d in newFolders)
            {
                var slash = d.LastIndexOf('/');
                if (slash > 0 && AssetDatabase.IsValidFolder(d.Substring(0, slash)))
                    AssetDatabase.CreateFolder(d.Substring(0, slash), d.Substring(slash + 1));
                else
                {
                    Directory.CreateDirectory(d);
                    AssetDatabase.ImportAsset(d);
                }
            }

            var root = holder.transform.childCount == 1 ? holder.transform.GetChild(0).gameObject : holder;
            if (root != holder) root.transform.SetParent(null);
            var file = automatic ? GeneratedPrefab.ComponentFile(name, componentRoot)
                : new string(name.Select(c => c == '/' || Path.GetInvalidFileNameChars().Contains(c) ? '_' : c).ToArray()).Trim();
            var path = AssetDatabase.GenerateUniqueAssetPath(dir + "/" + (file.Length > 0 ? file : "Roundtrip") + ".prefab");
            var places = Apply.Placeholders(objects, kernels);
            GameObject asset;
            try
            {
                asset = PrefabUtility.SaveAsPrefabAssetAndConnect(root, path, InteractionMode.AutomatedAction);
                if (asset == null)
                    throw new InvalidOperationException("Failed to save prefab asset at " + path);
                Undo.RegisterCreatedObjectUndo(asset, "Figma Unity Roundtrip Generate");
                content = Apply.ToAsset(content, places, path);
                if (componentRoot != null)
                {
                    bindings = BindGeneratedComponent(answer, componentRoot, fields, created, path, automatic);
                }
            }
            finally
            {
                Object.DestroyImmediate(root);
                if (root != holder) Object.DestroyImmediate(holder);
            }

            var files = new List<string>();
            files.AddRange(newFolders);
            files.Add(path);
            w.Change("Figma Unity Roundtrip Generate", recordsFile, content, assets: files);
            CheckSavedPlacements(answer, recordsFile, path);
            made.Add(asset);
            if (componentRoot != null)
            {
                try
                {
                    await Sync(group, true, componentRoot: componentRoot, componentPath: automatic ? path : null,
                        componentSlots: componentSlots, additiveTypes: additiveTypes);
                    if (automatic) Kernel.NotifyPathsInvalidated(new[] { path });
                    if (!string.IsNullOrEmpty(lastSyncIssue)) generationWarnings.Add(name + "\n" + lastSyncIssue);
                    var table = Workspace.TableOf(w.TextOf(recordsFile));
                    var generated = table.At("prefabBindings") as Dictionary<string, object> ?? new Dictionary<string, object>();
                    generated[componentRoot] = bindings;
                    if (automatic) RememberMasterStructure(table, componentRoot, answer, bindings);
                    table["prefabBindings"] = generated;
                    if (automatic && string.IsNullOrEmpty(lastSyncIssue) && answer.At("fingerprint").Str() is string fingerprint)
                        RememberMaster(table, componentRoot, fingerprint);
                    else table.At("prefabFingerprints").Obj()?.Remove(componentRoot);
                    var sets = table.At("prefabSets").Obj();
                    if (!string.IsNullOrEmpty(setKey))
                    {
                        sets ??= new Dictionary<string, object>();
                        sets[componentRoot] = setKey;
                        table["prefabSets"] = sets;
                    }
                    else sets?.Remove(componentRoot);
                    var slots = table.At("prefabSlots").Obj();
                    if (componentSlots != null && componentSlots.Count > 0)
                    {
                        slots ??= new Dictionary<string, object>();
                        slots[componentRoot] = componentSlots;
                        table["prefabSlots"] = slots;
                    }
                    else slots?.Remove(componentRoot);
                    var temporary = new HashSet<string>(answer.At("records").Arr().Select(r => r.Arr()[0].Str()));
                    var records = Workspace.RowsOf(table).Where(r => !temporary.Contains(r[0].Str()));
                    w.Change("Figma Unity Roundtrip Bind Component", recordsFile, Workspace.PairsText(records, table));
                }
                catch
                {
                    made.Remove(asset);
                    w.WriteRecordsAtomic(recordsFile, recordsText);
                    w.pending.RemoveAll(p => RoundtripSettings.SamePath(p.path, path));
                    w.Commit();
                    if (AssetDatabase.DeleteAsset(path))
                        Kernel.NotifyPathsInvalidated(new[] { path });
                    throw;
                }
            }
        }

        static Task EnsureTmp()
        {
            if (AssetDatabase.FindAssets("t:TMP_Settings").Length > 0) return Task.CompletedTask;
            var pkg = new[] { "com.unity.ugui", "com.unity.textmeshpro" }
                .Select(UnityEditor.PackageManager.PackageInfo.FindForPackageName)
                .Where(i => i != null)
                .Select(i => Path.Combine(i.resolvedPath, "Package Resources", "TMP Essential Resources.unitypackage"))
                .FirstOrDefault(File.Exists);
            if (pkg == null) return Task.CompletedTask;
            var done = new TaskCompletionSource<bool>();
            AssetDatabase.ImportPackageCallback ok = null;
            AssetDatabase.ImportPackageFailedCallback bad = null;
            void Finish(bool r) { AssetDatabase.importPackageCompleted -= ok; AssetDatabase.importPackageFailed -= bad; done.TrySetResult(r); }
            ok = _ => Finish(true);
            bad = (_, __) => Finish(false);
            AssetDatabase.importPackageCompleted += ok;
            AssetDatabase.importPackageFailed += bad;
            AssetDatabase.ImportPackage(pkg, false);
            return done.Task;
        }

        static bool TryOverrideEntries(SerializedProperty p, out List<(string key, string val, Object obj)> entries, out List<string> arrayPrefixes)
        {
            entries = new List<(string, string, Object)>();
            arrayPrefixes = new List<string>();
            if (p == null) return false;
            CollectOverrideEntries(p, entries, arrayPrefixes);
            return entries.Count > 0;
        }

        static void CollectOverrideEntries(SerializedProperty p, List<(string key, string val, Object obj)> entries, List<string> arrayPrefixes)
        {
            if (p == null) return;
            var inv = System.Globalization.CultureInfo.InvariantCulture;
            var path = p.propertyPath;
            void AddD(string suffix, double val) => entries.Add((path + suffix, val.ToString("R", inv), null));
            void AddI(string suffix, int val) => entries.Add((path + suffix, val.ToString(inv), null));
            void AddV3(string pre, Vector3 v) { AddD(pre + ".x", v.x); AddD(pre + ".y", v.y); AddD(pre + ".z", v.z); }
            void AddV3i(string pre, Vector3Int v) { AddI(pre + ".x", v.x); AddI(pre + ".y", v.y); AddI(pre + ".z", v.z); }

            switch (p.propertyType)
            {
                case SerializedPropertyType.String: entries.Add((path, p.stringValue ?? "", null)); return;
                case SerializedPropertyType.Integer:
                case SerializedPropertyType.LayerMask: entries.Add((path, p.longValue.ToString(inv), null)); return;
                case SerializedPropertyType.Enum:
                case SerializedPropertyType.Character: AddI("", p.intValue); return;
                case SerializedPropertyType.Boolean: entries.Add((path, p.boolValue ? "1" : "0", null)); return;
                case SerializedPropertyType.Float: AddD("", p.doubleValue); return;
                case SerializedPropertyType.Color: var c = p.colorValue; AddD(".r", c.r); AddD(".g", c.g); AddD(".b", c.b); AddD(".a", c.a); return;
                case SerializedPropertyType.Vector2: var v2 = p.vector2Value; AddD(".x", v2.x); AddD(".y", v2.y); return;
                case SerializedPropertyType.Vector3: AddV3("", p.vector3Value); return;
                case SerializedPropertyType.Vector4: var v4 = p.vector4Value; AddD(".x", v4.x); AddD(".y", v4.y); AddD(".z", v4.z); AddD(".w", v4.w); return;
                case SerializedPropertyType.Quaternion: var q = p.quaternionValue; AddD(".x", q.x); AddD(".y", q.y); AddD(".z", q.z); AddD(".w", q.w); return;
                case SerializedPropertyType.Rect: var r = p.rectValue; AddD(".x", r.x); AddD(".y", r.y); AddD(".width", r.width); AddD(".height", r.height); return;
                case SerializedPropertyType.Bounds: var b = p.boundsValue; AddV3(".m_Center", b.center); AddV3(".m_Extent", b.extents); return;
                case SerializedPropertyType.Vector2Int: var v2i = p.vector2IntValue; AddI(".x", v2i.x); AddI(".y", v2i.y); return;
                case SerializedPropertyType.Vector3Int: AddV3i("", p.vector3IntValue); return;
                case SerializedPropertyType.RectInt: var ri = p.rectIntValue; AddI(".x", ri.x); AddI(".y", ri.y); AddI(".width", ri.width); AddI(".height", ri.height); return;
                case SerializedPropertyType.BoundsInt: var bi = p.boundsIntValue; AddV3i(".m_Position", bi.position); AddV3i(".m_Size", bi.size); return;
                case SerializedPropertyType.ObjectReference: entries.Add((path, "", p.objectReferenceValue)); return;
            }
            if (p.isArray)
            {
                arrayPrefixes.Add(path + ".Array.data[");
                AddI(".Array.size", p.arraySize);
                for (var i = 0; i < p.arraySize; i++)
                    CollectOverrideEntries(p.GetArrayElementAtIndex(i), entries, arrayPrefixes);
                return;
            }
            if (!p.hasChildren) return;
            var depth = p.depth;
            var it = p.Copy();
            var end = p.GetEndProperty();
            if (it.Next(true))
                while (!SerializedProperty.EqualContents(it, end))
                {
                    if (it.depth == depth + 1) CollectOverrideEntries(it, entries, arrayPrefixes);
                    if (!it.Next(false)) break;
                }
        }

        static void RevertOverrides(List<(Object target, string path)> clears)
        {
            foreach (var g in clears.Where(c => c.target != null).GroupBy(c => PrefabUtility.GetPrefabInstanceHandle(c.target)))
            {
                if (g.Key == null) continue;
                var drop = g.Select(c => (source: PrefabUtility.GetCorrespondingObjectFromSource(c.target), c.path)).Where(x => x.source != null).ToList();
                var mods = PrefabUtility.GetPropertyModifications(g.Key) ?? Array.Empty<PropertyModification>();
                var kept = mods.Where(m => !drop.Any(x => m.target == x.source && Apply.Under(m.propertyPath, x.path))).ToArray();
                if (kept.Length != mods.Length) PrefabUtility.SetPropertyModifications(g.Key, kept);
            }
        }

        static void ApplyOverrides(List<(Object target, List<(string key, string val, Object obj)> entries, List<string> arrayPrefixes)> writes)
        {
            if (writes == null || writes.Count == 0) return;

            var byHandle = new Dictionary<Object, List<(Object source, List<(string key, string val, Object obj)> entries, List<string> arrayPrefixes)>>();
            foreach (var (target, entries, arrayPrefixes) in writes)
            {
                if (target == null || entries == null || entries.Count == 0) continue;
                var handle = PrefabUtility.GetPrefabInstanceHandle(target);
                var source = PrefabUtility.GetCorrespondingObjectFromSource(target);
                if (handle == null || source == null) continue;
                if (!byHandle.TryGetValue(handle, out var bucket))
                    byHandle[handle] = bucket = new List<(Object, List<(string, string, Object)>, List<string>)>();
                bucket.Add((source, entries, arrayPrefixes));
            }

            foreach (var kv in byHandle)
            {
                var handle = kv.Key;
                var list = (PrefabUtility.GetPropertyModifications(handle) ?? Array.Empty<PropertyModification>()).ToList();
                var changed = false;

                foreach (var (source, _, arrayPrefixes) in kv.Value)
                {
                    if (arrayPrefixes == null || arrayPrefixes.Count == 0) continue;
                    var removed = list.RemoveAll(m => m.target == source && arrayPrefixes.Any(pre => m.propertyPath != null && m.propertyPath.StartsWith(pre, StringComparison.Ordinal)));
                    if (removed > 0) changed = true;
                }

                var index = new Dictionary<(Object target, string propertyPath), PropertyModification>(list.Count);
                foreach (var mod in list)
                    index[(mod.target, mod.propertyPath)] = mod;

                foreach (var (source, entries, _) in kv.Value)
                {
                    foreach (var (key, val, obj) in entries)
                    {
                        var lookup = (source, key);
                        if (!index.TryGetValue(lookup, out var el))
                        {
                            el = new PropertyModification { target = source, propertyPath = key };
                            list.Add(el);
                            index[lookup] = el;
                        }
                        el.value = val;
                        el.objectReference = obj;
                        changed = true;
                    }
                }

                if (changed)
                {
                    PrefabUtility.SetPropertyModifications(handle, list.ToArray());
                    EditorUtility.SetDirty(handle);
                }
            }
        }
    }
}
