using System;
using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEditor.UIElements;
using UnityEngine;
using UnityEngine.UIElements;
using Object = UnityEngine.Object;

namespace F2U
{
    sealed class DragAndScopeController
    {
        public enum PayloadKind { Node, Leaf }
        public enum Verdict { None, Reject, Pair }

        public struct DropTarget
        {
            public Object obj;
            public string gid;
            public string assetGid;
            public string typeAddr;
            public string prop;

            public static DropTarget AtObject(Object o, string hostAssetPath)
            {
                var t = new DropTarget { obj = o };
                if (o == null) return t;
                t.gid = !string.IsNullOrEmpty(hostAssetPath) ? (Apply.GidInAsset(o, hostAssetPath) ?? Apply.Gid(o)) : Apply.Gid(o);
                if (PrefabGuid(t.gid) != null || EditorUtility.IsPersistent(o))
                {
                    t.assetGid = t.gid;
                    return t;
                }
                if (!string.IsNullOrEmpty(hostAssetPath))
                {
                    t.assetGid = t.gid;
                    return t;
                }
                var go = o as GameObject ?? (o as Component)?.gameObject;
                if (go != null && PrefabUtility.IsPartOfPrefabInstance(go))
                    t.assetGid = Apply.Gid(PrefabUtility.GetCorrespondingObjectFromSource(PrefabUtility.GetOutermostPrefabInstanceRoot(go)));
                return t;
            }

            public static DropTarget AtType(string addr) => new DropTarget { typeAddr = addr };
            public static DropTarget AtProp(string gidOrType, string path)
            {
                if (gidOrType != null && gidOrType.StartsWith("type:", StringComparison.Ordinal))
                    return new DropTarget { typeAddr = gidOrType, prop = path };
                return new DropTarget { gid = gidOrType, prop = path };
            }
        }

        readonly VisualElement root;
        readonly Func<string, TreeNode> nodeLookup;
        readonly Func<IReadOnlyList<TreeNode>> allNodes;
        readonly Func<string, string> figmaKindOf;
        readonly Func<UnityTargetPane> targetPane;
        readonly Func<UnityInspectorPane> inspectorPane;
        readonly Func<Workspace> workspace;

        readonly Dictionary<string, bool?> ephemeralAccepts = new Dictionary<string, bool?>();
        VisualElement scopeVeil;

        public string ScopePendingNodeId { get; private set; }

        public event Action<string> LitKeyChanged;
        public event Action<List<object>> PairWriteRequested;
        public event Action<TreeNode, string, string> AddComponentTypeRequested;

        public DragAndScopeController(
            VisualElement root,
            Func<string, TreeNode> nodeLookup,
            Func<IReadOnlyList<TreeNode>> allNodes,
            Func<string, string> figmaKindOf,
            Func<UnityTargetPane> targetPane,
            Func<UnityInspectorPane> inspectorPane,
            Func<Workspace> workspace)
        {
            this.root = root;
            this.nodeLookup = nodeLookup;
            this.allNodes = allNodes;
            this.figmaKindOf = figmaKindOf;
            this.targetPane = targetPane;
            this.inspectorPane = inspectorPane;
            this.workspace = workspace;

            root.RegisterCallback<DragUpdatedEvent>(OnWindowDragUpdated, TrickleDown.TrickleDown);
            root.RegisterCallback<DragPerformEvent>(OnWindowDragPerform, TrickleDown.TrickleDown);
            root.RegisterCallback<DragExitedEvent>(_ => ClearDragFeedback(), TrickleDown.TrickleDown);
        }

        public void WireDropSurfaces(UnityTargetPane tp, UnityInspectorPane ip)
        {
            tp.Root.RegisterCallback<DragUpdatedEvent>(e => HandleTargetPaneDrag(e.target as VisualElement, e.mousePosition, e, false));
            tp.Root.RegisterCallback<DragPerformEvent>(e => HandleTargetPaneDrag(e.target as VisualElement, e.mousePosition, e, true));
            ip.Root.RegisterCallback<DragUpdatedEvent>(e => HandleInspectorDrag(e.target as VisualElement, e.mousePosition, e, false));
            ip.Root.RegisterCallback<DragPerformEvent>(e => HandleInspectorDrag(e.target as VisualElement, e.mousePosition, e, true));
        }

