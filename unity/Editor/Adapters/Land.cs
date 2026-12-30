using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using Object = UnityEngine.Object;

namespace F2U
{
    static class Land
    {
        static readonly Dictionary<string, string> Placed = new Dictionary<string, string>
        {
            ["m_AnchoredPosition.x"] = "px.left",
            ["m_AnchoredPosition.y"] = "px.top",
            ["m_SizeDelta.x"] = "px.width",
            ["m_SizeDelta.y"] = "px.height",
            ["m_LocalRotation"] = "rotation",
            ["m_LocalScale.x"] = "rotation",
            ["m_LocalEulerAnglesHint.z"] = "rotation",
        };

        static readonly HashSet<string> Numbers = new HashSet<string> { "bool", "unit01", "unit", "px.left", "px.top", "px.width", "px.height", "px.font", "any" };

        public static bool? Accepts(string kind, Object o, string path)
        {
            if (o == null || string.IsNullOrEmpty(path)) return null;
            using (var so = new SerializedObject(o))
                return AcceptsProperty(kind, o, path, so.FindProperty(path));
        }

        internal static bool? AcceptsProperty(string kind, Object o, string path, SerializedProperty p)
        {
            if (p == null) return null;
            if (o is Transform && Placed.TryGetValue(path, out var placed)) return kind == placed && (path.StartsWith("m_Local") || o is RectTransform);
            var companion = RoundtripCompanions.Accepts(kind, o, path, p);
            if (companion.HasValue) return companion.Value;
            if (kind == null) return p.propertyType == SerializedPropertyType.ObjectReference;
            switch (p.propertyType)
            {
                case SerializedPropertyType.Boolean: return kind == "bool" || kind == "any";
                case SerializedPropertyType.Float:
                case SerializedPropertyType.Integer: return Numbers.Contains(kind);
                case SerializedPropertyType.Enum: return kind == "string" || kind == "any" || Numbers.Contains(kind);
                case SerializedPropertyType.String: return kind == "string" || kind == "text.figma" || kind == "any";
                case SerializedPropertyType.Color: return kind == "paints";
                case SerializedPropertyType.ObjectReference: return kind == "font.name" || kind == "ref.component";
                case SerializedPropertyType.Vector2:
                case SerializedPropertyType.Vector3:
                case SerializedPropertyType.Vector4:
                case SerializedPropertyType.Rect:
                case SerializedPropertyType.Vector2Int:
                case SerializedPropertyType.Vector3Int:
                case SerializedPropertyType.RectInt:
                    return kind == "any";
            }
            return false;
        }

        public sealed class LandedResolution : LeafResolution
        {
            public Object target;
            public SerializedProperty value;
            public bool clear;
            public override bool Landed => value != null;
        }

        internal static void InspectFields(List<Field> fields, Func<string, string> kindOf, Dictionary<string, object> facts)
        {
            var leaves = fields.SelectMany(f => f.pairs).ToList();
            if (leaves.Count == 0) return;
            var resolved = Apply.ResolveAll(leaves.Select(l => l.Unity));
            using var scratch = new Scratch();
            Materialize(leaves, kindOf, resolved, scratch, facts, inspect: true);
        }

        public static HashSet<Leaf> Materialize(List<Leaf> leaves, Func<string, string> kindOf, Dictionary<string, Object> resolved, Scratch scratch, Dictionary<string, object> factsByNode = null, bool inspect = false)
        {
            var placed = Facts(leaves, kindOf, resolved, scratch);
            foreach (var l in leaves)
            {
                IReadOnlyDictionary<string, object> nodeFacts = null;
                if (factsByNode != null && l.at != null && factsByNode.TryGetValue(l.at, out var raw))
                    nodeFacts = raw as IReadOnlyDictionary<string, object>;
                l.resolution = Resolve(l, kindOf, resolved, scratch, nodeFacts, inspect);
            }
            return placed;
        }

