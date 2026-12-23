using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Text;
using UnityEditor;
using UnityEngine;
using UnityEngine.UIElements;

namespace F2U
{
    [FilePath("ProjectSettings/Roundtrip.asset", FilePathAttribute.Location.ProjectFolder)]
    class RoundtripSettings : ScriptableSingleton<RoundtripSettings>
    {
        [SerializeField] string bindings = "Assets/Roundtrip";
        [SerializeField] string generated = "Assets/Roundtrip/Generated";
        [SerializeField] string records = "Assets/Roundtrip/Records";
        [SerializeField] List<string> tables = new List<string> { BuiltinDefaultId };
        [SerializeField] string writeTarget = "";

        public const string BuiltinDefaultId = "builtin:default";

        public static bool IsBuiltinDefault(string path) =>
            !string.IsNullOrEmpty(path)
            && string.Equals(path.Replace('\\', '/').Trim(), BuiltinDefaultId, StringComparison.OrdinalIgnoreCase);

        public static string BuiltinDefaultLabel
        {
            get
            {
#if F2U_FIGMA_GRAPH
                return "Built-in Default (FigmaGraph)";
#else
                return "Built-in Default (UGUI)";
#endif
            }
        }

        public static string BuiltinDefaultPath
        {
            get
            {
                var ugui = Path.GetFullPath(Path.Combine(Kernel.PackageRootPath, "Templates", "default.json")).Replace('\\', '/');
#if F2U_FIGMA_GRAPH
                var fg = Path.GetFullPath(Path.Combine(Kernel.PackageRootPath, "Templates", "figma-graph.json")).Replace('\\', '/');
                return File.Exists(fg) ? fg : ugui;
#else
                return ugui;
#endif
            }
        }

        static string FolderOf(string path)
        {
            var at = path.LastIndexOf('/');
            return at > 0 ? path.Substring(0, at) : null;
        }

        static void EnsureFolder(string path)
        {
            if (string.IsNullOrEmpty(path) || AssetDatabase.IsValidFolder(path)) return;
            var parent = FolderOf(path);
            if (parent == null) return;
            EnsureFolder(parent);
            if (!AssetDatabase.IsValidFolder(path))
                AssetDatabase.CreateFolder(parent, path.Substring(parent.Length + 1));
        }

        public static string Bindings => instance.bindings;
        public static string Generated => instance.generated;
        public static string Records => instance.records;
        public static string DefaultDocPath =>
            Path.GetFullPath(Path.Combine(Kernel.PackageRootPath, "Templates", "default.zip")).Replace('\\', '/');
        public static List<string> Tables => instance.tables;
        public static string WriteTarget => instance.writeTarget;

        public static void SetTables(IEnumerable<string> nextTables)
        {
            Apply("Set Rule Tables", t =>
            {
                t.tables = (nextTables ?? Enumerable.Empty<string>())
                    .Select(ToProjectPath)
                    .Where(p => !string.IsNullOrEmpty(p))
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .ToList();
            });
        }

        public static void SetWriteTarget(string path)
        {
            var next = string.IsNullOrWhiteSpace(path) ? "" : (ToProjectPath(path) ?? "");
            Apply("Set Write Target", t => { t.writeTarget = next; });
        }

        public static void SetPaths(string bindings, string generated, string records)
        {
            Apply("Set Paths", t =>
            {
                t.bindings = bindings;
                t.generated = generated;
                t.records = records;
            });
        }

        public static string ToProjectPath(string path)
        {
            var norm = NormalizePath(path);
            if (string.IsNullOrEmpty(norm)) return null;
            if (norm.StartsWith("Assets/", StringComparison.OrdinalIgnoreCase)
                || norm.StartsWith("Packages/", StringComparison.OrdinalIgnoreCase))
                return norm;
            try
            {
                var dataDir = NormalizePath(Application.dataPath);
                if (!string.IsNullOrEmpty(dataDir) && norm.StartsWith(dataDir + "/", StringComparison.OrdinalIgnoreCase))
                    return "Assets" + norm.Substring(dataDir.Length);
            }
            catch (UnityException ex)
            {
                Debug.LogWarning($"F2U RoundtripSettings.ToProjectPath unavailable off main thread: {ex.Message}");
            }
            return norm;
        }

