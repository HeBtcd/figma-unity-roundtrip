using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Reflection;
using System.Text;
using UnityEditor;
using UnityEngine;
using Object = UnityEngine.Object;

namespace F2U
{
    static class PaintFacts
    {
        public static bool TryExtract(object figmaValue, out bool isNone, out Color color, out object imageLayer, out string imageHash, out object spriteRef)
        {
            isNone = false;
            color = new Color(1f, 1f, 1f, 0f);
            imageLayer = null;
            imageHash = null;
            spriteRef = null;

            if (figmaValue == null) return false;

            if (figmaValue.At("none").Flag())
            {
                isNone = true;
                return true;
            }
            if (figmaValue.At("solid") is object oldSolid && oldSolid != null)
            {
                color = Rgba(oldSolid);
                return true;
            }
            if (figmaValue.At("image") is object oldImg && oldImg != null)
            {
                imageLayer = oldImg;
                imageHash = oldImg.At("hash").Str();
                spriteRef = oldImg.At("sprite");
                var op = oldImg.At("opacity") is double oa ? (float)oa : 1f;
                color = new Color(1f, 1f, 1f, op);
                return true;
            }

            var layersObj = figmaValue.At("layers");
            if (!(layersObj is List<object> layers)) return false;

            var kept = layers.Where(p => p != null && p.At("visible") as bool? != false).ToList();
            foreach (var p in kept)
            {
                var blend = p.At("blendMode").Str();
                if (blend != null && blend != "NORMAL" && blend != "PASS_THROUGH")
                    return false;
            }

            if (kept.Count == 0)
            {
                isNone = true;
                return true;
            }

            if (kept.All(p => p.At("type").Str() == "SOLID" && p.At("color") != null))
            {
                var r = 0.0;
                var g = 0.0;
                var b = 0.0;
                var ca = 0.0;
                foreach (var p in kept)
                {
                    var col = p.At("color");
                    var a = (col.At("a") is double pa ? pa : 1.0) * (p.At("opacity") is double po ? po : 1.0);
                    var o = a + ca * (1.0 - a);
                    if (o > 0.0)
                    {
                        r = (col.At("r").Num() * a + r * ca * (1.0 - a)) / o;
                        g = (col.At("g").Num() * a + g * ca * (1.0 - a)) / o;
                        b = (col.At("b").Num() * a + b * ca * (1.0 - a)) / o;
                    }
                    else
                    {
                        r = g = b = 0.0;
                    }
                    ca = o;
                }
                color = new Color((float)r, (float)g, (float)b, (float)ca);
                return true;
            }

            if (kept.Count == 1 && kept[0].At("type").Str() == "IMAGE")
            {
                var top = kept[0];
                if (top.At("imageScaleMode").Str() == "CROP")
                    return false;
                var hash = top.At("image").At("hash").Str() ?? top.At("imageHash").Str();
                if (string.IsNullOrEmpty(hash)) return false;
                imageLayer = top;
                imageHash = hash;
                spriteRef = top.At("sprite");
                var op = top.At("opacity") is double oa ? (float)oa : 1f;
                color = new Color(1f, 1f, 1f, op);
                return true;
            }

            return false;
        }

        public static Color Rgba(object c) => new Color(
            (float)c.At("r").Num(),
            (float)c.At("g").Num(),
            (float)c.At("b").Num(),
            c.At("a") is double a ? (float)a : 1f);
    }

    sealed class TmpCompanion : IRoundtripCompanion
    {
        static readonly Dictionary<string, string> HAlign = new Dictionary<string, string>
        {
            ["LEFT"] = "Left",
            ["CENTER"] = "Center",
            ["RIGHT"] = "Right",
            ["JUSTIFIED"] = "Justified",
        };

        static readonly Dictionary<string, string> VAlign = new Dictionary<string, string>
        {
            ["TOP"] = "Top",
            ["CENTER"] = "Middle",
            ["BOTTOM"] = "Bottom",
        };

