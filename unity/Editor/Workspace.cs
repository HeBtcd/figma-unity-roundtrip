using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using UnityEditor;
using UnityEngine;
using UnityEngine.UIElements;

namespace F2U
{
    readonly struct RowKey : IEquatable<RowKey>
    {
        public readonly string A;
        public readonly string B;
        public readonly string C;
        public readonly string D;

        public RowKey(string a, string b, string c, string d)
        {
            A = a ?? "";
            B = b ?? "";
            C = c ?? "";
            D = d ?? "";
        }

        public static bool TryFrom(List<object> row, out RowKey key)
        {
            if (row == null || row.Count != 4)
            {
                key = default;
                return false;
            }
            key = new RowKey(row[0] as string, row[1] as string, row[2] as string, row[3] as string);
            return true;
        }

        public bool Equals(RowKey other) =>
            string.Equals(A, other.A, StringComparison.Ordinal)
            && string.Equals(B, other.B, StringComparison.Ordinal)
            && string.Equals(C, other.C, StringComparison.Ordinal)
            && string.Equals(D, other.D, StringComparison.Ordinal);

        public override bool Equals(object obj) => obj is RowKey other && Equals(other);

        public override int GetHashCode()
        {
            unchecked
            {
                var h = StringComparer.Ordinal.GetHashCode(A);
                h = (h * 397) ^ StringComparer.Ordinal.GetHashCode(B);
                h = (h * 397) ^ StringComparer.Ordinal.GetHashCode(C);
                h = (h * 397) ^ StringComparer.Ordinal.GetHashCode(D);
                return h;
            }
        }
    }

    // The journal owns the file snapshots. Registering Workspace itself would also
    // restore unrelated drafts, discarded edits, and the document open at the time.
    sealed class WorkspaceUndo : ScriptableSingleton<WorkspaceUndo>
    {
        public int revision;
    }

    [FilePath("UserSettings/Roundtrip.asset", FilePathAttribute.Location.ProjectFolder)]
    class Workspace : ScriptableSingleton<Workspace>
    {
        const string UndoneDir = "Library/RoundtripUndone";

        sealed class CachedTable
        {
            public bool fromPending;
            public int pendingRev;
            public string pendingKey;
            public Dictionary<string, object> table;
            public List<List<object>> rows;
            public HashSet<RowKey> rowSet;
            public List<List<string>> writtenOverrides;
        }

        static readonly List<List<object>> EmptyRows = new List<List<object>>(0);
        static readonly HashSet<RowKey> EmptyRowSet = new HashSet<RowKey>();
        static readonly List<List<string>> EmptyWritten = new List<List<string>>(0);

        [NonSerialized] readonly Dictionary<string, CachedTable> tableCache = new Dictionary<string, CachedTable>(StringComparer.OrdinalIgnoreCase);
        [NonSerialized] readonly Dictionary<string, string> selfWriteHashes = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        [NonSerialized] Dictionary<string, HashSet<string>> allWrittenIndex;
        [NonSerialized] bool writtenIndexDirty = true;
        [NonSerialized] bool commitDirty;
        [NonSerialized] int workspaceVersion = 1;
        [NonSerialized] string lastMissingRulesKey;

        public int WorkspaceVersion => workspaceVersion;

        static string NormPath(string path) => string.IsNullOrEmpty(path) ? "" : path.Replace('\\', '/');

        internal Pending FindPending(string path)
        {
            if (string.IsNullOrEmpty(path)) return null;
            var norm = NormPath(path);
            for (var i = 0; i < pending.Count; i++)
            {
                var x = pending[i];
                if (x != null && (x.path == path || string.Equals(NormPath(x.path), norm, StringComparison.OrdinalIgnoreCase)))
                    return x;
            }
            return null;
        }

        static string HashText(string text)
        {
            using var sha = SHA256.Create();
            var bytes = sha.ComputeHash(Encoding.UTF8.GetBytes(text ?? ""));
            return Convert.ToBase64String(bytes);
        }

        internal static string RuleHash(string text) => text == null ? "missing" : HashText(text);

        static bool IsRuleFile(string path) =>
            path.EndsWith(".json", StringComparison.OrdinalIgnoreCase) && !RoundtripSettings.IsRecords(path);

        internal void MarkSelfWrite(string path, string content)
        {
            if (string.IsNullOrEmpty(path)) return;
            selfWriteHashes[NormPath(path)] = HashText(content ?? "");
        }

        internal bool ConsumeSelfWrite(string path)
        {
            if (string.IsNullOrEmpty(path)) return false;
            var norm = NormPath(path);
            if (!selfWriteHashes.TryGetValue(norm, out var expected)) return false;
            if (!File.Exists(path))
            {
                selfWriteHashes.Remove(norm);
                return false;
            }
            try
            {
                var actual = HashText(File.ReadAllText(path));
                selfWriteHashes.Remove(norm);
                return string.Equals(actual, expected, StringComparison.Ordinal);
            }
            catch
            {
                selfWriteHashes.Remove(norm);
                return false;
            }
        }

        internal void ForgetTable(string path) => tableCache.Remove(NormPath(path));