        public static void AddTable(string path)
        {
            var p = ToProjectPath(path);
            if (string.IsNullOrEmpty(p)) return;
            Apply("Add Rule Table", t =>
            {
                if (!t.tables.Any(r => SamePath(r, p))) t.tables.Add(p);
            });
        }

        public static void RemoveTable(string path)
        {
            if (string.IsNullOrEmpty(path)) return;
            Apply("Remove Rule Table", t =>
            {
                t.tables.RemoveAll(r => SamePath(r, path));
                if (SamePath(t.writeTarget, path)) t.writeTarget = "";
            });
        }

        public static void MoveTable(int index, int delta)
        {
            var target = index + delta;
            if (index < 0 || index >= instance.tables.Count || target < 0 || target >= instance.tables.Count) return;
            Apply("Reorder Rule Tables", t =>
            {
                var tmp = t.tables[index];
                t.tables[index] = t.tables[target];
                t.tables[target] = tmp;
            });
        }

        public static string NormalizePath(string path)
        {
            if (string.IsNullOrEmpty(path)) return null;
            var p = path.Replace('\\', '/').Trim();
            if (string.Equals(p, BuiltinDefaultId, StringComparison.OrdinalIgnoreCase))
                return BuiltinDefaultId;
            if (p.StartsWith("Assets/", StringComparison.OrdinalIgnoreCase) || p.StartsWith("Packages/", StringComparison.OrdinalIgnoreCase))
                return p;
            if (p.IndexOfAny(Path.GetInvalidPathChars()) >= 0) return p;
            try { return Path.GetFullPath(p).Replace('\\', '/'); }
            catch (Exception ex) when (ex is ArgumentException || ex is NotSupportedException || ex is PathTooLongException)
            {
                Debug.LogWarning($"F2U RoundtripSettings.NormalizePath failed for '{p}': {ex.Message}");
                return p;
            }
        }

        public static bool SamePath(string a, string b)
        {
            if (string.IsNullOrEmpty(a) || string.IsNullOrEmpty(b)) return false;
            var na = NormalizePath(a);
            var nb = NormalizePath(b);
            if (string.Equals(na, nb, StringComparison.OrdinalIgnoreCase)) return true;
            if (IsBuiltinDefault(na) || IsBuiltinDefault(nb)) return false;
            if (a.IndexOfAny(Path.GetInvalidPathChars()) >= 0 || b.IndexOfAny(Path.GetInvalidPathChars()) >= 0) return false;
            try
            {
                return string.Equals(
                    Path.GetFullPath(a).Replace('\\', '/'),
                    Path.GetFullPath(b).Replace('\\', '/'),
                    StringComparison.OrdinalIgnoreCase);
            }
            catch (Exception ex) when (ex is ArgumentException || ex is NotSupportedException || ex is PathTooLongException)
            {
                Debug.LogWarning($"F2U RoundtripSettings.SamePath failed for '{a}' vs '{b}': {ex.Message}");
                return false;
            }
        }

        static readonly Dictionary<string, string> docIdentityCache = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        static readonly Dictionary<string, string> registeredDocKeys = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

        static string SanitizeFileToken(string raw, string fallback)
        {
            if (string.IsNullOrWhiteSpace(raw)) return fallback;
            var token = raw.Trim();
            foreach (var c in Path.GetInvalidFileNameChars()) token = token.Replace(c, '_');
            return string.IsNullOrEmpty(token) ? fallback : token;
        }

        static string CanonicalDocPath(string docPath)
        {
            if (string.IsNullOrEmpty(docPath)) return null;
            try { return Path.GetFullPath(docPath).Replace('\\', '/'); }
            catch { return docPath.Replace('\\', '/'); }
        }

        public static void RegisterDocFileKey(string docPath, string fileKey)
        {
            var fullPath = CanonicalDocPath(docPath);
            var sanitized = SanitizeFileToken(fileKey, null);
            if (string.IsNullOrEmpty(fullPath) || string.IsNullOrEmpty(sanitized)) return;
            registeredDocKeys[fullPath] = sanitized;
            if (File.Exists(fullPath))
            {
                var ticks = File.GetLastWriteTimeUtc(fullPath).Ticks;
                docIdentityCache[fullPath + "\v" + ticks] = sanitized;
            }
        }

