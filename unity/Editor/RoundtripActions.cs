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
    sealed class RoundtripActions
    {
        readonly Workspace w;
        readonly EditorState state;
        readonly Func<Dictionary<string, object>, Dictionary<string, object>> reqFactory;
        readonly Func<string, string> figmaKindOf;
        readonly Action<string> onError;
        readonly Func<bool, Task> reloadCallback;
        readonly Action<List<Leaf>> onSyncLeaves;

        public RoundtripActions(
            Workspace w,
            EditorState state,
            Func<Dictionary<string, object>, Dictionary<string, object>> reqFactory,
            Func<string, string> figmaKindOf,
            Action<string> onError,
            Func<bool, Task> reloadCallback,
            Action<List<Leaf>> onSyncLeaves)
        {
            this.w = w;
            this.state = state;
            this.reqFactory = reqFactory;
            this.figmaKindOf = figmaKindOf;
            this.onError = onError;
            this.reloadCallback = reloadCallback;
            this.onSyncLeaves = onSyncLeaves;
        }

        static bool Whole(List<object> r) => r[1] as string == "" && r[3] as string == "";
        static bool ComponentRow(List<object> r) => Whole(r) && r[2] is string u && u.StartsWith("type:", StringComparison.Ordinal) && u != "type:1";
        static bool IsRow(List<object> r) => r != null && r.Count == 4 && r.All(x => x is string) && ((string)r[2]).Length > 0;
        static bool ObjectTarget(string gid) =>
            gid != null && (gid.StartsWith("GlobalObjectId_V1-2-", StringComparison.Ordinal)
                || (gid.StartsWith("GlobalObjectId_V1-1-", StringComparison.Ordinal) && (AssetPathOf(gid) ?? "").EndsWith(".prefab", StringComparison.OrdinalIgnoreCase)));

        static string AssetPathOf(string gid) =>
            gid != null && GlobalObjectId.TryParse(gid, out var id) ? AssetDatabase.GUIDToAssetPath(id.assetGUID) : null;

        static bool SameSlot(List<object> r, List<object> pair)
        {
            if (r[0] as string != pair[0] as string || r[1] as string != pair[1] as string || r[3] as string != pair[3] as string)
                return false;
            if (pair[1] as string != "" || pair[3] as string != "") return true;
            return ObjectTarget(r[2] as string) == ObjectTarget(pair[2] as string);
        }

        static List<object> Rekey(List<object> r, string key) => new List<object> { key, r[1], r[2], r[3] };

        List<List<object>> ComponentRowsAt(string key) =>
            w.Tables().SelectMany(w.RowsAt).Where(r => r[0] as string == key && ComponentRow(r)).ToList();

        public Task<bool> SetPair(List<object> pair, bool on, string label)
        {
            RoundtripWindow.LogGesture(on ? "pair" : "unpair", pair);
            if (!IsRow(pair)) return Task.FromResult(false);
            return on ? SetRows(label, new List<List<object>> { pair }, null)
                      : SetRows(label, null, new List<List<object>> { pair });
        }

        public async Task<bool> SetRows(string label, List<List<object>> add, List<List<object>> remove)
        {
            using var hold = RoundtripWindow.Hold();
            add = (add ?? new List<List<object>>()).Where(IsRow).ToList();
            remove = (remove ?? new List<List<object>>()).Where(IsRow).ToList();
            if (add.Count == 0 && remove.Count == 0) return false;

            using var busy = state.EnterBusy("Updating", BusyDomain.Rule);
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
                touched |= rows.RemoveAll(r => SameSlot(r, pair)) > 0;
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

            w.Change(label, file, Workspace.PairsText(rows, Workspace.TableOf(w.TextOf(file))));
            w.WritePending(RoundtripSettings.Records);
            Undo.CollapseUndoOperations(group);
            Journal.Collapse(group);
            if (reloadCallback != null) await reloadCallback(false);
            return true;
        }

        public Task AddComponentType(TreeNode n, string key, string addr)
        {
            RoundtripWindow.LogGesture("add-component", new List<object> { key, addr });
            var add = new List<List<object>>();
            if (ComponentRowsAt(key).Count == 0 && n != null)
            {
                var at = n.names.IndexOf(key);
                for (var i = at + 1; at >= 0 && i < n.names.Count; i++)
                {
                    var inherited = ComponentRowsAt(n.names[i]);
                    if (inherited.Count == 0) continue;
                    add.AddRange(inherited.Select(r => Rekey(r, key)));
                    break;
                }
            }
            add.Add(new List<object> { key, "", addr, "" });
            return SetRows("Add Component", add, null);
        }

        public Task RemoveComponentType(List<object> row)
        {
            RoundtripWindow.LogGesture("remove-component", row);
            return SetRows("Remove Component", null, new List<List<object>> { row });
        }

        public void SaveRules()
        {
            var currentTarget = RoundtripSettings.WriteTargetOf(w.CurrentDoc);
            foreach (var p in w.pending.ToList())
                if (p.path == currentTarget || RoundtripSettings.Rules.Contains(p.path))
                    w.WritePending(p.path);
            AssetDatabase.Refresh();
            RoundtripWindow.Changed();
        }

        public void DiscardPending()
        {
            foreach (var p in w.pending.ToList()) w.SetPending(p.path, null);
            _ = reloadCallback?.Invoke(false);
        }

        const int UndoBatchLimit = 64;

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
            var made = new List<Object>();
            if (into != null) await GenerateInto(0, n.id, n.name, into, made);
            else await GenerateOne(0, n.id, n.name, made, new HashSet<string>(), folder ?? RoundtripSettings.Generated);
            if (made.Count == 0) return null;
            w.SweepDead();
            busy.SetLabel("Syncing");
            await YieldFrame();
            var usedUndo = await Sync(group, true, label => busy.SetLabel(label));
            w.WritePending(RoundtripSettings.Records);
            if (usedUndo) Undo.CollapseUndoOperations(group);
            Journal.Collapse(group);
            busy.SetLabel("Reloading");
            if (reloadCallback != null) await reloadCallback(true);
            return made[made.Count - 1];
        }

        public async Task RunSync(int group = -1, bool fresh = false)
        {
            using var busy = state.EnterBusy("Syncing", BusyDomain.Rule, BusyDomain.Unity, BusyDomain.Preview);
            try
            {
                await YieldFrame();
                w.SweepDead();
                await Sync(group, fresh, label => busy.SetLabel(label));
                busy.SetLabel("Reloading");
                if (reloadCallback != null) await reloadCallback(false);
            }
            catch (Exception e)
            {
                Debug.LogException(e);
                onError?.Invoke("Sync failed: " + e.Message);
            }
        }

        static string UnrenderedReport(List<(string why, Leaf leaf)> unrendered)
        {
            if (unrendered.Count == 0) return null;
            return "Roundtrip sync: " + unrendered.Count + " value(s) written but not rendered\n"
                + string.Join("\n", unrendered.Select(u => "  " + u.leaf.Unity + ": " + u.why));
        }

        static string DroppedReport(List<(string why, Leaf leaf)> dropped)
        {
            if (dropped.Count == 0) return null;
            var lines = dropped.GroupBy(d => d.why).OrderByDescending(g => g.Count()).Select(g =>
                "  " + g.Key + " x" + g.Count() + " (" + string.Join(", ", g.Take(3).Select(d => d.leaf.Unity + " " + d.leaf.Property)) + (g.Count() > 3 ? ", ..." : "") + ")");
            return "Roundtrip sync: " + dropped.Count + " planned write(s) not made in Unity\n" + string.Join("\n", lines);
        }

        Dictionary<string, object> Checked(Dictionary<string, object> answer)
        {
            if (!answer.At("ok").Flag() && !answer.At("superseded").Flag())
                onError?.Invoke(answer.At("error").Str() ?? Json.Write(answer));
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

        async Task<bool> Sync(int group = -1, bool fresh = false, Action<string> setStatus = null)
        {
            using var hold = RoundtripWindow.Hold();
            using var trace = new SyncTrace();
            trace.Mark("sync-start");
            List<Leaf> leaves = null;
            string faultReport = null;
            var totalWritten = 0;
            var allPassesUsedUndo = true;
            for (var pass = 0; pass < 3; pass++)
            {
                setStatus?.Invoke(pass == 0 ? "Syncing" : $"Syncing {pass + 1}/3");
                trace.Mark("pass-start", pass);
                var first = Checked(await Kernel.Run("sync", reqFactory(fresh || pass > 0 ? new Dictionary<string, object> { ["refresh"] = true } : null)));
                if (!first.At("ok").Flag()) return allPassesUsedUndo;
                leaves = first.At("leaves").Arr().ConvertAll(Leaf.Read);
                var needs = first.At("needs").Arr().Select(x => x.Str()).ToList();
                var resolved = Apply.ResolveAll(needs.Concat(leaves.Select(l => l.Unity)));
                var answer = Checked(await Kernel.Run("sync", reqFactory(new Dictionary<string, object> { ["objects"] = Apply.Objects(resolved) })));
                if (!answer.At("ok").Flag()) return allPassesUsedUndo;
                for (var ask = 0; ask < 3; ask++)
                {
                    var more = Apply.ResolveAll(answer.At("needs").Arr().Select(x => x.Str())
                        .Concat(answer.At("leaves").Arr().Select(x => Leaf.Read(x).Unity))
                        .Where(g => g != null && !resolved.ContainsKey(g)).Distinct());
                    if (more.Count == 0) break;
                    foreach (var kv in more) resolved[kv.Key] = kv.Value;
                    answer = Checked(await Kernel.Run("sync", reqFactory(new Dictionary<string, object> { ["objects"] = Apply.Objects(resolved) })));
                    if (!answer.At("ok").Flag()) return allPassesUsedUndo;
                }

                leaves = answer.At("leaves").Arr().ConvertAll(Leaf.Read);
                faultReport = FaultReport.Of(answer, "sync");
                var factsByNode = answer.At("facts") as Dictionary<string, object>;
                var passUndo = leaves.Count <= UndoBatchLimit;
                var passGroup = group;
                if (passUndo)
                {
                    if (passGroup < 0) { Undo.IncrementCurrentGroup(); passGroup = Undo.GetCurrentGroup(); }
                    Undo.SetCurrentGroupName("Roundtrip Sync");
                }
                else
                {
                    allPassesUsedUndo = false;
                }

                var batch = new Apply.Batch(resolved, passUndo);
                var overrideWrites = new List<(Object target, string path, object value)>();
                var preWrite = new Dictionary<Leaf, object>();
                var writtenLeaves = new HashSet<Leaf>();
                var dropped = new List<(string why, Leaf leaf)>();
                var dynamicChecks = new List<(Object target, string path, object pre)>();
                var clears = new List<(Object target, string path, Leaf leaf)>();
                var cleared = 0;
                using (var scratch = new Land.Scratch())
                {
                    var placed = Land.Materialize(leaves, figmaKindOf, resolved, scratch, factsByNode);
                    var order = leaves.Where(l => !placed.Contains(l))
                        .Concat(scratch.Objects.SelectMany(t => leaves.Where(l => placed.Contains(l) && (l.resolution as Land.LandedResolution)?.target == (Object)t)));
                    Transform last = null;
                    var seenTargets = new HashSet<(Object target, string at)>();
                    foreach (var l in order.ToList())
                    {
                        var r = l.resolution as Land.LandedResolution;
                        if (r != null && !r.typeRule && !r.Broken && r.target != null && !string.IsNullOrEmpty(l.at))
                            seenTargets.Add((r.target, l.at));
                        if (r == null || r.typeRule || r.Broken || r.driven || !r.Landed || r.matches)
                        {
                            if (Land.VisibleFault(l)) dropped.Add((r.fault + (string.IsNullOrEmpty(r.detail) ? "" : ": " + r.detail), l));
                            continue;
                        }
                        var o = r.target;
                        if (o is Transform t && placed.Contains(l) && t != last)
                        {
                            if (last != null) batch.Flush(last);
                            last = t;
                        }
                        if (r.clear) { clears.Add((o, l.Property, l)); continue; }
                        var p = batch.Find(l.Unity, l.Property);
                        if (p == null) { dropped.Add(("no writable property", l)); continue; }
                        preWrite[l] = Apply.Read(p);
                        p.serializedObject.CopyFromSerializedProperty(r.value);
                        var targetObject = p.serializedObject.targetObject;
                        if (targetObject != null
                            && PrefabUtility.IsPartOfPrefabInstance(targetObject)
                            && EditorUtility.IsPersistent(targetObject))
                            overrideWrites.Add((targetObject, l.Property, OverrideValue(p)));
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
                            if (RoundtripCompanions.IsLocked(wWrite.Target, wWrite.PropertyPath, nodeFacts)) continue;
                            var gid = Apply.Gid(wWrite.Target);
                            if (string.IsNullOrEmpty(gid)) continue;
                            resolved[gid] = wWrite.Target;
                            var wp = batch.Find(gid, wWrite.PropertyPath);
                            if (wp == null) continue;
                            dynamicChecks.Add((wWrite.Target, wWrite.PropertyPath, Apply.Read(wp)));
                            wWrite.ApplyValue(wp);
                            var wt = wp.serializedObject.targetObject;
                            if (wt != null && PrefabUtility.IsPartOfPrefabInstance(wt) && EditorUtility.IsPersistent(wt))
                                overrideWrites.Add((wt, wWrite.PropertyPath, OverrideValue(wp)));
                        }
                    }
                }

                batch.Done();
                ApplyOverrides(overrideWrites);
                RevertOverrides(clears.Select(c => (c.target, c.path)).ToList());
                foreach (var (target, path, leaf) in clears)
                    if (Apply.IsOverridden(target, path)) dropped.Add(("clear did not take", leaf));
                    else cleared++;

                // A mirror component renders nothing it cannot render exactly, and says what.
                var unrendered = new List<(string why, Leaf leaf)>();
                foreach (var g in leaves.GroupBy(l => (l.resolution as Land.LandedResolution)?.target).Where(g => g.Key is IFigmaMirror))
                    foreach (var why in ((IFigmaMirror)g.Key).Unsupported())
                        unrendered.Add((why, g.First()));

                foreach (var l in writtenLeaves.ToList())
                {
                    var o = (l.resolution as Land.LandedResolution)?.target;
                    var rp = o != null ? new SerializedObject(o).FindProperty(l.Property) : null;
                    var now = rp != null ? Apply.Read(rp) : null;
                    if (Json.Write(now) == Json.Write(preWrite[l])) { writtenLeaves.Remove(l); dropped.Add(("write did not take", l)); }
                }
                faultReport = string.Join("\n", new[] { faultReport, DroppedReport(dropped), UnrenderedReport(unrendered) }.Where(x => x != null));
                if (faultReport.Length == 0) faultReport = null;

                var dynamicChanged = 0;
                foreach (var (t, path, pre) in dynamicChecks)
                {
                    var rp = t != null ? new SerializedObject(t).FindProperty(path) : null;
                    var now = rp != null ? Apply.Read(rp) : null;
                    if (Json.Write(now) != Json.Write(pre)) dynamicChanged++;
                }

                var passWritten = writtenLeaves.Count + dynamicChanged + cleared;
                trace.Mark("write-summary", pass, passWritten);

                if (passUndo)
                {
                    if (group < 0) Undo.CollapseUndoOperations(passGroup);
                    Journal.Collapse(passGroup);
                }
                w.Commit();

                if (passWritten == 0) break;
                totalWritten += passWritten;
                AssetDatabase.SaveAssets();
            }

            trace.Mark("sync-end", count: totalWritten);
            if (faultReport != null) Debug.LogWarning(faultReport);
            onSyncLeaves?.Invoke(leaves);
            return allPassesUsedUndo;
        }

        // A node whose parent already has a counterpart is made under that counterpart, where κ plans it
        // (Ax5), in its scene or in its prefab; any other node is made as a new prefab.
        async Task<Dictionary<string, object>> GenerateInto(int doc, string id, string name, string into, List<Object> made)
        {
            var target = Apply.Resolve(into) as GameObject;
            if (target == null) throw new InvalidOperationException($"{name}: its parent's counterpart {into} does not exist");
            var (answer, recordsFile, recordsText) = await AskAdd(doc, id, name, into, made.Count > 0);
            if (recordsText == null) return answer;

            if (!EditorUtility.IsPersistent(target))
            {
                var content = Apply.Add(answer, recordsText, target.transform, out var objects, out var kernels, out var problem);
                if (objects.Count == 0) throw new InvalidOperationException(problem ?? "add failed");
                if (problem != null) Debug.LogWarning($"add {name}:\n{problem}");
                foreach (var o in objects.Where(o => o.transform.parent == null || !objects.Contains(o.transform.parent.gameObject)))
                    Undo.RegisterCreatedObjectUndo(o, "Roundtrip Generate");
                UnityEditor.SceneManagement.EditorSceneManager.MarkSceneDirty(target.scene);
                var places = Apply.Placeholders(objects, kernels);
                w.Change("Roundtrip Generate", recordsFile, Apply.ToScene(content, places), made: places.Select(p => (GameObject)p.part).ToList());
                made.Add(objects[0]);
                return answer;
            }

            // In a prefab: edit its contents, save, and give each new object the id it has in the asset.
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
            w.Change("Roundtrip Generate", path, File.ReadAllText(path), before: before);
            w.Change("Roundtrip Generate", recordsFile, text);
            made.Add(assetRoot);
            return answer;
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

        // One add request, whatever the generation goes into: the answer, and the records file with the
        // answer's records merged in (null when the answer makes nothing).
        async Task<(Dictionary<string, object> answer, string recordsFile, string recordsText)> AskAdd(int doc, string id, string name, string into, bool refresh)
        {
            var docs = w.KernelDocs();
            var docPath = doc >= 0 && doc < docs.Count ? docs[doc] as string : w.CurrentDoc;
            var recordsFile = RoundtripSettings.RecordsFile(docPath);
            var ask = new Dictionary<string, object> { ["doc"] = (double)doc, ["node"] = id, ["into"] = into, ["refresh"] = refresh };
            RoundtripWindow.LogGesture("add", ask);
            var answer = Checked(await Kernel.Run("add", reqFactory(ask)));
            if (!answer.At("ok").Flag()) return (null, recordsFile, null);
            var addFaults = FaultReport.Of(answer, "add " + name);
            if (addFaults != null) Debug.LogWarning(addFaults);
            if (answer.At("added").Arr().Count == 0) return (answer, recordsFile, null);
            var records = w.RowsAt(recordsFile);
            var fresh = answer.At("records").Arr().Select(r => r.Arr()).Where(r => r.Count == 4).ToList();
            records.RemoveAll(r => fresh.Any(f => SameSlot(r, f)));
            records.AddRange(fresh);
            return (answer, recordsFile, Workspace.PairsText(records, Workspace.TableOf(w.TextOf(recordsFile))));
        }

        async Task<Dictionary<string, object>> GenerateOne(int doc, string id, string name, List<Object> made, HashSet<string> seen, string folder)
        {
            var (answer, recordsFile, recordsText) = await AskAdd(doc, id, name, Apply.Holder, made.Count > 0);
            if (recordsText == null) return answer;

            var holder = new GameObject(name);
            var content = Apply.Add(answer, recordsText, holder.transform, out var objects, out var kernels, out var problem);
            if (content == null || objects.Count == 0)
            {
                Object.DestroyImmediate(holder);
                throw new InvalidOperationException(problem ?? "add failed");
            }
            if (problem != null) Debug.LogWarning($"add {name}:\n{problem}");

            var dir = folder ?? RoundtripSettings.Generated;
            var newFolders = new List<string>();
            for (var d = dir; !string.IsNullOrEmpty(d) && !Directory.Exists(d); d = Path.GetDirectoryName(d).Replace('\\', '/'))
                newFolders.Insert(0, d);
            Directory.CreateDirectory(dir);

            var root = holder.transform.childCount == 1 ? holder.transform.GetChild(0).gameObject : holder;
            if (root != holder) root.transform.SetParent(null);
            var file = new string(name.Select(c => c == '/' || Path.GetInvalidFileNameChars().Contains(c) ? '_' : c).ToArray()).Trim();
            var path = AssetDatabase.GenerateUniqueAssetPath(dir + "/" + (file.Length > 0 ? file : "Roundtrip") + ".prefab");
            var places = Apply.Placeholders(objects, kernels);
            var asset = PrefabUtility.SaveAsPrefabAssetAndConnect(root, path, InteractionMode.AutomatedAction);
            Undo.RegisterCreatedObjectUndo(asset, "Roundtrip Generate");
            content = Apply.ToAsset(content, places, path);
            Object.DestroyImmediate(root);
            if (root != holder) Object.DestroyImmediate(holder);

            var files = new List<string>();
            files.AddRange(newFolders);
            files.Add(path);
            w.Change("Roundtrip Generate", recordsFile, content, assets: files);
            made.Add(asset);
            return answer;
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

        static object OverrideValue(SerializedProperty p)
        {
            switch (p.propertyType)
            {
                case SerializedPropertyType.String: return p.stringValue;
                case SerializedPropertyType.Integer:
                case SerializedPropertyType.Enum: return (object)p.longValue;
                case SerializedPropertyType.Boolean: return p.boolValue;
                case SerializedPropertyType.Float: return p.doubleValue;
                case SerializedPropertyType.Color: return p.colorValue;
                case SerializedPropertyType.Vector2: return p.vector2Value;
                case SerializedPropertyType.Vector3: return p.vector3Value;
                case SerializedPropertyType.Vector4: return p.vector4Value;
                case SerializedPropertyType.Quaternion: return p.quaternionValue;
                case SerializedPropertyType.Rect: return p.rectValue;
                case SerializedPropertyType.ObjectReference: return p.objectReferenceValue;
                default: return null;
            }
        }

// Remove the property modifications at `path` (and under it) from each target's prefab instance, so
        // it takes its source's value again: the lowering of a cleared value.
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

        static void ApplyOverrides(List<(Object target, string path, object value)> writes)
        {
            if (writes == null || writes.Count == 0) return;

            var byHandle = new Dictionary<Object, List<(Object source, string path, object value)>>();
            foreach (var (target, path, value) in writes)
            {
                if (target == null || value == null) continue;
                var handle = PrefabUtility.GetPrefabInstanceHandle(target);
                var source = PrefabUtility.GetCorrespondingObjectFromSource(target);
                if (handle == null || source == null) continue;
                if (!byHandle.TryGetValue(handle, out var bucket))
                    byHandle[handle] = bucket = new List<(Object, string, object)>();
                bucket.Add((source, path, value));
            }

            var inv = System.Globalization.CultureInfo.InvariantCulture;
            var entries = new List<(string key, string val, Object obj)>();
            foreach (var kv in byHandle)
            {
                var handle = kv.Key;
                var list = (PrefabUtility.GetPropertyModifications(handle) ?? Array.Empty<PropertyModification>()).ToList();
                var index = new Dictionary<(Object target, string propertyPath), PropertyModification>(list.Count);
                foreach (var mod in list)
                    index[(mod.target, mod.propertyPath)] = mod;

                var changed = false;
                foreach (var (source, path, value) in kv.Value)
                {
                    entries.Clear();
                    switch (value)
                    {
                        case string s:
                            entries.Add((path, s, null));
                            break;
                        case long l:
                            entries.Add((path, l.ToString(inv), null));
                            break;
                        case bool b:
                            entries.Add((path, b ? "1" : "0", null));
                            break;
                        case double d:
                            entries.Add((path, d.ToString("R", inv), null));
                            break;
                        case Color c:
                            entries.Add((path + ".r", c.r.ToString("R", inv), null));
                            entries.Add((path + ".g", c.g.ToString("R", inv), null));
                            entries.Add((path + ".b", c.b.ToString("R", inv), null));
                            entries.Add((path + ".a", c.a.ToString("R", inv), null));
                            break;
                        case Vector2 v2:
                            entries.Add((path + ".x", v2.x.ToString("R", inv), null));
                            entries.Add((path + ".y", v2.y.ToString("R", inv), null));
                            break;
                        case Vector3 v3:
                            entries.Add((path + ".x", v3.x.ToString("R", inv), null));
                            entries.Add((path + ".y", v3.y.ToString("R", inv), null));
                            entries.Add((path + ".z", v3.z.ToString("R", inv), null));
                            break;
                        case Vector4 v4:
                            entries.Add((path + ".x", v4.x.ToString("R", inv), null));
                            entries.Add((path + ".y", v4.y.ToString("R", inv), null));
                            entries.Add((path + ".z", v4.z.ToString("R", inv), null));
                            entries.Add((path + ".w", v4.w.ToString("R", inv), null));
                            break;
                        case Quaternion q:
                            entries.Add((path + ".x", q.x.ToString("R", inv), null));
                            entries.Add((path + ".y", q.y.ToString("R", inv), null));
                            entries.Add((path + ".z", q.z.ToString("R", inv), null));
                            entries.Add((path + ".w", q.w.ToString("R", inv), null));
                            break;
                        case Rect r:
                            entries.Add((path + ".x", r.x.ToString("R", inv), null));
                            entries.Add((path + ".y", r.y.ToString("R", inv), null));
                            entries.Add((path + ".width", r.width.ToString("R", inv), null));
                            entries.Add((path + ".height", r.height.ToString("R", inv), null));
                            break;
                        case Object o:
                            entries.Add((path, "", o));
                            break;
                    }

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
