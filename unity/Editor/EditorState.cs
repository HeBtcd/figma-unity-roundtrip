using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using UnityEditor;

namespace F2U
{
    enum BusyDomain
    {
        Rule,
        Doc,
        Tree,
        Fields,
        Unity,
        Preview,
    }

    sealed class Ticket
    {
        int seq;
        Action onSuperseded;

        public int Next()
        {
            var prev = onSuperseded;
            onSuperseded = null;
            var next = ++seq;
            prev?.Invoke();
            return next;
        }

        public bool Current(int t) => t == seq;

        public void RegisterCancel(int t, Action cancel)
        {
            if (cancel == null) return;
            if (t != seq)
            {
                cancel();
                return;
            }
            onSuperseded += cancel;
        }
    }

    sealed class EditorState
    {
        public readonly Ticket reloadQ = new Ticket();
        public readonly Ticket fieldsQ = new Ticket();
        public readonly Ticket unityQ = new Ticket();
        public readonly Ticket previewQ = new Ticket();

        readonly Dictionary<BusyDomain, int> busyCounts = new Dictionary<BusyDomain, int>();
        readonly List<BusyScope> activeScopes = new List<BusyScope>();

        public event Action<BusyDomain, bool> BusyChanged;
        public event Action BusyLabelChanged;

        public bool IsBusy(BusyDomain domain) => busyCounts.TryGetValue(domain, out var c) && c > 0;
        public bool AnyBusy => busyCounts.Values.Any(c => c > 0);
        public bool BlockingBusy =>
            IsBusy(BusyDomain.Doc) || IsBusy(BusyDomain.Tree) || IsBusy(BusyDomain.Rule) || IsBusy(BusyDomain.Unity);
        public string BusyLabel
        {
            get
            {
                for (var i = activeScopes.Count - 1; i >= 0; i--)
                    if (!string.IsNullOrEmpty(activeScopes[i].Label)) return activeScopes[i].Label;
                return null;
            }
        }

        public BusyScope EnterBusy(string label, params BusyDomain[] domains)
        {
            var scope = new BusyScope(this, domains, label);
            activeScopes.Add(scope);
            foreach (var d in domains)
            {
                busyCounts.TryGetValue(d, out var c);
                busyCounts[d] = c + 1;
                if (c == 0) BusyChanged?.Invoke(d, true);
            }
            if (label != null) BusyLabelChanged?.Invoke();
            return scope;
        }

        public IDisposable EnterBusy(params BusyDomain[] domains) => EnterBusy(null, domains);

        void NotifyLabelChanged() => BusyLabelChanged?.Invoke();

        void ExitBusy(BusyScope scope)
        {
            activeScopes.Remove(scope);
            foreach (var d in scope.Domains)
            {
                if (!busyCounts.TryGetValue(d, out var c) || c <= 0) continue;
                busyCounts[d] = c - 1;
                if (c - 1 == 0) BusyChanged?.Invoke(d, false);
            }
            BusyLabelChanged?.Invoke();
        }

        internal sealed class BusyScope : IDisposable
        {
            readonly EditorState owner;
            public readonly BusyDomain[] Domains;
            bool disposed;
            public string Label { get; private set; }

            public BusyScope(EditorState owner, BusyDomain[] domains, string label)
            {
                this.owner = owner;
                Domains = domains;
                Label = label;
            }

            public void SetLabel(string label)
            {
                if (disposed || Label == label) return;
                Label = label;
                owner.NotifyLabelChanged();
            }

            public void Dispose()
            {
                if (disposed) return;
                disposed = true;
                owner.ExitBusy(this);
            }
        }

        public static bool Writable(string path) => Unwritable(path) == null;

        public static string Unwritable(string path) => RuleBlockReason(path, saving: false);

        internal static string SaveBlockReason(string path) => RuleBlockReason(path, saving: true);

        static bool ValidRule(Dictionary<string, object> table) =>
            table.At("pairs") is List<object> pairs && pairs.All(r =>
                r is List<object> row && row.Count == 4 && row.All(v => v is string) && ((string)row[2]).Length > 0);

