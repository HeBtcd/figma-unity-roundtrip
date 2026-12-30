using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using UnityEditor.SceneManagement;

namespace F2U
{
    sealed partial class RoundtripActions
    {
        static void RememberMaster(Dictionary<string, object> table, string key, string fingerprint)
        {
            var saved = table.At("prefabFingerprints").Obj() ?? new Dictionary<string, object>();
            saved[key] = fingerprint;
            table["prefabFingerprints"] = saved;
        }

        // An absent fingerprint means the existing asset must be reconciled once.
        // Never assume an older export already has today's property values.
        async Task<bool> SyncMasters(Dictionary<string, object> plan, string file, int group, List<object> types, Action<string> status)
        {
            var table = Workspace.TableOf(w.TextOf(file));
            var saved = table.At("prefabFingerprints");
            var completed = new Dictionary<string, string>();
            var issues = new List<string>();
            var writes = 0;
            var masters = plan.At("masters").Arr();
            Dictionary<string, object> firstPlan = null;
            var plans = new List<(string key, string gid, string path, string fingerprint)>();
            for (var i = 0; i < masters.Count; i++)
            {
                var key = masters[i].At("key").Str();
                var fingerprint = masters[i].At("fingerprint").Str();
                if (string.IsNullOrEmpty(key) || string.IsNullOrEmpty(fingerprint) || saved.At(key).Str() == fingerprint) continue;
                var root = table.At("prefabBindings").At(key).Arr().Select(r => r.Arr())
                    .FirstOrDefault(r => IsRow(r) && Whole(r) && r[0].Str() == key);
                if (root == null || w.PrefabRule("prefabComponents", key) != null) continue;
                var gid = root[2].Str();
                var path = AssetPathOf(gid);
                if (string.IsNullOrEmpty(path) || !path.StartsWith(RoundtripSettings.Generated.TrimEnd('/') + "/", StringComparison.Ordinal)
                    || !path.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase)) continue;
                var stage = PrefabStageUtility.GetCurrentPrefabStage();
                if (stage != null && stage.assetPath == path && stage.scene.isDirty)
                    throw new InvalidOperationException("Save unsaved prefab changes first: " + path);
                status?.Invoke($"Checking components ({i + 1}/{masters.Count})");
                var answer = await PlanMasterStructure(file, key, gid, path, types, fingerprint);
                if (plans.Count == 0) firstPlan = answer;
                plans.Add((key, gid, path, fingerprint));
            }
            for (var i = 0; i < plans.Count; i++)
            {
                var (key, gid, path, fingerprint) = plans[i];
                status?.Invoke($"Syncing components ({i + 1}/{plans.Count})");
                var current = i == 0 ? firstPlan : await PlanMasterStructure(file, key, gid, path, types, fingerprint);
                if (RefreshMasterStructure(file, key, gid, path, current)) writes++;
                await Sync(group, componentRoot: key, componentPath: path, refreshMaster: gid,
                    componentSlots: table.At("prefabSlots").At(key) as List<object>, additiveTypes: types);
                writes += lastWrites;
                if (lastWrites > 0) Kernel.NotifyPathsInvalidated(new[] { path });
                if (string.IsNullOrEmpty(lastSyncIssue)) completed[key] = fingerprint;
                else issues.Add(path + "\n" + lastSyncIssue);
            }
            lastWrites = writes;
            lastSyncIssue = issues.Count > 0 ? string.Join("\n", issues) : null;
            if (completed.Count == 0) return writes > 0;
            // Nested default overrides can have changed the ledger during Sync.
            table = Workspace.TableOf(w.TextOf(file));
            foreach (var item in completed) RememberMaster(table, item.Key, item.Value);
            w.WriteRecordsAtomic(file, Workspace.PairsText(Workspace.RowsOf(table), table), true);
            w.Commit();
            return true;
        }
    }
}
