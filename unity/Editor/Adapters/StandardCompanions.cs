using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using System.Text;
using UnityEditor;
using static F2U.TextRules;
using UnityEngine;
using Object = UnityEngine.Object;

namespace F2U
{
    static class PaintFacts
    {
        public static bool TryExtract(object figmaValue, out bool isNone, out Color color, out object imageLayer, out string imageHash, out object spriteRef)
        {
            var ok = PaintExtractPure.TryExtract(figmaValue, out isNone, out var r, out var g, out var b, out var a, out imageLayer, out imageHash, out spriteRef);
            color = new Color((float)r, (float)g, (float)b, (float)a);
            return ok;
        }

        public static Color Rgba(object c)
        {
            PaintExtractPure.Rgba(c, out var r, out var g, out var b, out var a);
            return new Color((float)r, (float)g, (float)b, (float)a);
        }
    }

    sealed class TmpCompanion : IRoundtripCompanion, IRoundtripLockReasonProvider, IRoundtripBindingProvider
    {
        public IEnumerable<RoundtripBinding> Bindings
        {
            get
            {
                yield return new RoundtripBinding("f4688fdb7df04437aeb418b961361dc5","fontSize",ReadSize,
                    "m_fontSize","m_fontSizeBase");
            }
        }

        // A SerializedProperty write bypasses TMP's font setter. Carry only
        // the prior font's default atlas material along to the new font.
        // Never claim a custom preset or create a new instance override.
        internal static SerializedProperty DefaultMaterialChange(SerializedProperty font, SerializedProperty next, out Object replacement)
        {
            replacement = null;
            if (font.propertyType != SerializedPropertyType.ObjectReference || next == null
                || next.propertyType != SerializedPropertyType.ObjectReference) return null;
            var owner = font.serializedObject.targetObject;
            if (owner == null || !owner.GetType().Name.StartsWith("TextMeshPro", StringComparison.Ordinal)
                || PrefabUtility.IsPartOfPrefabInstance(owner)) return null;
            var material = font.serializedObject.FindProperty("m_sharedMaterial");
            if (material == null || material.propertyType != SerializedPropertyType.ObjectReference
                || RoundtripCompanions.IsLocked(owner, material.propertyPath)) return null;

            Object DefaultOf(Object asset)
            {
                if (asset == null) return null;
                using var data = new SerializedObject(asset);
                var property = data.FindProperty("material");
                return property?.propertyType == SerializedPropertyType.ObjectReference ? property.objectReferenceValue : null;
            }

            var current = material.objectReferenceValue;
            if (current == null && material.objectReferenceInstanceIDValue != 0) return null;
            if (current != null && current != DefaultOf(font.objectReferenceValue)) return null;
            replacement = DefaultOf(next.objectReferenceValue);
            if (replacement == null || replacement == current) return null;
            return material;
        }

        public bool AppliesTo(Object target) =>
            target != null && target.GetType().Name.StartsWith("TextMeshPro", StringComparison.Ordinal);

        public bool? Accepts(string figmaKind, Object target, string propertyPath, SerializedProperty prop)
        {
            switch (propertyPath)
            {
                case "m_fontSize":
                case "m_fontSizeBase":
                    return figmaKind=="px.font" && prop.propertyType==SerializedPropertyType.Float;
                case "m_text":
                    return figmaKind == "string" || figmaKind == "text.figma";
                case "m_fontColor":
                    return figmaKind == "paints";
                case "m_enableWordWrapping":
                    return figmaKind == "autoresize";
                case "m_HorizontalAlignment":
                    return figmaKind == "align.h" && prop.propertyType == SerializedPropertyType.Enum && AllEnumNames(prop, HAlign.Values);
                case "m_VerticalAlignment":
                    return figmaKind == "align.v" && prop.propertyType == SerializedPropertyType.Enum && AllEnumNames(prop, VAlign.Values);
                default:
                    return null;
            }
        }

