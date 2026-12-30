using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using UnityEditor;
using UnityEngine;

namespace F2U
{
    sealed partial class RoundtripActions
    {
        // Generation uses document addresses. A master owns component-relative
        // identities, including override keys, across exports of the document.
        static Dictionary<string, object> MasterStructure(string key, object answer)
        {
            Dictionary<string, object> Part(object e)
            {
                var name = e.At("bindingKey").Str();
                if (string.IsNullOrEmpty(name)) throw new InvalidOperationException("Missing member identity in " + key);
                return new Dictionary<string, object>(e.Obj()) { ["key"] = name };
            }
            var entries = answer.At("added").Arr().Select(Part).ToList();
            if (entries.Count == 0 || entries[0].At("key").Str() != key || entries[0].At("template") != null)
                throw new InvalidOperationException("Invalid generated master " + key);
            foreach (var entry in entries)
                entry["places"] = entry.At("places").Arr().Select(Part).Cast<object>().ToList();
            entries[0]["added"] = entries.Skip(1).Cast<object>().ToList();
            return entries[0];
        }

        static IEnumerable<object> MasterParts(object answer) => answer.At("added").Arr()
            .SelectMany(e => e.At("places").Arr().Concat(e.At("members").Arr()).Prepend(e));

        static Dictionary<string,string> MasterIds(List<object> bindings) => bindings.Select(r => r.Arr())
            .Where(r => IsRow(r) && Whole(r)).ToDictionary(r => r[0].Str(), r => r[2].Str());

        static void RememberMasterStructure(Dictionary<string,object> table, string key, object answer, List<object> bindings)
        {
            var structures = table.At("prefabStructures").Obj() ?? new Dictionary<string,object>();
            var ids = MasterIds(bindings);
            var saved = MasterParts(answer).ToDictionary(p => p.At("unity").Str(), p => ids[p.At("bindingKey").Str()]);
            structures[key] = StructureRecord(MasterStructure(key, answer), id => saved[id]);
            table["prefabStructures"] = structures;
        }

        // Older records bind both created and inherited objects. Only objects
        // introduced by this asset can enter the deletion set.
        static object LegacyMaster(string key, Dictionary<string,string> ids, Dictionary<string,GameObject> known)
        {
            var added = new List<object>();
            foreach (var pair in ids)
            {
                if (pair.Key == key) continue;
                if (!known.TryGetValue(pair.Value, out var go))
                    throw new InvalidOperationException("Missing legacy master member " + pair.Key);
                if (PrefabUtility.IsPartOfPrefabInstance(go) && !PrefabUtility.IsOutermostPrefabInstanceRoot(go)
                    && !PrefabUtility.IsAddedGameObjectOverride(go)) continue;
                var item = new Dictionary<string,object> { ["key"] = pair.Key, ["unity"] = pair.Value };
                if (PrefabUtility.IsAnyPrefabInstanceRoot(go))
                    item["template"] = AssetDatabase.AssetPathToGUID(PrefabUtility.GetPrefabAssetPathOfNearestInstanceRoot(go));
                added.Add(item);
            }
            return new Dictionary<string,object> { ["unity"] = ids[key], ["added"] = added };
        }

        internal sealed class StructureConflict : InvalidOperationException
        {
            public readonly string componentName;
            public readonly List<(string layer, string current, string expected)> mismatches;

            public StructureConflict(string message, string name, List<(string, string, string)> mismatches) : base(message)
            {
                componentName = name;
                this.mismatches = mismatches;
            }
        }

        async Task<Dictionary<string,object>> PlanMasterStructure(string file, string key, string gid, string path, List<object> types, string fingerprint)
        {
            var table = Workspace.TableOf(w.TextOf(file));
            var answer = await Kernel.Run("add", reqFactory(new Dictionary<string, object> {
                ["componentRoot"] = key, ["refreshMaster"] = gid, ["planMaster"] = true,
                ["into"] = Apply.Holder, ["doc"] = 0.0, ["additiveTypes"] = types,
                ["componentSlots"] = table.At("prefabSlots").At(key)
            }));
            if (!answer.At("ok").Flag() || answer.At("fingerprint").Str() != fingerprint)
                throw new InvalidOperationException(answer.At("error").Str() ?? "Design changed while syncing " + key);
            if (answer.At("faults").Arr().Any(f => f.At("kind").Str() == "unplaceable")
                || answer.At("added").Arr().Any(e => e.At("copy") != null)
                || answer.At("outcomes").Obj().Values.Any(v => v.Str() == "blocked" || v.Str() == "waiting" || v.Str() == "kept"))
            {
                var name = answer.At("added").Arr().FirstOrDefault().At("name").Str() ?? Path.GetFileNameWithoutExtension(path);
                var rejected = answer.At("outcomes").Obj().Where(x => x.Value.Str() == "kept" || x.Value.Str() == "blocked" || x.Value.Str() == "waiting")
                    .Select(x => x.Key).ToList();
                string Label(string id) => Path.GetFileNameWithoutExtension(AssetPathOf(id)) ?? id;
                var mismatches = answer.At("faults").Arr().Where(f => f.At("kind").Str() == "mismatch"
                    && rejected.Contains(f.At("source").Str())).ToList();
                var conflicts = mismatches.Select(f =>
                    $"{f.At("source").Str().Split(';').Last()}  当前 {Label(f.At("target").Str())}，映射 {Label(f.At("master").Str())}").ToList();
                string AssetName(string id) => Path.GetFileNameWithoutExtension(AssetPathOf(id)) ?? "Missing prefab";
                var choices = mismatches.Select(f => (f.At("source").Str(), AssetName(f.At("target").Str()), AssetName(f.At("master").Str()))).ToList();
                var details = conflicts.Count > 0 ? string.Join("\n", conflicts.Take(6))
                    : "未能生成完整的组件层级，请检查嵌套引用和放置规则。 " + string.Join(", ", rejected.Take(6));
                throw new StructureConflict($"{name} 结构冲突，已停止同步。\n{details}\n请在 Rules 核对组件映射和原实例，确认后再同步。\n{path}", name, choices);
            }
            return answer;
        }

