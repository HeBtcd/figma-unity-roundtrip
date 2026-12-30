using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;

namespace F2U
{
    class Saving : AssetModificationProcessor
    {
        static string[] OnWillSaveAssets(string[] paths)
        {
            Workspace.instance.Follow();
            return paths;
        }
    }

    static class PrefabSaving
    {
        [InitializeOnLoadMethod]
        static void Hook()
        {
            UnityEditor.SceneManagement.PrefabStage.prefabSaved -= OnSaved;
            UnityEditor.SceneManagement.PrefabStage.prefabSaved += OnSaved;
        }

        static void OnSaved(UnityEngine.GameObject root) => Workspace.instance.Follow();
    }

    class PairFileWatcher : AssetPostprocessor
    {
        static void OnPostprocessAllAssets(string[] imported, string[] deleted, string[] moved, string[] movedFrom)
        {
            var n = System.Math.Min(moved.Length, movedFrom.Length);
            if (n > 0)
            {
                var pairs = Enumerable.Range(0, n)
                    .Select(i => (from: movedFrom[i].Replace('\\', '/'), to: moved[i].Replace('\\', '/')))
                    .ToList();
                EditorApplication.delayCall += () =>
                {
                    foreach (var m in pairs)
                    {
                        RoundtripSettings.FollowMove(m.from, m.to);
                        Workspace.FollowMove(m.from, m.to);
                    }
                };
            }
            var all = imported.Concat(deleted).Concat(moved).Concat(movedFrom)
                .Where(p => !string.IsNullOrEmpty(p))
                .Select(p => p.Replace('\\', '/'))
                .Distinct(System.StringComparer.OrdinalIgnoreCase)
                .ToList();
            if (all.Count == 0) return;

            Workspace.instance.InvalidatePaths(all);
            Apply.InvalidateMemberCache(all);
            Kernel.NotifyPathsInvalidated(all);

            var externalRuleChanged = all.Any(p => RoundtripSettings.Tables.Contains(p) && !Workspace.instance.ConsumeSelfWrite(p));
            var externalRecordChanged = RoundtripWindow.held == 0
                && all.Any(p => RoundtripSettings.IsRecords(p) && !Workspace.instance.ConsumeSelfWrite(p));
            var externalUnityChanged = RoundtripWindow.held == 0
                && all.Any(p => p.StartsWith("Assets/", System.StringComparison.OrdinalIgnoreCase)
                    && (p.EndsWith(".unity", System.StringComparison.OrdinalIgnoreCase) || p.EndsWith(".prefab", System.StringComparison.OrdinalIgnoreCase)));

            if (externalRuleChanged || externalRecordChanged || externalUnityChanged)
                RoundtripWindow.Changed();
        }
    }
}