        public static string DocIdentityKey(string docPath)
        {
            var fallback = SanitizedBaseName(docPath);
            var fullPath = CanonicalDocPath(docPath);
            if (string.IsNullOrEmpty(fullPath)) return fallback;

            if (File.Exists(fullPath))
            {
                var ticks = File.GetLastWriteTimeUtc(fullPath).Ticks;
                var cacheKey = fullPath + "\v" + ticks;
                if (docIdentityCache.TryGetValue(cacheKey, out var cached))
                    return cached;

                var extracted = ReadDocFileKey(fullPath);
                var resolved = !string.IsNullOrEmpty(extracted)
                    ? extracted
                    : (registeredDocKeys.TryGetValue(fullPath, out var reg) && !string.IsNullOrEmpty(reg) ? reg : fallback);
                docIdentityCache[cacheKey] = resolved;
                return resolved;
            }

            if (registeredDocKeys.TryGetValue(fullPath, out var registered) && !string.IsNullOrEmpty(registered))
                return registered;
            return fallback;
        }

        static string ReadDocFileKey(string fullPath)
        {
            try
            {
                var ext = Path.GetExtension(fullPath);
                string text = null;
                if (string.Equals(ext, ".zip", StringComparison.OrdinalIgnoreCase)
                    || string.Equals(ext, ".fig", StringComparison.OrdinalIgnoreCase))
                {
                    using (var zip = ZipFile.OpenRead(fullPath))
                    {
                        var entry = zip.GetEntry("design.json")
                            ?? zip.Entries.FirstOrDefault(e => string.Equals(e.FullName.Replace('\\', '/'), "design.json", StringComparison.OrdinalIgnoreCase));
                        if (entry != null)
                        {
                            using (var stream = entry.Open())
                            using (var reader = new StreamReader(stream, Encoding.UTF8))
                                text = reader.ReadToEnd();
                        }
                    }
                }
                else if (string.Equals(ext, ".json", StringComparison.OrdinalIgnoreCase))
                {
                    text = File.ReadAllText(fullPath, Encoding.UTF8);
                }
                return SanitizeFileToken(ExtractOriginFileKey(text), null);
            }
            catch (Exception ex)
            {
                Debug.LogWarning($"F2U RoundtripSettings.DocIdentityKey failed reading '{fullPath}': {ex.Message}");
                return null;
            }
        }

        static string ExtractOriginFileKey(string text)
        {
            if (string.IsNullOrEmpty(text)) return null;
            var i = 0;
            var n = text.Length;
            while (i < n && char.IsWhiteSpace(text[i])) i++;
            if (i >= n || text[i] != '{') return null;
            i++;

            while (i < n)
            {
                while (i < n && (char.IsWhiteSpace(text[i]) || text[i] == ',')) i++;
                if (i >= n || text[i] == '}') return null;
                if (text[i] != '"') return null;
                var key = ReadJsonKey(text, ref i);
                while (i < n && char.IsWhiteSpace(text[i])) i++;
                if (i >= n || text[i] != ':') return null;
                i++;
                while (i < n && char.IsWhiteSpace(text[i])) i++;
                if (i >= n) return null;

                if (string.Equals(key, "_origin", StringComparison.Ordinal))
                {
                    if (text[i] != '{') return null;
                    var start = i;
                    SkipJsonValue(text, ref i);
                    try
                    {
                        var origin = Json.Parse(text.Substring(start, i - start));
                        var fk = origin.At("fileKey").Str();
                        return string.IsNullOrWhiteSpace(fk) ? null : fk;
                    }
                    catch
                    {
                        return null;
                    }
                }
                SkipJsonValue(text, ref i);
            }
            return null;
        }

        static string ReadJsonKey(string s, ref int i)
        {
            if (i >= s.Length || s[i] != '"') return null;
            i++;
            var start = i;
            var hasEscape = false;
            while (i < s.Length)
            {
                var c = s[i++];
                if (c == '"')
                    return hasEscape ? Json.Parse(s.Substring(start - 1, i - start + 1)).Str() : s.Substring(start, i - start - 1);
                if (c == '\\')
                {
                    hasEscape = true;
                    if (i < s.Length) i++;
                }
            }
            return null;
        }

