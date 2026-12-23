using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;

namespace F2U
{
    static class RestoreBundleFiles
    {
        // Only whole, single-sprite assets with portable image bytes can be
        // copied. A sub-asset of a texture atlas is a different image.
        public static bool TrySprite(string path, out string guid, out string id, out string extension)
        {
            guid = id = null;
            extension = Path.GetExtension(path).TrimStart('.').ToLowerInvariant();
            if (extension != "png" && extension != "jpg" && extension != "jpeg") return false;
            if (!path.StartsWith("Assets/", StringComparison.Ordinal) ||
                !(AssetImporter.GetAtPath(path) is TextureImporter importer) ||
                importer.spriteImportMode != SpriteImportMode.Single) return false;
            var sprite = AssetDatabase.LoadAssetAtPath<UnityEngine.Sprite>(path);
            if (sprite == null || !AssetDatabase.TryGetGUIDAndLocalFileIdentifier(sprite, out guid, out long local)) return false;
            id = local.ToString(System.Globalization.CultureInfo.InvariantCulture);
            return true;
        }

        public static void Write(string output, string content, string manifestPath, object manifest,
            Dictionary<string, object> images, Dictionary<string, object> sprites)
        {
            var folder = Path.GetDirectoryName(output);
            var imageDir = Path.Combine(folder, "images");
            var files = new List<(string path, string source)>();
            if (manifestPath != null)
            {
                if (manifest.Obj() == null || string.Equals(output, manifestPath, StringComparison.OrdinalIgnoreCase))
                    throw new IOException("The design and restore manifest need different file names.");
                foreach (var item in images ?? new Dictionary<string, object>())
                {
                    var source = AssetDatabase.GUIDToAssetPath(item.Key);
                    if (string.IsNullOrEmpty(source) || !sprites.TryGetValue(item.Key, out var expected) ||
                        !TrySprite(source, out var guid, out var id, out var ext) || guid != item.Key ||
                        id != expected.At("fileID").Str() || item.Value.Str() != "images/" + guid + "." + ext)
                        throw new IOException("A sprite changed during export. Check the prefab and try again.");
                    files.Add((Path.Combine(imageDir, guid + "." + ext), source));
                }
            }
            var created = new List<string>();
            void Publish(string destination, Action<string> write)
            {
                var temp = destination + "." + Guid.NewGuid().ToString("N") + ".tmp";
                try
                {
                    write(temp);
                    if (File.Exists(destination + ".meta")) throw new IOException("A Unity asset already owns " + destination);
                    File.Move(temp, destination);
                    created.Add(destination);
                }
                finally { if (File.Exists(temp)) File.Delete(temp); }
            }
            var newImageDir = files.Count > 0 && !Directory.Exists(imageDir);
            var utf8 = new System.Text.UTF8Encoding(false);
            try
            {
                Directory.CreateDirectory(folder);
                if (newImageDir) Directory.CreateDirectory(imageDir);
                foreach (var file in files) Publish(file.path, temp => File.Copy(file.source, temp));
                Publish(output, temp => File.WriteAllText(temp, content, utf8));
                // Readers must never see a manifest for an incomplete bundle.
                if (manifestPath != null) Publish(manifestPath, temp => File.WriteAllText(temp, Json.Write(manifest), utf8));
            }
            catch
            {
                foreach (var file in created) File.Delete(file);
                if (newImageDir && Directory.Exists(imageDir) && !Directory.EnumerateFileSystemEntries(imageDir).Any())
                    Directory.Delete(imageDir, false);
                throw;
            }
        }
    }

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
