// Copy into an isolated test project's Assets/Editor. This is an independent
// Editor observation of imported assets, including Unity's own file IDs.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using UnityEditor;
using UnityEngine;

public static class Oracle
{
    [Serializable]
    sealed class Node
    {
        public string name, id, text;
        public int parent;
        public bool active;
        public Vector2 lo, hi, sizeDelta, anchored, pivot;
        public float fontSize;
        public string[] components, componentIds;
    }

    [Serializable]
    sealed class Tree
    {
        public string path, error;
        public List<Node> nodes = new List<Node>();
    }

    static string Id(UnityEngine.Object obj) => GlobalObjectId.GetGlobalObjectIdSlow(obj).ToString();

    static void Walk(Tree tree, Transform t, int parent)
    {
        var components = t.GetComponents<Component>();
        var node = new Node {
            id = Id(t.gameObject), name = t.name, parent = parent, active = t.gameObject.activeSelf,
            components = components.Select(c => c ? c.GetType().Name : "missing").ToArray(),
            componentIds = components.Select(c => c ? Id(c) : "").ToArray()
        };
        if (t is RectTransform rect)
        {
            node.lo = rect.anchorMin;
            node.hi = rect.anchorMax;
            node.sizeDelta = rect.sizeDelta;
            node.anchored = rect.anchoredPosition;
            node.pivot = rect.pivot;
        }
        var tmp = t.GetComponent<TMPro.TextMeshProUGUI>();
        if (tmp)
        {
            node.text = tmp.text;
            node.fontSize = tmp.fontSize;
        }
        int index = tree.nodes.Count;
        tree.nodes.Add(node);
        foreach (Transform child in t) Walk(tree, child, index);
    }

    public static void Run()
    {
        var root = Path.GetDirectoryName(Application.dataPath);
        var assets = File.ReadAllLines(Path.Combine(root, "list.txt"));
        var output = Path.Combine(root, "oracle.jsonl");
        using (var file = new FileStream(output, FileMode.CreateNew, FileAccess.Write))
        using (var writer = new StreamWriter(file, new UTF8Encoding(false)))
        {
            foreach (string path in assets)
            {
                var tree = new Tree { path = path };
                try
                {
                    var go = AssetDatabase.LoadAssetAtPath<GameObject>(path);
                    if (!go) throw new InvalidOperationException("not loaded");
                    Walk(tree, go.transform, -1);
                }
                catch (Exception e) { tree.error = e.Message; }
                writer.WriteLine(JsonUtility.ToJson(tree));
            }
        }
    }
}