        public bool TryConvert(string figmaKind, object figmaValue, Object target, string propertyPath, SerializedProperty prop, out string reason)
        {
            reason = null;
            switch (propertyPath)
            {
                case "m_fontSize":
                case "m_fontSizeBase":
                    if (figmaKind!="px.font" || !(figmaValue is double size) || !(size>0) || size>float.MaxValue)
                    {
                        reason="figma";
                        return false;
                    }
                    prop.floatValue=(float)size;
                    return true;
                case "m_text":
                {
                    if (figmaKind != "string" && figmaKind != "text.figma") return false;
                    var text = TmpRichText.Format(figmaKind, figmaValue, out var unsupported);
                    if (unsupported) { reason = "figma"; return false; }
                    prop.stringValue = text;
                    return true;
                }
                case "m_fontColor":
                {
                    if (figmaKind != "paints" || prop.propertyType != SerializedPropertyType.Color) return false;
                    if (PaintExtractPure.TryTextGradient(figmaValue, out var r, out var g, out var b, out var a))
                    {
                        prop.colorValue = new Color((float)r, (float)g, (float)b, (float)a);
                        return true;
                    }
                    if (!PaintFacts.TryExtract(figmaValue, out var isNone, out var color, out var img, out _, out _) || img != null)
                    {
                        reason = "figma";
                        return false;
                    }
                    prop.colorValue = isNone ? new Color(0f, 0f, 0f, 0f) : color;
                    return true;
                }
                case "m_enableWordWrapping":
                {
                    if (figmaKind != "autoresize") return false;
                    var raw = figmaValue as string;
                    var wraps = figmaValue is bool b ? b : raw != "WIDTH_AND_HEIGHT" && raw != "False";
                    if (prop.propertyType == SerializedPropertyType.Boolean)
                    {
                        prop.boolValue = wraps;
                        return true;
                    }
                    if (prop.propertyType == SerializedPropertyType.Enum)
                    {
                        var idx = Array.IndexOf(prop.enumNames, wraps ? "Normal" : "NoWrap");
                        if (idx >= 0) { prop.enumValueIndex = idx; return true; }
                    }
                    reason = "unity";
                    return false;
                }
                case "m_HorizontalAlignment":
                {
                    if (figmaKind != "align.h" || prop.propertyType != SerializedPropertyType.Enum) return false;
                    if (HAlign.TryGetValue(figmaValue.Str() ?? "", out var name))
                    {
                        var idx = Array.IndexOf(prop.enumNames, name);
                        if (idx >= 0) { prop.enumValueIndex = idx; return true; }
                    }
                    reason = "figma";
                    return false;
                }
                case "m_VerticalAlignment":
                {
                    if (figmaKind != "align.v" || prop.propertyType != SerializedPropertyType.Enum) return false;
                    if (VAlign.TryGetValue(figmaValue.Str() ?? "", out var name))
                    {
                        var idx = Array.IndexOf(prop.enumNames, name);
                        if (idx >= 0) { prop.enumValueIndex = idx; return true; }
                    }
                    reason = "figma";
                    return false;
                }
                default:
                    return false;
            }
        }

        public void CollectLocks(Object target, IReadOnlyDictionary<string, object> nodeFacts, HashSet<string> lockedProperties)
        {
            if (IsAutoSizing(target)) lockedProperties.Add("m_fontSize");
        }

        public void CollectLocksWithReason(Object target, IReadOnlyDictionary<string, object> nodeFacts, Dictionary<string, string> lockedWithReason)
        {
            if (IsAutoSizing(target) && !lockedWithReason.ContainsKey("m_fontSize"))
                lockedWithReason["m_fontSize"] = "TMP AutoSizing";
        }

        static bool IsAutoSizing(Object target)
        {
            if (target == null) return false;
            using (var so = new SerializedObject(target))
            {
                var p = so.FindProperty("m_enableAutoSizing");
                return p != null && p.propertyType == SerializedPropertyType.Boolean && p.boolValue;
            }
        }

        public void CollectWrites(RoundtripNodeContext ctx, List<RoundtripWrite> writes) { }

        static bool AllEnumNames(SerializedProperty prop, IEnumerable<string> wanted) =>
            wanted.All(n => Array.IndexOf(prop.enumNames, n) >= 0);
    }

    sealed class GraphicPaintCompanion : IRoundtripCompanion, IRoundtripFrameConverter
    {
        public bool AppliesTo(Object target)
        {
            if (target == null) return false;
            var name = target.GetType().Name;
            if (name.StartsWith("TextMeshPro", StringComparison.Ordinal)) return false;
            for (var t = target.GetType(); t != null; t = t.BaseType)
                if (t.FullName == "UnityEngine.UI.Graphic") return true;
            return false;
        }

        public bool? Accepts(string figmaKind, Object target, string propertyPath, SerializedProperty prop)
        {
            switch (propertyPath)
            {
                case "m_Color":
                    return figmaKind == "paints";
                case "m_Sprite":
                    return figmaKind == "paints" ? true : (bool?)null;
                case "m_Enabled":
                    return figmaKind == "paints" || figmaKind == "bool" || figmaKind == "any" ? true : (bool?)null;
                case "m_FillAmount":
                    return figmaKind == "px.width" || figmaKind == "px.height" || figmaKind == "unit01" || figmaKind == "any" ? true : (bool?)null;
                default:
                    return null;
            }
        }