        static LandedResolution Resolve(Leaf l, Func<string, string> kindOf, Dictionary<string, Object> resolved, Scratch scratch, IReadOnlyDictionary<string, object> nodeFacts, bool inspect)
        {
            var u = l.Unity;
            if (u == null)
                return new LandedResolution { fault = LeafFault.DeadTarget, detail = "leaf has no unity target" };
            if (u.StartsWith("type:", StringComparison.Ordinal))
                return new LandedResolution { typeRule = true };
            if (Apply.DeadGid(u))
                return new LandedResolution { fault = LeafFault.DeadTarget, detail = "target object id is dead" };
            if (!resolved.TryGetValue(u, out var o) || o == null)
                return new LandedResolution { fault = LeafFault.DeadTarget, detail = "target object does not exist" };
            if (l.clear)
            {
                if (RoundtripCompanions.IsLocked(o, l.Property, nodeFacts, out var reason))
                    return new LandedResolution { target = o, driven = true, drivenReason = reason };
                var cp = scratch.ReadProperty(o, l.Property);
                if (cp == null) return new LandedResolution { target = o, fault = LeafFault.NoPath, detail = $"property '{l.Property}' not found on {o.GetType().Name}" };
                if (!PrefabUtility.IsPartOfPrefabInstance(o)) return new LandedResolution { target = o, fault = LeafFault.Domain, detail = "the value is cleared, but the object is not part of a prefab instance and has nothing to take" };
                return new LandedResolution { target = o, value = cp, clear = true, matches = !Apply.IsOverridden(o, l.Property) };
            }
            LandedResolution r;
            if (inspect && RoundtripCompanions.Binding(o, l.FieldPath, l.Property) != null)
            {
                r = scratch.ReadProperty(o, l.Property) == null
                    ? new LandedResolution { fault = LeafFault.NoPath, detail = $"property '{l.Property}' not found on {o.GetType().Name}" }
                    : new LandedResolution();
            }
            else r = One(l, kindOf(l.FieldPath), o, scratch);
            r.target = o;
            if (!r.Broken && RoundtripCompanions.IsLocked(o, l.Property, nodeFacts, out var lockReason))
            {
                r.driven = true;
                r.drivenReason = lockReason;
            }
            return r;
        }

        static readonly HashSet<string> LayoutPaths = new HashSet<string>
        {
            "m_AnchorMin.x", "m_AnchorMin.y", "m_AnchorMax.x", "m_AnchorMax.y",
            "m_Pivot.x", "m_Pivot.y", "m_SizeDelta.x", "m_SizeDelta.y",
            "m_AnchoredPosition.x", "m_AnchoredPosition.y",
        };

        static bool IsLayoutField(string field, string property) =>
            LayoutPaths.Contains(property ?? "") &&
            field == "layout." + char.ToLowerInvariant(property[2]) + property.Substring(3);

        static LandedResolution One(Leaf l, string kind, Object o, Scratch scratch)
        {
            var type = o.GetType().Name;
            var curProp = scratch.ReadProperty(o, l.Property);
            if (IsLayoutField(l.FieldPath, l.Property))
            {
                if (curProp == null)
                    return new LandedResolution { fault = LeafFault.NoPath, detail = $"property '{l.Property}' not found on {type}" };
                if (!(o is RectTransform) || curProp.propertyType != SerializedPropertyType.Float)
                    return new LandedResolution { fault = LeafFault.Domain, detail = $"layout property '{l.Property}' does not fit {type}" };
                if (!(l.value is double d) || double.IsNaN(d) || Math.Abs(d) > float.MaxValue)
                    return new LandedResolution { fault = LeafFault.Value, detail = ValueDetail("figma") };
                var lp = scratch.WorkProperty(o, l.Property);
                if (lp == null || lp.propertyType != SerializedPropertyType.Float)
                    return new LandedResolution { fault = LeafFault.NoPath, detail = $"property '{l.Property}' not found on {type}" };
                lp.floatValue = (float)d;
                var layoutMatches = curProp != null && SerializedProperty.DataEquals(curProp, lp);
                return new LandedResolution { value = lp, matches = layoutMatches };
            }
            var ok = l.mediated!=null && RoundtripCompanions.Binding(o,l.FieldPath,l.Property)?.WriteGroup!=null ? true : AcceptsProperty(kind, o, l.Property, curProp);
            if (ok == null)
                return new LandedResolution { fault = LeafFault.NoPath, detail = $"property '{l.Property}' not found on {type}" };
            if (ok == false)
                return new LandedResolution { fault = LeafFault.Domain, detail = $"figma kind '{kind ?? "ref"}' does not fit {type}.{l.Property}" };
            // A field declaration can already point to a template member before
            // an instance exists. Validate the destination without inventing a value.
            if (l.declarationOnly) return new LandedResolution();
            SerializedProperty p;
            if (o is Transform t && Placed.ContainsKey(l.Property))
                p = scratch.Placed(t).FindProperty(l.Property);
            else
            {
                p = scratch.WorkProperty(o, l.Property);
                var why = l.mediated == null ? Into(o, l.Property, p, kind, l.value, l.frame) :
                    PairValueExecution.Assign(p, l.mediated) ? null : "figma";
                if (why != null)
                    return new LandedResolution { fault = LeafFault.Value, detail = ValueDetail(why) };
            }
            var matches = curProp != null && p != null && SerializedProperty.DataEquals(curProp, p);
            // Prefabs may store -0 where placement computes +0 (or vice
            // versa). Unity can compare those bit patterns as different but
            // serializes the same value on write. Keep every nonzero delta.
            if (!matches && o is Transform && Placed.ContainsKey(l.Property) && curProp != null && p != null)
            {
                if (p.propertyType == SerializedPropertyType.Float)
                    matches = curProp.floatValue == p.floatValue;
                else if (p.propertyType == SerializedPropertyType.Quaternion)
                {
                    var a = curProp.quaternionValue;
                    var b = p.quaternionValue;
                    matches = a.x == b.x && a.y == b.y && a.z == b.z && a.w == b.w;
                }
            }
            return new LandedResolution { value = p, matches = matches };
        }

