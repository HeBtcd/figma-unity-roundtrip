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
        [SerializeField] string defaultPairs = "";
        [SerializeField] List<string> rules = new List<string>();
        [SerializeField] List<string> off = new List<string>();
        [SerializeField] string edit;
        [SerializeField] bool seededDefault;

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

        public static bool IsLegacyTemplatePath(string path)
        {
            var norm = NormalizePath(path);
            if (string.IsNullOrEmpty(norm)) return false;
            return string.Equals(norm, "Packages/com.roundtrip/Templates/default.json", StringComparison.OrdinalIgnoreCase)
                || string.Equals(norm, "Packages/com.roundtrip/Templates/stroke.json", StringComparison.OrdinalIgnoreCase)
                || string.Equals(norm, "Packages/com.roundtrip/Templates/fill.json", StringComparison.OrdinalIgnoreCase)
                || string.Equals(norm, "Packages/com.roundtrip/Templates/vector.json", StringComparison.OrdinalIgnoreCase)
                || string.Equals(norm, "Packages/com.roundtrip/Templates/effect.json", StringComparison.OrdinalIgnoreCase)
                || string.Equals(norm, "Packages/com.roundtrip/Templates/mask.json", StringComparison.OrdinalIgnoreCase)
                || string.Equals(norm, "Packages/com.roundtrip/Templates/mirror.json", StringComparison.OrdinalIgnoreCase);
        }

        internal static bool IsObsoleteRulePath(string path, string configuredDefault)
        {
            if (string.IsNullOrEmpty(path) || IsBuiltinDefault(path)) return false;
            if (File.Exists(path)) return false;
            if (IsLegacyTemplatePath(path)) return true;
            if (!string.IsNullOrEmpty(configuredDefault) && SamePath(path, configuredDefault)) return true;
            return string.Equals(Path.GetFileName(path), "default.json", StringComparison.OrdinalIgnoreCase);
        }

        internal static bool PruneObsoleteRules()
        {
            var s = instance;
            var changed = false;
            var def = s.defaultPairs;
            if (s.rules.RemoveAll(r => IsObsoleteRulePath(r, def)) > 0) changed = true;
            if (s.off.RemoveAll(r => IsObsoleteRulePath(r, def)) > 0) changed = true;
            if (!string.IsNullOrEmpty(s.defaultPairs) && (!File.Exists(s.defaultPairs) || IsLegacyTemplatePath(s.defaultPairs)))
            {
                s.defaultPairs = "";
                changed = true;
            }
            if (changed) s.Save(true);
            return changed;
        }

        internal static void EnsureSeeded()
        {
            var s = instance;
            PruneObsoleteRules();
            if (s.seededDefault) return;
            s.seededDefault = true;
            s.Save(true);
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
        public static string DefaultPairs => instance.defaultPairs;
        public static string DefaultDocPath =>
            Path.GetFullPath(Path.Combine(Kernel.PackageRootPath, "Templates", "default.zip")).Replace('\\', '/');
        public static List<string> Rules => instance.rules;
        public static List<string> Off => instance.off;
        public static string Edit => instance.edit;

        public static void SetRules(IEnumerable<string> nextRules)
        {
            Apply("Set Rules", t =>
            {
                var normalized = (nextRules ?? Enumerable.Empty<string>())
                    .Select(ToProjectPath)
                    .Where(p => !string.IsNullOrEmpty(p) && !IsBuiltinDefault(p))
                    .Distinct(StringComparer.OrdinalIgnoreCase)
                    .ToList();
                t.rules = normalized;
                t.off.RemoveAll(r => !IsBuiltinDefault(r) && !t.rules.Any(x => SamePath(x, r)));
            });
        }

        public static void SetWriteTarget(string path)
        {
            var next = string.IsNullOrWhiteSpace(path) ? "" : (ToProjectPath(path) ?? "");
            Apply("Set Write Target", t => { t.edit = next; });
        }

        public static void SetPaths(string bindings, string generated, string records, string defaultPairs)
        {
            Apply("Set Paths", t =>
            {
                t.bindings = bindings;
                t.generated = generated;
                t.records = records;
                t.defaultPairs = defaultPairs;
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

        public static void AddRule(string path)
        {
            var p = ToProjectPath(path);
            if (string.IsNullOrEmpty(p)) return;
            Apply("Add Rule", t =>
            {
                if (!t.rules.Any(r => SamePath(r, p))) t.rules.Add(p);
                t.off.RemoveAll(r => SamePath(r, p));
            });
        }

        public static void RemoveRule(string path)
        {
            if (string.IsNullOrEmpty(path) || IsBuiltinDefault(path)) return;
            Apply("Remove Rule", t =>
            {
                t.rules.RemoveAll(r => SamePath(r, path));
                t.off.RemoveAll(r => SamePath(r, path));
            });
        }

        public static void MoveRule(int index, int delta)
        {
            var target = index + delta;
            if (index < 0 || index >= instance.rules.Count || target < 0 || target >= instance.rules.Count) return;
            Apply("Reorder Rules", t =>
            {
                var tmp = t.rules[index];
                t.rules[index] = t.rules[target];
                t.rules[target] = tmp;
            });
        }

        public static void SetRuleEnabled(string path, bool enabled)
        {
            if (string.IsNullOrEmpty(path)) return;
            Apply("Toggle Rule", t =>
            {
                if (enabled) t.off.RemoveAll(r => SamePath(r, path));
                else if (!t.off.Any(r => SamePath(r, path))) t.off.Add(path);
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

        public static string WriteTargetOf(string docPath)
        {
            if (string.IsNullOrEmpty(docPath)) return null;
            if (SamePath(docPath, DefaultDocPath) && !string.IsNullOrEmpty(instance.defaultPairs)) return instance.defaultPairs;
            if (!string.IsNullOrEmpty(instance.edit)
                && !IsBuiltinDefault(instance.edit)
                && On(instance.edit)
                && instance.edit.StartsWith("Assets/", StringComparison.OrdinalIgnoreCase)
                && instance.rules.Any(r => SamePath(r, instance.edit)))
                return instance.edit;
            return instance.bindings + "/" + DocIdentityKey(docPath) + ".json";
        }

        public static void MigrateLegacyDocFilesIfNeeded(string docPath)
        {
            if (string.IsNullOrEmpty(docPath)) return;
            var identity = DocIdentityKey(docPath);
            var legacy = SanitizedBaseName(docPath);
            if (string.IsNullOrEmpty(identity) || string.IsNullOrEmpty(legacy) || string.Equals(identity, legacy, StringComparison.Ordinal))
                return;

            var legacyRule = instance.bindings + "/" + legacy + ".json";
            var newWriteTarget = WriteTargetOf(docPath);
            CopyIfMissing(legacyRule, newWriteTarget);
            CopyIfMissing(instance.records + "/" + legacy + ".json", RecordsFile(docPath));

            if (!string.IsNullOrEmpty(newWriteTarget)
                && !SamePath(legacyRule, newWriteTarget)
                && File.Exists(newWriteTarget))
            {
                var changed = ReplaceRulePath(instance.rules, legacyRule, newWriteTarget);
                changed |= ReplaceRulePath(instance.off, legacyRule, newWriteTarget);
                if (changed) instance.Save(true);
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
                if (!On(p)) return;
                if (list.Any(x => SamePath(x, p))) return;
                list.Add(p);
            }
            if (!SamePath(docPath, DefaultDocPath))
            {
                var docRule = instance.bindings + "/" + DocIdentityKey(docPath) + ".json";
                if (File.Exists(docRule)) AddIf(docRule);
                for (var i = instance.rules.Count - 1; i >= 0; i--)
                {
                    var r = instance.rules[i];
                    if (IsBuiltinDefault(r)) continue;
                    if (!string.IsNullOrEmpty(instance.defaultPairs) && SamePath(r, instance.defaultPairs)) continue;
                    AddIf(r);
                }
                if (!string.IsNullOrEmpty(instance.defaultPairs))
                    AddIf(instance.defaultPairs);
            }
            AddIf(BuiltinDefaultId);
            return list;
        }

        internal List<string> RuleList => rules;
        internal List<string> OffList => off;
        internal string EditPath { get => edit; set => edit = value; }

        public static void Apply(string label, Action<RoundtripSettings> mutate)
        {
            EnsureSeeded();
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
            if (instance.seededDefault) instance.Save(true);
        }

        public static bool IsRecords(string path) =>
            path != null && path.Replace('\\', '/').StartsWith(instance.records + "/");

        public static string RecordsFile(string docPath)
        {
            return instance.records + "/" + DocIdentityKey(docPath) + ".json";
        }

        public static void Set(string bindings, string generated, string records, string defaultPairs, List<string> rules)
        {
            instance.bindings = bindings;
            instance.generated = generated;
            instance.records = records;
            instance.defaultPairs = defaultPairs;
            instance.rules = rules ?? new List<string>();
            instance.Save(true);
        }

        internal static bool On(string path) => !Off.Any(r => SamePath(r, path));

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
                t.defaultPairs = Swap(t.defaultPairs);
                t.rules = t.rules.Select(Swap).ToList();
                t.off = t.off.Select(Swap).ToList();
                t.edit = Swap(t.edit);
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
                && Swap(s.defaultPairs) == s.defaultPairs && Swap(s.edit) == s.edit
                && s.rules.All(p => Swap(p) == p) && s.off.All(p => Swap(p) == p)) return;
            Apply("Asset Renamed", t =>
            {
                t.bindings = Swap(t.bindings);
                t.generated = Swap(t.generated);
                t.records = Swap(t.records);
                t.defaultPairs = Swap(t.defaultPairs);
                t.rules = t.rules.Select(Swap).ToList();
                t.off = t.off.Select(Swap).ToList();
                t.edit = Swap(t.edit);
            });
        }

        [SettingsProvider]
        static SettingsProvider Provider() => new SettingsProvider("Project/Figma Unity Roundtrip", SettingsScope.Project)
        {
            activateHandler = (_, root) =>
            {
                EnsureSeeded();
                var s = instance;
                var bindings = new TextField("Bindings Directory") { value = s.bindings };
                var generated = new TextField("Generated Assets Directory") { value = s.generated };
                var records = new TextField("Generated Records Directory") { value = s.records };
                var rules = new TextField("Rule Tables (ordered, comma-separated)")
                    { value = string.Join(", ", s.rules), multiline = true };
                void ApplyPaths() => SetPaths(bindings.value, generated.value, records.value, s.defaultPairs);
                void ApplyRules() => SetRules(rules.value.Split(',').Select(x => x.Trim()).Where(x => x.Length > 0));
                bindings.RegisterValueChangedCallback(_ => ApplyPaths());
                generated.RegisterValueChangedCallback(_ => ApplyPaths());
                records.RegisterValueChangedCallback(_ => ApplyPaths());
                rules.RegisterValueChangedCallback(_ => ApplyRules());
                root.Add(bindings);
                root.Add(generated);
                root.Add(records);
                root.Add(rules);
            },
        };
    }
}