        public void CloseScope()
        {
            scopeVeil?.RemoveFromHierarchy();
            scopeVeil = null;
            ScopePendingNodeId = null;
            LitKeyChanged?.Invoke(null);
        }

        void OnWindowDragUpdated(DragUpdatedEvent e) => LightDrops();

        void OnWindowDragPerform(DragPerformEvent e) => ClearDragFeedback();

        void ClearDragFeedback()
        {
            ephemeralAccepts.Clear();
            var tp = targetPane();
            if (tp != null)
            {
                foreach (var row in tp.HierarchyRows()) { row.RemoveFromClassList("f2u-droplit"); row.RemoveFromClassList("f2u-dropdim"); }
                foreach (var row in tp.TypeRows()) { row.RemoveFromClassList("f2u-droplit"); row.RemoveFromClassList("f2u-dropdim"); }
            }
            var ip = inspectorPane();
            if (ip != null)
            {
                foreach (var pf in ip.PropertyFields())
                {
                    pf.parent.RemoveFromClassList("f2u-droplit");
                    pf.parent.RemoveFromClassList("f2u-dropdim");
                }
            }
        }

        void LightDrops()
        {
            var node = DragAndDrop.GetGenericData(FigmaDragHelper.NodeDrag) as string[];
            var leaf = DragAndDrop.GetGenericData(FigmaDragHelper.LeafDrag) as string[];
            var active = node != null || leaf != null;
            var n = active ? nodeLookup((leaf ?? node)[1]) : null;
            var wt = n != null ? EditorState.CurrentWriteTarget(workspace(), out _) : null;
            var have = wt != null
                ? new HashSet<string>(workspace().RowsAt(wt).Select(r =>
                    (r[0] as string ?? "") + "\v" + (r[1] as string ?? "") + "\v" + (r[2] as string ?? "") + "\v" + (r[3] as string ?? "")))
                : null;

            var tp = targetPane();
            if (tp != null)
            {
                foreach (var row in tp.HierarchyRows())
                {
                    var ok = false;
                    if (have != null && node != null && n != null && row.userData is GameObject go && go != null)
                    {
                        var t = DropTarget.AtObject(go, tp.HostAssetPath);
                        ok = Judge(PayloadKind.Node, n, null, t) == Verdict.Pair
                            && HasFreshScope(n, t, false, "", "", have);
                    }
                    row.EnableInClassList("f2u-droplit", ok);
                    row.EnableInClassList("f2u-dropdim", active && !ok);
                }
                foreach (var row in tp.TypeRows())
                {
                    var ok = false;
                    if (have != null && node != null && n != null && row.userData is string addr && !string.IsNullOrEmpty(addr))
                    {
                        var t = DropTarget.AtType(addr);
                        ok = Judge(PayloadKind.Node, n, null, t) == Verdict.Pair;
                    }
                    row.EnableInClassList("f2u-droplit", ok);
                    row.EnableInClassList("f2u-dropdim", active && !ok);
                }
            }

            var ip = inspectorPane();
            if (ip != null)
            {
                foreach (var pf in ip.PropertyFields())
                {
                    var ok = false;
                    if (have != null && n != null && pf.userData is string idOrType)
                    {
                        var t = DropTarget.AtProp(idOrType, pf.bindingPath);
                        ok = Judge(leaf != null ? PayloadKind.Leaf : PayloadKind.Node, n, leaf, t) == Verdict.Pair
                            && HasFreshScope(n, t, leaf != null, leaf != null ? leaf[2] : "", pf.bindingPath, have);
                    }
                    var row = pf.parent;
                    row.EnableInClassList("f2u-droplit", ok);
                    row.EnableInClassList("f2u-dropdim", active && !ok);
                }
            }
        }