        static string ValueDetail(string why)
        {
            if (why == "figma") return "figma value type does not fit the property";
            if (why != null && why.StartsWith("image:", StringComparison.Ordinal)) return "no sprite bound for image " + why.Substring(6);
            if (why != null && why.StartsWith("mirror: ", StringComparison.Ordinal)) return "figma value does not have the mirror field's shape: " + why.Substring(8);
            return "value cannot be written to this property";
        }

        public static bool VisibleFault(Leaf l)
        {
            var r = l?.resolution;
            if (r == null || !r.Broken) return false;
            if (r.fault == LeafFault.Domain && IsTemplateRow(l)) return false;
            return true;
        }

        public static bool IsTemplateRow(Leaf l) =>
            ((l.declared ?? l.pair)?[2] as string)?.StartsWith("type:", StringComparison.Ordinal) == true;

        static string Into(Object target, string path, SerializedProperty p, string kind, object v, FrameBox frame = null)
        {
            Vector2? parentSize = frame?.parent != null && frame.parent.Count == 2 ? new Vector2(F(frame.parent[0]), F(frame.parent[1])) : (Vector2?)null;
            Vector2? selfSize = frame?.self != null && frame.self.Count == 2 ? new Vector2(F(frame.self[0]), F(frame.self[1])) : (Vector2?)null;
            if (RoundtripCompanions.TryConvert(kind, v, target, path, p, parentSize, selfSize, out var companionReason))
                return null;
            if (companionReason != null)
                return companionReason;

            if (kind == null)
                return Apply.Write(p, v) ? null : "unity";

            if (kind == "string" || kind == "text.figma")
            {
                if (p.propertyType != SerializedPropertyType.String && p.propertyType != SerializedPropertyType.Enum) return "unity";
                if (p.propertyType == SerializedPropertyType.String)
                {
                    p.stringValue = v as string ?? v.At("characters").Str() ?? v.At("text").Str() ?? "";
                    return null;
                }
            }

            if (kind == "paints" && p.propertyType == SerializedPropertyType.Color)
            {
                if (!PaintFacts.TryExtract(v, out var isNone, out var c, out var img, out _, out _) || img != null)
                    return "figma";
                p.colorValue = isNone ? new Color(1f, 1f, 1f, 0f) : c;
                return null;
            }

            switch (p.propertyType)
            {
                case SerializedPropertyType.Boolean:
                    if (!(v is bool b)) return "figma";
                    p.boolValue = b;
                    return null;
                case SerializedPropertyType.Float:
                case SerializedPropertyType.Integer:
                    if (!(v is double) && !(v is bool)) return "figma";
                    return Apply.Write(p, v) ? null : "unity";
                case SerializedPropertyType.Enum:
                {
                    if (v is string es)
                    {
                        var names = p.enumNames;
                        var idx = Array.IndexOf(names, es);
                        if (idx < 0)
                        {
                            for (var i = 0; i < names.Length; i++)
                                if (string.Equals(names[i], es, StringComparison.OrdinalIgnoreCase)) { idx = i; break; }
                        }
                        if (idx >= 0) { p.enumValueIndex = idx; return null; }
                        if (int.TryParse(es, NumberStyles.Integer, CultureInfo.InvariantCulture, out var iv)) { p.intValue = iv; return null; }
                        return "figma";
                    }
                    if (v is double ed && !double.IsNaN(ed) && !double.IsInfinity(ed))
                    {
                        p.intValue = (int)Math.Round(ed);
                        return null;
                    }
                    return "figma";
                }
                case SerializedPropertyType.String:
                    if (!(v is string)) return "figma";
                    p.stringValue = (string)v;
                    return null;
                case SerializedPropertyType.Vector2:
                    if (v is Dictionary<string, object>) return Apply.Write(p, v) ? null : "unity";
                    if (v is List<object> a2 && TryArr(a2, 2, out var f2)) { p.vector2Value = new Vector2(f2[0], f2[1]); return null; }
                    return "figma";
                case SerializedPropertyType.Vector3:
                    if (v is Dictionary<string, object>) return Apply.Write(p, v) ? null : "unity";
                    if (v is List<object> a3 && TryArr(a3, 3, out var f3)) { p.vector3Value = new Vector3(f3[0], f3[1], f3[2]); return null; }
                    return "figma";
                case SerializedPropertyType.Vector4:
                    if (v is Dictionary<string, object>) return Apply.Write(p, v) ? null : "unity";
                    if (v is List<object> a4 && TryArr(a4, 4, out var f4)) { p.vector4Value = new Vector4(f4[0], f4[1], f4[2], f4[3]); return null; }
                    return "figma";
                case SerializedPropertyType.Rect:
                    if (v is Dictionary<string, object>) return Apply.Write(p, v) ? null : "unity";
                    if (v is List<object> r4 && TryArr(r4, 4, out var rf4)) { p.rectValue = new Rect(rf4[0], rf4[1], rf4[2], rf4[3]); return null; }
                    return "figma";
                case SerializedPropertyType.Vector2Int:
                    if (v is Dictionary<string, object>) return Apply.Write(p, v) ? null : "unity";
                    if (v is List<object> ia2 && TryArr(ia2, 2, out var if2)) { p.vector2IntValue = new Vector2Int(Mathf.RoundToInt(if2[0]), Mathf.RoundToInt(if2[1])); return null; }
                    return "figma";
                case SerializedPropertyType.Vector3Int:
                    if (v is Dictionary<string, object>) return Apply.Write(p, v) ? null : "unity";
                    if (v is List<object> ia3 && TryArr(ia3, 3, out var if3)) { p.vector3IntValue = new Vector3Int(Mathf.RoundToInt(if3[0]), Mathf.RoundToInt(if3[1]), Mathf.RoundToInt(if3[2])); return null; }
                    return "figma";
                case SerializedPropertyType.RectInt:
                    if (v is Dictionary<string, object>) return Apply.Write(p, v) ? null : "unity";
                    if (v is List<object> ir4 && TryArr(ir4, 4, out var irf4)) { p.rectIntValue = new RectInt(Mathf.RoundToInt(irf4[0]), Mathf.RoundToInt(irf4[1]), Mathf.RoundToInt(irf4[2]), Mathf.RoundToInt(irf4[3])); return null; }
                    return "figma";
                case SerializedPropertyType.ObjectReference:
                    return v.At("$ref") != null && Apply.Write(p, v) ? null : "unity";
            }
            return "unity";
        }

