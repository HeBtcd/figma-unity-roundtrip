using System;
using System.Collections.Generic;
using System.Globalization;

namespace F2U
{
    enum MirrorShape { Number, Integer, Bool, String, Enum, Color, Vector, List, Struct, Other }

    // One serialized slot of a mirror component, as the structural map sees it. The editor adapts
    // SerializedProperty to it (Apply.PropertySlot); nothing here depends on the engine.
    interface IMirrorSlot
    {
        MirrorShape Shape { get; }
        // Enum: member names. Struct: field names. Vector: component names.
        IReadOnlyList<string> Names { get; }
        IMirrorSlot Field(string name);
        IMirrorSlot Element(int index);
        void Resize(int count);
        void SetNumber(double value);
        void SetBool(bool value);
        void SetString(string value);
        void SetMember(int index);
        void SetColor(double r, double g, double b, double a);
        void SetVector(double[] components);
    }

    // The structural map from a Figma value (as JSON) into a mirror slot. Every value lands by its
    // structure or yields errors naming the path; no table converts anything.
    //   number → Number, or Integer when whole      bool → Bool        string → String
    //   string → Enum member of exactly that name   {r,g,b,a} → Color  {x,y,…} → Vector
    //   list → List, element by element
    //   object → Struct, field by field: a field the value lacks is an error (a value Figma did
    //            not give is not invented); a key the struct lacks is not read (the struct declares
    //            what it holds)
    static class Mirror
    {
        public static List<string> Write(IMirrorSlot slot, object value, string at)
        {
            var errors = new List<string>();
            Into(slot, value, at, errors);
            return errors;
        }

        static void Into(IMirrorSlot slot, object v, string at, List<string> errors)
        {
            void Wrong(string want) => errors.Add($"{at}: expected {want}, got {Describe(v)}");
            switch (slot.Shape)
            {
                case MirrorShape.Number:
                    if (v is double d) slot.SetNumber(d); else Wrong("a number");
                    return;
                case MirrorShape.Integer:
                    if (v is double i && i == Math.Floor(i) && !double.IsInfinity(i)) slot.SetNumber(i); else Wrong("a whole number");
                    return;
                case MirrorShape.Bool:
                    if (v is bool b) slot.SetBool(b); else Wrong("a bool");
                    return;
                case MirrorShape.String:
                    if (v is string s) slot.SetString(s); else Wrong("a string");
                    return;
                case MirrorShape.Enum:
                {
                    var k = v is string name ? IndexOf(slot.Names, name) : -1;
                    if (k >= 0) slot.SetMember(k);
                    else if (v is string) errors.Add($"{at}: no member {v} in [{string.Join(", ", slot.Names)}]");
                    else Wrong("an enum member name");
                    return;
                }
                case MirrorShape.Color:
                {
                    var c = Numbers(v, new[] { "r", "g", "b", "a" });
                    if (c != null) slot.SetColor(c[0], c[1], c[2], c[3]); else Wrong("{r, g, b, a}");
                    return;
                }
                case MirrorShape.Vector:
                {
                    var names = new string[slot.Names.Count];
                    for (var n = 0; n < names.Length; n++) names[n] = slot.Names[n];
                    var c = Numbers(v, names);
                    if (c != null) slot.SetVector(c); else Wrong("{" + string.Join(", ", names) + "}");
                    return;
                }
                case MirrorShape.List:
                    if (!(v is List<object> items)) { Wrong("a list"); return; }
                    slot.Resize(items.Count);
                    for (var n = 0; n < items.Count; n++) Into(slot.Element(n), items[n], $"{at}[{n}]", errors);
                    return;
                case MirrorShape.Struct:
                    if (!(v is Dictionary<string, object> fields)) { Wrong("an object"); return; }
                    foreach (var f in slot.Names)
                    {
                        if (fields.TryGetValue(f, out var fv)) Into(slot.Field(f), fv, $"{at}.{f}", errors);
                        else errors.Add($"{at}.{f}: absent");
                    }
                    return;
                default:
                    errors.Add($"{at}: this property has no Figma shape");
                    return;
            }
        }

        static double[] Numbers(object v, string[] keys)
        {
            if (!(v is Dictionary<string, object> o)) return null;
            var out_ = new double[keys.Length];
            for (var n = 0; n < keys.Length; n++)
            {
                if (!o.TryGetValue(keys[n], out var x) || !(x is double d)) return null;
                out_[n] = d;
            }
            return out_;
        }

        static int IndexOf(IReadOnlyList<string> names, string name)
        {
            for (var n = 0; n < names.Count; n++) if (string.Equals(names[n], name, StringComparison.Ordinal)) return n;
            return -1;
        }

        static string Describe(object v) =>
            v == null ? "null" : v is string s ? "\"" + s + "\"" : v is double d ? d.ToString("R", CultureInfo.InvariantCulture)
            : v is bool b ? (b ? "true" : "false") : v is List<object> ? "a list" : v is Dictionary<string, object> ? "an object" : v.GetType().Name;
    }
}
