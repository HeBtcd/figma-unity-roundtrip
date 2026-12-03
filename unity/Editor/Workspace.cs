using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;
using UnityEngine;
using UnityEngine.UIElements;

namespace F2U
{
    [FilePath("UserSettings/Roundtrip.asset", FilePathAttribute.Location.ProjectFolder)]
    class Workspace : ScriptableSingleton<Workspace>
    {
        const string UndoneDir = "Library/RoundtripUndone";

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
            [NonSerialized] public string text;
        }
        public List<Pending> pending = new List<Pending>();

        static void AssignPendingText(Pending p, string content)
        {
            p.text = content ?? "";
            p.key = TextCache.Store(p.text);
            p.remove = false;
        }

        static bool PendingContent(Pending p, out string text, out bool storageError)
        {
            text = null;
            storageError = false;
            if (p == null) return false;
            if (p.remove) return false;
            if (string.IsNullOrEmpty(p.key))
            {
                storageError = true;
                return false;
            }
            if (p.text != null)
            {
                text = p.text;
                return true;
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

        public void Commit() => Save(true);

        static List<Edit> edits => Journal.instance.edits;

        public void Change(string label, string path, string content, List<GameObject> made = null, List<string> ids = null, List<string> assets = null, string before = null)
        {
            Undo.RegisterCompleteObjectUndo(this, label);
            var edit = new Edit
            {
                group = Undo.GetCurrentGroup(), path = path,
                made = made, ids = ids ?? made?.Select(go => Apply.Gid(go)).ToList(), assets = assets,
            };
            edit.SetAfter(content);
            edit.SetBefore(before ?? TextOf(path));
            edits.Add(edit);
            SetPending(path, content);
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
            if (dirty) w.Commit();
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

        [InitializeOnLoadMethod]
        static void Hook()
        {
            Undo.undoRedoEvent -= OnUndoRedo;
            Undo.undoRedoEvent += OnUndoRedo;
            var w = instance;
            if (!SessionState.GetBool("Roundtrip.undone.cleared", false))
            {
                SessionState.SetBool("Roundtrip.undone.cleared", true);
                if (Directory.Exists(UndoneDir)) Directory.Delete(UndoneDir, true);
            }
            if (!SessionState.GetBool("Roundtrip.pendingcache.swept", false))
            {
                SessionState.SetBool("Roundtrip.pendingcache.swept", true);
                try { SweepPendingCacheOnce(w); }
                catch (Exception e) { Debug.LogWarning("Roundtrip pending cache cleanup failed: " + e.Message); }
            }
        }

        static void OnUndoRedo(in UndoRedoInfo info)
        {
            var w = instance;
            var group = info.undoGroup;
            var mine = edits.Where(e => e.group == group).ToList();
            if (mine.Count == 0) return;
            foreach (var e in mine.Where(e => e.assets != null)) Park(e, info.isRedo);
            if (info.isRedo) { foreach (var e in mine) w.Put(e.path, e.AfterText()); w.Follow(); }
            else for (var i = mine.Count - 1; i >= 0; i--) w.Put(mine[i].path, mine[i].BeforeText());
            // A prefab an edit changed in place is written back now, as Unity's own undo would.
            foreach (var path in mine.Select(e => e.path).Where(p => p.EndsWith(".prefab", StringComparison.Ordinal)).Distinct())
                if (w.WritePending(path)) AssetDatabase.ImportAsset(path);
            foreach (var e in mine)
            {
                var target = info.isRedo ? e.AfterText() : e.BeforeText();
                if (target == null && File.Exists(e.path) && w.pending.All(p => p.path != e.path))
                    w.pending.Add(new Pending { path = e.path, remove = true });
            }
            for (var i = w.pending.Count - 1; i >= 0; i--)
                if (w.pending[i].remove && !File.Exists(w.pending[i].path)) w.pending.RemoveAt(i);
            if (mine.Any(e => RoundtripSettings.IsRecords(e.path)))
            {
                if (w.WritePending(RoundtripSettings.Records))
                    EditorApplication.delayCall += () => RoundtripWindow.Changed();
                else w.Commit();
            }
            else w.Commit();
        }

        static void Park(Edit e, bool back)
        {
            var undo = UndoneDir + "/" + e.group;
            foreach (var path in e.assets)
            {
                var away = undo + "/" + Path.GetFileName(path);
                bool Has(string p) => File.Exists(p) || Directory.Exists(p);
                void Move(string from, string to)
                {
                    if (Directory.Exists(from)) Directory.Move(from, to);
                    else File.Move(from, to);
                }
                if (back)
                {
                    if (!Has(away) || Has(path)) continue;
                    Directory.CreateDirectory(Path.GetDirectoryName(path));
                    if (File.Exists(away + ".meta")) File.Move(away + ".meta", path + ".meta");
                    Move(away, path);
                    var asset = AssetDatabase.LoadAssetAtPath<UnityEngine.Object>(path);
                    if (asset != null) Undo.RegisterCreatedObjectUndo(asset, "Roundtrip Generate");
                }
                else
                {
                    if (!Has(path)) continue;
                    if (Directory.Exists(away)) Directory.Delete(away, true);
                    else if (File.Exists(away)) File.Delete(away);
                    Directory.CreateDirectory(undo);
                    if (File.Exists(path + ".meta")) File.Move(path + ".meta", away + ".meta");
                    Move(path, away);
                }
            }
            AssetDatabase.Refresh();
        }

        void Put(string path, string content)
        {
            if (content == null) pending.RemoveAll(p => p.path == path);
            else
            {
                var p = pending.Find(x => x.path == path);
                if (p == null) pending.Add(p = new Pending { path = path });
                AssignPendingText(p, content);
            }
        }

        public string CurrentDoc => docs.Count > 0 ? docs[0] : null;
        public string ActiveDoc => CurrentDoc;

        public string ContentOf(string path)
        {
            var p = pending.Find(x => x.path == path);
            string text;
            bool storageError;
            var hasContent = PendingContent(p, out text, out storageError);
            if (storageError) throw PendingStorageException(p);
            return hasContent ? text : null;
        }

        public void SetPending(string path, string content) { Put(path, content); Commit(); }

        public string TextOf(string path)
        {
            if (pending.Find(p => p.path == path) != null) return ContentOf(path);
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

        public List<List<object>> RowsAt(string path) => RowsOf(TableOf(TextOf(path)));

        public bool IsWriteTarget(string path)
        {
            var wt = RoundtripSettings.WriteTargetOf(CurrentDoc);
            return wt != null && path != null && string.Equals(wt, path, StringComparison.OrdinalIgnoreCase);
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

        bool TablePresent(string path)
        {
            if (string.IsNullOrEmpty(path)) return false;
            if (pending.Find(p => p.path == path) != null) return ContentOf(path) != null;
            return File.Exists(path);
        }

        public List<string> Tables()
        {
            var paths = new List<string>();
            var wt = RoundtripSettings.WriteTargetOf(CurrentDoc);
            if (TablePresent(wt)) paths.Add(wt);
            foreach (var r in RoundtripSettings.InheritedRulesFor(CurrentDoc))
                if (TablePresent(r) && !paths.Any(x => string.Equals(x, r, StringComparison.OrdinalIgnoreCase)))
                    paths.Add(r);
            return paths;
        }

        public List<string> RuleChainDisplay()
        {
            var chain = new List<string>();
            var inherited = RoundtripSettings.InheritedRulesFor(CurrentDoc);
            for (var i = inherited.Count - 1; i >= 0; i--)
                if (TablePresent(inherited[i])) chain.Add(inherited[i]);
            var wt = RoundtripSettings.WriteTargetOf(CurrentDoc);
            if (!string.IsNullOrEmpty(wt)) chain.Add(wt);
            return chain;
        }

        public List<object> PairsRequest() => PairsRows(Tables(), RowsAt);

        static List<object> PairsRows(IEnumerable<string> tables, Func<string, List<List<object>>> rowsAt) => tables
            .Select(t => (object)rowsAt(t).Cast<object>().ToList())
            .ToList();

        static List<object> RecordRows(IEnumerable<string> tables, Func<string, List<List<object>>> rowsAt) => tables
            .SelectMany(rowsAt)
            .Where(r => r != null && !(r.Count >= 3 && r[2] is string g && Apply.DeadGid(g)))
            .Cast<object>().ToList();

        internal void KernelRequests(out List<object> pairs, out List<object> records, out List<object> made)
        {
            var tables = Tables();
            var recordTables = RecordTables();
            var parsed = new Dictionary<string, List<List<object>>>();
            List<List<object>> RowsAtOnce(string path)
            {
                if (!parsed.TryGetValue(path, out var rows))
                    parsed[path] = rows = RowsAt(path);
                return rows;
            }
            pairs = PairsRows(tables, RowsAtOnce);
            records = RecordRows(recordTables, RowsAtOnce);
            made = MadeRows(recordTables, RowsAtOnce);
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
                if (!RoundtripSettings.IsRecords(path) && !IsWriteTarget(path)) continue;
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
            foreach (var p in pending)
            {
                if (!p.path.StartsWith("Assets/")) continue;
                if (under != null && !p.path.StartsWith(under + "/") && p.path != under) continue;
                string preflight;
                bool preflightError;
                PendingContent(p, out preflight, out preflightError);
                if (preflightError) throw PendingStorageException(p);
            }
            for (var i = pending.Count - 1; i >= 0; i--)
            {
                var p = pending[i];
                if (!p.path.StartsWith("Assets/")) continue;
                if (under != null && !p.path.StartsWith(under + "/") && p.path != under) continue;
                string content;
                bool storageError;
                var hasContent = PendingContent(p, out content, out storageError);
                if (storageError) throw PendingStorageException(p);
                if (!hasContent)
                {
                    if (!File.Exists(p.path)) { pending.RemoveAt(i); continue; }
                    File.Delete(p.path);
                    if (File.Exists(p.path + ".meta")) File.Delete(p.path + ".meta");
                    pending.RemoveAt(i);
                    wrote = true;
                    continue;
                }
                if (File.Exists(p.path) && File.ReadAllText(p.path) == content) { pending.RemoveAt(i); continue; }
                if (File.Exists(p.path) && (File.GetAttributes(p.path) & FileAttributes.ReadOnly) != 0) continue;
                Directory.CreateDirectory(Path.GetDirectoryName(p.path));
                File.WriteAllText(p.path, content);
                pending.RemoveAt(i);
                wrote = true;
            }
            Commit();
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
                && !RoundtripSettings.Rules.Contains(rel)
                && !string.Equals(rel, RoundtripSettings.DefaultPairs, StringComparison.OrdinalIgnoreCase);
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
            Commit();
            return true;
        }

        public void CloseDoc()
        {
            docs.Clear();
            activeDoc = 0;
            selectedNode = null;
            Commit();
        }

        public bool AddDoc(string path) => OpenDoc(path);

        public void RemoveDoc(int index) => CloseDoc();
    }
}