        public void InvalidateCache(string path = null)
        {
            if (string.IsNullOrEmpty(path))
            {
                tableCache.Clear();
            }
            else
            {
                ForgetTable(path);
            }
            writtenIndexDirty = true;
            workspaceVersion++;
        }

        public void InvalidatePaths(IEnumerable<string> paths)
        {
            if (paths == null) return;
            var any = false;
            foreach (var p in paths)
            {
                if (string.IsNullOrEmpty(p)) continue;
                ForgetTable(p);
                any = true;
            }
            if (any)
            {
                writtenIndexDirty = true;
                workspaceVersion++;
            }
        }

        static List<List<string>> ParseWrittenOverrides(Dictionary<string, object> table)
        {
            var outList = new List<List<string>>();
            if (table == null) return outList;
            foreach (var item in table.At("writtenOverrides").Arr())
            {
                var a = item.Arr();
                if (a.Count == 3 && a[0] is string s0 && a[1] is string s1 && a[2] is string s2 && s1.Length > 0 && s2.Length > 0)
                    outList.Add(new List<string> { s0, s1, s2 });
            }
            return outList;
        }

        CachedTable Materialize(string path)
        {
            if (string.IsNullOrEmpty(path))
                return new CachedTable { table = null, rows = EmptyRows, rowSet = EmptyRowSet, writtenOverrides = EmptyWritten };

            if (RoundtripSettings.IsBuiltinDefault(path))
            {
                var phys = RoundtripSettings.BuiltinDefaultPath;
                var key = "builtin:default:" + NormPath(phys);
                if (tableCache.TryGetValue(key, out var hit) && !hit.fromPending)
                    return hit;
                var text = File.Exists(phys) ? File.ReadAllText(phys) : null;
                var cachedBuiltin = BuildCachedTable(text, fromPending: false, pendingKey: null);
                tableCache[key] = cachedBuiltin;
                return cachedBuiltin;
            }

            var norm = NormPath(path);
            var p = FindPending(path);
            if (p != null)
            {
                if (tableCache.TryGetValue(norm, out var hit) && hit.fromPending && hit.pendingRev == p.rev && hit.pendingKey == p.key)
                    return hit;
                string text;
                bool storageError;
                var hasContent = PendingContent(p, out text, out storageError);
                if (storageError) throw PendingStorageException(p);
                var built = BuildCachedTable(hasContent ? text : null, fromPending: true, pendingKey: p.key, pendingRev: p.rev);
                tableCache[norm] = built;
                return built;
            }

            if (tableCache.TryGetValue(norm, out var diskHit) && !diskHit.fromPending)
                return diskHit;

            var diskText = File.Exists(path) ? File.ReadAllText(path) : null;
            var cached = BuildCachedTable(diskText, fromPending: false, pendingKey: null);
            tableCache[norm] = cached;
            return cached;
        }

        static CachedTable BuildCachedTable(string text, bool fromPending, string pendingKey, int pendingRev = 0)
        {
            var table = TableOf(text);
            if (table == null)
                return new CachedTable { fromPending = fromPending, pendingRev = pendingRev, pendingKey = pendingKey, table = null, rows = EmptyRows, rowSet = EmptyRowSet, writtenOverrides = EmptyWritten };

            var rows = RowsOf(table);
            var rowSet = new HashSet<RowKey>();
            foreach (var r in rows)
                if (RowKey.TryFrom(r, out var rk)) rowSet.Add(rk);
            var written = ParseWrittenOverrides(table);
            return new CachedTable
            {
                fromPending = fromPending,
                pendingRev = pendingRev,
                pendingKey = pendingKey,
                table = table,
                rows = rows,
                rowSet = rowSet,
                writtenOverrides = written,
            };
        }

        public List<string> docs = new List<string>();
        public List<string> recentDocs = new List<string>();
        public int activeDoc;
        public string selectedNode;

        [Serializable]
        public class Pending
        {
            public string path;
            public string key;
            public bool remove;
            public string ruleBaseHash;
            [NonSerialized] public string text;
            [NonSerialized] public int rev;
        }
        public List<Pending> pending = new List<Pending>();

        static void AssignPendingText(Pending p, string content)
        {
            p.text = content ?? "";
            p.key = null;
            p.rev++;
            p.remove = false;
        }

        static bool PendingContent(Pending p, out string text, out bool storageError)
        {
            text = null;
            storageError = false;
            if (p == null) return false;
            if (p.remove) return false;
            if (p.text != null)
            {
                text = p.text;
                return true;
            }
            if (string.IsNullOrEmpty(p.key))
            {
                storageError = true;
                return false;
            }
            string cached;
            if (TextCache.TryRead(TextCache.DefaultDirectory, p.key, out cached))
            {
                text = p.text = cached;
                return true;
            }
            storageError = true;
            return false;
        }

        static InvalidOperationException PendingStorageException(Pending p) =>
            new InvalidOperationException("Pending content for " + p.path + " is missing from " + TextCache.PathFor(TextCache.DefaultDirectory, p.key));

