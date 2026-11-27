using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace F2U
{
    static class Json
    {
        public static object Parse(string text)
        {
            var i = 0;
            var value = Value(text, ref i);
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

        public static Dictionary<string, object> Obj(this object v) => v as Dictionary<string, object>;
        public static List<object> Arr(this object v) => v as List<object> ?? Empty;
        public static string Str(this object v) => v as string;
        public static double Num(this object v) => v is double d ? d : 0;
        public static int Int(this object v) => (int)Math.Round(v.Num());
        public static bool Flag(this object v) => v is bool b && b;
        public static object At(this object v, string key) =>
            v is Dictionary<string, object> d && d.TryGetValue(key, out var x) ? x : null;

        static readonly List<object> Empty = new List<object>();

        static void Space(string s, ref int i)
        {
            while (i < s.Length && char.IsWhiteSpace(s[i])) i++;
        }

        static object Value(string s, ref int i)
        {
            Space(s, ref i);
            if (i >= s.Length) throw new FormatException("json: unexpected end");
            var c = s[i];
            if (c == '{') return Object(s, ref i);
            if (c == '[') return Array(s, ref i);
            if (c == '"') return String(s, ref i);
            if (Word(s, ref i, "true")) return true;
            if (Word(s, ref i, "false")) return false;
            if (Word(s, ref i, "null")) return null;
            return Number(s, ref i);
        }

        static bool Word(string s, ref int i, string word)
        {
            if (string.CompareOrdinal(s, i, word, 0, word.Length) != 0) return false;
            i += word.Length;
            return true;
        }

        static object Number(string s, ref int i)
        {
            var start = i;
            while (i < s.Length && "+-0123456789.eE".IndexOf(s[i]) >= 0) i++;
            if (start == i) throw new FormatException("json: unexpected character at " + i);
            return double.Parse(s.Substring(start, i - start), CultureInfo.InvariantCulture);
        }

        static string String(string s, ref int i)
        {
            var sb = new StringBuilder();
            i++;
            while (i < s.Length && s[i] != '"')
            {
                var c = s[i++];
                if (c != '\\') { sb.Append(c); continue; }
                c = s[i++];
                switch (c)
                {
                    case 'n': sb.Append('\n'); break;
                    case 't': sb.Append('\t'); break;
                    case 'r': sb.Append('\r'); break;
                    case 'b': sb.Append('\b'); break;
                    case 'f': sb.Append('\f'); break;
                    case 'u':
                        sb.Append((char)int.Parse(s.Substring(i, 4), NumberStyles.HexNumber, CultureInfo.InvariantCulture));
                        i += 4;
                        break;
                    default: sb.Append(c); break;
                }
            }
            i++;
            return sb.ToString();
        }

        static List<object> Array(string s, ref int i)
        {
            var list = new List<object>();
            i++;
            Space(s, ref i);
            if (s[i] == ']') { i++; return list; }
            while (true)
            {
                list.Add(Value(s, ref i));
                Space(s, ref i);
                if (s[i++] == ']') return list;
            }
        }

        static Dictionary<string, object> Object(string s, ref int i)
        {
            var map = new Dictionary<string, object>();
            i++;
            Space(s, ref i);
            if (s[i] == '}') { i++; return map; }
            while (true)
            {
                Space(s, ref i);
                var key = String(s, ref i);
                Space(s, ref i);
                i++;
                map[key] = Value(s, ref i);
                Space(s, ref i);
                if (s[i++] == '}') return map;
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
                case double d: sb.Append(d.ToString("R", CultureInfo.InvariantCulture)); break;
                case IDictionary<string, object> map:
                    sb.Append('{');
                    var first = true;
                    foreach (var kv in map)
                    {
                        if (!first) sb.Append(',');
                        first = false;
                        Quote(sb, kv.Key);
                        sb.Append(':');
                        Write(sb, kv.Value);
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