        void HandleTargetPaneDrag(VisualElement hit, Vector2 mousePos, EventBase ev, bool perform)
        {
            var node = DragAndDrop.GetGenericData(FigmaDragHelper.NodeDrag) as string[];
            if (node == null) return;
            var n = nodeLookup(node[1]);
            if (n == null) return;

            var tp = targetPane();
            var hRow = FindAncestorWithClass(hit, "f2u-urow");
            if (hRow != null && hRow.userData is GameObject go)
            {
                var t = DropTarget.AtObject(go, tp.HostAssetPath);
                ApplyDropVerdict(PayloadKind.Node, n, null, t, mousePos, ev, perform);
                return;
            }

            var tRow = FindAncestorWithClass(hit, "f2u-trow");
            if (tRow != null && tRow.userData is string addr && !string.IsNullOrEmpty(addr))
            {
                var t = DropTarget.AtType(addr);
                ApplyDropVerdict(PayloadKind.Node, n, null, t, mousePos, ev, perform);
            }
        }

        void HandleInspectorDrag(VisualElement hit, Vector2 mousePos, EventBase ev, bool perform)
        {
            var node = DragAndDrop.GetGenericData(FigmaDragHelper.NodeDrag) as string[];
            var leaf = DragAndDrop.GetGenericData(FigmaDragHelper.LeafDrag) as string[];
            if (node == null && leaf == null) return;

            var n = nodeLookup((leaf ?? node)[1]);
            if (n == null) { DragAndDrop.visualMode = DragAndDropVisualMode.Rejected; ev.StopPropagation(); return; }

            var (idOrType, propPath) = PropertyAt(hit);
            if (idOrType == null)
            {
                DragAndDrop.visualMode = DragAndDropVisualMode.Rejected;
                ev.StopPropagation();
                return;
            }

            var t = DropTarget.AtProp(idOrType, propPath);
            ApplyDropVerdict(leaf != null ? PayloadKind.Leaf : PayloadKind.Node, n, leaf, t, mousePos, ev, perform);
        }

        void ApplyDropVerdict(PayloadKind p, TreeNode n, string[] leaf, DropTarget t, Vector2 at, EventBase ev, bool perform)
        {
            var v = Judge(p, n, leaf, t);
            if (v != Verdict.Pair)
            {
                DragAndDrop.visualMode = v == Verdict.Reject ? DragAndDropVisualMode.Rejected : DragAndDropVisualMode.None;
                ev.StopPropagation();
                return;
            }
            DragAndDrop.visualMode = DragAndDropVisualMode.Link;
            ev.StopPropagation();
            if (!perform) return;

            DragAndDrop.AcceptDrag();
            ClearDragFeedback();

            if (t.typeAddr != null && t.prop == null)
            {
                ChooseScope(n, at, key => AddComponentTypeRequested?.Invoke(n, key, t.typeAddr));
                return;
            }

            if (t.prop != null)
            {
                ChooseScope(n, at, key =>
                {
                    var targetAddr = ResolveTargetAddrForWrite(n, key, t);
                    if (targetAddr == null) return;
                    var field = leaf != null ? leaf[2] : "";
                    PairWriteRequested?.Invoke(new List<object> { key, field, targetAddr, t.prop });
                }, LegalScopes(n, t));
                return;
            }

            if (t.obj != null)
            {
                ChooseScope(n, at, key =>
                {
                    var i = n.names.IndexOf(key);
                    var own = i >= 0 && i < n.scopes.Count && Own(n.scopes[i]);
                    PairWriteRequested?.Invoke(new List<object> { key, "", own ? t.gid : t.assetGid, "" });
                }, LegalScopes(n, t));
            }
        }

        string ResolveTargetAddrForWrite(TreeNode n, string key, DropTarget t)
        {
            if (!string.IsNullOrEmpty(t.typeAddr)) return t.typeAddr;
            if (!Defines(n, key))
                return Apply.TypeAddr(Apply.Resolve(t.gid));
            return t.gid;
        }