        static string ReadForSave(string path)
        {
            // Preflight write access without truncating anything in a multi-file save.
            using var file = File.Open(path, FileMode.Open, FileAccess.ReadWrite, FileShare.Read);
            using var reader = new StreamReader(file);
            return reader.ReadToEnd();
        }

        static string RuleBlockReason(string path, bool saving)
        {
            if (path == null || !path.StartsWith("Assets/", StringComparison.Ordinal)) return "Outside Assets (read-only)";
            if (path.Split('/').Any(s => string.IsNullOrWhiteSpace(s) || s == "." || s == ".."
                || s.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)) return "Invalid rule table path";
            if (!path.EndsWith(".json", StringComparison.OrdinalIgnoreCase)) return "Expected a JSON rule table";
            if (RoundtripSettings.IsRecords(path)) return "Generated record file, not a rule table";
            try
            {
                var w = Workspace.instance;
                var pending = w.FindPending(path);
                var exists = File.Exists(path);
                if (Directory.Exists(path)) return "Rule table path is a directory";
                if (exists && (File.GetAttributes(path) & FileAttributes.ReadOnly) != 0) return "File is read-only";
                if (!exists && pending == null && !RoundtripSettings.SamePath(path, RoundtripSettings.DocumentRule(w.CurrentDoc)))
                    return "Missing rule file";
                if (saving)
                {
                    // TableAt prefers pending edits. Check the file being replaced independently.
                    var disk = exists ? ReadForSave(path) : null;
                    if (exists && !ValidRule(Workspace.TableOf(disk))) return "Unable to parse rule table on disk";
                    if (pending == null) return "No pending rule edits";
                    if (pending.remove && string.IsNullOrEmpty(pending.ruleBaseHash)) return "Cannot verify file for deletion";
                    if (pending.remove && exists && File.Exists(path + ".meta")) ReadForSave(path + ".meta");
                    if (!string.IsNullOrEmpty(pending.ruleBaseHash) && pending.ruleBaseHash != Workspace.RuleHash(disk)
                        && disk != w.ContentOf(path)) return "Rule table changed on disk. Review the file before saving.";
                }
                if (pending?.remove != true && (pending != null || exists) && !ValidRule(w.TableAt(path)))
                    return "Unable to parse rule table";
            }
            catch (Exception ex) when (ex is IOException || ex is UnauthorizedAccessException || ex is InvalidOperationException)
            {
                return "Unable to access file: " + ex.Message;
            }
            return null;
        }

        public static string CurrentWriteTarget(Workspace w, out string reason)
        {
            var doc = w != null ? w.CurrentDoc : null;
            if (string.IsNullOrEmpty(doc))
            {
                reason = "No open document";
                return null;
            }
            var target = RoundtripSettings.WriteTargetOf(doc);
            // Read the latest rows before editing, even if Unity has not imported an external change yet.
            if (!string.IsNullOrEmpty(target) && w.FindPending(target) == null) w.ForgetTable(target);
            var why = Unwritable(target);
            if (why != null)
            {
                reason = why;
                return null;
            }
            reason = null;
            return target;
        }

        // The counter, preview, save and discard must all act on the same files.
        // Pending also contains edits to generated assets and to other documents.
        internal static List<string> PendingRulePaths()
        {
            var w = Workspace.instance;
            if (w.pending.Count == 0) return new List<string>();
            var docRule = RoundtripSettings.DocumentRule(w.CurrentDoc);
            return w.pending.Where(p => p != null && !string.IsNullOrEmpty(p.path))
                .Select(p => p.path.Replace('\\', '/'))
                .Where(path => path.EndsWith(".json", StringComparison.OrdinalIgnoreCase)
                    && !RoundtripSettings.IsRecords(path)
                    && (RoundtripSettings.SamePath(path, docRule)
                        || RoundtripSettings.Tables.Any(t => RoundtripSettings.SamePath(t, path))))
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .OrderBy(path => path, StringComparer.OrdinalIgnoreCase)
                .ToList();
        }

        public static int PendingRuleFileCount() => PendingRulePaths().Count;
        public static bool HasRulePending() => PendingRuleFileCount() > 0;
    }
}
