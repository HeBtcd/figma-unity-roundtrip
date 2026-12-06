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
            var p = new SerializedObject(o).FindProperty(path);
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
                case SerializedPropertyType.String: return kind == "string" || kind == "text.figma" || kind == "any";
                case SerializedPropertyType.Color: return kind == "paints";
                case SerializedPropertyType.ObjectReference: return kind == "font.name" || kind == "ref.component";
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

        public static HashSet<Leaf> Materialize(List<Leaf> leaves, Func<string, string> kindOf, Dictionary<string, Object> resolved, Scratch scratch, Dictionary<string, object> factsByNode = null)
        {
            var placed = Facts(leaves, kindOf, resolved, scratch);
            foreach (var l in leaves)
            {
                IReadOnlyDictionary<string, object> nodeFacts = null;
                if (factsByNode != null && l.at != null && factsByNode.TryGetValue(l.at, out var raw))
                    nodeFacts = raw as IReadOnlyDictionary<string, object>;
                l.resolution = Resolve(l, kindOf, resolved, scratch, nodeFacts);
            }
            return placed;
        }

        static LandedResolution Resolve(Leaf l, Func<string, string> kindOf, Dictionary<string, Object> resolved, Scratch scratch, IReadOnlyDictionary<string, object> nodeFacts = null)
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
                var cp = new SerializedObject(o).FindProperty(l.Property);
                if (cp == null) return new LandedResolution { target = o, fault = LeafFault.NoPath, detail = $"property '{l.Property}' not found on {o.GetType().Name}" };
                if (!PrefabUtility.IsPartOfPrefabInstance(o)) return new LandedResolution { target = o, fault = LeafFault.Domain, detail = "the value is cleared, but the object is not part of a prefab instance and has nothing to take" };
                return new LandedResolution { target = o, value = cp, clear = true, matches = !Apply.IsOverridden(o, l.Property) };
            }
            var r = One(l, kindOf(l.FieldPath), o, scratch);
            r.target = o;
            r.driven = !r.Broken && RoundtripCompanions.IsLocked(o, l.Property, nodeFacts);
            return r;
        }

        static LandedResolution One(Leaf l, string kind, Object o, Scratch scratch)
        {
            var type = o.GetType().Name;
            var ok = Accepts(kind, o, l.Property);
            if (ok == null)
                return new LandedResolution { fault = LeafFault.NoPath, detail = $"property '{l.Property}' not found on {type}" };
            if (ok == false)
                return new LandedResolution { fault = LeafFault.Domain, detail = $"figma kind '{kind ?? "ref"}' does not fit {type}.{l.Property}" };
            SerializedProperty p;
            if (o is Transform t && Placed.ContainsKey(l.Property))
                p = scratch.Placed(t).FindProperty(l.Property);
            else
            {
                p = new SerializedObject(o).FindProperty(l.Property);
                var why = Into(o, l.Property, p, kind, l.value);
                if (why != null)
                    return new LandedResolution { fault = LeafFault.Value, detail = ValueDetail(why) };
            }
            return new LandedResolution { value = p, matches = Same(p, o, l.Property) };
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

        static string Into(Object target, string path, SerializedProperty p, string kind, object v)
        {
            if (RoundtripCompanions.TryConvert(kind, v, target, path, p, out var companionReason))
                return null;
            if (companionReason != null)
                return companionReason;

            if (kind == null)
                return Apply.Write(p, v) ? null : "unity";

            if (kind == "string" || kind == "text.figma")
            {
                if (p.propertyType != SerializedPropertyType.String) return "unity";
                p.stringValue = v as string ?? v.At("characters").Str() ?? v.At("text").Str() ?? "";
                return null;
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
                case SerializedPropertyType.String:
                    if (!(v is string)) return "figma";
                    p.stringValue = (string)v;
                    return null;
                case SerializedPropertyType.ObjectReference:
                    return v.At("$ref") != null && Apply.Write(p, v) ? null : "unity";
            }
            return "unity";
        }

        static float F(object v) => v is double d ? (float)d : 0;

        public class Scratch : IDisposable
        {
            UnityEngine.SceneManagement.Scene scene;
            RectTransform parent, rect;
            Transform plain;
            readonly Dictionary<Transform, Dictionary<string, object>> facts = new Dictionary<Transform, Dictionary<string, object>>();
            readonly Dictionary<Transform, SerializedObject> done = new Dictionary<Transform, SerializedObject>();

            readonly Dictionary<Transform, Vector2> boxes = new Dictionary<Transform, Vector2>();

            public void Fact(Transform t, string property, object value, List<object> box)
            {
                if (!facts.TryGetValue(t, out var f)) facts[t] = f = new Dictionary<string, object>();
                f[property] = value;
                if (box != null && box.Count == 2) boxes[t] = new Vector2(F(box[0]), F(box[1]));
            }

            public IEnumerable<Transform> Objects => facts.Keys.OrderBy(Depth);
            static int Depth(Transform t) { var d = 0; for (var x = t.parent; x != null; x = x.parent) d++; return d; }

            public void Forget() => done.Clear();

            public SerializedObject Placed(Transform real)
            {
                if (done.TryGetValue(real, out var so)) return so;
                Open();
                facts.TryGetValue(real, out var f);
                f = f ?? new Dictionary<string, object>();
                var rt = real as RectTransform;
                var t = rt != null ? (Transform)rect : plain;
                var pr = real.parent is RectTransform prt ? prt.rect : new Rect(0, 0, 0, 0);
                if (boxes.TryGetValue(real, out var b))
                {
                    var pv = real.parent is RectTransform pp ? pp.pivot : new Vector2(0.5f, 0.5f);
                    pr = new Rect(-pv.x * b.x, -pv.y * b.y, b.x, b.y);
                }
                parent.sizeDelta = pr.size;
                parent.pivot = new Vector2(pr.width > 0 ? -pr.x / pr.width : 0.5f, pr.height > 0 ? -pr.y / pr.height : 0.5f);
                if (rt != null)
                {
                    rect.anchorMin = rt.anchorMin; rect.anchorMax = rt.anchorMax; rect.pivot = rt.pivot;
                    rect.sizeDelta = rt.sizeDelta; rect.anchoredPosition3D = rt.anchoredPosition3D;
                }
                else plain.localPosition = real.localPosition;
                t.localRotation = real.localRotation;
                t.localScale = real.localScale;
                if (rt != null)
                {
                    if (f.TryGetValue("m_SizeDelta.x", out var w) && w is double wd) { rect.SetSizeWithCurrentAnchors(RectTransform.Axis.Horizontal, (float)wd); rect.sizeDelta = new Vector2(R(rect.sizeDelta.x), rect.sizeDelta.y); }
                    if (f.TryGetValue("m_SizeDelta.y", out var h) && h is double hd) { rect.SetSizeWithCurrentAnchors(RectTransform.Axis.Vertical, (float)hd); rect.sizeDelta = new Vector2(rect.sizeDelta.x, R(rect.sizeDelta.y)); }
                }
                var m = f.TryGetValue("m_LocalRotation", out var mq) ? mq : f.TryGetValue("m_LocalScale.x", out var ms) ? ms : f.TryGetValue("m_LocalEulerAnglesHint.z", out var md) ? md : null;
                float deg = 0, mirror = 1;
                if (m != null)
                {
                    double m00 = D(m, "m00", 1), m01 = D(m, "m01", 0), m10 = D(m, "m10", 0), m11 = D(m, "m11", 1);
                    mirror = m00 * m11 - m01 * m10 < 0 ? -1 : 1;
                    deg = R((float)(-Math.Atan2(mirror * m10, mirror * m00) * 180 / Math.PI)) + 0f;
                    if (f.ContainsKey("m_LocalRotation")) t.localRotation = Quaternion.Euler(0, 0, deg);
                    if (f.ContainsKey("m_LocalScale.x")) t.localScale = new Vector3(mirror, t.localScale.y, t.localScale.z);
                }
                if (rt != null)
                {
                    var ap = rect.anchoredPosition;
                    var rootless = real.parent == null && !boxes.ContainsKey(real);
                    if (f.TryGetValue("m_AnchoredPosition.x", out var x) && x is double xd) { ap.x = 0; rect.anchoredPosition = ap; ap.x = rootless ? R((float)xd) : R(pr.xMin + (float)xd - Corner().x); rect.anchoredPosition = ap; }
                    if (f.TryGetValue("m_AnchoredPosition.y", out var y) && y is double yd) { ap.y = 0; rect.anchoredPosition = ap; ap.y = rootless ? R(-(float)yd) : R(pr.yMax - (float)yd - Corner().y); rect.anchoredPosition = ap; }
                }
                so = new SerializedObject(t);
                if (m != null && f.ContainsKey("m_LocalEulerAnglesHint.z"))
                {
                    so.FindProperty("m_LocalEulerAnglesHint.z").floatValue = deg;
                    so.ApplyModifiedPropertiesWithoutUndo();
                }
                var copy = new SerializedObject(Object.Instantiate(t.gameObject, t.parent).transform);
                copy.Update();
                return done[real] = copy;
            }

            Vector3 Corner() => parent.InverseTransformPoint(rect.TransformPoint(new Vector3(rect.rect.xMin, rect.rect.yMax)));

            static double D(object m, string k, double fallback) => m.At(k) is double d ? d : fallback;
            static float R(float v) => (float)Math.Round(v * 1e4) / 1e4f;

            void Open()
            {
                if (parent != null) return;
                scene = EditorSceneManager.NewPreviewScene();
                var pg = new GameObject("f2u-parent", typeof(RectTransform));
                var rg = new GameObject("f2u-rect", typeof(RectTransform));
                var tg = new GameObject("f2u-plain");
                foreach (var g in new[] { pg, rg, tg }) UnityEngine.SceneManagement.SceneManager.MoveGameObjectToScene(g, scene);
                parent = (RectTransform)pg.transform;
                parent.anchorMin = parent.anchorMax = new Vector2(0.5f, 0.5f);
                rect = (RectTransform)rg.transform;
                rect.SetParent(parent, false);
                plain = tg.transform;
                plain.SetParent(parent, false);
            }

            public void Dispose()
            {
                if (parent != null) EditorSceneManager.ClosePreviewScene(scene);
                parent = null;
            }
        }

        public static HashSet<Leaf> Facts(List<Leaf> leaves, Func<string, string> kindOf, Dictionary<string, Object> resolved, Scratch scratch)
        {
            var out_ = new HashSet<Leaf>();
            foreach (var l in leaves)
                if (!l.clear && l.Unity != null && resolved.TryGetValue(l.Unity, out var o) && o is Transform t
                    && Placed.TryGetValue(l.Property ?? "", out var k) && kindOf(l.FieldPath) == k)
                {
                    scratch.Fact(t, l.Property, l.value, l.box);
                    out_.Add(l);
                }
            return out_;
        }

        public static bool Same(SerializedProperty landed, Object o, string path)
        {
            var cur = new SerializedObject(o).FindProperty(path);
            return cur != null && SerializedProperty.DataEquals(cur, landed);
        }
    }
}