        Verdict Judge(PayloadKind p, TreeNode n, string[] leaf, DropTarget t)
        {
            if (t.prop != null)
            {
                if (!AnyLegal(n, t)) return Verdict.Reject;
                var obj = !string.IsNullOrEmpty(t.typeAddr) ? ResolveEphemeralForAccepts(t.typeAddr) : Apply.Resolve(t.gid);
                if (p == PayloadKind.Leaf)
                    return Accepts(leaf[2], t.gid ?? t.typeAddr, obj, t.prop) == true ? Verdict.Pair : Verdict.Reject;
                return IsReference(obj, t.prop) ? Verdict.Pair : Verdict.Reject;
            }
            if (t.typeAddr != null)
                return p == PayloadKind.Node && t.typeAddr != "type:1" ? Verdict.Pair : Verdict.Reject;
            if (t.obj != null)
            {
                if (p == PayloadKind.Leaf) return Verdict.Reject;
                return Apply.Named(t.gid) && AnyLegal(n, t) ? Verdict.Pair : Verdict.Reject;
            }
            return Verdict.None;
        }

        Object ResolveEphemeralForAccepts(string typeAddr)
        {
            var tp = targetPane();
            return tp != null ? tp.JumpToTypeQuietCheck(typeAddr) : null;
        }

        bool? Accepts(string figmaPath, string targetKey, Object obj, string propPath)
        {
            if (obj == null) return false;
            var cacheKey = figmaPath + "|" + targetKey + "|" + propPath;
            if (!ephemeralAccepts.TryGetValue(cacheKey, out var ok))
                ephemeralAccepts[cacheKey] = ok = Land.Accepts(string.IsNullOrEmpty(figmaPath) ? null : figmaKindOf(figmaPath), obj, propPath);
            return ok;
        }

        static bool IsReference(Object o, string path) =>
            o != null && path != null && new SerializedObject(o).FindProperty(path)?.propertyType == SerializedPropertyType.ObjectReference;

        static (string idOrType, string path) PropertyAt(VisualElement e)
        {
            string part = null;
            for (var x = e; x != null; x = x.parent)
            {
                if (part == null && x is BaseField<float> f && x.parent?.parent != null && x.parent.parent.GetType().Name.StartsWith("Vector", StringComparison.Ordinal))
                    part = f.label?.ToLowerInvariant();
                if (x is PropertyField pf && pf.userData is string idOrType)
                    return (idOrType, part != null && part.Length == 1 && "xyzw".Contains(part) ? pf.bindingPath + "." + part : pf.bindingPath);
            }
            return (null, null);
        }

        static VisualElement FindAncestorWithClass(VisualElement el, string cls)
        {
            for (var x = el; x != null; x = x.parent)
                if (x.ClassListContains(cls)) return x;
            return null;
        }

        public void ChooseScope(TreeNode n, Vector2 at, Action<string> write, Func<int, bool> legal = null)
        {
            if (n == null || n.names.Count == 0) return;
            var levels = Enumerable.Range(0, n.names.Count).Where(i => legal == null || legal(i)).ToList();
            if ((n.type == "SYMBOL" || n.type == "COMPONENT") && levels.Any(i => i < n.scopes.Count && n.scopes[i] == "component"))
                levels.RemoveAll(i => i >= n.scopes.Count || Own(n.scopes[i]));
            if (levels.Count == 0) return;

            CloseScope();
            ScopePendingNodeId = n.id;

            var veil = new VisualElement { focusable = true };
            veil.AddToClassList("f2u-veil");
            veil.RegisterCallback<PointerDownEvent>(e => { if (e.target == veil) CloseScope(); });
            veil.RegisterCallback<DetachFromPanelEvent>(_ => { if (scopeVeil == veil) CloseScope(); });

            var box = new VisualElement();
            box.AddToClassList("f2u-scopes");
            veil.Add(box);

            var local = root.WorldToLocal(at);
            box.style.left = local.x;
            box.style.top = local.y;
            box.RegisterCallback<GeometryChangedEvent>(_ =>
            {
                var r = root.contentRect;
                if (float.IsNaN(r.width) || float.IsNaN(box.layout.width)) return;
                box.style.left = Mathf.Clamp(local.x, r.xMin, Mathf.Max(r.xMin, r.xMax - box.layout.width));
                box.style.top = Mathf.Clamp(local.y, r.yMin, Mathf.Max(r.yMin, r.yMax - box.layout.height));
            });

            var nodes = allNodes();
            var order = levels
                .Select(i => (
                    key: n.names[i],
                    component: i < n.scopes.Count && n.scopes[i] == "component",
                    type: i < n.scopes.Count && n.scopes[i] == "type",
                    count: nodes.Count(x => x.names.Contains(n.names[i]))))
                .OrderBy(c => c.count)
                .ToList();

            foreach (var c in order)
            {
                var key = c.key;
                var chip = new Button(() => { CloseScope(); write(key); })
                {
                    tooltip = c.component ? ComponentOf(nodes, key) : c.type ? key : n.name,
                };
                chip.AddToClassList("f2u-scope");
                chip.Add(NativeUi.Icon(c.component ? "Prefab Icon" : c.type ? "FilterByType" : "GameObject Icon"));
                chip.Add(new Label(c.count.ToString()));
                chip.RegisterCallback<PointerEnterEvent>(_ => LitKeyChanged?.Invoke(key));
                chip.RegisterCallback<PointerLeaveEvent>(_ => LitKeyChanged?.Invoke(null));
                box.Add(chip);
            }

            veil.RegisterCallback<KeyDownEvent>(e =>
            {
                if (e.keyCode == KeyCode.Escape) { CloseScope(); e.StopPropagation(); }
            });

            root.Add(veil);
            scopeVeil = veil;
            veil.Focus();
        }

