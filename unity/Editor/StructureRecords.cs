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
        // Compare by source identity, persist by saved asset identity.
        static object StructureRecord(object plan, Func<string,string> saved, bool compare = false)
        {
            var keys = new Dictionary<string,string>();
            Dictionary<string,object> Entry(object e)
            {
                var item = new Dictionary<string,object> { ["key"] = e.At("key"), ["unity"] = saved(e.At("unity").Str()) };
                foreach (var field in new[] { "template", "siblingIndex", "components", "parentKey" })
                    if (e.At(field) != null) item[field] = e.At(field);
                if (keys.TryGetValue(e.At("parent").Str() ?? "", out var parent)) item["parentKey"] = parent;
                foreach (var p in e.At("places").Arr().Prepend(e)) keys[p.At("unity").Str()] = p.At("key").Str();
                var removed = new List<object>();
                foreach (var change in e.At("removals").Arr())
                {
                    var row = new Dictionary<string,object> { ["source"] = change.At("source") };
                    if (change.At("replacement").Str() is string id) row["replacement"] = saved(id);
                    // The reverse edit needs the correspondence at replacement time.
                    if (change.At("members").Obj() is Dictionary<string, object> members)
                        row["members"] = members.OrderBy(p => p.Key, StringComparer.Ordinal).ToDictionary(p => p.Key, p => p.Value);
                    if (!compare && change.At("cleared") != null) row["cleared"] = change.At("cleared");
                    removed.Add(row);
                }
                item["removals"] = removed;
                return item;
            }
            var record = Entry(plan);
            record["added"] = plan.At("added").Arr().Select(Entry).Cast<object>().ToList();
            return record;
        }

        static string StructureSignature(object plan)
        {
            if (plan == null) return "";
            var keys = plan.At("added").Arr().ToDictionary(c => c.At("unity").Str(), c => c.At("key").Str());
            return Json.Write(StructureRecord(plan, id => keys.TryGetValue(id, out var key) ? key : id, true));
        }

        internal static void RememberStructure(Dictionary<string,object> table, object plan, Func<string,string> saved)
        {
            var records = table.At("prefabOverrides").Obj() ?? new Dictionary<string,object>();
            var key = plan.At("key").Str();
            if (plan.At("added").Arr().Count == 0 && plan.At("removals").Arr().Count == 0) records.Remove(key);
            else records[key] = StructureRecord(plan, saved);
            if (records.Count > 0) table["prefabOverrides"] = records;
            else table.Remove("prefabOverrides");
        }

        async Task<bool> SyncStructures(int group, Action<string> status)
        {
            if (string.IsNullOrEmpty(w.CurrentDoc) || !w.Tables().Any(RoundtripSettings.IsBuiltinDefault)) return false;
            var file = RoundtripSettings.RecordsFile(w.CurrentDoc);
            var table = Workspace.TableOf(w.TextOf(file));
            if ((table.At("prefabBindings").Obj()?.Count ?? 0) == 0) return false;
            var previous = table.At("prefabOverrides").Obj() ?? new Dictionary<string, object>();
            var types = AdditiveInputTypes();
            async Task<Dictionary<string, object>> Plan(bool mastersOnly = false)
            {
                var result = await Kernel.Run("sync", reqFactory(new Dictionary<string, object> {
                    ["planStructures"] = true, ["structureKeys"] = previous.Keys.Cast<object>().ToList(),
                    ["mastersOnly"] = mastersOnly, ["masterFingerprints"] = table.At("prefabFingerprints"),
                    ["additiveTypes"] = types, ["expandedKeys"] = w.ExpandedPrefabKeys(),
                }));
                if (!result.At("ok").Flag() || !(result.At("structures") is List<object>))
                    throw new InvalidOperationException(result.At("error").Str() ?? "Missing structural prefab plan");
                return result;
            }
            async Task<Dictionary<string, object>> WithDependencies(bool mastersOnly)
            {
                var result = await Plan(mastersOnly);
                var pending = result.At("components").Arr();
                if (pending.Count == 0) return result;
                await GenerateDependencies(pending, new List<UnityEngine.Object>(), new HashSet<string>(),
                    RoundtripSettings.Generated, group, types, status);
                table = Workspace.TableOf(w.TextOf(file));
                result = await Plan(mastersOnly);
                if (result.At("components").Arr().Count > 0) throw new InvalidOperationException("Missing nested prefab dependency");
                return result;
            }
            var masters = await WithDependencies(true);
            var refreshedMasters = await SyncMasters(masters, file, group, types, status);
            if (refreshedMasters) table = Workspace.TableOf(w.TextOf(file));
            var answer = await WithDependencies(false);
            var changed = answer.At("structures").Arr()
                .Where(plan => StructureSignature(plan) != StructureSignature(previous.At(plan.At("key").Str())))
                .GroupBy(plan => AssetPathOf(plan.At("unity").Str())).ToList();
            if (changed.Count == 0) return refreshedMasters;
            var rows = w.RowsAt(file);
            var written = w.WrittenOverridesAt(file);
            var originals = new Dictionary<string, string>();
            string content;
            try
            {
                foreach (var asset in changed)
                {
                    var path = asset.Key;
                    if (string.IsNullOrEmpty(path) || !path.StartsWith(RoundtripSettings.Generated.TrimEnd('/') + "/", StringComparison.Ordinal)
                        || !path.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase))
                        throw new InvalidOperationException("Refusing structural sync outside generated assets: " + path);
                    var stage = UnityEditor.SceneManagement.PrefabStageUtility.GetCurrentPrefabStage();
                    if (stage != null && stage.assetPath == path && stage.scene.isDirty)
                        throw new InvalidOperationException("Save unsaved prefab changes first: " + path);
                    var before = File.ReadAllText(path);
                    ReconcileStructures(path, asset, previous, table, rows, written, () => originals.Add(path, before), answer);
                }
                content = Workspace.RecordsText(rows, written, table);
            }
            catch
            {
                foreach (var item in originals)
                {
                    File.WriteAllText(item.Key, item.Value);
                    AssetDatabase.ImportAsset(item.Key, ImportAssetOptions.ForceUpdate);
                }
                throw;
            }
            const string label = "Figma Unity Roundtrip Sync";
            foreach (var item in originals) w.Change(label, item.Key, File.ReadAllText(item.Key), before: item.Value);
            w.WriteRecordsAtomic(file, content, true, label);
            w.Commit();
            Kernel.NotifyPathsInvalidated(originals.Keys.ToArray());
            return true;
        }

        void ReconcileStructures(string path, IEnumerable<object> plans, Dictionary<string, object> previous,
            Dictionary<string, object> table, List<List<object>> rows, List<List<string>> written, Action saving,
            Dictionary<string, object> answer)
        {
            var asset = AssetDatabase.LoadAssetAtPath<GameObject>(path);
            var root = PrefabUtility.LoadPrefabContents(path);
            try
            {
                var known = asset.GetComponentsInChildren<Transform>(true).ToDictionary(t => Apply.Gid(t.gameObject),
                    t => Walk(root.transform, PathOf(asset.transform, t)).gameObject);
                var created = new Dictionary<string, GameObject>();
                var obsolete = new HashSet<string>();
                var changed = false;
                // Clear only explicitly optional links in this working copy.
                // Undeclared references remain subject to normal migration checks.
                if (answer.At("designNodes").Arr().Count != 0)
                {
                    var objects = known.ToDictionary(p => p.Key, p => (UnityEngine.Object)p.Value);
                    foreach (var (owner, field) in MissingOptionalLinks(answer, objects))
                    {
                        if (owner == null || owner.transform.root != root.transform) continue;
                        using var so = new SerializedObject(owner);
                        var prop = so.FindProperty(field);
                        if (prop == null || prop.propertyType != SerializedPropertyType.ObjectReference ||
                            prop.objectReferenceInstanceIDValue == 0) continue;
                        prop.objectReferenceValue = null;
                        changed |= so.ApplyModifiedPropertiesWithoutUndo();
                    }
                }
                foreach (var plan in plans)
                {
                    var key = plan.At("key").Str();
                    var old = previous.At(key);
                    var gid = plan.At("unity").Str();
                    if (!known.TryGetValue(gid, out var host) || host == null ||
                        !rows.Any(r => IsRow(r) && Whole(r) && r[0].Str() == key && r[2].Str() == gid) ||
                        old != null && (old.At("unity").Str() != gid || old.At("template").Str() != plan.At("template").Str()) ||
                        PrefabUtility.GetPrefabAssetPathOfNearestInstanceRoot(host) != AssetDatabase.GUIDToAssetPath(plan.At("template").Str()))
                        throw new InvalidOperationException("Changed or missing prefab placement: " + key);
                    foreach (var child in old.At("added").Arr()) obsolete.Add(child.At("unity").Str());
                    changed |= Apply.Reconcile(host, plan, old, known, created, message => generationWarnings.Add(message));
                }
                if (changed)
                {
                    saving();
                    if (PrefabUtility.SaveAsPrefabAsset(root, path) == null) throw new InvalidOperationException("Could not save " + path);
                }
                asset = AssetDatabase.LoadAssetAtPath<GameObject>(path);
                var ids = created.ToDictionary(p => p.Key, p => Apply.Gid(Walk(asset.transform, PathOf(root.transform, p.Value.transform)).gameObject));
                string Saved(string id) => ids.TryGetValue(id, out var saved) ? saved : id;
                rows.RemoveAll(r => IsRow(r) && Whole(r) && obsolete.Contains(r[2].Str()));
                foreach (var plan in plans)
                {
                    foreach (var child in plan.At("added").Arr())
                    {
                        var id = ids[child.At("unity").Str()];
                        var key = child.At("key").Str();
                        if (AssetPathOf(id) != path || rows.Any(r => IsRow(r) && Whole(r) && r[0].Str() == key))
                            throw new InvalidOperationException("Ambiguous prefab member " + key);
                        rows.Add(new List<object> { key, "", id, "" });
                    }
                    RememberStructure(table, plan, Saved);
                }
                var current = new HashSet<string>(asset.GetComponentsInChildren<Transform>(true)
                    .SelectMany(t => t.GetComponents<Component>().Where(c => c != null).Cast<UnityEngine.Object>().Append(t.gameObject))
                    .Select(Apply.Gid));
                written.RemoveAll(r => AssetPathOf(r[1]) == path && !current.Contains(r[1]));
            }
            finally { PrefabUtility.UnloadPrefabContents(root); }
        }
    }
}