        public bool TryConvert(string figmaKind, object figmaValue, Object target, string propertyPath, SerializedProperty prop, Vector2? parentSize, Vector2? selfSize, out string reason)
        {
            reason = null;
            if (propertyPath != "m_FillAmount" || prop.propertyType != SerializedPropertyType.Float)
                return false;
            if (figmaKind != "px.width" && figmaKind != "px.height")
                return false;
            if (!(figmaValue is double d) || double.IsNaN(d) || double.IsInfinity(d))
            {
                reason = "figma";
                return false;
            }
            var denom = 0f;
            if (target is Component comp && comp.transform is RectTransform rt)
            {
                var r = rt.rect;
                denom = figmaKind == "px.width" ? r.width : r.height;
            }
            if (denom <= 0f && parentSize is Vector2 ps)
                denom = figmaKind == "px.width" ? ps.x : ps.y;
            if (denom <= 0f)
            {
                reason = "figma";
                return false;
            }
            prop.floatValue = Mathf.Clamp01((float)d / denom);
            return true;
        }

        public bool TryConvert(string figmaKind, object figmaValue, Object target, string propertyPath, SerializedProperty prop, out string reason)
        {
            reason = null;
            if (figmaKind != "paints") return false;
            if (propertyPath != "m_Color" && propertyPath != "m_Enabled" && propertyPath != "m_Sprite")
                return false;

            if (!PaintFacts.TryExtract(figmaValue, out var isNone, out var color, out var img, out var hash, out var sprite))
            {
                reason = "figma";
                return false;
            }

            if (propertyPath == "m_Color" && prop.propertyType == SerializedPropertyType.Color)
            {
                prop.colorValue = isNone ? new Color(1f, 1f, 1f, 0f) : color;
                return true;
            }
            if (propertyPath == "m_Enabled" && prop.propertyType == SerializedPropertyType.Boolean)
            {
                prop.boolValue = !isNone;
                return true;
            }
            if (propertyPath == "m_Sprite" && prop.propertyType == SerializedPropertyType.ObjectReference)
            {
                if (img == null) { prop.objectReferenceValue = null; return true; }
                if (sprite == null || !Apply.Write(prop, sprite))
                {
                    reason = "image:" + hash;
                    return false;
                }
                return true;
            }
            reason = "unity";
            return false;
        }

        public void CollectLocks(Object target, IReadOnlyDictionary<string, object> nodeFacts, HashSet<string> lockedProperties) { }
        public void CollectWrites(RoundtripNodeContext ctx, List<RoundtripWrite> writes) { }
    }

    sealed class MirrorCompanion : IRoundtripCompanion
    {
        public bool AppliesTo(Object target) => target is IFigmaMirror;

        public bool? Accepts(string figmaKind, Object target, string propertyPath, SerializedProperty prop) => true;

        public bool TryConvert(string figmaKind, object figmaValue, Object target, string propertyPath, SerializedProperty prop, out string reason)
        {
            // Normalize optional paint fields only at the Unity boundary.
            // Array elements can be reused when an image becomes a solid.
            object Paint(object item)
            {
                if (!(item is Dictionary<string, object> paint)) return item;
                return new Dictionary<string, object>(paint)
                {
                    ["imageScaleMode"] = paint.At("imageScaleMode").Str() ?? paint.At("scaleMode").Str() ?? "FILL",
                    ["sprite"] = paint.At("sprite"),
                };
            }
            if (propertyPath == "fillPaints" && figmaValue is Dictionary<string, object> stack &&
                stack.At("layers") is List<object> layers)
                figmaValue = new Dictionary<string, object>(stack) { ["layers"] = layers.ConvertAll(Paint) };
            else if (propertyPath == "strokePaints" && figmaValue is List<object> strokes)
                figmaValue = strokes.ConvertAll(Paint);
            if (figmaKind == "paints" && propertyPath == "sprite" && prop.propertyType == SerializedPropertyType.ObjectReference)
            {
                if (!PaintExtractPure.TryGetSurfaceImage(figmaValue, out var hash, out var spriteRef))
                {
                    reason = "figma";
                    return false;
                }
                var sprite = hash == null ? null : Apply.Asset(spriteRef) as Sprite;
                if (hash != null && sprite == null)
                {
                    reason = "image:" + hash;
                    return false;
                }
                prop.objectReferenceValue = sprite;
                reason = null;
                return true;
            }
            var errors = Mirror.Write(new Apply.PropertySlot(prop), figmaValue, propertyPath);
            reason = errors.Count == 0 ? null : "mirror: " + string.Join("; ", errors);
            return errors.Count == 0;
        }

