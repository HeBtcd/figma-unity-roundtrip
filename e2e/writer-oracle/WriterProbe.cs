// Runs only in the throwaway 2022.3 project created by unity.mjs.
using System;
using System.IO;
using System.Linq;
using System.Text;
using System.Collections.Generic;
using UnityEditor;
using UnityEngine;
using UnityEngine.UI;
using TMPro;
using Object = UnityEngine.Object;

public static class WriterProbe
{
    [Serializable] sealed class Assets
    {
        public string editor, tmp, archive, sprite;
    }

    [Serializable] sealed class Node
    {
        public string id, name, script, text, font, material, sprite;
        public int parent, order, layer, horizontal, vertical, style;
        public bool active, enabled, rich, wrap, aspect, raycast;
        public Vector2 lo, hi, size, position, pivot;
        public Color color;
        public float fontSize, fontSizeBase;
        public string[] components, componentIds, owners;
    }

    [Serializable] sealed class Tree
    {
        public string path, type, error;
        public List<Node> nodes = new List<Node>();
    }

    static string Id(Object obj)
    {
        if (!obj) return "";
        if (!AssetDatabase.TryGetGUIDAndLocalFileIdentifier(obj, out string guid, out long fileId))
            throw new InvalidOperationException("Cannot identify " + obj.name);
        return guid + ":" + fileId;
    }

    static string FileInProject(string file) => Path.Combine(Path.GetDirectoryName(Application.dataPath), file);

    // Resolve actual installed TMP assets instead of embedding a project's GUIDs.
    public static void Prepare()
    {
        var package = UnityEditor.PackageManager.PackageInfo.FindForAssembly(typeof(TextMeshProUGUI).Assembly);
        string archive = Path.Combine(package.resolvedPath, "Package Resources", "TMP Essential Resources.unitypackage");
        if (!File.Exists(archive)) throw new FileNotFoundException("Missing TMP Essential Resources", archive);

        const string png = "Assets/Fixture.png";
        var texture = new Texture2D(2, 2, TextureFormat.RGBA32, false);
        texture.SetPixels(new[] { Color.red, Color.green, Color.blue, Color.white });
        texture.Apply();
        File.WriteAllBytes(FileInProject(png), texture.EncodeToPNG());
        Object.DestroyImmediate(texture);
        AssetDatabase.ImportAsset(png, ImportAssetOptions.ForceSynchronousImport);
        var importer = (TextureImporter)AssetImporter.GetAtPath(png);
        importer.textureType = TextureImporterType.Sprite;
        importer.spriteImportMode = SpriteImportMode.Single;
        importer.SaveAndReimport();
        var sprite = AssetDatabase.LoadAssetAtPath<Sprite>(png);
        if (!sprite) throw new InvalidOperationException("Sprite fixture not imported");
        var assets = new Assets {
            editor = Application.unityVersion, tmp = package.version,
            archive = archive, sprite = Id(sprite)
        };
        File.WriteAllText(FileInProject("resources.json"), JsonUtility.ToJson(assets), new UTF8Encoding(false));
    }

    static void Walk(Tree tree, Transform tr, int parent, int order)
    {
        var go = tr.gameObject;
        var r = tr as RectTransform;
        if (!r) throw new InvalidOperationException("Missing RectTransform on " + go.name);
        var cs = go.GetComponents<Component>();
        var n = new Node {
            id = Id(go), name = go.name, parent = parent, order = order, active = go.activeSelf, layer = go.layer,
            lo = r.anchorMin, hi = r.anchorMax, size = r.sizeDelta, position = r.anchoredPosition, pivot = r.pivot,
            components = cs.Select(c => c ? c.GetType().Name : "missing").ToArray(),
            componentIds = cs.Select(c => Id(c)).ToArray(), owners = cs.Select(c => c ? Id(c.gameObject) : "").ToArray()
        };
        var tmp = go.GetComponent<TextMeshProUGUI>();
        if (tmp)
        {
            var so = new SerializedObject(tmp);
            n.script = Id(MonoScript.FromMonoBehaviour(tmp));
            n.text = tmp.text;
            n.fontSize = tmp.fontSize;
            n.fontSizeBase = so.FindProperty("m_fontSizeBase").floatValue;
            n.color = tmp.color;
            n.horizontal = (int)tmp.horizontalAlignment;
            n.vertical = (int)tmp.verticalAlignment;
            n.style = (int)tmp.fontStyle;
            n.enabled = tmp.enabled;
            n.rich = tmp.richText;
            n.wrap = tmp.enableWordWrapping;
            n.font = Id(so.FindProperty("m_fontAsset").objectReferenceValue);
            n.material = Id(so.FindProperty("m_sharedMaterial").objectReferenceValue);
        }
        var image = go.GetComponent<Image>();
        if (image)
        {
            n.script = Id(MonoScript.FromMonoBehaviour(image));
            n.sprite = Id(image.sprite);
            n.color = image.color;
            n.aspect = image.preserveAspect;
            n.raycast = image.raycastTarget;
            n.enabled = image.enabled;
        }
        int index = tree.nodes.Count;
        tree.nodes.Add(n);
        for (int i = 0; i < tr.childCount; i++) Walk(tree, tr.GetChild(i), index, i);
    }

    public static void Capture()
    {
        using (var file = new FileStream(FileInProject("readback.jsonl"), FileMode.CreateNew, FileAccess.Write))
        using (var w = new StreamWriter(file, new UTF8Encoding(false)))
        {
            foreach (var path in File.ReadAllLines(FileInProject("paths.txt")))
            {
                var tree = new Tree { path = path };
                try
                {
                    var go = AssetDatabase.LoadAssetAtPath<GameObject>(path);
                    if (!go) throw new InvalidOperationException("not loaded");
                    tree.type = PrefabUtility.GetPrefabAssetType(go).ToString();
                    Walk(tree, go.transform, -1, 0);
                }
                catch (Exception error) { tree.error = error.ToString(); }
                w.WriteLine(JsonUtility.ToJson(tree));
            }
        }
    }
}