        void FlushKeys()
        {
            for (var i = 0; i < pending.Count; i++)
            {
                var p = pending[i];
                if (p != null && !p.remove && p.text != null && string.IsNullOrEmpty(p.key))
                    p.key = TextCache.Store(p.text);
            }
            var journalEdits = Journal.instance.edits;
            for (var i = 0; i < journalEdits.Count; i++)
                journalEdits[i]?.FlushToCache();
        }

        public void MarkDirty() => commitDirty = true;

        public void FlushPendingToDisk()
        {
            FlushKeys();
            if (!commitDirty) return;
            commitDirty = false;
            Save(true);
        }

        public void Commit()
        {
            FlushKeys();
            commitDirty = false;
            Save(true);
        }

        static List<Edit> edits => Journal.instance.edits;

        public void Change(string label, string path, string content, List<GameObject> made = null, List<string> ids = null, List<string> assets = null, string before = null, bool persist = false)
        {
            var previous = before ?? TextOf(path);
            if (IsRuleFile(path) && previous == content) return;
            // Each edit tracks either scene objects or generated prefabs. Keep the
            // original GUID alongside each prefab path in case that path is reused.
            var prefabs = assets?.Select(NormPath).Where(IsPrefabPath).ToList();
            var edit = new Edit
            {
                group = Undo.GetCurrentGroup(), path = path,
                made = made, assets = prefabs,
                ids = ids ?? made?.Select(go => Apply.Gid(go)).ToList() ?? prefabs?.Select(p => AssetDatabase.AssetPathToGUID(p)).ToList(),
            };
            edit.SetAfter(content);
            edit.SetBefore(previous);
            var marker = WorkspaceUndo.instance;
            Undo.RegisterCompleteObjectUndo(marker, label);
            marker.revision++;
            edits.Add(edit);
            Put(path, content, previous, replay: false);
            if (persist) Commit(); else MarkDirty();
        }

        public void Follow()
        {
            var moves = new List<(string was, string now, GameObject go)>();
            foreach (var e in edits)
            {
                if (e.made == null) continue;
                for (var i = 0; i < e.made.Count; i++)
                {
                    if (e.made[i] == null) continue;
                    var now = Apply.Gid(e.made[i]);
                    if (now == e.ids[i] || Apply.Unsaved(now)) continue;
                    moves.Add((e.ids[i], now, e.made[i]));
                    e.ids[i] = now;
                }
            }
            if (moves.Count == 0) return;
            string Move(string text) { foreach (var m in moves) text = Apply.Move(text, m.was, m.now, m.go); return text; }
            foreach (var e in edits)
            {
                var after = e.AfterText();
                if (after != null) e.SetAfter(Move(after));
            }
            foreach (var path in edits.Select(e => e.path).Distinct().ToList())
            {
                var text = TextOf(path);
                if (text == null) continue;
                var moved = Move(text);
                if (moved != text) SetPending(path, moved);
            }
        }

        internal static void FollowMove(string from, string to)
        {
            var w = instance;
            var absFrom = Path.GetFullPath(from).Replace('\\', '/');
            var absTo = Path.GetFullPath(to).Replace('\\', '/');
            var dirty = false;
            for (var i = 0; i < w.docs.Count; i++)
                if (w.docs[i] == absFrom || w.docs[i].StartsWith(absFrom + "/"))
                {
                    w.docs[i] = absTo + w.docs[i].Substring(absFrom.Length);
                    dirty = true;
                }
            foreach (var p in w.pending)
                if (p.path != null && (p.path == from || p.path.StartsWith(from + "/"))) { p.path = to + p.path.Substring(from.Length); dirty = true; }
            foreach (var edit in edits)
                if (edit.path != null && (edit.path == from || edit.path.StartsWith(from + "/")))
                    edit.path = to + edit.path.Substring(from.Length);
            if (dirty)
            {
                w.InvalidateCache();
                w.Commit();
            }
        }

        static void SweepPendingCacheOnce(Workspace w)
        {
            if (!Directory.Exists(TextCache.DefaultDirectory)) return;
            var keep = new HashSet<string>(w.pending.Where(p => p != null && !string.IsNullOrEmpty(p.key)).Select(p => p.key));
            foreach (var e in edits) e.AddCacheKeys(keep);
            foreach (var file in Directory.GetFiles(TextCache.DefaultDirectory, "*.tmp")) File.Delete(file);
            foreach (var file in Directory.GetFiles(TextCache.DefaultDirectory, "*.txt"))
            {
                var key = Path.GetFileNameWithoutExtension(file);
                if (!keep.Contains(key)) File.Delete(file);
            }
        }

        static void OnBeforeReloadOrQuit() => instance.FlushPendingToDisk();

        [InitializeOnLoadMethod]
        static void Hook()
        {
            Undo.undoRedoEvent -= OnUndoRedo;
            Undo.undoRedoEvent += OnUndoRedo;
            AssemblyReloadEvents.beforeAssemblyReload -= OnBeforeReloadOrQuit;
            AssemblyReloadEvents.beforeAssemblyReload += OnBeforeReloadOrQuit;
            EditorApplication.quitting -= OnBeforeReloadOrQuit;
            EditorApplication.quitting += OnBeforeReloadOrQuit;
            var w = instance;
            // A parked prefab may be the only surviving copy after a failed restore.
            if (!SessionState.GetBool("Roundtrip.pendingcache.swept", false))
            {
                SessionState.SetBool("Roundtrip.pendingcache.swept", true);
                try { SweepPendingCacheOnce(w); }
                catch (Exception e) { Debug.LogWarning("Figma Unity Roundtrip pending cache cleanup failed: " + e.Message); }
            }
        }

