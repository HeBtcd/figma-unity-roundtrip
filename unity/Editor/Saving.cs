using System.Collections.Generic;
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
            var all = imported.Concat(deleted).Concat(moved).Concat(movedFrom).ToList();
            if (all.Any(p => RoundtripSettings.Rules.Contains(p) || RoundtripSettings.IsRecords(p))
                || RoundtripWindow.held == 0 && all.Any(p => p.StartsWith("Assets/") && (p.EndsWith(".unity") || p.EndsWith(".prefab"))))
                RoundtripWindow.Changed();
        }
    }
}