        static bool TryArr(List<object> arr, int count, out float[] vals)
        {
            vals = null;
            if (arr == null || arr.Count != count) return false;
            vals = new float[count];
            for (var i = 0; i < count; i++)
            {
                if (!(arr[i] is double d) || double.IsNaN(d) || double.IsInfinity(d)) return false;
                vals[i] = (float)d;
            }
            return true;
        }

        static float F(object v) => v is double d ? (float)d : 0;

        public class Scratch : IDisposable
        {
            static UnityEngine.SceneManagement.Scene sharedScene;
            static RectTransform sharedParent, sharedRect;
            static Transform sharedPlain;
            static bool hooksRegistered;

            readonly Dictionary<Transform, Dictionary<string, object>> facts = new Dictionary<Transform, Dictionary<string, object>>();
            readonly Dictionary<Transform, SerializedObject> done = new Dictionary<Transform, SerializedObject>();
            readonly List<GameObject> tempCopies = new List<GameObject>();
            readonly Dictionary<Object, SerializedObject> readPool = new Dictionary<Object, SerializedObject>();
            readonly Dictionary<Object, (SerializedObject so, HashSet<string> usedPaths)> workPool =
                new Dictionary<Object, (SerializedObject, HashSet<string>)>();
            readonly List<SerializedObject> extraWork = new List<SerializedObject>();