        static void OnUndoRedo(in UndoRedoInfo info)
        {
            var w = instance;
            var group = info.undoGroup;
            var mine = edits.Where(e => e.group == group).ToList();
            if (mine.Count == 0) return;
            // A collapsed group can touch a single file more than once. Only its
            // initial and final states matter, including when it created the file.
            var changes = mine.GroupBy(e => NormPath(e.path), StringComparer.OrdinalIgnoreCase)
                .Select(g => (path: g.Key, before: g.First().BeforeText(), after: g.Last().AfterText())).ToList();
            var movedAssets = false;
            foreach (var e in mine.Where(e => e.assets?.Count > 0)) movedAssets |= Park(e, info.isRedo);
            foreach (var change in changes)
                w.Put(change.path, info.isRedo ? change.after : change.before, info.isRedo ? change.before : change.after, replay: true);
            w.MarkDirty();
            if (info.isRedo && mine.Any(e => e.made?.Count > 0)) w.Follow();
            var wroteRecords = false;
            foreach (var change in changes)
            {
                var path = change.path;
                if (RoundtripSettings.IsRecords(path)) wroteRecords |= w.WritePending(path);
                else if (path.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase) && w.WritePending(path))
                    AssetDatabase.ImportAsset(path);
            }
            if (movedAssets) AssetDatabase.Refresh();
            if (wroteRecords) EditorApplication.delayCall += () => RoundtripWindow.Changed();
            w.InvalidateCache();
        }