        static void SkipJsonValue(string s, ref int i)
        {
            var n = s.Length;
            if (i >= n) return;
            var c = s[i];
            if (c == '"')
            {
                i++;
                while (i < n)
                {
                    var ch = s[i++];
                    if (ch == '"') return;
                    if (ch == '\\' && i < n) i++;
                }
                return;
            }
            if (c == '{' || c == '[')
            {
                var depth = 0;
                while (i < n)
                {
                    var ch = s[i++];
                    if (ch == '"')
                    {
                        while (i < n)
                        {
                            var sc = s[i++];
                            if (sc == '"') break;
                            if (sc == '\\' && i < n) i++;
                        }
                    }
                    else if (ch == '{' || ch == '[') depth++;
                    else if (ch == '}' || ch == ']') { depth--; if (depth <= 0) return; }
                }
                return;
            }
            while (i < n && s[i] != ',' && s[i] != '}' && s[i] != ']' && !char.IsWhiteSpace(s[i])) i++;
        }

        public static string SanitizedBaseName(string docPath)
        {
            var name = docPath != null ? Path.GetFileNameWithoutExtension(docPath) : "figma";
            return SanitizeFileToken(name, "figma");
        }

        // The document rule survives switching the active write target to a shared table.
        public static string DocumentRule(string docPath) => string.IsNullOrEmpty(docPath)
            ? null : instance.bindings + "/" + DocIdentityKey(docPath) + ".json";

        public static string WriteTargetOf(string docPath)
        {
            if (string.IsNullOrEmpty(docPath)) return null;
            if (!string.IsNullOrEmpty(instance.writeTarget)
                && instance.writeTarget.StartsWith("Assets/", StringComparison.OrdinalIgnoreCase)
                && instance.tables.Any(r => SamePath(r, instance.writeTarget)))
                return instance.writeTarget;
            return DocumentRule(docPath);
        }

        public static void MigrateLegacyDocFilesIfNeeded(string docPath)
        {
            if (string.IsNullOrEmpty(docPath)) return;
            var identity = DocIdentityKey(docPath);
            var legacy = SanitizedBaseName(docPath);
            if (string.IsNullOrEmpty(identity) || string.IsNullOrEmpty(legacy) || string.Equals(identity, legacy, StringComparison.Ordinal))
                return;

            var legacyRule = instance.bindings + "/" + legacy + ".json";
            var newWriteTarget = DocumentRule(docPath);
            CopyIfMissing(legacyRule, newWriteTarget);
            CopyIfMissing(instance.records + "/" + legacy + ".json", RecordsFile(docPath));

            if (!string.IsNullOrEmpty(newWriteTarget)
                && !SamePath(legacyRule, newWriteTarget)
                && File.Exists(newWriteTarget))
            {
                if (ReplaceRulePath(instance.tables, legacyRule, newWriteTarget)) instance.Save(true);
            }
        }

        static bool ReplaceRulePath(List<string> list, string legacyPath, string newPath)
        {
            if (list == null || list.Count == 0) return false;
            var hasNew = list.Any(x => SamePath(x, newPath));
            var changed = false;
            for (var i = list.Count - 1; i >= 0; i--)
            {
                if (!SamePath(list[i], legacyPath)) continue;
                if (hasNew)
                {
                    list.RemoveAt(i);
                }
                else
                {
                    list[i] = newPath;
                    hasNew = true;
                }
                changed = true;
            }
            return changed;
        }