            readonly Dictionary<Transform, (Vector2? parent, Vector2? self)> frames =
                new Dictionary<Transform, (Vector2? parent, Vector2? self)>();

            static void RegisterHooks()
            {
                if (hooksRegistered) return;
                hooksRegistered = true;
                AssemblyReloadEvents.beforeAssemblyReload -= CleanupSharedScene;
                AssemblyReloadEvents.beforeAssemblyReload += CleanupSharedScene;
                EditorApplication.quitting -= CleanupSharedScene;
                EditorApplication.quitting += CleanupSharedScene;
            }

            static void CleanupSharedScene()
            {
                if (sharedRect != null) Object.DestroyImmediate(sharedRect.gameObject);
                if (sharedPlain != null) Object.DestroyImmediate(sharedPlain.gameObject);
                if (sharedParent != null) Object.DestroyImmediate(sharedParent.gameObject);
                sharedRect = null;
                sharedPlain = null;
                sharedParent = null;
                if (sharedScene.IsValid())
                {
                    EditorSceneManager.ClosePreviewScene(sharedScene);
                    sharedScene = default;
                }
            }

            public SerializedProperty ReadProperty(Object o, string path)
            {
                if (o == null || string.IsNullOrEmpty(path)) return null;
                if (!readPool.TryGetValue(o, out var so))
                    readPool[o] = so = new SerializedObject(o);
                return so.FindProperty(path);
            }

            public SerializedProperty WorkProperty(Object o, string path)
            {
                if (o == null || string.IsNullOrEmpty(path)) return null;
                if (!workPool.TryGetValue(o, out var entry))
                {
                    entry = (new SerializedObject(o), new HashSet<string>(StringComparer.Ordinal));
                    workPool[o] = entry;
                }
                if (entry.usedPaths.Add(path))
                    return entry.so.FindProperty(path);
                var extra = new SerializedObject(o);
                extraWork.Add(extra);
                return extra.FindProperty(path);
            }

            public void Fact(Transform t, string property, object value, List<object> box, FrameBox frame = null)
            {
                if (!facts.TryGetValue(t, out var f)) facts[t] = f = new Dictionary<string, object>();
                f[property] = value;
                var p = Vec2(frame?.parent) ?? Vec2(box);
                var s = Vec2(frame?.self);
                if (p != null || s != null)
                {
                    frames.TryGetValue(t, out var cur);
                    frames[t] = (p ?? cur.parent, s ?? cur.self);
                }
            }

            static Vector2? Vec2(List<object> v) => v != null && v.Count == 2 ? new Vector2(F(v[0]), F(v[1])) : (Vector2?)null;

            public IEnumerable<Transform> Objects => facts.Keys.OrderBy(Depth);
            static int Depth(Transform t) { var d = 0; for (var x = t.parent; x != null; x = x.parent) d++; return d; }

            public void Forget()
            {
                foreach (var so in done.Values) so.Dispose();
                done.Clear();
                foreach (var go in tempCopies)
                    if (go != null) Object.DestroyImmediate(go);
                tempCopies.Clear();
            }

