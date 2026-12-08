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
        [NonSerialized] string beforeText, afterText;
        [NonSerialized] bool beforeBuffered, afterBuffered;
        public List<GameObject> made;
        public List<string> ids;
        public List<string> assets;

        public void SetBefore(string text)
        {
            beforeNull = text == null;
            beforeText = text;
            beforeBuffered = text != null;
            beforeKey = null;
        }

        public void SetAfter(string text)
        {
            afterNull = text == null;
            afterText = text;
            afterBuffered = text != null;
            afterKey = null;
        }

        public string BeforeText()
        {
            if (beforeNull) return null;
            if (beforeBuffered) return beforeText;
            if (string.IsNullOrEmpty(beforeKey)) throw new InvalidOperationException("Missing before cache key for " + path);
            beforeText = TextCache.Read(beforeKey, "before state for " + path);
            beforeBuffered = true;
            return beforeText;
        }

        public string AfterText()
        {
            if (afterNull) return null;
            if (afterBuffered) return afterText;
            if (string.IsNullOrEmpty(afterKey)) throw new InvalidOperationException("Missing after cache key for " + path);
            afterText = TextCache.Read(afterKey, "after state for " + path);
            afterBuffered = true;
            return afterText;
        }

        public void FlushToCache()
        {
            if (!beforeNull && beforeBuffered && string.IsNullOrEmpty(beforeKey))
                beforeKey = TextCache.Store(beforeText);
            if (!afterNull && afterBuffered && string.IsNullOrEmpty(afterKey))
                afterKey = TextCache.Store(afterText);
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