        static bool IsPrefabPath(string path) => path.StartsWith("Assets/", StringComparison.Ordinal)
            && path.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase)
            && !path.Split('/').Any(part => part == "." || part == ".." || part.Length == 0);

        static string PrefabGuid(string path)
        {
            if (!File.Exists(path + ".meta")) return null;
            return File.ReadLines(path + ".meta").FirstOrDefault(line => line.StartsWith("guid: ", StringComparison.Ordinal))?.Substring(6).Trim();
        }

        static bool Park(Edit e, bool back)
        {
            bool Exists(string p) => File.Exists(p) || Directory.Exists(p);
            bool Occupied(string p) => Exists(p) || Exists(p + ".meta");
            var moved = false;
            for (var i = 0; i < e.assets.Count; i++)
            {
                var path = NormPath(e.assets[i]);
                if (!IsPrefabPath(path)) continue; // Older journals can also list folders.
                var guid = e.ids != null && i < e.ids.Count ? e.ids[i] : null;
                var away = UndoneDir + "/" + e.group + "/" + (Guid.TryParseExact(guid, "N", out _) ? guid + "/" : "") + Path.GetFileName(path);
                var source = back ? away : path;
                var dest = back ? path : away;
                try
                {
                    var actual = PrefabGuid(source);
                    // Older entries only recorded the new prefab GUID in the generated rows.
                    var key = "GlobalObjectId_V1-1-" + actual + "-";
                    var matches = string.IsNullOrEmpty(guid)
                        ? e.AfterText()?.Contains(key) == true && e.BeforeText()?.Contains(key) != true
                        : string.Equals(guid, actual, StringComparison.OrdinalIgnoreCase);
                    if (!File.Exists(source) || !Guid.TryParseExact(actual, "N", out _) || !matches)
                    {
                        Debug.LogWarning($"Figma Unity Roundtrip could not verify the generated prefab and .meta at {source}. No files moved.");
                        continue;
                    }
                    if (Occupied(dest))
                    {
                        if (!back || PrefabGuid(dest) == actual)
                        {
                            Debug.LogWarning($"Figma Unity Roundtrip kept {source} in place because {dest} is occupied.");
                            continue;
                        }
                        var stem = path.Substring(0, path.Length - ".prefab".Length);
                        for (var n = 1; Occupied(dest); n++) dest = $"{stem} (restored {n}).prefab";
                    }
                    Directory.CreateDirectory(Path.GetDirectoryName(dest));
                    File.Move(source, dest);
                    try { File.Move(source + ".meta", dest + ".meta"); }
                    catch { File.Move(dest, source); throw; }
                    moved = true;
                    if (back && dest != path)
                    {
                        e.assets[i] = dest;
                        Debug.LogWarning($"Figma Unity Roundtrip restored the generated prefab to {dest}. The existing file at {path} was kept.");
                    }
                }
                catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
                {
                    Debug.LogWarning($"Figma Unity Roundtrip could not move {source} to {dest}. {ex.Message}");
                }
            }
            return moved;
        }

        static bool RuleMatchesDisk(string path, string content, Pending draft)
        {
            // Undoing the last unsaved change reveals the file, including external edits.
            if (draft != null && draft.ruleBaseHash == RuleHash(content)) return true;
            try { return content == (File.Exists(path) ? File.ReadAllText(path) : null); }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException)
            {
                // Keep the requested version pending. Save will check the file again.
                return false;
            }
        }

        void Put(string path, string content, string previous, bool replay)
        {
            var norm = NormPath(path);
            var p = FindPending(norm);
            var clear = content == null && (!replay || !File.Exists(norm));
            if (!clear && IsRuleFile(norm))
            {
                // Save does not clear Undo history. A replay can return to the disk
                // version in either direction, or stage a real deletion after Save.
                clear = !replay && p == null ? content == previous : RuleMatchesDisk(norm, content, p);
            }
            if (clear) pending.RemoveAll(x => x != null && string.Equals(NormPath(x.path), norm, StringComparison.OrdinalIgnoreCase));
            else
            {
                if (p == null)
                {
                    pending.Add(p = new Pending { path = norm });
                    if (IsRuleFile(norm)) p.ruleBaseHash = RuleHash(previous);
                }
                AssignPendingText(p, content);
                p.remove = content == null;
            }
            InvalidateCache(norm);
        }

        public string CurrentDoc => docs.Count > 0 ? docs[0] : null;
        public string ActiveDoc => CurrentDoc;

        public string ContentOf(string path)
        {
            var p = FindPending(path);
            string text;
            bool storageError;
            var hasContent = PendingContent(p, out text, out storageError);
            if (storageError) throw PendingStorageException(p);
            return hasContent ? text : null;
        }

        public void SetPending(string path, string content, bool persist = false)
        {
            var previous = content != null && IsRuleFile(path) ? TextOf(path) : null;
            Put(path, content, previous, replay: false);
            if (persist) Commit(); else MarkDirty();
        }

        public string TextOf(string path)
        {
            if (RoundtripSettings.IsBuiltinDefault(path))
            {
                var phys = RoundtripSettings.BuiltinDefaultPath;
                return File.Exists(phys) ? File.ReadAllText(phys) : null;
            }
            if (FindPending(path) != null) return ContentOf(path);
            return File.Exists(path) ? File.ReadAllText(path) : null;
        }

        public static Dictionary<string, object> TableOf(string text)
        {
            if (string.IsNullOrEmpty(text)) return null;
            try { return Json.Parse(text.TrimStart('﻿')) as Dictionary<string, object>; }
            catch (FormatException) { return null; }
        }

        public static List<List<object>> RowsOf(Dictionary<string, object> table)
        {
            var rows = new List<List<object>>();
            if (table == null) return rows;
            foreach (var r in table.At("pairs").Arr())
            {
                var a = r.Arr();
                if (a.Count == 4 && a.All(x => x is string) && ((string)a[2]).Length > 0) rows.Add(a);
            }
            return rows;
        }

        public Dictionary<string, object> TableAt(string path) => Materialize(path).table;

        public IReadOnlyList<List<object>> RowsReadOnlyAt(string path) => Materialize(path).rows;

        public List<List<object>> RowsAt(string path) => new List<List<object>>(Materialize(path).rows);

        public bool HasRow(string path, List<object> row) =>
            !string.IsNullOrEmpty(path) && RowKey.TryFrom(row, out var rk) && Materialize(path).rowSet.Contains(rk);

        public bool IsWritableRow(List<object> row)
        {
            var wt = RoundtripSettings.WriteTargetOf(CurrentDoc);
            return !string.IsNullOrEmpty(wt) && HasRow(wt, row);
        }

        public List<List<string>> WrittenOverridesAt(string path) =>
            Materialize(path).writtenOverrides.Select(w => new List<string>(w)).ToList();

        public List<object> WrittenOverridesRequest()
        {
            var seen = new HashSet<string>(StringComparer.Ordinal);
            var outList = new List<object>();
            foreach (var recPath in RecordTables())
            {
                foreach (var w in Materialize(recPath).writtenOverrides)
                {
                    if (w == null || w.Count != 3 || Apply.DeadGid(w[1])) continue;
                    var key = w[0] + "\v" + w[1] + "\v" + w[2];
                    if (!seen.Add(key)) continue;
                    outList.Add(new List<object> { w[0], w[1], w[2] });
                }
            }
            return outList;
        }

        public bool HasWrittenOverride(string targetGid, string propPath)
        {
            if (string.IsNullOrEmpty(targetGid) || string.IsNullOrEmpty(propPath)) return false;
            if (writtenIndexDirty || allWrittenIndex == null)
            {
                var idx = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
                foreach (var recPath in RecordTables())
                {
                    foreach (var w in Materialize(recPath).writtenOverrides)
                    {
                        if (w == null || w.Count != 3 || string.IsNullOrEmpty(w[1]) || string.IsNullOrEmpty(w[2])) continue;
                        if (!idx.TryGetValue(w[1], out var props))
                            idx[w[1]] = props = new HashSet<string>(StringComparer.Ordinal);
                        props.Add(w[2]);
                    }
                }
                allWrittenIndex = idx;
                writtenIndexDirty = false;
            }
            if (!allWrittenIndex.TryGetValue(targetGid, out var targetProps)) return false;
            if (targetProps.Contains(propPath)) return true;
            foreach (var p in targetProps)
            {
                if (p.StartsWith(propPath + ".", StringComparison.Ordinal))
                    return true;
            }
            return false;
        }

        static int CompareWritten(List<string> x, List<string> y)
        {
            for (var i = 0; i < 3; i++)
            {
                var c = string.CompareOrdinal(x[i] ?? "", y[i] ?? "");
                if (c != 0) return c;
            }
            return 0;
        }

        public static string RecordsText(IEnumerable<List<object>> rows, IEnumerable<List<string>> writtenOverrides, Dictionary<string, object> table = null)
        {
            var copy = table != null ? new Dictionary<string, object>(table) : new Dictionary<string, object>();
            if (writtenOverrides != null)
            {
                var sorted = writtenOverrides
                    .Where(w => w != null && w.Count == 3 && !string.IsNullOrEmpty(w[1]) && !string.IsNullOrEmpty(w[2]))
                    .Select(w => new List<string> { w[0] ?? "", w[1], w[2] })
                    .ToList();
                sorted.Sort(CompareWritten);
                var deduped = new List<object>();
                for (var i = 0; i < sorted.Count; i++)
                {
                    if (i == 0 || CompareWritten(sorted[i], sorted[i - 1]) != 0)
                        deduped.Add(new List<object> { sorted[i][0], sorted[i][1], sorted[i][2] });
                }
                if (deduped.Count > 0) copy["writtenOverrides"] = deduped;
                else copy.Remove("writtenOverrides");
            }
            return PairsText(rows ?? Enumerable.Empty<List<object>>(), copy);
        }

        public void WriteRecordsAtomic(string path, string content, bool useUndo = false, string label = "Figma Unity Roundtrip Sync")
        {
            if (string.IsNullOrEmpty(path)) return;
            var norm = NormPath(path);
            if (useUndo)
            {
                Change(label, norm, content);
                WritePending(norm);
                return;
            }
            pending.RemoveAll(p => string.Equals(NormPath(p.path), norm, StringComparison.OrdinalIgnoreCase));
            if (norm.StartsWith("Assets/", StringComparison.OrdinalIgnoreCase))
            {
                if (!File.Exists(norm) || File.ReadAllText(norm) != content)
                {
                    if (!File.Exists(norm) || (File.GetAttributes(norm) & FileAttributes.ReadOnly) == 0)
                    {
                        var dir = Path.GetDirectoryName(norm);
                        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                        MarkSelfWrite(norm, content);
                        File.WriteAllText(norm, content);
                    }
                }
            }
            InvalidateCache(norm);
            Commit();
        }

        public bool IsWriteTarget(string path)
        {
            var wt = RoundtripSettings.WriteTargetOf(CurrentDoc);
            return RoundtripSettings.SamePath(wt, path);
        }

        public List<object> KernelDocs()
        {
            var cur = CurrentDoc;
            return string.IsNullOrEmpty(cur) ? new List<object>() : new List<object> { cur };
        }

        static int Compare(List<object> x, List<object> y)
        {
            for (var i = 0; i < 4; i++)
            {
                var c = string.CompareOrdinal(x[i] as string ?? "", y[i] as string ?? "");
                if (c != 0) return c;
            }
            return 0;
        }

        public static bool Same(List<object> x, List<object> y) => Compare(x, y) == 0;

        public static string PairsText(IEnumerable<List<object>> rows, Dictionary<string, object> table)
        {
            var sorted = rows.ToList();
            sorted.Sort(Compare);
            var lines = new List<string>();
            for (var i = 0; i < sorted.Count; i++)
                if (i == 0 || !Same(sorted[i], sorted[i - 1]))
                    lines.Add("    [" + string.Join(", ", sorted[i].Select(Json.Write)) + "]");
            var sb = new System.Text.StringBuilder("{");
            if (table != null)
                foreach (var kv in table)
                    if (kv.Key != "format" && kv.Key != "pairs")
                    {
                        if (sb.Length > 1) sb.Append(",");
                        sb.Append("\n  ").Append(Json.Write(kv.Key)).Append(": ").Append(Json.Write(kv.Value));
                    }
            if (sb.Length > 1) sb.Append(",");
            sb.Append("\n  \"pairs\": [\n").Append(string.Join(",\n", lines)).Append(lines.Count > 0 ? "\n" : "").Append("  ]\n}\n");
            return sb.ToString();
        }

        public List<string> RecordTables()
        {
            var dir = RoundtripSettings.Records;
            var paths = Directory.Exists(dir) ? Directory.GetFiles(dir, "*.json")
                .Select(p => p.Replace('\\', '/')).Where(RoundtripSettings.IsRecords).ToList() : new List<string>();
            foreach (var p in pending)
                if (RoundtripSettings.IsRecords(p.path) && !paths.Contains(p.path))
                {
                    string text;
                    bool storageError;
                    var hasContent = PendingContent(p, out text, out storageError);
                    if (storageError) throw PendingStorageException(p);
                    if (hasContent) paths.Add(p.path);
                }
            paths.Sort(StringComparer.Ordinal);
            return paths;
        }

        public bool TablePresent(string path)
        {
            if (string.IsNullOrEmpty(path)) return false;
            if (RoundtripSettings.IsBuiltinDefault(path)) return File.Exists(RoundtripSettings.BuiltinDefaultPath);
            if (FindPending(path) != null) return ContentOf(path) != null;
            return File.Exists(path);
        }

        public List<string> MissingRules()
        {
            var missing = new List<string>();
            foreach (var r in RoundtripSettings.Tables)
            {
                if (string.IsNullOrEmpty(r) || RoundtripSettings.IsBuiltinDefault(r)) continue;
                if (!TablePresent(r)) missing.Add(r);
            }
            return missing;
        }

        public List<string> Tables()
        {
            var missing = MissingRules();
            if (missing.Count > 0)
            {
                var key = string.Join("|", missing);
                if (!string.Equals(key, lastMissingRulesKey, StringComparison.Ordinal))
                {
                    lastMissingRulesKey = key;
                    Debug.LogWarning("F2U missing rule table file(s): " + string.Join(", ", missing));
                }
            }
            else
            {
                lastMissingRulesKey = null;
            }

            return RuleChainDisplay().Where(TablePresent).ToList();
        }

        // Same order as the resolver. Keep missing configured entries visible so they can be fixed.
        public List<string> RuleChainDisplay()
        {
            var chain = new List<string>();
            var wt = RoundtripSettings.WriteTargetOf(CurrentDoc);
            if (!string.IsNullOrEmpty(wt)) chain.Add(wt);
            var docRule = RoundtripSettings.DocumentRule(CurrentDoc);
            foreach (var path in RoundtripSettings.InheritedRulesFor(CurrentDoc))
            {
                if (RoundtripSettings.SamePath(path, docRule) && !TablePresent(path)
                    && !RoundtripSettings.Tables.Any(t => RoundtripSettings.SamePath(t, path))) continue;
                chain.Add(path);
            }
            return chain;
        }

        public List<object> PairsRequest()
        {
            var doc = RoundtripSettings.DocumentRule(CurrentDoc);
            var skip = string.IsNullOrEmpty(doc) ? null : TableAt(doc).At("useFigmaLayers").Arr();
            if (skip == null || skip.Count == 0) return PairsRows(Tables(), RowsAt);
            var guids = new HashSet<string>(skip.Select(x => x.Str()), StringComparer.Ordinal);
            return PairsRows(Tables(), p => RowsAt(p).Where(row => {
                var target = row[2] as string;
                return target == null || !GlobalObjectId.TryParse(target, out var id)
                    || !guids.Contains(id.assetGUID.ToString());
            }).ToList());
        }

        public object PrefabRule(string section, string key)
        {
            foreach (var path in Tables())
            {
                var value = TableAt(path).At(section).At(key);
                if (value != null)
                {
                    return value;
                }
            }
            return null;
        }

        /// <summary>
        /// 只加载当前文档中仍指向有效预制体的生成绑定
        /// </summary>
        public IEnumerable<List<object>> GeneratedBindings()
        {
            if (string.IsNullOrEmpty(CurrentDoc))
            {
                yield break;
            }
            var table = TableAt(RoundtripSettings.RecordsFile(CurrentDoc));
            if (!(table.At("prefabBindings") is Dictionary<string, object> bindings))
            {
                yield break;
            }
            foreach (var entry in bindings)
            {
                var rows = entry.Value.Arr();
                var root = rows.Select(row => row.Arr()).FirstOrDefault(row => row.Count == 4 && row[0].Str() == entry.Key && row[1].Str() == "");
                if (root != null && Apply.Resolve(root[2].Str()) is GameObject)
                {
                    yield return rows;
                }
            }
        }

        static List<object> PairsRows(IEnumerable<string> tables, Func<string, List<List<object>>> rowsAt) => tables
            .Select(t => (object)rowsAt(t).Cast<object>().ToList())
            .ToList();

        static List<object> RecordRows(IEnumerable<string> tables, Func<string, List<List<object>>> rowsAt) => tables
            .SelectMany(rowsAt)
            .Where(r => r != null && !(r.Count >= 3 && r[2] is string g && Apply.DeadGid(g)))
            .Cast<object>().ToList();

        internal void KernelRequests(out List<object> pairs, out List<object> records, out List<object> made) =>
            KernelRequests(out pairs, out records, out made, out _);

        internal void KernelRequests(out List<object> pairs, out List<object> records, out List<object> made, out List<object> writtenOverrides)
        {
            var recordTables = RecordTables();
            pairs = PairsRequest();
            pairs.AddRange(GeneratedBindings());
            records = RecordRows(recordTables, p => Materialize(p).rows);
            made = MadeRows(recordTables, p => Materialize(p).rows);
            writtenOverrides = WrittenOverridesRequest();
        }

        public int SweepDead(string label = "Sweep Dead Pairings")
        {
            var tables = RecordTables().Concat(Tables()).ToList();
            var rows = tables.ToDictionary(t => t, RowsAt);
            var gids = rows.Values.SelectMany(rs => rs).Select(r => r[2] as string)
                .Where(g => g != null && g.StartsWith("GlobalObjectId_V1-1-") && !Apply.DeadGid(g))
                .Distinct().ToList();
            if (gids.Count == 0) return 0;
            var alive = Apply.ResolveAll(gids);
            var dead = new HashSet<string>(gids.Where(g => !alive.ContainsKey(g)));
            if (dead.Count == 0) return 0;
            var cut = 0;
            foreach (var path in tables)
            {
                if (!RoundtripSettings.IsRecords(path) && (!IsWriteTarget(path) || !EditorState.Writable(path))) continue;
                var rs = rows[path];
                var n = rs.RemoveAll(r => dead.Contains(r[2] as string));
                if (n == 0) continue;
                cut += n;
                Change(label, path, PairsText(rs, TableOf(TextOf(path))));
            }
            return cut;
        }

        public List<object> MadeRequest() => MadeRows(RecordTables(), RowsAt);

        static List<object> MadeRows(IEnumerable<string> tables, Func<string, List<List<object>>> rowsAt) =>
            tables.Where(RoundtripSettings.IsRecords).SelectMany(rowsAt)
            .Where(r => r != null && r.Count == 4 && r[1] as string == "" && r[3] as string == "" && r[2] is string)
            .Select(r => r[2]).Distinct().ToList();

        public bool WritePending(string under = null)
        {
            var wrote = false;
            var touched = false;
            var records = RoundtripSettings.SamePath(under, RoundtripSettings.Records);
            bool Selected(Pending p) => p?.path != null && p.path.StartsWith("Assets/", StringComparison.Ordinal)
                && (under == null || RoundtripSettings.SamePath(p.path, under) || (records && RoundtripSettings.IsRecords(p.path)));
            foreach (var p in pending)
            {
                if (!Selected(p)) continue;
                if (IsRuleFile(p.path) || !string.IsNullOrEmpty(p.ruleBaseHash))
                {
                    var reason = EditorState.SaveBlockReason(p.path);
                    if (reason != null) throw new InvalidOperationException(p.path + "\n" + reason);
                }
                string preflight;
                bool preflightError;
                PendingContent(p, out preflight, out preflightError);
                if (preflightError) throw PendingStorageException(p);
            }
            for (var i = pending.Count - 1; i >= 0; i--)
            {
                var p = pending[i];
                if (!Selected(p)) continue;
                string content;
                bool storageError;
                var hasContent = PendingContent(p, out content, out storageError);
                if (storageError) throw PendingStorageException(p);
                if (!hasContent)
                {
                    if (!File.Exists(p.path)) { pending.RemoveAt(i); touched = true; continue; }
                    File.Delete(p.path);
                    if (File.Exists(p.path + ".meta")) File.Delete(p.path + ".meta");
                    pending.RemoveAt(i);
                    wrote = true;
                    touched = true;
                    continue;
                }
                if (File.Exists(p.path) && File.ReadAllText(p.path) == content) { pending.RemoveAt(i); touched = true; continue; }
                if (File.Exists(p.path) && (File.GetAttributes(p.path) & FileAttributes.ReadOnly) != 0) continue;
                Directory.CreateDirectory(Path.GetDirectoryName(p.path));
                File.WriteAllText(p.path, content);
                if (RoundtripSettings.IsRecords(p.path) || IsRuleFile(p.path)) MarkSelfWrite(p.path, content);
                pending.RemoveAt(i);
                InvalidateCache(p.path);
                wrote = true;
                touched = true;
            }
            if (touched) Commit();
            return wrote;
        }

        public static bool IsDoc(string path)
        {
            if (string.IsNullOrEmpty(path)) return false;
            var l = path.ToLowerInvariant();
            if (!l.EndsWith(".zip") && !l.EndsWith(".json")) return false;
            if (l.EndsWith(".zip")) return true;
            var root = Path.GetFullPath(".").Replace('\\', '/') + "/";
            var rel = path.Replace('\\', '/');
            if (rel.StartsWith(root, StringComparison.OrdinalIgnoreCase)) rel = rel.Substring(root.Length);
            return !RoundtripSettings.IsRecords(rel)
                && !RoundtripSettings.Tables.Contains(rel);
        }

        public bool OpenDoc(string path)
        {
            if (string.IsNullOrEmpty(path)) return false;
            path = Path.GetFullPath(path).Replace('\\', '/');
            if (!IsDoc(path) || !File.Exists(path)) return false;
            docs = new List<string> { path };
            activeDoc = 0;
            selectedNode = null;
            recentDocs.RemoveAll(r => RoundtripSettings.SamePath(r, path));
            recentDocs.Insert(0, path);
            if (recentDocs.Count > 8) recentDocs.RemoveRange(8, recentDocs.Count - 8);
            InvalidateCache();
            Commit();
            return true;
        }

        public void CloseDoc()
        {
            docs.Clear();
            activeDoc = 0;
            selectedNode = null;
            InvalidateCache();
            Commit();
        }

        public bool AddDoc(string path) => OpenDoc(path);

        public void RemoveDoc(int index) => CloseDoc();
    }
}