            public SerializedObject Placed(Transform real)
            {
                if (done.TryGetValue(real, out var so)) return so;
                Open();
                facts.TryGetValue(real, out var f);
                f = f ?? new Dictionary<string, object>();
                var rt = real as RectTransform;
                var t = rt != null ? (Transform)sharedRect : sharedPlain;
                frames.TryGetValue(real, out var fr);
                var pr = real.parent is RectTransform prt ? prt.rect : new Rect(0, 0, 0, 0);
                if (fr.parent is Vector2 b)
                {
                    var pv = real.parent is RectTransform pp ? pp.pivot : new Vector2(0.5f, 0.5f);
                    pr = new Rect(-pv.x * b.x, -pv.y * b.y, b.x, b.y);
                }
                sharedParent.sizeDelta = pr.size;
                sharedParent.pivot = new Vector2(pr.width > 0 ? -pr.x / pr.width : 0.5f, pr.height > 0 ? -pr.y / pr.height : 0.5f);
                if (rt != null)
                {
                    sharedRect.anchorMin = rt.anchorMin; sharedRect.anchorMax = rt.anchorMax; sharedRect.pivot = rt.pivot;
                    sharedRect.sizeDelta = rt.sizeDelta; sharedRect.anchoredPosition3D = rt.anchoredPosition3D;
                }
                else sharedPlain.localPosition = real.localPosition;
                t.localRotation = real.localRotation;
                t.localScale = real.localScale;
                var origSizeDelta = rt != null ? rt.sizeDelta : Vector2.zero;
                // Figma reports scaled layout bounds. If a rule explicitly
                // maps uniform scale to Y, restore the unscaled dimensions.
                // The existing rotation binding owns the sign of X.
                var scale = f.TryGetValue("uniformScaleFactor", out var factor) && factor is double s && s > 0
                    ? (float)s : 1f;
                if (rt != null)
                {
                    if (f.TryGetValue("m_SizeDelta.x", out var w) && w is double wd) { sharedRect.SetSizeWithCurrentAnchors(RectTransform.Axis.Horizontal, (float)wd / scale); sharedRect.sizeDelta = new Vector2(R(sharedRect.sizeDelta.x), sharedRect.sizeDelta.y); }
                    if (f.TryGetValue("m_SizeDelta.y", out var h) && h is double hd) { sharedRect.SetSizeWithCurrentAnchors(RectTransform.Axis.Vertical, (float)hd / scale); sharedRect.sizeDelta = new Vector2(sharedRect.sizeDelta.x, R(sharedRect.sizeDelta.y)); }
                }
                var m = f.TryGetValue("m_LocalRotation", out var mq) ? mq : f.TryGetValue("m_LocalScale.x", out var ms) ? ms : f.TryGetValue("m_LocalEulerAnglesHint.z", out var md) ? md : null;
                float deg = 0, mirror = 1;
                if (m != null)
                {
                    double m00 = D(m, "m00", 1), m01 = D(m, "m01", 0), m10 = D(m, "m10", 0), m11 = D(m, "m11", 1);
                    mirror = m00 * m11 - m01 * m10 < 0 ? -1 : 1;
                    deg = R((float)(-Math.Atan2(mirror * m10, mirror * m00) * 180 / Math.PI)) + 0f;
                    if (f.ContainsKey("m_LocalRotation")) t.localRotation = Quaternion.Euler(0, 0, deg);
                    if (f.ContainsKey("m_LocalScale.x")) t.localScale = new Vector3(mirror * scale, f.ContainsKey("uniformScaleFactor") ? scale : t.localScale.y, t.localScale.z);
                }
                if (rt != null)
                {
                    if (fr.self is Vector2 sb)
                    {
                        // A nested instance can inherit both size and scale,
                        // while overriding only its position. Corner() will
                        // apply that inherited scale once when measuring it.
                        var sx = Mathf.Abs(t.localScale.x);
                        var sy = Mathf.Abs(t.localScale.y);
                        if (!f.ContainsKey("m_SizeDelta.x") && sb.x > 0) sharedRect.SetSizeWithCurrentAnchors(RectTransform.Axis.Horizontal, sb.x / (sx > 0 ? sx : 1));
                        if (!f.ContainsKey("m_SizeDelta.y") && sb.y > 0) sharedRect.SetSizeWithCurrentAnchors(RectTransform.Axis.Vertical, sb.y / (sy > 0 ? sy : 1));
                    }
                    var ap = sharedRect.anchoredPosition;
                    var rootless = real.parent == null && fr.parent == null;
                    if (f.TryGetValue("m_AnchoredPosition.x", out var x) && x is double xd) { ap.x = 0; sharedRect.anchoredPosition = ap; ap.x = rootless ? R((float)xd) : R(pr.xMin + (float)xd - Corner().x); sharedRect.anchoredPosition = ap; }
                    if (f.TryGetValue("m_AnchoredPosition.y", out var y) && y is double yd) { ap.y = 0; sharedRect.anchoredPosition = ap; ap.y = rootless ? R(-(float)yd) : R(pr.yMax - (float)yd - Corner().y); sharedRect.anchoredPosition = ap; }
                    if (!f.ContainsKey("m_SizeDelta.x") || !f.ContainsKey("m_SizeDelta.y"))
                    {
                        sharedRect.sizeDelta = new Vector2(
                            f.ContainsKey("m_SizeDelta.x") ? sharedRect.sizeDelta.x : origSizeDelta.x,
                            f.ContainsKey("m_SizeDelta.y") ? sharedRect.sizeDelta.y : origSizeDelta.y
                        );
                    }
                }
                if (m != null && f.ContainsKey("m_LocalEulerAnglesHint.z"))
                {
                    using (var hintSo = new SerializedObject(t))
                    {
                        var hintProp = hintSo.FindProperty("m_LocalEulerAnglesHint.z");
                        if (hintProp != null)
                        {
                            hintProp.floatValue = deg;
                            hintSo.ApplyModifiedPropertiesWithoutUndo();
                        }
                    }
                }
                var copyGo = Object.Instantiate(t.gameObject, t.parent);
                copyGo.hideFlags = HideFlags.HideAndDontSave;
                tempCopies.Add(copyGo);
                var copy = new SerializedObject(copyGo.transform);
                copy.Update();
                return done[real] = copy;
            }