        bool RefreshMasterStructure(string file, string key, string gid, string path, Dictionary<string,object> answer)
        {
            var table = Workspace.TableOf(w.TextOf(file));
            var desired = MasterStructure(key, answer);
            var bindings = table.At("prefabBindings").At(key).Arr();
            var oldIds = MasterIds(bindings);
            var asset = AssetDatabase.LoadAssetAtPath<GameObject>(path);
            if (Apply.Gid(asset) != gid) throw new InvalidOperationException("Master root changed for " + key);
            var root = PrefabUtility.LoadPrefabContents(path);
            string before = null, content;
            try
            {
                var known = asset.GetComponentsInChildren<Transform>(true).ToDictionary(t => Apply.Gid(t.gameObject),
                    t => Walk(root.transform, PathOf(asset.transform, t)).gameObject);
                var old = table.At("prefabStructures").At(key) ?? LegacyMaster(key, oldIds, known);
                if (old.At("unity").Str() != gid || old.At("added").Arr().Any(e =>
                    !oldIds.TryGetValue(e.At("key").Str(), out var id) || id != e.At("unity").Str()))
                    throw new InvalidOperationException("Stale member records for " + key);
                var created = new Dictionary<string,GameObject>();
                if (Apply.Reconcile(root, desired, old, known, created,
                    problem => throw new InvalidOperationException(problem), master: true))
                {
                    // DestroyImmediate has only touched the working copy. Read
                    // the original members before the asset import can orphan links.
                    var deleted = new HashSet<string>(known.Where(p => p.Value == null).Select(p => p.Key));
                    if (deleted.Count > 0)
                    {
                        var removed = new HashSet<GameObject>(asset.GetComponentsInChildren<Transform>(true)
                            .Select(t => t.gameObject).Where(go => deleted.Contains(Apply.Gid(go))));
                        var paths = Workspace.RowsOf(table).Concat(table.At("prefabBindings").Obj().Values
                            .SelectMany(group => group.Arr().Select(row => row.Arr())))
                            .Where(r => IsRow(r) && Whole(r)).Select(r => AssetPathOf(r[2].Str()))
                            .Where(p => p != null && p != path && p.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase))
                            .Distinct().Where(p => AssetDatabase.GetDependencies(p, true).Contains(path));
                        Apply.CheckMasterLinks(removed, paths);
                    }
                    before = File.ReadAllText(path);
                    w.Writes?.Track(path);
                    if (PrefabUtility.SaveAsPrefabAsset(root, path) == null)
                        throw new InvalidOperationException("Could not save " + path);
                    asset = AssetDatabase.LoadAssetAtPath<GameObject>(path);
                }
                var next = new List<object>();
                var seen = new HashSet<string>();
                foreach (var part in MasterParts(answer))
                {
                    var name = part.At("bindingKey").Str();
                    var go = created[part.At("unity").Str()];
                    var id = Apply.Gid(Walk(asset.transform, PathOf(root.transform, go.transform)).gameObject);
                    if (AssetPathOf(id) != path || !seen.Add(id) ||
                        oldIds.TryGetValue(name, out var prior) && known.TryGetValue(prior, out var retained)
                            && retained != null && (retained != go || prior != id))
                        throw new InvalidOperationException("Cannot preserve master identity " + name);
                    next.Add(new List<object> { name, "", id, "" });
                }
                next.AddRange(bindings.Where(r => !Whole(r.Arr())));
                table.At("prefabBindings").Obj()[key] = next;
                RememberMasterStructure(table, key, answer, next);
                var written = w.WrittenOverridesAt(file);
                var current = new HashSet<string>(asset.GetComponentsInChildren<Transform>(true)
                    .SelectMany(t => t.GetComponents<Component>().Where(c => c != null).Cast<UnityEngine.Object>().Append(t.gameObject))
                    .Select(Apply.Gid));
                written.RemoveAll(r => AssetPathOf(r[1]) == path && !current.Contains(r[1]));
                content = Workspace.RecordsText(Workspace.RowsOf(table), written, table);
            }
            finally { PrefabUtility.UnloadPrefabContents(root); }
            if (before != null)
            {
                w.Change("Figma Unity Roundtrip Sync", path, File.ReadAllText(path), before: before);
                Kernel.NotifyPathsInvalidated(new[] { path });
            }
            w.WriteRecordsAtomic(file, content, true);
            w.Commit();
            return before != null;
        }
    }
}
