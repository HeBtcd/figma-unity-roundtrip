using System;
using System.Collections.Generic;
using UnityEditor;
using UnityEngine;

namespace F2U
{
    [Serializable]
    class Edit { public int group; public string path, before, after; public List<GameObject> made; public List<string> ids; public List<string> assets; }

    class Journal : ScriptableSingleton<Journal>
    {
        public List<Edit> edits = new List<Edit>();

        public static void Collapse(int group)
        {
            var g = Undo.GetCurrentGroup();
            foreach (var e in instance.edits)
                if (e.group >= group) e.group = g;
        }
    }
}