        public void CollectLocks(Object target, IReadOnlyDictionary<string, object> nodeFacts, HashSet<string> lockedProperties) { }
        public void CollectWrites(RoundtripNodeContext ctx, List<RoundtripWrite> writes) { }
    }

    sealed class LayoutGroupCompanion : IRoundtripCompanion, IRoundtripLockReasonProvider
    {
        static readonly PropertyInfo DrivenProps =
            typeof(RectTransform).GetProperty("drivenProperties", BindingFlags.Instance | BindingFlags.NonPublic);

        static readonly (string path, DrivenTransformProperties flags)[] DrivenPaths =
        {
            ("m_AnchoredPosition.x", DrivenTransformProperties.AnchoredPositionX),
            ("m_AnchoredPosition.y", DrivenTransformProperties.AnchoredPositionY),
            ("m_AnchoredPosition", DrivenTransformProperties.AnchoredPosition),
            ("m_SizeDelta.x", DrivenTransformProperties.SizeDeltaX),
            ("m_SizeDelta.y", DrivenTransformProperties.SizeDeltaY),
            ("m_SizeDelta", DrivenTransformProperties.SizeDelta),
            ("m_AnchorMin", DrivenTransformProperties.AnchorMin),
            ("m_AnchorMax", DrivenTransformProperties.AnchorMax),
            ("m_Pivot", DrivenTransformProperties.Pivot),
            ("m_LocalRotation", DrivenTransformProperties.Rotation),
            ("m_LocalEulerAnglesHint", DrivenTransformProperties.Rotation),
            ("m_LocalScale", DrivenTransformProperties.Scale),
        };

        public bool AppliesTo(Object target) => target is RectTransform;

        public bool? Accepts(string figmaKind, Object target, string propertyPath, SerializedProperty prop) => null;

        public bool TryConvert(string figmaKind, object figmaValue, Object target, string propertyPath, SerializedProperty prop, out string reason)
        {
            reason = null;
            return false;
        }

        public void CollectLocks(Object target, IReadOnlyDictionary<string, object> nodeFacts, HashSet<string> lockedProperties)
        {
            if (!(target is RectTransform rt)) return;
            if (!(DrivenProps?.GetValue(rt) is DrivenTransformProperties driven) || driven == DrivenTransformProperties.None) return;
            foreach (var (path, flags) in DrivenPaths)
                if ((driven & flags) != 0) lockedProperties.Add(path);
        }

        public void CollectLocksWithReason(Object target, IReadOnlyDictionary<string, object> nodeFacts, Dictionary<string, string> lockedWithReason)
        {
            if (!(target is RectTransform rt)) return;
            if (!(DrivenProps?.GetValue(rt) is DrivenTransformProperties driven) || driven == DrivenTransformProperties.None) return;
            var reason = DriverReasonOf(rt);
            foreach (var (path, flags) in DrivenPaths)
                if ((driven & flags) != 0 && !lockedWithReason.ContainsKey(path))
                    lockedWithReason[path] = reason;
        }

        static string DriverReasonOf(RectTransform rt)
        {
            if (rt == null) return "LayoutGroup";
            var selfDriver = FindLayoutDriverName(rt.gameObject, selfOnly: true);
            if (selfDriver != null) return selfDriver;
            if (rt.parent != null)
            {
                var parentDriver = FindLayoutDriverName(rt.parent.gameObject, selfOnly: false);
                if (parentDriver != null) return parentDriver;
            }
            return "LayoutGroup";
        }

        static string FindLayoutDriverName(GameObject go, bool selfOnly)
        {
            if (go == null) return null;
            string fallback = null;
            foreach (var c in go.GetComponents<Component>())
            {
                if (c == null) continue;
                if (c is Behaviour b && !b.enabled) continue;
                var t = c.GetType();
                if (selfOnly)
                {
                    if (ImplementsInterface(t, "UnityEngine.UI.ILayoutSelfController"))
                        return t.Name;
                }
                else
                {
                    if (ImplementsInterface(t, "UnityEngine.UI.ILayoutGroup"))
                        return t.Name;
                    if (fallback == null && ImplementsInterface(t, "UnityEngine.UI.ILayoutController"))
                        fallback = t.Name;
                }
            }
            return fallback;
        }

        static bool ImplementsInterface(Type t, string fullName) =>
            t.GetInterfaces().Any(i => i.FullName == fullName);

        public void CollectWrites(RoundtripNodeContext ctx, List<RoundtripWrite> writes) { }
    }
}
