using System.Collections.Generic;
using System.Linq;
using System.Text.RegularExpressions;

namespace F2U
{
    static class Gids
    {
        public static ulong Fold(ulong a, ulong b) => (a ^ b) & 0x7fffffffffffffffUL;

        public static ulong FileId(ulong objectId, ulong prefabId) => prefabId != 0 ? Fold(prefabId, objectId) : objectId;

        public static string Asset(string guid, ulong objectId, ulong prefabId) => $"GlobalObjectId_V1-1-{guid}-{FileId(objectId, prefabId)}-0";

        public static string MoveMembers(string text, string guid, ulong fromRoot, ulong toRoot, ulong rootSource, IEnumerable<ulong> sources)
        {
            if (text == null || string.IsNullOrEmpty(guid)) return text;
            ulong was = Fold(fromRoot, rootSource), now = Fold(toRoot, rootSource);
            if (was == now) return text;
            var map = new Dictionary<string, string>(System.StringComparer.Ordinal);
            foreach (var x in sources.Where(x => x != 0).Distinct())
            {
                var fromId = "\"" + Asset(guid, Fold(was, x), 0) + "\"";
                var toId = "\"" + Asset(guid, Fold(now, x), 0) + "\"";
                if (fromId != toId) map[fromId] = toId;
            }
            if (map.Count == 0) return text;
            return Regex.Replace(text, "\"GlobalObjectId_V1-1-" + Regex.Escape(guid) + "-\\d+-0\"",
                m => map.TryGetValue(m.Value, out var rep) ? rep : m.Value);
        }
    }
}
