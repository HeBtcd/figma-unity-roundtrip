using System;
using System.Collections.Generic;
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

        public static string Unwritable(string path)
        {
            if (path == null || !path.StartsWith("Assets/")) return "Read-only package file";
            if (RoundtripSettings.IsRecords(path)) return "Generated record file, not a rule table";
            if (!System.IO.File.Exists(path)) return null;
            if ((System.IO.File.GetAttributes(path) & System.IO.FileAttributes.ReadOnly) != 0) return "File is read-only";
            try
            {
                if (Workspace.instance.TableAt(path) == null) return "Unable to parse rule table";
            }
            catch (Exception ex) when (ex is System.IO.IOException || ex is UnauthorizedAccessException)
            {
                return "Unable to read file: " + ex.Message;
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
            var why = Unwritable(target);
            if (why != null)
            {
                reason = why;
                return null;
            }
            reason = null;
            return target;
        }

        public static int PendingRuleFileCount()
        {
            var w = Workspace.instance;
            var currentTarget = RoundtripSettings.WriteTargetOf(w.CurrentDoc);
            return w.pending
                .Where(p => p != null && !string.IsNullOrEmpty(p.path) && !RoundtripSettings.IsRecords(p.path)
                    && (RoundtripSettings.SamePath(p.path, currentTarget) || RoundtripSettings.Tables.Any(r => RoundtripSettings.SamePath(p.path, r))))
                .Select(p => p.path.Replace('\\', '/'))
                .Distinct(StringComparer.OrdinalIgnoreCase)
                .Count();
        }

        public static bool HasRulePending() => PendingRuleFileCount() > 0;
    }
}
