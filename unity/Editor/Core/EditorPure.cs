using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;

namespace F2U
{
    static class GeneratedPrefab
    {
        // Variant names frequently repeat across component sets. Keep the
        // readable name and a stable suffix, independent of discovery order.
        public static string ComponentFile(string name, string key)
        {
            var stem = new string((name ?? "").Select(c => char.IsControl(c) || "<>:\"/\\|?*".Contains(c) ? '_' : c).ToArray())
                .Trim(' ', '.');
            if (stem.Length > 64) stem = stem.Substring(0, char.IsHighSurrogate(stem[63]) ? 63 : 64);
            using var sha = System.Security.Cryptography.SHA256.Create();
            var suffix = BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(key)), 0, 6).Replace("-", "").ToLowerInvariant();
            return (stem.Length > 0 ? stem : "Component") + "_" + suffix;
        }

        // A member of a nested instance must point into the saved host prefab.
        // Source-asset ids would collapse two siblings of the same component.
        public static List<object> Bindings(string token, IEnumerable<string> members, List<object> fields,
            Func<string, string, string> resolve, Action<string> optionalMissing)
        {
            var rows = new List<object>();
            var bound = new HashSet<string>(StringComparer.Ordinal);
            void Bind(string key)
            {
                if (!bound.Add(key)) return;
                var gid = string.IsNullOrEmpty(key) ? null : resolve(key, "type:1");
                if (string.IsNullOrEmpty(gid)) throw new InvalidOperationException("Missing generated prefab member: " + key);
                rows.Add(new List<object> { key, "", gid, "" });
            }
            Bind(token);
            foreach (var member in members) Bind(member);
            foreach (var field in fields)
            {
                var rule = field.Arr();
                if (rule.Count != 4 || !rule.All(v => v is string) || string.IsNullOrEmpty(rule[2].Str()))
                    throw new InvalidOperationException("Invalid prefab component field: " + Json.Write(field));
                var key = rule[0].Str() == "" ? token : token + "/" + rule[0].Str();
                var target = resolve(key, rule[2].Str());
                if (string.IsNullOrEmpty(target))
                {
                    var message = "Missing generated prefab target: " + key + " " + rule[2].Str() + " " + rule[3].Str();
                    if (optionalMissing == null) throw new InvalidOperationException(message);
                    optionalMissing(message);
                    continue;
                }
                Bind(key);
                rows.Add(new List<object> { key, rule[1], target, rule[3] });
            }
            return rows;
        }
    }

    static class KernelArgs
    {
        public static string Quote(string arg)
        {
            if (arg == null) return "\"\"";
            if (arg.Length == 0) return "\"\"";
            var needsQuotes = false;
            foreach (var c in arg)
            {
                if (char.IsWhiteSpace(c) || c == '"') { needsQuotes = true; break; }
            }
            if (!needsQuotes) return arg;
            var sb = new StringBuilder();
            sb.Append('"');
            var backslashes = 0;
            foreach (var c in arg)
            {
                if (c == '\\')
                {
                    backslashes++;
                }
                else if (c == '"')
                {
                    sb.Append('\\', backslashes * 2 + 1);
                    sb.Append('"');
                    backslashes = 0;
                }
                else
                {
                    if (backslashes > 0) { sb.Append('\\', backslashes); backslashes = 0; }
                    sb.Append(c);
                }
            }
            if (backslashes > 0) sb.Append('\\', backslashes * 2);
            sb.Append('"');
            return sb.ToString();
        }

        public static string Join(params string[] args) =>
            string.Join(" ", args.Select(Quote));
    }

    static class PaintExtractPure
    {
        /// <summary>
        /// 选取图层使用的唯一可见位图引用
        /// </summary>
        public static bool TryGetSurfaceImage(object paints, out string hash, out object spriteRef)
        {
            hash = null;
            spriteRef = null;
            if (!(paints.At("layers") is List<object> layers))
            {
                return false;
            }
            foreach (var layer in layers)
            {
                if (layer.At("visible") as bool? == false || layer.At("type").Str() != "IMAGE")
                {
                    continue;
                }
                var imageHash = layer.At("image").At("hash").Str() ?? layer.At("imageHash").Str();
                if (string.IsNullOrEmpty(imageHash) || (hash != null && hash != imageHash))
                {
                    return false;
                }
                hash = imageHash;
                spriteRef = layer.At("sprite");
            }
            return true;
        }

        public static bool TryExtract(object figmaValue, out bool isNone,
            out double r, out double g, out double b, out double a,
            out object imageLayer, out string imageHash, out object spriteRef)
        {
            isNone = false;
            r = g = b = 1.0;
            a = 0.0;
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
                Rgba(oldSolid, out r, out g, out b, out a);
                return true;
            }
            if (figmaValue.At("image") is object oldImg && oldImg != null)
            {
                imageLayer = oldImg;
                imageHash = oldImg.At("hash").Str();
                spriteRef = oldImg.At("sprite");
                a = oldImg.At("opacity") is double oa ? oa : 1.0;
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
                var sr = 0.0;
                var sg = 0.0;
                var sb = 0.0;
                var ca = 0.0;
                foreach (var p in kept)
                {
                    var col = p.At("color");
                    var pa = (col.At("a") is double caVal ? caVal : 1.0) * (p.At("opacity") is double poVal ? poVal : 1.0);
                    var o = pa + ca * (1.0 - pa);
                    if (o > 0.0)
                    {
                        sr = (col.At("r").Num() * pa + sr * ca * (1.0 - pa)) / o;
                        sg = (col.At("g").Num() * pa + sg * ca * (1.0 - pa)) / o;
                        sb = (col.At("b").Num() * pa + sb * ca * (1.0 - pa)) / o;
                    }
                    else
                    {
                        sr = sg = sb = 0.0;
                    }
                    ca = o;
                }
                r = sr; g = sg; b = sb; a = ca;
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
                a = top.At("opacity") is double oa ? oa : 1.0;
                return true;
            }

            return false;
        }

        // TMP's single color cannot store a ramp. An opaque normal top fill
        // occludes all lower layers. Keep reporting the gradient loss.
        public static bool TryTextGradient(object value, out double r, out double g, out double b, out double a)
        {
            r = g = b = a = 0;
            var fills = value.At("layers").Arr().Where(p => p.At("visible") as bool? != false).ToList();
            if (fills.Count == 0) return false;
            var layer = fills[fills.Count - 1];
            if (layer.At("type").Str() != "GRADIENT_LINEAR") return false;
            var blend = layer.At("blendMode").Str();
            if (!string.IsNullOrEmpty(blend) && blend != "NORMAL") return false;
            var stops = layer.At("gradientStops").Arr();
            if (stops.Count == 0) return false;
            if (fills.Count > 1 && ((layer.At("opacity") is double opacityTop && opacityTop < 1) ||
                stops.Any(stop => stop.At("color").At("a") is double aTop && aTop < 1))) return false;
            double last = 0;
            for (int i = 0; i < stops.Count; i++)
            {
                var stop = stops[i];
                if (!(stop.At("position") is double at) || at < last || at > 1 || stop.At("color") == null) return false;
                double next = i + 1 < stops.Count ? stops[i+1].At("position").Num() : 1;
                double weight = (next - last) / 2 + (i == 0 ? at/2 : 0) + (i + 1 == stops.Count ? (1-at)/2 : 0);
                Rgba(stop.At("color"), out var red, out var green, out var blue, out var alpha);
                a += alpha * weight;
                r += red * alpha * weight;
                g += green * alpha * weight;
                b += blue * alpha * weight;
                last = at;
            }
            if (a > 0) { r /= a; g /= a; b /= a; }
            if (layer.At("opacity") is double opacity) a *= opacity;
            return true;
        }

        public static void Rgba(object c, out double r, out double g, out double b, out double a)
        {
            r = c.At("r").Num();
            g = c.At("g").Num();
            b = c.At("b").Num();
            a = c.At("a") is double av ? av : 1.0;
        }
    }

    static class TmpRichText
    {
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
            "fills", "fillPaints", "fontSize", "fontWeight", "fontName", "letterSpacing", "lineHeight", "textCase", "textDecoration", "hyperlink", "styleID", "textStyleId", "fillStyleId",
        };

        public static string Esc(string s) => (s ?? "").Replace("<", "<noparse><</noparse>");

        static int ClampByte(double v)
        {
            var n = (int)Math.Round(v * 255.0);
            return n < 0 ? 0 : (n > 255 ? 255 : n);
        }

        static string Hex8(double r, double g, double b, double a) =>
            $"{ClampByte(r):x2}{ClampByte(g):x2}{ClampByte(b):x2}{ClampByte(a):x2}";

        static double Round4(double v) => Math.Round(v * 1e4) / 1e4;

        public static string Format(string figmaKind, object v, out bool unsupported)
        {
            unsupported = false;
            if (v is string raw) return Esc(raw);
            var chars = v.At("characters").Str() ?? v.At("text").Str() ?? "";
            if (figmaKind == "string") return Esc(chars);

            if (!(v.At("runs") is List<object> runs) || runs.Count == 0)
                return Esc(chars);

            var validRuns = new List<(int start, int end, object style)>();
            foreach (var r in runs)
            {
                if (r == null) continue;
                var rs = Math.Max(0, r.At("start").Int());
                var re = Math.Min(chars.Length, r.At("end").Int());
                if (re > rs) validRuns.Add((rs, re, r.At("style")));
            }
            validRuns.Sort((a, b) => a.start != b.start ? a.start.CompareTo(b.start) : a.end.CompareTo(b.end));

            var sb = new StringBuilder(chars.Length + 32);
            var i = 0;
            while (i < chars.Length)
            {
                var found = false;
                var hitEnd = 0;
                object hitStyle = null;
                var nextStart = chars.Length;
                foreach (var run in validRuns)
                {
                    if (run.start <= i && i < run.end)
                    {
                        found = true;
                        hitEnd = run.end;
                        hitStyle = run.style;
                        break;
                    }
                    if (run.start > i && run.start < nextStart)
                        nextStart = run.start;
                }

                if (!found)
                {
                    sb.Append(Esc(chars.Substring(i, nextStart - i)));
                    i = nextStart;
                    continue;
                }

                if (!TryBuildTags(hitStyle, out var open, out var close))
                {
                    unsupported = true;
                    return Esc(chars);
                }

                var slice = Esc(chars.Substring(i, hitEnd - i));
                sb.Append(open).Append(slice).Append(close);
                i = hitEnd;
            }
            return sb.ToString();
        }

        public static bool TryBuildTags(object styleObj, out string open, out string close)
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
                if (!PaintExtractPure.TryExtract(wrapper, out var isNone, out var r, out var g, out var b, out var a, out var img, out _, out _) || img != null)
                    return false;
                tags.Add(("color", "=#" + (isNone ? "00000000" : Hex8(r, g, b, a))));
            }

            if (style.TryGetValue("fontSize", out var fs))
            {
                if (!(fs is double d)) return false;
                tags.Add(("size", "=" + d.ToString("G", CultureInfo.InvariantCulture)));
            }

            var boldAdded = false;
            if (style.TryGetValue("fontWeight", out var fw))
            {
                if (!(fw is double wd)) return false;
                if (wd >= 600.0) { tags.Add(("b", "")); boldAdded = true; }
            }

            if (style.TryGetValue("fontName", out var fn))
            {
                if (!(fn is Dictionary<string, object> fnd)) return false;
                var fontStyle = fnd.At("style").Str() ?? "";
                if (!boldAdded && fontStyle.IndexOf("Bold", StringComparison.OrdinalIgnoreCase) >= 0) tags.Add(("b", ""));
                if (fontStyle.IndexOf("Italic", StringComparison.OrdinalIgnoreCase) >= 0) tags.Add(("i", ""));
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

            if (style.TryGetValue("lineHeight", out var lh))
            {
                if (!(lh is Dictionary<string, object> lhd)) return false;
                var units = lhd.At("units").Str();
                if (units == "PIXELS" && lhd.At("value") is double lhv)
                    tags.Add(("line-height", "=" + Round4(lhv).ToString("G", CultureInfo.InvariantCulture)));
                else if (units == "PERCENT" && lhd.At("value") is double lhp)
                    tags.Add(("line-height", "=" + Round4(lhp).ToString("G", CultureInfo.InvariantCulture) + "%"));
                else if (units != "AUTO")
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
    }
}
