using System.Collections.Generic;
using System.Linq;

namespace F2U
{
    static class Gids
    {
        public static ulong Fold(ulong a, ulong b) => (a ^ b) & 0x7fffffffffffffffUL;

        public static ulong FileId(ulong objectId, ulong prefabId) => prefabId != 0 ? Fold(prefabId, objectId) : objectId;

        public static string Asset(string guid, ulong objectId, ulong prefabId) => $"GlobalObjectId_V1-1-{guid}-{FileId(objectId, prefabId)}-0";

        public static string MoveMembers(string text, string guid, ulong fromRoot, ulong toRoot, ulong rootSource, IEnumerable<ulong> sources)
        {
            if (text == null) return null;
            ulong was = Fold(fromRoot, rootSource), now = Fold(toRoot, rootSource);
            foreach (var x in sources.Where(x => x != 0).Distinct())
                text = text.Replace("\"" + Asset(guid, Fold(was, x), 0) + "\"", "\"" + Asset(guid, Fold(now, x), 0) + "\"");
            return text;
        }
    }
}