            Vector3 Corner() => sharedParent.InverseTransformPoint(sharedRect.TransformPoint(new Vector3(sharedRect.rect.xMin, sharedRect.rect.yMax)));

            static double D(object m, string k, double fallback) => m.At(k) is double d ? d : fallback;
            static float R(float v) => (float)Math.Round(v * 1e4) / 1e4f + 0f;

            void Open()
            {
                if (sharedParent != null && sharedRect != null && sharedPlain != null && sharedScene.IsValid()) return;
                RegisterHooks();
                CleanupSharedScene();
                sharedScene = EditorSceneManager.NewPreviewScene();
                var pg = new GameObject("f2u-parent", typeof(RectTransform)) { hideFlags = HideFlags.HideAndDontSave };
                var rg = new GameObject("f2u-rect", typeof(RectTransform)) { hideFlags = HideFlags.HideAndDontSave };
                var tg = new GameObject("f2u-plain") { hideFlags = HideFlags.HideAndDontSave };
                foreach (var g in new[] { pg, rg, tg }) UnityEngine.SceneManagement.SceneManager.MoveGameObjectToScene(g, sharedScene);
                sharedParent = (RectTransform)pg.transform;
                sharedParent.anchorMin = sharedParent.anchorMax = new Vector2(0.5f, 0.5f);
                sharedRect = (RectTransform)rg.transform;
                sharedRect.SetParent(sharedParent, false);
                sharedPlain = tg.transform;
                sharedPlain.SetParent(sharedParent, false);
            }

            public void Dispose()
            {
                Forget();
                foreach (var so in readPool.Values) so.Dispose();
                readPool.Clear();
                foreach (var kv in workPool.Values) kv.so.Dispose();
                workPool.Clear();
                foreach (var so in extraWork) so.Dispose();
                extraWork.Clear();
            }
        }

        public static HashSet<Leaf> Facts(List<Leaf> leaves, Func<string, string> kindOf, Dictionary<string, Object> resolved, Scratch scratch)
        {
            var out_ = new HashSet<Leaf>();
            foreach (var l in leaves)
            {
                if (l.clear || l.declarationOnly || l.Unity == null || !resolved.TryGetValue(l.Unity, out var o) || !(o is Transform t)) continue;
                if (l.Property == "m_LocalScale.y" && l.FieldPath == "uniformScaleFactor")
                    scratch.Fact(t, l.FieldPath, l.value, l.box, l.frame);
                if (Placed.TryGetValue(l.Property ?? "", out var k) && kindOf(l.FieldPath) == k)
                {
                    scratch.Fact(t, l.Property, l.value, l.box, l.frame);
                    out_.Add(l);
                }
            }
            return out_;
        }

        public static bool Same(SerializedProperty landed, Object o, string path)
        {
            if (landed == null || o == null || string.IsNullOrEmpty(path)) return false;
            using (var so = new SerializedObject(o))
            {
                var cur = so.FindProperty(path);
                return cur != null && SerializedProperty.DataEquals(cur, landed);
            }
        }
    }
}
