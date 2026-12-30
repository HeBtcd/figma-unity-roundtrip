using System;
using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEngine;
using UnityEngine.UI;
using Object = UnityEngine.Object;

namespace F2U
{
    sealed partial class RoundtripActions
    {
        static string LinkProperty(string field)
        {
            switch (field)
            {
                case "targetGraphic": return "m_TargetGraphic";
                case "selectOnUp":
                case "selectOnDown":
                case "selectOnLeft":
                case "selectOnRight": return "m_Navigation.m_S" + field.Substring(1);
                default: return null;
            }
        }

        // Resolve both ends from the declaring scope. Only absence in the design
        // can mean null. Ambiguous roles and pending Unity bindings must defer.
        static IEnumerable<(string owner, string path, string target)> DesignLinkBindings(List<object> nodes)
        {
            var children = nodes.ToLookup(n => (n.At("parent").Str(), n.At("role").Str()));
            object Walk(object scope, string path, out bool missing)
            {
                missing = false;
                foreach (var role in path.Split('/'))
                {
                    var parent = scope.At("id").Str();
                    if (string.IsNullOrEmpty(parent) || role.Length == 0) return null;
                    var matches = children[(parent, role)];
                    scope = matches.FirstOrDefault();
                    if (scope == null) { missing = true; return null; }
                    if (matches.Skip(1).Any()) return null;
                }
                return scope;
            }

            foreach (var scope in nodes)
            {
                var fields = scope.At("uiLinks").Obj();
                if (fields == null) continue;
                foreach (var pair in fields)
                {
                    var dot = pair.Key.LastIndexOf('.');
                    var path = LinkProperty(pair.Key.Substring(dot + 1));
                    var value = pair.Value.Str();
                    if (path == null || string.IsNullOrEmpty(value)) continue;
                    var owner = dot < 0 ? scope : Walk(scope, pair.Key.Substring(0, dot), out _);
                    var gid = owner.At("unity").Str();
                    if (string.IsNullOrEmpty(gid)) continue;
                    var optional = value.EndsWith("?", StringComparison.Ordinal);
                    var target = Walk(scope, optional ? value.Substring(0, value.Length - 1) : value, out var missing);
                    var dest = target.At("unity").Str();
                    if (!string.IsNullOrEmpty(dest)) yield return (gid, path, dest);
                    else if (optional && missing) yield return (gid, path, null);
                }
            }
        }

        static IEnumerable<(Component owner, string path, Component target)> DesignLinks(
            Dictionary<string, object> answer, Dictionary<string, Object> resolved)
        {
            var bindings = DesignLinkBindings(answer.At("designNodes").Arr()).ToList();
            if (bindings.Count == 0) yield break;
            var extra = Apply.ResolveAll(bindings.SelectMany(b => new[] { b.owner, b.target })
                .Where(gid => gid != null && !resolved.ContainsKey(gid)));
            GameObject Member(string gid)
            {
                if (!resolved.TryGetValue(gid, out var obj)) extra.TryGetValue(gid, out obj);
                if (obj == null) return null;
                return obj is Component part ? part.gameObject : obj as GameObject;
            }

            foreach (var group in bindings.GroupBy(b => (b.owner, b.path)))
            {
                var (gid, path, dest) = group.First();
                if (group.Any(b => b.target != dest)) continue;
                var go = Member(gid);
                if (go == null) continue;
                var owner = go.GetComponent<Selectable>();
                if (owner == null || Apply.Driven(owner, path)) continue;
                if (EditorUtility.IsPersistent(owner) &&
                    AssetDatabase.GetAssetPath(owner).StartsWith("Packages/", StringComparison.Ordinal)) continue;
                Component target = null;
                if (dest != null)
                {
                    var other = Member(dest);
                    if (other == null || other.scene != go.scene) continue;
                    if (EditorUtility.IsPersistent(owner) && other.transform.root != go.transform.root) continue;
                    target = other.GetComponent(path == "m_TargetGraphic" ? typeof(Graphic) : typeof(Selectable));
                    if (target == null) continue;
                }
                yield return (owner, path, target);
            }
        }

        static IEnumerable<(Component owner, string path)> MissingOptionalLinks(
            Dictionary<string, object> answer, Dictionary<string, Object> resolved) =>
            DesignLinks(answer, resolved).Where(link => link.target == null).Select(link => (link.owner, link.path));

        // Source identity alone is insufficient when two instances share one prefab.
        static bool InheritedLink(Component owner, string path, Component target)
        {
            var source = PrefabUtility.GetCorrespondingObjectFromSource(owner);
            if (source == null) return false;
            using (var so = new SerializedObject(source))
            {
                var property = so.FindProperty(path);
                if (property == null) return false;
                if (target == null) return property.objectReferenceValue == null && property.objectReferenceInstanceIDValue == 0;
                if (property.objectReferenceValue == null) return false;
                var asset = AssetDatabase.GetAssetPath(source);
                if (string.IsNullOrEmpty(asset)) return false;
                // A nested target can have a different nearest prefab. Compare
                // both members in the same source asset and instance subtree.
                var root = source.transform.root.gameObject;
                for (var t = owner.transform; t != null; t = t.parent)
                {
                    if (PrefabUtility.GetCorrespondingObjectFromSourceAtPath(t.gameObject, asset) != root) continue;
                    return target.transform.IsChildOf(t) &&
                        PrefabUtility.GetCorrespondingObjectFromSourceAtPath(target, asset) == property.objectReferenceValue;
                }
                return false;
            }
        }