        static void CopyIfMissing(string srcPath, string dstPath)
        {
            if (string.IsNullOrEmpty(srcPath) || string.IsNullOrEmpty(dstPath)) return;
            if (SamePath(srcPath, dstPath)) return;
            if (File.Exists(dstPath) || !File.Exists(srcPath)) return;
            var dir = Path.GetDirectoryName(dstPath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            File.Copy(srcPath, dstPath, overwrite: false);
        }

        public static List<string> InheritedRulesFor(string docPath)
        {
            var list = new List<string>();
            var writeTarget = WriteTargetOf(docPath);
            void AddIf(string p)
            {
                if (string.IsNullOrEmpty(p)) return;
                if (writeTarget != null && SamePath(p, writeTarget)) return;
                if (list.Any(x => SamePath(x, p))) return;
                list.Add(p);
            }
            // Presence is checked by Workspace, including new, unsaved rules.
            AddIf(DocumentRule(docPath));
            foreach (var t in instance.tables) AddIf(t);
            return list;
        }

        public static void Apply(string label, Action<RoundtripSettings> mutate)
        {
            var s = instance;
            Undo.RegisterCompleteObjectUndo(s, label);
            mutate(s);
            s.Save(true);
        }

        [InitializeOnLoadMethod]
        static void KeepSaved()
        {
            Undo.undoRedoPerformed -= Resave;
            Undo.undoRedoPerformed += Resave;
        }

        static void Resave()
        {
            instance.Save(true);
        }

        public static bool IsRecords(string path) =>
            path != null && path.Replace('\\', '/').StartsWith(instance.records.TrimEnd('/', '\\') + "/", StringComparison.OrdinalIgnoreCase);

        public static string RecordsFile(string docPath)
        {
            return instance.records + "/" + DocIdentityKey(docPath) + ".json";
        }

        public static string MigrateRoot(string newRoot)
        {
            newRoot = newRoot?.Replace('\\', '/').TrimEnd('/');
            if (string.IsNullOrEmpty(newRoot) || !newRoot.StartsWith("Assets/")) return "Target path must be under Assets/";
            var s = instance;
            var oldRoot = s.bindings;
            if (oldRoot == newRoot) return null;
            string Swap(string p) =>
                p != null && (p == oldRoot || p.StartsWith(oldRoot + "/")) ? newRoot + p.Substring(oldRoot.Length) : p;
            if (AssetDatabase.IsValidFolder(oldRoot))
            {
                EnsureFolder(FolderOf(newRoot));
                var err = AssetDatabase.MoveAsset(oldRoot, newRoot);
                if (!string.IsNullOrEmpty(err)) return "Move failed: " + err;
            }
            Apply("Migrate Root Folder", t =>
            {
                t.bindings = newRoot;
                t.generated = Swap(t.generated);
                t.records = Swap(t.records);
                t.tables = t.tables.Select(Swap).ToList();
                t.writeTarget = Swap(t.writeTarget);
            });
            var w = Workspace.instance;
            var moved = false;
            for (var i = 0; i < w.docs.Count; i++)
                if (w.docs[i].Contains("/" + oldRoot + "/"))
                {
                    w.docs[i] = w.docs[i].Replace("/" + oldRoot + "/", "/" + newRoot + "/");
                    moved = true;
                }
            foreach (var p in w.pending)
                if (p.path != null && Swap(p.path) is string q && q != p.path) { p.path = q; moved = true; }
            if (moved) w.Commit();
            return null;
        }

        internal static void FollowMove(string from, string to)
        {
            string Swap(string p) =>
                p != null && (p == from || p.StartsWith(from + "/")) ? to + p.Substring(from.Length) : p;
            var s = instance;
            if (Swap(s.bindings) == s.bindings && Swap(s.generated) == s.generated && Swap(s.records) == s.records
                && Swap(s.writeTarget) == s.writeTarget
                && s.tables.All(p => Swap(p) == p)) return;
            Apply("Asset Renamed", t =>
            {
                t.bindings = Swap(t.bindings);
                t.generated = Swap(t.generated);
                t.records = Swap(t.records);
                t.tables = t.tables.Select(Swap).ToList();
                t.writeTarget = Swap(t.writeTarget);
            });
        }

        [SettingsProvider]
        static SettingsProvider Provider() => new SettingsProvider("Project/Figma Unity Roundtrip", SettingsScope.Project)
        {
            activateHandler = (_, root) =>
            {
                var s = instance;
                var bindings = new TextField("Bindings Directory") { value = s.bindings };
                var generated = new TextField("Generated Assets Directory") { value = s.generated };
                var records = new TextField("Generated Records Directory") { value = s.records };
                var tables = new TextField("Rule Tables (comma-separated, first wins)")
                    { value = string.Join(", ", s.tables), multiline = true };
                void ApplyPaths() => SetPaths(bindings.value, generated.value, records.value);
                void ApplyTables() => SetTables(tables.value.Split(',').Select(x => x.Trim()).Where(x => x.Length > 0));
                bindings.RegisterValueChangedCallback(_ => ApplyPaths());
                generated.RegisterValueChangedCallback(_ => ApplyPaths());
                records.RegisterValueChangedCallback(_ => ApplyPaths());
                tables.RegisterValueChangedCallback(_ => ApplyTables());
                root.Add(bindings);
                root.Add(generated);
                root.Add(records);
                root.Add(tables);
            },
        };
    }
}
