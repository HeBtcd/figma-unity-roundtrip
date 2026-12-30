using System;
using System.IO;
using System.Linq;
using System.Collections.Generic;
using UnityEditor;
using UnityEngine;

namespace F2U
{
    [Serializable]
    class Edit
    {
        public int group;
        public string path;
        public string beforeKey, afterKey;
        public bool beforeNull, afterNull;
        [NonSerialized] string beforeText, afterText;
        [NonSerialized] bool beforeBuffered, afterBuffered;
        public List<GameObject> made;
        public List<string> ids;
        public List<string> assets;

        public void SetBefore(string text)
        {
            beforeNull = text == null;
            beforeText = text;
            beforeBuffered = text != null;
            beforeKey = null;
        }

        public void SetAfter(string text)
        {
            afterNull = text == null;
            afterText = text;
            afterBuffered = text != null;
            afterKey = null;
        }

        public string BeforeText()
        {
            if (beforeNull) return null;
            if (beforeBuffered) return beforeText;
            if (string.IsNullOrEmpty(beforeKey)) throw new InvalidOperationException("Missing before cache key for " + path);
            beforeText = TextCache.Read(beforeKey, "before state for " + path);
            beforeBuffered = true;
            return beforeText;
        }

        public string AfterText()
        {
            if (afterNull) return null;
            if (afterBuffered) return afterText;
            if (string.IsNullOrEmpty(afterKey)) throw new InvalidOperationException("Missing after cache key for " + path);
            afterText = TextCache.Read(afterKey, "after state for " + path);
            afterBuffered = true;
            return afterText;
        }

        public void FlushToCache()
        {
            if (!beforeNull && beforeBuffered && string.IsNullOrEmpty(beforeKey))
                beforeKey = TextCache.Store(beforeText);
            if (!afterNull && afterBuffered && string.IsNullOrEmpty(afterKey))
                afterKey = TextCache.Store(afterText);
        }

        public void AddCacheKeys(HashSet<string> keys)
        {
            if (!string.IsNullOrEmpty(beforeKey)) keys.Add(beforeKey);
            if (!string.IsNullOrEmpty(afterKey)) keys.Add(afterKey);
        }
    }

    class Journal : ScriptableSingleton<Journal>
    {
        public List<Edit> edits = new List<Edit>();

        internal sealed class Transaction : IDisposable
        {
            readonly Workspace workspace;
            readonly int start;
            readonly Dictionary<string, byte[]> files = new(StringComparer.OrdinalIgnoreCase);
            readonly Dictionary<string, Workspace.Pending> drafts = new(StringComparer.OrdinalIgnoreCase);
            readonly List<string> folders = new();
            internal readonly int Group;
            bool committed;

            public Transaction(Workspace workspace)
            {
                if (workspace.Writes != null) throw new InvalidOperationException("A write is already in progress.");
                this.workspace = workspace;
                start = instance.edits.Count;
                Undo.IncrementCurrentGroup();
                Group = Undo.GetCurrentGroup();
                workspace.Writes = this;
            }

            internal void Track(string path)
            {
                if (string.IsNullOrEmpty(path) || files.ContainsKey(path)) return;
                files[path] = File.Exists(path) ? File.ReadAllBytes(path) : null;
                if (!path.StartsWith("Assets/",StringComparison.Ordinal)) return;
                var meta = path + ".meta";
                files[meta] = File.Exists(meta) ? File.ReadAllBytes(meta) : null;
                drafts[path] = workspace.FindPending(path)?.Copy();
                for (var dir = Path.GetDirectoryName(path); !string.IsNullOrEmpty(dir) && !Directory.Exists(dir); dir = Path.GetDirectoryName(dir))
                    if (!folders.Contains(dir)) folders.Add(dir);
            }

            internal void SavePrefabs()
            {
                foreach (var path in files.Keys.Where(p => p.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase)).ToArray())
                    AssetDatabase.SaveAssetIfDirty(AssetDatabase.GUIDFromAssetPath(path));
            }

            internal void Complete()
            {
                Undo.CollapseUndoOperations(Group);
                Collapse(Group);
                committed = true;
                workspace.Writes = null;
            }

            public void Dispose()
            {
                if (committed) return;
                using var hold = RoundtripWindow.Hold();
                var edits = instance.edits;
                if (edits.Count > start) edits.RemoveRange(start, edits.Count - start);
                var errors = new List<Exception>();
                void Restore(Action action)
                {
                    try { action(); }
                    catch (Exception e) { errors.Add(e); }
                }
                Restore(() => Undo.RevertAllDownToGroup(Group));
                workspace.Writes = null;
                var changed = new HashSet<string>();
                foreach (var pair in files) Restore(() =>
                {
                    var path = pair.Key;
                    if (pair.Value == null)
                    {
                        if (!File.Exists(path)) return;
                        File.Delete(path);
                    }
                    else
                    {
                        if (File.Exists(path) && File.ReadAllBytes(path).SequenceEqual(pair.Value)) return;
                        File.WriteAllBytes(path, pair.Value);
                    }
                    if (path.StartsWith("Assets/",StringComparison.Ordinal))
                        changed.Add(path.EndsWith(".meta",StringComparison.Ordinal) ? path[..^5] : path);
                });
                foreach (var dir in folders.OrderByDescending(x => x.Length)) Restore(() =>
                {
                    if (!Directory.Exists(dir) || Directory.EnumerateFileSystemEntries(dir).Any()) return;
                    Directory.Delete(dir);
                    File.Delete(dir + ".meta");
                });
                foreach (var entry in drafts)
                {
                    workspace.pending.RemoveAll(p => RoundtripSettings.SamePath(p.path, entry.Key));
                    if (entry.Value != null) workspace.pending.Add(entry.Value);
                }
                workspace.InvalidateCache();
                Restore(workspace.Commit);
                if (changed.Count > 0)
                {
                    Restore(() => AssetDatabase.Refresh(ImportAssetOptions.ForceSynchronousImport));
                    Kernel.NotifyPathsInvalidated(changed.ToArray());
                }
                if (errors.Count != 0) throw new AggregateException("Could not restore all changes", errors);
            }
        }

        public static void Collapse(int group)
        {
            foreach (var e in instance.edits)
                if (e.group >= group) e.group = group;
        }
    }
}
