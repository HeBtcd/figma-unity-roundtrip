using System;
using System.Collections.Generic;
using UnityEditor;
using UnityEngine;

namespace F2U
{
    [Serializable]
    class Edit
    {
        public int group;
        public string path;
        public string beforeKey, afterKey;
        public bool beforeNull, afterNull;
        public List<GameObject> made;
        public List<string> ids;
        public List<string> assets;

        public void SetBefore(string text)
        {
            beforeNull = text == null;
            beforeKey = text == null ? null : TextCache.Store(text);
        }

        public void SetAfter(string text)
        {
            afterNull = text == null;
            afterKey = text == null ? null : TextCache.Store(text);
        }

        public string BeforeText()
        {
            if (beforeNull) return null;
            if (string.IsNullOrEmpty(beforeKey)) throw new InvalidOperationException("Missing before cache key for " + path);
            return TextCache.Read(beforeKey, "before state for " + path);
        }

        public string AfterText()
        {
            if (afterNull) return null;
            if (string.IsNullOrEmpty(afterKey)) throw new InvalidOperationException("Missing after cache key for " + path);
            return TextCache.Read(afterKey, "after state for " + path);
        }

        public void AddCacheKeys(HashSet<string> keys)
        {
            if (!string.IsNullOrEmpty(beforeKey)) keys.Add(beforeKey);
            if (!string.IsNullOrEmpty(afterKey)) keys.Add(afterKey);
        }
    }

    class Journal : ScriptableSingleton<Journal>
    {
        public List<Edit> edits = new List<Edit>();

        public static void Collapse(int group)
        {
            foreach (var e in instance.edits)
                if (e.group >= group) e.group = group;
        }
    }
}