        static readonly Dictionary<string, string> TextCaseTag = new Dictionary<string, string>
        {
            ["ORIGINAL"] = "",
            ["UPPER"] = "uppercase",
            ["LOWER"] = "lowercase",
        };

        static readonly Dictionary<string, string> DecorationTag = new Dictionary<string, string>
        {
            ["NONE"] = "",
            ["UNDERLINE"] = "u",
            ["STRIKETHROUGH"] = "s",
        };

        static readonly HashSet<string> SupportedStyleKeys = new HashSet<string>
        {
            "fills", "fillPaints", "fontSize", "letterSpacing", "textCase", "textDecoration", "hyperlink", "styleID",
        };

        public bool AppliesTo(Object target) =>
            target != null && target.GetType().Name.StartsWith("TextMeshPro", StringComparison.Ordinal);

        public bool? Accepts(string figmaKind, Object target, string propertyPath, SerializedProperty prop)
        {
            switch (propertyPath)
            {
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
                case "m_text":
                {
                    if (figmaKind != "string" && figmaKind != "text.figma") return false;
                    prop.stringValue = ToTmpText(figmaKind, figmaValue);
                    return true;
                }
                case "m_fontColor":
                {
                    if (figmaKind != "paints" || prop.propertyType != SerializedPropertyType.Color) return false;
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
            if (target == null) return;
            var p = new SerializedObject(target).FindProperty("m_enableAutoSizing");
            if (p != null && p.propertyType == SerializedPropertyType.Boolean && p.boolValue)
                lockedProperties.Add("m_fontSize");
        }

        public void CollectWrites(RoundtripNodeContext ctx, List<RoundtripWrite> writes) { }

        static bool AllEnumNames(SerializedProperty prop, IEnumerable<string> wanted) =>
            wanted.All(n => Array.IndexOf(prop.enumNames, n) >= 0);

        static string Esc(string s) => (s ?? "").Replace("<", "<noparse><</noparse>");

        static string Hex8(Color c)
        {
            var r = Mathf.Clamp(Mathf.RoundToInt(c.r * 255f), 0, 255);
            var g = Mathf.Clamp(Mathf.RoundToInt(c.g * 255f), 0, 255);
            var b = Mathf.Clamp(Mathf.RoundToInt(c.b * 255f), 0, 255);
            var a = Mathf.Clamp(Mathf.RoundToInt(c.a * 255f), 0, 255);
            return $"{r:x2}{g:x2}{b:x2}{a:x2}";
        }

        static string ToTmpText(string figmaKind, object v)
        {
            if (v is string raw) return Esc(raw);
            var chars = v.At("characters").Str() ?? v.At("text").Str() ?? "";
            if (figmaKind == "string") return Esc(chars);

            if (!(v.At("runs") is List<object> runs) || runs.Count == 0)
                return Esc(chars);

            var sb = new StringBuilder(chars.Length + 32);
            var i = 0;
            while (i < chars.Length)
            {
                object hit = null;
                foreach (var r in runs)
                {
                    var rs = r.At("start").Int();
                    var re = r.At("end").Int();
                    if (rs <= i && i < re) { hit = r; break; }
                }

                if (hit == null)
                {
                    sb.Append(Esc(chars.Substring(i)));
                    break;
                }

                var end = Math.Min(chars.Length, hit.At("end").Int());
                if (end <= i) return chars;

                if (!TryBuildTags(hit.At("style"), out var open, out var close))
                    return chars;

                var slice = Esc(chars.Substring(i, end - i));
                sb.Append(open).Append(slice).Append(close);
                i = end;
            }
            return sb.ToString();
        }

        static bool TryBuildTags(object styleObj, out string open, out string close)
        {
            open = "";
            close = "";
            if (!(styleObj is Dictionary<string, object> style)) return true;

            foreach (var k in style.Keys)
                if (!SupportedStyleKeys.Contains(k)) return false;

            var tags = new List<(string tag, string arg)>();
            var paints = style.TryGetValue("fillPaints", out var fp) ? fp : style.TryGetValue("fills", out var fl) ? fl : null;
            if (paints != null)
            {
                var wrapper = paints is List<object> ? new Dictionary<string, object> { ["layers"] = paints } : paints;
                if (!PaintFacts.TryExtract(wrapper, out var isNone, out var c, out var img, out _, out _) || img != null)
                    return false;
                tags.Add(("color", "=#" + Hex8(isNone ? new Color(0f, 0f, 0f, 0f) : c)));
            }

            if (style.TryGetValue("fontSize", out var fs))
            {
                if (!(fs is double d)) return false;
                tags.Add(("size", "=" + d.ToString("G", CultureInfo.InvariantCulture)));
            }

            if (style.TryGetValue("letterSpacing", out var ls))
            {
                if (!(ls is Dictionary<string, object> lsd) || !(lsd.At("value") is double lv)) return false;
                var units = lsd.At("units").Str();
                if (units == "PIXELS")
                    tags.Add(("cspace", "=" + Round4(lv).ToString("G", CultureInfo.InvariantCulture)));
                else if (units == "PERCENT")
                    tags.Add(("cspace", "=" + Round4(lv / 100.0).ToString("G", CultureInfo.InvariantCulture) + "em"));
                else
                    return false;
            }

            if (style.TryGetValue("textCase", out var tc))
            {
                if (!(tc is string tcs) || !TextCaseTag.TryGetValue(tcs, out var t)) return false;
                if (!string.IsNullOrEmpty(t)) tags.Add((t, ""));
            }

            if (style.TryGetValue("textDecoration", out var td))
            {
                if (!(td is string tds) || !DecorationTag.TryGetValue(tds, out var t)) return false;
                if (!string.IsNullOrEmpty(t)) tags.Add((t, ""));
            }

            if (tags.Count == 0) return true;
            var ob = new StringBuilder();
            var cb = new StringBuilder();
            for (var i = 0; i < tags.Count; i++)
                ob.Append('<').Append(tags[i].tag).Append(tags[i].arg).Append('>');
            for (var i = tags.Count - 1; i >= 0; i--)
                cb.Append("</").Append(tags[i].tag).Append('>');
            open = ob.ToString();
            close = cb.ToString();
            return true;
        }

        static double Round4(double v) => Math.Round(v * 1e4) / 1e4;
    }

    sealed class GraphicPaintCompanion : IRoundtripCompanion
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
                case "m_Sprite":
                    return figmaKind == "paints";
                case "m_Enabled":
                    return figmaKind == "paints" || figmaKind == "bool" || figmaKind == "any" ? true : (bool?)null;
                default:
                    return null;
            }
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

    // Every IFigmaMirror component (unity/Runtime/FigmaMirror.cs): a Figma value lands by its
    // structure alone (Mirror.cs). No mirror component needs code here.
    sealed class MirrorCompanion : IRoundtripCompanion
    {
        public bool AppliesTo(Object target) => target is IFigmaMirror;

        public bool? Accepts(string figmaKind, Object target, string propertyPath, SerializedProperty prop) => true;

        public bool TryConvert(string figmaKind, object figmaValue, Object target, string propertyPath, SerializedProperty prop, out string reason)
        {
            var errors = Mirror.Write(new Apply.PropertySlot(prop), figmaValue, propertyPath);
            reason = errors.Count == 0 ? null : "mirror: " + string.Join("; ", errors);
            return errors.Count == 0;
        }

        public void CollectLocks(Object target, IReadOnlyDictionary<string, object> nodeFacts, HashSet<string> lockedProperties) { }
        public void CollectWrites(RoundtripNodeContext ctx, List<RoundtripWrite> writes) { }
    }

    sealed class LayoutGroupCompanion : IRoundtripCompanion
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

        public void CollectWrites(RoundtripNodeContext ctx, List<RoundtripWrite> writes) { }
    }
}