        static bool Own(string scope) => scope == "own" || scope == "only";

        bool InPlacement(TreeNode n)
        {
            for (var a = n; a != null; a = a.parent != null ? nodeLookup(a.parent) : null)
                if (a.type == "INSTANCE") return true;
            return false;
        }

        bool Defines(TreeNode n, string key)
        {
            var i = n != null ? n.names.IndexOf(key) : -1;
            var scope = i >= 0 && i < n.scopes.Count ? n.scopes[i] : "own";
            return Own(scope) || (scope == "component" && !InPlacement(n));
        }

        Func<int, bool> LegalScopes(TreeNode n, DropTarget t)
        {
            var whole = t.prop == null;
            var prefab = PrefabGuid(t.assetGid ?? t.gid);
            var restrict = prefab != null && InPlacement(n)
                && !(n.unity != null && n.unity.StartsWith("GlobalObjectId_V1-1-" + prefab + "-", StringComparison.Ordinal));
            return i =>
            {
                var own = i < n.scopes.Count && Own(n.scopes[i]);
                if (restrict && own) return false;
                if (whole && !own && t.assetGid == null) return false;
                return true;
            };
        }

        bool AnyLegal(TreeNode n, DropTarget t) => Enumerable.Range(0, n.names.Count).Any(LegalScopes(n, t));

        bool HasFreshScope(TreeNode nn, DropTarget t, bool leaf, string field, string prop, HashSet<string> have)
        {
            var legal = LegalScopes(nn, t);
            for (var i = 0; i < nn.names.Count; i++)
            {
                if (!legal(i)) continue;
                string g;
                if (!string.IsNullOrEmpty(t.typeAddr))
                {
                    g = t.typeAddr;
                }
                else if (t.prop == null)
                {
                    g = i < nn.scopes.Count && Own(nn.scopes[i]) ? t.gid : t.assetGid;
                }
                else
                {
                    g = leaf && !Defines(nn, nn.names[i]) ? Apply.TypeAddr(Apply.Resolve(t.gid)) : t.gid;
                }
                if (g != null && !have.Contains(nn.names[i] + "\v" + field + "\v" + g + "\v" + prop)) return true;
            }
            return false;
        }

        static string PrefabGuid(string gid)
        {
            if (gid == null || !gid.StartsWith("GlobalObjectId_V1-1-", StringComparison.Ordinal)) return null;
            var parts = gid.Split('-');
            if (parts.Length != 5) return null;
            var path = AssetDatabase.GUIDToAssetPath(parts[2]);
            return path != null && path.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase) ? parts[2] : null;
        }

        static string ComponentOf(IReadOnlyList<TreeNode> nodes, string key)
        {
            var token = key.Split('/')[0];
            for (var i = 0; i < nodes.Count; i++)
                if (nodes[i].names.Contains(token)) return nodes[i].name;
            return token;
        }
    }
}
