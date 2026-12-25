using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace F2U
{
    static class Json
    {
        const int MaxDepth = 128;

        public static object Parse(string text)
        {
            if (text == null) throw new FormatException("json: null input");
            var i = 0;
            var value = Value(text, ref i, 0);
            Space(text, ref i);
            if (i != text.Length) throw new FormatException("json: trailing characters at " + i);
            return value;
        }

        public static string Write(object value)
        {
            var sb = new StringBuilder();
            Write(sb, value);
            return sb.ToString();
        }

        // Edit one member of a validated object. Preserve the original spelling of
        // everything else, including opaque metadata and numbers beyond double precision.
        // A null replacement removes the member and its adjoining comma.
        internal static string WithMember(string text, string key, object replacement) =>
            WithEncodedMember(text, key, replacement == null ? null : Write(replacement));

        internal static string WithEncodedMember(string text, string key, string replacement)
        {
            var i = text.IndexOf('{') + 1;
            var previousEnd = i;
            Space(text, ref i);
            while (text[i] != '}')
            {
                var start = i;
                var name = String(text, ref i);
                Space(text, ref i);
                i++; // colon
                Space(text, ref i);
                var valueStart = i;
                Value(text, ref i, 1);
                var end = i;
                Space(text, ref i);
                var next = text[i] == ',';
                if (next) { i++; Space(text, ref i); }
                if (name == key)
                {
                    if (replacement != null)
                        return text.Substring(0, valueStart) + replacement + text.Substring(end);
                    return next ? text.Remove(start, i - start) : text.Remove(previousEnd, end - previousEnd);
                }
                previousEnd = end;
            }
            if (replacement == null) return text;
            var prefix = text[previousEnd - 1] == '{' ? "" : ",";
            return text.Insert(previousEnd, prefix + "\n  " + Write(key) + ": " + replacement);
        }

        public static Dictionary<string, object> Obj(this object v) => v as Dictionary<string, object>;
        public static List<object> Arr(this object v) => v as List<object> ?? new List<object>();
        public static string Str(this object v) => v as string;
        public static double Num(this object v) => v is double d ? d : 0;
        public static int Int(this object v) => (int)Math.Round(v.Num());
        public static bool Flag(this object v) => v is bool b && b;
        public static object At(this object v, string key) =>
            v is Dictionary<string, object> d && d.TryGetValue(key, out var x) ? x : null;

        static void Space(string s, ref int i)
        {
            while (i < s.Length && char.IsWhiteSpace(s[i])) i++;
        }

        static object Value(string s, ref int i, int depth)
        {
            if (depth > MaxDepth) throw new FormatException("json: nesting too deep");
            Space(s, ref i);
            if (i >= s.Length) throw new FormatException("json: unexpected end");
            var c = s[i];
            if (c == '{') return Object(s, ref i, depth + 1);
            if (c == '[') return Array(s, ref i, depth + 1);
            if (c == '"') return String(s, ref i);
            if (Word(s, ref i, "true")) return true;
            if (Word(s, ref i, "false")) return false;
            if (Word(s, ref i, "null")) return null;
            return Number(s, ref i);
        }

        static bool Word(string s, ref int i, string word)
        {
            if (i + word.Length > s.Length) return false;
            if (string.CompareOrdinal(s, i, word, 0, word.Length) != 0) return false;
            i += word.Length;
            return true;
        }

        static object Number(string s, ref int i)
        {
            var start = i;
            if (i < s.Length && s[i] == '-') i++;
            if (i >= s.Length) throw new FormatException("json: invalid number at " + start);
            if (s[i] == '0') i++;
            else if (s[i] >= '1' && s[i] <= '9') { while (i < s.Length && s[i] >= '0' && s[i] <= '9') i++; }
            else throw new FormatException("json: unexpected character at " + i);
            if (i < s.Length && s[i] == '.')
            {
                i++;
                if (i >= s.Length || s[i] < '0' || s[i] > '9') throw new FormatException("json: invalid fraction at " + i);
                while (i < s.Length && s[i] >= '0' && s[i] <= '9') i++;
            }
            if (i < s.Length && (s[i] == 'e' || s[i] == 'E'))
            {
                i++;
                if (i < s.Length && (s[i] == '+' || s[i] == '-')) i++;
                if (i >= s.Length || s[i] < '0' || s[i] > '9') throw new FormatException("json: invalid exponent at " + i);
                while (i < s.Length && s[i] >= '0' && s[i] <= '9') i++;
            }
            if (!double.TryParse(s.Substring(start, i - start), NumberStyles.Float, CultureInfo.InvariantCulture, out var d)
                || double.IsNaN(d) || double.IsInfinity(d))
                throw new FormatException("json: number out of range at " + start);
            return d;
        }

        static string String(string s, ref int i)
        {
            if (i >= s.Length || s[i] != '"') throw new FormatException("json: expected string at " + i);
            i++;
            var start = i;
            while (i < s.Length)
            {
                var c = s[i];
                if (c == '"')
                {
                    var plain = s.Substring(start, i - start);
                    i++;
                    return plain;
                }
                if (c == '\\') break;
                if (c < ' ') throw new FormatException("json: unescaped control character at " + i);
                i++;
            }
            var sb = new StringBuilder();
            if (i > start) sb.Append(s, start, i - start);
            while (i < s.Length && s[i] != '"')
            {
                var c = s[i++];
                if (c != '\\')
                {
                    if (c < ' ') throw new FormatException("json: unescaped control character at " + (i - 1));
                    sb.Append(c);
                    continue;
                }
                if (i >= s.Length) throw new FormatException("json: unterminated escape");
                c = s[i++];
                switch (c)
                {
                    case '"': sb.Append('"'); break;
                    case '\\': sb.Append('\\'); break;
                    case '/': sb.Append('/'); break;
                    case 'n': sb.Append('\n'); break;
                    case 't': sb.Append('\t'); break;
                    case 'r': sb.Append('\r'); break;
                    case 'b': sb.Append('\b'); break;
                    case 'f': sb.Append('\f'); break;
                    case 'u':
                        if (i + 4 > s.Length) throw new FormatException("json: truncated unicode escape at " + i);
                        if (!int.TryParse(s.Substring(i, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out var code))
                            throw new FormatException("json: invalid unicode escape at " + i);
                        sb.Append((char)code);
                        i += 4;
                        break;
                    default: throw new FormatException("json: invalid escape '\\" + c + "' at " + (i - 1));
                }
            }
            if (i >= s.Length || s[i] != '"') throw new FormatException("json: unterminated string");
            i++;
            return sb.ToString();
        }

        static List<object> Array(string s, ref int i, int depth)
        {
            var list = new List<object>();
            i++;
            Space(s, ref i);
            if (i >= s.Length) throw new FormatException("json: unterminated array");
            if (s[i] == ']') { i++; return list; }
            while (true)
            {
                list.Add(Value(s, ref i, depth));
                Space(s, ref i);
                if (i >= s.Length) throw new FormatException("json: unterminated array");
                if (s[i] == ']') { i++; return list; }
                if (s[i] != ',') throw new FormatException("json: expected ',' or ']' at " + i);
                i++;
            }
        }

        static Dictionary<string, object> Object(string s, ref int i, int depth)
        {
            var map = new Dictionary<string, object>();
            i++;
            Space(s, ref i);
            if (i >= s.Length) throw new FormatException("json: unterminated object");
            if (s[i] == '}') { i++; return map; }
            while (true)
            {
                Space(s, ref i);
                if (i >= s.Length || s[i] != '"') throw new FormatException("json: expected string key at " + i);
                var key = String(s, ref i);
                Space(s, ref i);
                if (i >= s.Length || s[i] != ':') throw new FormatException("json: expected ':' at " + i);
                i++;
                map[key] = Value(s, ref i, depth);
                Space(s, ref i);
                if (i >= s.Length) throw new FormatException("json: unterminated object");
                if (s[i] == '}') { i++; return map; }
                if (s[i] != ',') throw new FormatException("json: expected ',' or '}' at " + i);
                i++;
            }
        }

        static void Write(StringBuilder sb, object v)
        {
            switch (v)
            {
                case null: sb.Append("null"); break;
                case bool b: sb.Append(b ? "true" : "false"); break;
                case string s: Quote(sb, s); break;
                case int n: sb.Append(n.ToString(CultureInfo.InvariantCulture)); break;
                case double d:
                    if (double.IsNaN(d) || double.IsInfinity(d))
                        throw new ArgumentException("json: cannot write non-finite double");
                    sb.Append(d.ToString("R", CultureInfo.InvariantCulture));
                    break;
                case IDictionary<string, object> map:
                    sb.Append('{');
                    if (map.Count <= 1)
                    {
                        foreach (var kv in map)
                        {
                            Quote(sb, kv.Key);
                            sb.Append(':');
                            Write(sb, kv.Value);
                        }
                    }
                    else
                    {
                        var keys = new string[map.Count];
                        map.Keys.CopyTo(keys, 0);
                        System.Array.Sort(keys, StringComparer.Ordinal);
                        for (var k = 0; k < keys.Length; k++)
                        {
                            if (k > 0) sb.Append(',');
                            Quote(sb, keys[k]);
                            sb.Append(':');
                            Write(sb, map[keys[k]]);
                        }
                    }
                    sb.Append('}');
                    break;
                case System.Collections.IEnumerable list:
                    sb.Append('[');
                    var head = true;
                    foreach (var x in list)
                    {
                        if (!head) sb.Append(',');
                        head = false;
                        Write(sb, x);
                    }
                    sb.Append(']');
                    break;
                default: throw new ArgumentException("json: cannot write " + v.GetType().Name);
            }
        }

        static void Quote(StringBuilder sb, string s)
        {
            sb.Append('"');
            foreach (var c in s)
            {
                if (c == '"' || c == '\\') sb.Append('\\').Append(c);
                else if (c == '\n') sb.Append("\\n");
                else if (c == '\r') sb.Append("\\r");
                else if (c == '\t') sb.Append("\\t");
                else if (c < ' ') sb.Append("\\u").Append(((int)c).ToString("x4"));
                else sb.Append(c);
            }
            sb.Append('"');
        }
    }
}