        const string NavigationModePath = "m_Navigation.m_Mode";

        static bool IsNavigationLink(string path) =>
            path != null && path.StartsWith("m_Navigation.m_SelectOn", StringComparison.Ordinal);

        static int PrefabDepth(Object o)
        {
            var depth = 0;
            for (var s = PrefabUtility.GetCorrespondingObjectFromSource(o); s != null; s = PrefabUtility.GetCorrespondingObjectFromSource(s))
                depth++;
            return depth;
        }

        static bool InheritedEnum(Component owner, string path, int value)
        {
            var source = PrefabUtility.GetCorrespondingObjectFromSource(owner);
            if (source == null) return false;
            using (var so = new SerializedObject(source))
            {
                var property = so.FindProperty(path);
                return property != null && property.propertyType == SerializedPropertyType.Enum && property.intValue == value;
            }
        }

        static bool ActiveUnder(Transform node, Transform root)
        {
            for (var t = node; t != root; t = t.parent)
                if (t == null || !t.gameObject.activeSelf) return false;
            return true;
        }

        static bool HasRaycastHitArea(Selectable owner)
        {
            var root = owner.transform;
            foreach (var g in owner.GetComponentsInChildren<Graphic>(true))
                if (g != null && g.enabled && g.raycastTarget && ActiveUnder(g.transform, root))
                    return true;
            return false;
        }

        static int ApplyDesignLinks(Dictionary<string, object> answer, Dictionary<string, Object> resolved, bool useUndo, Action<string> warn = null)
        {
            var writes = new List<(Object target, List<(string key, string val, Object obj)> entries, List<string> arrayPrefixes)>();
            var clears = new List<(Object target, string path)>();
            var linkOwners = new HashSet<Selectable>();
            var explicitNavOwners = new HashSet<Selectable>();
            int changed = 0;
            foreach (var (owner, path, target) in DesignLinks(answer, resolved))
            {
                var selectable = owner as Selectable;
                if (selectable != null) linkOwners.Add(selectable);
                using (var so = new SerializedObject(owner))
                {
                    var p = so.FindProperty(path);
                    if (p == null || p.propertyType != SerializedPropertyType.ObjectReference) continue;
                    var same = p.objectReferenceValue == target && (target != null || p.objectReferenceInstanceIDValue == 0);
                    var inherited = InheritedLink(owner, path, target);
                    var overridden = Apply.IsOverridden(owner, path);
                    if (inherited && overridden) clears.Add((owner, path));
                    if (selectable != null && IsNavigationLink(path) && !Apply.Driven(owner, NavigationModePath))
                        explicitNavOwners.Add(selectable);
                    if (same) continue;
                    p.objectReferenceValue = target;
                    if (!inherited && EditorUtility.IsPersistent(owner) && PrefabUtility.IsPartOfPrefabInstance(owner)
                        && TryOverrideEntries(p, out var entries, out var prefixes))
                        writes.Add((owner, entries, prefixes));
                    if (useUndo) so.ApplyModifiedProperties();
                    else so.ApplyModifiedPropertiesWithoutUndo();
                    if (inherited && !overridden && Apply.IsOverridden(owner, path)) clears.Add((owner, path));
                    changed++;
                }
            }
            const int explicitMode = (int)Navigation.Mode.Explicit;
            foreach (var owner in explicitNavOwners.OrderBy(PrefabDepth))
            {
                using (var so = new SerializedObject(owner))
                {
                    var p = so.FindProperty(NavigationModePath);
                    if (p == null || p.propertyType != SerializedPropertyType.Enum) continue;
                    var same = p.intValue == explicitMode;
                    var inherited = InheritedEnum(owner, NavigationModePath, explicitMode);
                    var overridden = Apply.IsOverridden(owner, NavigationModePath);
                    if (inherited && overridden) clears.Add((owner, NavigationModePath));
                    if (same) continue;
                    p.intValue = explicitMode;
                    if (!inherited && EditorUtility.IsPersistent(owner) && PrefabUtility.IsPartOfPrefabInstance(owner)
                        && TryOverrideEntries(p, out var entries, out var prefixes))
                        writes.Add((owner, entries, prefixes));
                    if (useUndo) so.ApplyModifiedProperties();
                    else so.ApplyModifiedPropertiesWithoutUndo();
                    if (inherited && !overridden && Apply.IsOverridden(owner, NavigationModePath)) clears.Add((owner, NavigationModePath));
                    changed++;
                }
            }
            ApplyOverrides(writes);
            RevertOverrides(clears);
            if (warn != null)
            {
                foreach (var owner in linkOwners)
                {
                    if (owner == null || owner.targetGraphic != null || HasRaycastHitArea(owner)) continue;
                    var at = AnimationUtility.CalculateTransformPath(owner.transform, null);
                    warn($"Selectable '{at}' has no targetGraphic and no active raycastable Graphic on itself or its descendants; mouse/pointer input has no raycast hit area.");
                }
            }
            return changed + clears.Count;
        }
    }
}
