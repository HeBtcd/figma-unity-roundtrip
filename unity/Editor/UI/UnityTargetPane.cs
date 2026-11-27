using System;
using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEditor.UIElements;
using UnityEngine;
using UnityEngine.SceneManagement;
using UnityEngine.UIElements;
using Object = UnityEngine.Object;

namespace F2U
{
    enum TargetPaneMode
    {
        Hierarchy,
        TypePicker,
    }

    readonly struct TypeEntry
    {
        public readonly string shortName;
        public readonly string groupName;
        public readonly string addr;
        public readonly Texture icon;

        public TypeEntry(string shortName, string groupName, string addr, Texture icon)
        {
            this.shortName = shortName;
            this.groupName = groupName;
            this.addr = addr;
            this.icon = icon;
        }
    }

    sealed class UnityTargetPane : IDisposable
    {
        public VisualElement Root { get; }

        readonly ToolbarToggle hierToggle;
        readonly ToolbarToggle typeToggle;
        readonly ObjectField rootPickerField;
        readonly ToolbarSearchField typeSearchField;
        readonly TreeView treeView;
        readonly ListView typeListView;

        readonly Dictionary<GameObject, int> treeIds = new Dictionary<GameObject, int>();
        readonly List<TypeEntry> allTypes = new List<TypeEntry>();
        readonly List<TypeEntry> shownTypes = new List<TypeEntry>();

        Scene previewScene;
        GameObject previewRoot;
        string hostAssetPath;
        GameObject typeScratchGo;
        GameObject typeScratchPlainGo;
        TargetPaneMode mode = TargetPaneMode.Hierarchy;

        GameObject selectedGo;
        string selectedTypeAddr;
        bool suppressing;

        IReadOnlyDictionary<string, List<TreeNode>> byUnity = new Dictionary<string, List<TreeNode>>();
        IReadOnlyCollection<string> activeNodeTypeAddrs = Array.Empty<string>();
        Func<List<object>, bool> isRowWritable = _ => false;

        public GameObject SelectedGameObject => selectedGo;
        public string HostAssetPath => hostAssetPath;
        public TargetPaneMode Mode => mode;

        public event Action<Object, string> TargetSelected;
        public event Action<TreeNode, List<object>> UnpairRequested;
        public event Action<string> JumpToFigmaNodeRequested;

        public UnityTargetPane(Func<List<object>, bool> isRowWritable)
        {
            this.isRowWritable = isRowWritable ?? (_ => false);

            Root = new VisualElement();
            Root.AddToClassList("f2u-pane");

            var bar = new Toolbar();
            bar.AddToClassList("f2u-col-bar");

            hierToggle = new ToolbarToggle { tooltip = "Hierarchy", value = true };
            hierToggle.Add(NativeUi.Icon("UnityEditor.SceneHierarchyWindow"));
            hierToggle.RegisterValueChangedCallback(e =>
            {
                if (e.newValue) SetMode(TargetPaneMode.Hierarchy);
                else if (mode == TargetPaneMode.Hierarchy) hierToggle.SetValueWithoutNotify(true);
            });
            bar.Add(hierToggle);

            typeToggle = new ToolbarToggle { tooltip = "Types", value = false };
            typeToggle.Add(NativeUi.Icon("FilterByType"));
            typeToggle.RegisterValueChangedCallback(e =>
            {
                if (e.newValue) SetMode(TargetPaneMode.TypePicker);
                else if (mode == TargetPaneMode.TypePicker) typeToggle.SetValueWithoutNotify(true);
            });
            bar.Add(typeToggle);

            rootPickerField = new ObjectField
            {
                objectType = typeof(GameObject),
                allowSceneObjects = false,
                tooltip = "Prefab",
            };
            rootPickerField.AddToClassList("f2u-root-object-field");
            rootPickerField.RegisterValueChangedCallback(e =>
            {
                if (suppressing) return;
                var asset = e.newValue as GameObject;
                if (asset == null)
                {
                    UnloadRoot();
                    return;
                }
                var path = AssetDatabase.GetAssetPath(asset);
                if (string.IsNullOrEmpty(path) || !path.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase))
                {
                    RestoreRootPickerValue();
                    return;
                }
                LoadPrefabRoot(asset, path);
                if (previewRoot != null)
                {
                    SelectTreeGameObjectWithoutNotify(previewRoot);
                    TargetSelected?.Invoke(previewRoot, hostAssetPath);
                }
            });
            bar.Add(rootPickerField);

            typeSearchField = new ToolbarSearchField();
            typeSearchField.AddToClassList("f2u-search");
            typeSearchField.style.display = DisplayStyle.None;
            typeSearchField.RegisterValueChangedCallback(_ => FilterTypes());
            bar.Add(typeSearchField);

            Root.Add(bar);

            treeView = new TreeView
            {
                fixedItemHeight = NativeUi.RowHeight,
                selectionType = SelectionType.Single,
                makeItem = MakeTreeRow,
                bindItem = (el, i) => BindTreeRow(el, treeView.GetItemDataForIndex<GameObject>(i)),
            };
            treeView.AddToClassList("f2u-scroll");
            treeView.selectionChanged += picked =>
            {
                if (suppressing) return;
                var go = picked.FirstOrDefault() as GameObject;
                if (go == null) return;
                selectedGo = go;
                selectedTypeAddr = null;
                TargetSelected?.Invoke(go, hostAssetPath);
            };
            Root.Add(treeView);

            typeListView = new ListView
            {
                fixedItemHeight = NativeUi.RowHeight,
                selectionType = SelectionType.Single,
                itemsSource = shownTypes,
                makeItem = MakeTypeRow,
                bindItem = BindTypeRow,
            };
            typeListView.AddToClassList("f2u-scroll");
            typeListView.style.display = DisplayStyle.None;
            typeListView.selectionChanged += picked =>
            {
                if (suppressing) return;
                if (picked.FirstOrDefault() is TypeEntry entry)
                {
                    selectedGo = null;
                    selectedTypeAddr = entry.addr;
                    var obj = EnsureScratchObjectForType(entry.addr);
                    if (obj != null) TargetSelected?.Invoke(obj, null);
                }
            };
            Root.Add(typeListView);

            BuildTypeEntries();
            FilterTypes();
            Root.RegisterCallback<DetachFromPanelEvent>(_ => Dispose());
        }

        public void SetMode(TargetPaneMode next)
        {
            mode = next;
            hierToggle.SetValueWithoutNotify(next == TargetPaneMode.Hierarchy);
            typeToggle.SetValueWithoutNotify(next == TargetPaneMode.TypePicker);
            rootPickerField.style.display = next == TargetPaneMode.Hierarchy ? DisplayStyle.Flex : DisplayStyle.None;
            typeSearchField.style.display = next == TargetPaneMode.TypePicker ? DisplayStyle.Flex : DisplayStyle.None;
            treeView.style.display = next == TargetPaneMode.Hierarchy && previewRoot != null ? DisplayStyle.Flex : DisplayStyle.None;
            typeListView.style.display = next == TargetPaneMode.TypePicker ? DisplayStyle.Flex : DisplayStyle.None;
        }

        public void SetPairingIndex(IReadOnlyDictionary<string, List<TreeNode>> byUnity, IReadOnlyCollection<string> activeNodeTypes)
        {
            this.byUnity = byUnity ?? new Dictionary<string, List<TreeNode>>();
            activeNodeTypeAddrs = activeNodeTypes ?? Array.Empty<string>();
            treeView.RefreshItems();
            typeListView.RefreshItems();
        }

        public void ClearTarget()
        {
            suppressing = true;
            try
            {
                selectedGo = null;
                selectedTypeAddr = null;
                treeView.ClearSelection();
                typeListView.ClearSelection();
            }
            finally { suppressing = false; }
        }

        public void UnloadRoot()
        {
            ClearTarget();
            ClosePreviewScene();
            hostAssetPath = null;
            rootPickerField.SetValueWithoutNotify(null);
            rootPickerField.tooltip = "Prefab";
            treeView.SetRootItems(new List<TreeViewItemData<GameObject>>());
            treeView.Rebuild();
            treeView.style.display = DisplayStyle.None;
        }

        public Object JumpToObject(string gid)
        {
            if (string.IsNullOrEmpty(gid)) return null;
            if (!GlobalObjectId.TryParse(gid, out var parsed)) return null;
            var assetPath = AssetDatabase.GUIDToAssetPath(parsed.assetGUID);
            if (!string.IsNullOrEmpty(assetPath) && assetPath.EndsWith(".prefab", StringComparison.OrdinalIgnoreCase))
            {
                if (!string.Equals(hostAssetPath, assetPath, StringComparison.OrdinalIgnoreCase) || previewRoot == null)
                {
                    var asset = AssetDatabase.LoadAssetAtPath<GameObject>(assetPath);
                    if (asset == null) return null;
                    LoadPrefabRoot(asset, assetPath);
                }
                SetMode(TargetPaneMode.Hierarchy);
                if (previewRoot == null) return null;

                Object matchedObj = null;
                GameObject matchedGo = null;
                foreach (var t in previewRoot.GetComponentsInChildren<Transform>(true))
                {
                    if (Apply.GidInAsset(t.gameObject, hostAssetPath) == gid)
                    {
                        matchedGo = t.gameObject;
                        matchedObj = t.gameObject;
                        break;
                    }
                    foreach (var c in t.GetComponents<Component>())
                    {
                        if (c == null) continue;
                        if (Apply.GidInAsset(c, hostAssetPath) == gid)
                        {
                            matchedGo = t.gameObject;
                            matchedObj = c;
                            break;
                        }
                    }
                    if (matchedObj != null) break;
                }

                if (matchedGo != null)
                {
                    SelectTreeGameObjectWithoutNotify(matchedGo);
                    return matchedObj;
                }
            }

            var resolved = Apply.Resolve(gid);
            if (resolved != null)
            {
                SetMode(TargetPaneMode.Hierarchy);
                UnloadRoot();
                return resolved;
            }
            return null;
        }

        public Object JumpToTypeQuietCheck(string typeAddr) => EnsureScratchObjectForType(typeAddr);

        public Object JumpToType(string typeAddr)
        {
            if (string.IsNullOrEmpty(typeAddr)) return null;
            SetMode(TargetPaneMode.TypePicker);
            selectedGo = null;
            selectedTypeAddr = typeAddr;

            var idx = shownTypes.FindIndex(e => e.addr == typeAddr);
            if (idx < 0 && !string.IsNullOrEmpty(typeSearchField.value))
            {
                typeSearchField.SetValueWithoutNotify("");
                FilterTypes();
                idx = shownTypes.FindIndex(e => e.addr == typeAddr);
            }

            suppressing = true;
            try
            {
                if (idx >= 0)
                {
                    typeListView.SetSelectionWithoutNotify(new[] { idx });
                    typeListView.ScrollToItem(idx);
                }
                else
                {
                    typeListView.ClearSelection();
                }
            }
            finally { suppressing = false; }

            return EnsureScratchObjectForType(typeAddr);
        }

        public IEnumerable<VisualElement> HierarchyRows() => treeView.Query<VisualElement>(className: "f2u-urow").ToList();
        public IEnumerable<VisualElement> TypeRows() => typeListView.Query<VisualElement>(className: "f2u-trow").ToList();

        void RestoreRootPickerValue()
        {
            var current = !string.IsNullOrEmpty(hostAssetPath)
                ? AssetDatabase.LoadAssetAtPath<GameObject>(hostAssetPath)
                : null;
            rootPickerField.SetValueWithoutNotify(current);
        }

        void EnsurePreviewScene()
        {
            if (previewScene.IsValid()) return;
            previewScene = EditorSceneManager.NewPreviewScene();
        }

        void LoadPrefabRoot(GameObject asset, string assetPath)
        {
            ClosePreviewRootOnly();
            EnsurePreviewScene();
            hostAssetPath = assetPath;
            previewRoot = PrefabUtility.InstantiatePrefab(asset, previewScene) as GameObject;
            rootPickerField.SetValueWithoutNotify(asset);
            rootPickerField.tooltip = assetPath ?? "Prefab";
            RebuildTree();
        }

        void ClosePreviewRootOnly()
        {
            if (previewRoot != null)
            {
                Object.DestroyImmediate(previewRoot);
                previewRoot = null;
            }
            treeIds.Clear();
        }

        void ClosePreviewScene()
        {
            ClosePreviewRootOnly();
            if (typeScratchGo != null) { Object.DestroyImmediate(typeScratchGo); typeScratchGo = null; }
            if (typeScratchPlainGo != null) { Object.DestroyImmediate(typeScratchPlainGo); typeScratchPlainGo = null; }
            if (previewScene.IsValid())
            {
                EditorSceneManager.ClosePreviewScene(previewScene);
                previewScene = default;
            }
        }

        public void Dispose() => ClosePreviewScene();

        int IdOf(GameObject go)
        {
            if (!treeIds.TryGetValue(go, out var id)) treeIds[go] = id = treeIds.Count + 1;
            return id;
        }

        TreeViewItemData<GameObject> BuildItem(GameObject go) =>
            new TreeViewItemData<GameObject>(IdOf(go), go, go.transform.Cast<Transform>().Select(t => BuildItem(t.gameObject)).ToList());

        void RebuildTree()
        {
            treeIds.Clear();
            suppressing = true;
            try
            {
                if (previewRoot == null)
                {
                    treeView.SetRootItems(new List<TreeViewItemData<GameObject>>());
                    treeView.Rebuild();
                    treeView.style.display = DisplayStyle.None;
                    return;
                }
                var roots = new List<TreeViewItemData<GameObject>> { BuildItem(previewRoot) };
                treeView.SetRootItems(roots);
                treeView.Rebuild();
                treeView.ExpandItem(IdOf(previewRoot));
                treeView.style.display = mode == TargetPaneMode.Hierarchy ? DisplayStyle.Flex : DisplayStyle.None;
            }
            finally { suppressing = false; }
        }

        void SelectTreeGameObjectWithoutNotify(GameObject go)
        {
            selectedGo = go;
            selectedTypeAddr = null;
            suppressing = true;
            try
            {
                if (go == null || !treeIds.TryGetValue(go, out var id))
                {
                    treeView.ClearSelection();
                    return;
                }
                for (var p = go.transform.parent; p != null; p = p.parent)
                    if (treeIds.TryGetValue(p.gameObject, out var pid)) treeView.ExpandItem(pid);
                treeView.SetSelectionByIdWithoutNotify(new[] { id });
                treeView.ScrollToItemById(id);
            }
            finally { suppressing = false; }
        }

        VisualElement MakeTreeRow()
        {
            var row = new VisualElement();
            row.AddToClassList("f2u-row");
            row.AddToClassList("f2u-urow");

            var thumb = NativeUi.TextureIcon(null);
            thumb.style.marginRight = 4f;
            row.Add(thumb);

            var name = new Label { pickingMode = PickingMode.Ignore };
            name.AddToClassList("f2u-name");
            row.Add(name);

            var bindSlot = NativeUi.CreateBindSlot();
            NativeUi.WireBindSlotClick(bindSlot);
            row.Add(bindSlot);

            return row;
        }

        void BindTreeRow(VisualElement row, GameObject go)
        {
            row.userData = go;
            if (go == null) return;
            row.Q<Image>().image = AssetPreview.GetMiniThumbnail(go);
            row.Q<Label>().text = go.name;
            row.EnableInClassList("f2u-row--dim", !ActiveInTree(go));
            row.EnableInClassList("f2u-row--component", PrefabUtility.GetPrefabInstanceStatus(go) == PrefabInstanceStatus.Connected);

            var gid = !string.IsNullOrEmpty(hostAssetPath) ? Apply.GidInAsset(go, hostAssetPath) : Apply.Gid(go);
            var bindSlot = row.Q<VisualElement>(className: "f2u-row-bind");
            if (gid != null && byUnity.TryGetValue(gid, out var hits) && hits.Count > 0)
            {
                var directHits = hits.Where(n => n.pair != null && isRowWritable(n.pair)).ToList();
                var tip = string.Join("\n", hits.Select(h => h.name));
                if (hits.Count == 1 && directHits.Count == 1)
                {
                    var dn = directHits[0];
                    NativeUi.SetBindSlot(bindSlot, "direct", tip, () => UnpairRequested?.Invoke(dn, dn.pair), hoverUnlink: true);
                }
                else if (hits.Count == 1)
                {
                    var nodeId = hits[0].id;
                    NativeUi.SetBindSlot(bindSlot, "inherited", tip, () => JumpToFigmaNodeRequested?.Invoke(nodeId), hoverUnlink: false);
                }
                else
                {
                    var capturedHits = hits;
                    var capturedDirect = directHits;
                    var visualState = capturedDirect.Count > 0 ? "direct" : "inherited";
                    NativeUi.SetBindSlot(bindSlot, visualState, tip, () =>
                    {
                        var menu = new GenericMenu();
                        foreach (var h in capturedHits)
                        {
                            var nid = h.id;
                            menu.AddItem(new GUIContent(NativeUi.SafeMenuText(h.name)), false,
                                () => JumpToFigmaNodeRequested?.Invoke(nid));
                        }
                        if (capturedDirect.Count > 0)
                        {
                            menu.AddSeparator("");
                            foreach (var dn in capturedDirect)
                            {
                                var capturedNode = dn;
                                menu.AddItem(new GUIContent("Unbind " + NativeUi.SafeMenuText(dn.name)), false,
                                    () => UnpairRequested?.Invoke(capturedNode, capturedNode.pair));
                            }
                        }
                        menu.ShowAsContext();
                    }, hoverUnlink: false);
                }
            }
            else
            {
                NativeUi.SetBindSlot(bindSlot, null, null);
            }
        }

        static bool ActiveInTree(GameObject go)
        {
            for (var t = go.transform; t != null; t = t.parent)
                if (!t.gameObject.activeSelf) return false;
            return true;
        }

        void BuildTypeEntries()
        {
            allTypes.Clear();
            foreach (var t in Apply.BuiltinTypes.Concat(new[] { typeof(RectTransform), typeof(GameObject) }))
            {
                var addr = Apply.TypeAddr(t);
                if (string.IsNullOrEmpty(addr)) continue;
                allTypes.Add(new TypeEntry(t.Name, "Unity", addr, EditorGUIUtility.ObjectContent(null, t).image));
            }
            foreach (var guid in AssetDatabase.FindAssets("t:MonoScript"))
            {
                var script = AssetDatabase.LoadAssetAtPath<MonoScript>(AssetDatabase.GUIDToAssetPath(guid));
                var c = script != null ? script.GetClass() : null;
                if (c == null || c.IsAbstract || c.IsGenericTypeDefinition || !typeof(MonoBehaviour).IsAssignableFrom(c)) continue;
                if ((c.Namespace ?? "").StartsWith("UnityEditor", StringComparison.Ordinal) || c.Assembly.GetName().Name.Contains("Editor")) continue;
                var icon = EditorGUIUtility.ObjectContent(null, c).image ?? EditorGUIUtility.IconContent("cs Script Icon").image;
                allTypes.Add(new TypeEntry(c.Name, c.Namespace ?? "", "type:114:" + guid, icon));
            }
            allTypes.Sort((a, b) => string.Compare(a.shortName, b.shortName, StringComparison.OrdinalIgnoreCase));
        }

        void FilterTypes()
        {
            shownTypes.Clear();
            var q = typeSearchField.value?.Trim();
            foreach (var entry in allTypes)
            {
                if (!string.IsNullOrEmpty(q)
                    && entry.shortName.IndexOf(q, StringComparison.OrdinalIgnoreCase) < 0
                    && entry.groupName.IndexOf(q, StringComparison.OrdinalIgnoreCase) < 0)
                    continue;
                shownTypes.Add(entry);
            }
            typeListView.RefreshItems();
        }

        VisualElement MakeTypeRow()
        {
            var row = new VisualElement();
            row.AddToClassList("f2u-row");
            row.AddToClassList("f2u-trow");

            var icon = NativeUi.TextureIcon(null);
            icon.style.marginRight = 4f;
            row.Add(icon);

            var name = new Label { pickingMode = PickingMode.Ignore };
            name.AddToClassList("f2u-name");
            row.Add(name);

            var group = new Label { pickingMode = PickingMode.Ignore };
            group.AddToClassList("f2u-muted");
            row.Add(group);

            var bindSlot = NativeUi.CreateBindSlot();
            row.Add(bindSlot);
            return row;
        }

        void BindTypeRow(VisualElement row, int idx)
        {
            var entry = shownTypes[idx];
            row.userData = entry.addr;
            row.Q<Image>().image = entry.icon;
            var labels = row.Query<Label>().ToList();
            labels[0].text = entry.shortName;
            labels[1].text = entry.groupName;
            row.tooltip = string.IsNullOrEmpty(entry.groupName) ? entry.shortName : entry.groupName + "." + entry.shortName;

            var bindSlot = row.Q<VisualElement>(className: "f2u-row-bind");
            var bound = activeNodeTypeAddrs != null && activeNodeTypeAddrs.Contains(entry.addr);
            NativeUi.SetBindSlot(bindSlot, bound ? "inherited" : null, bound ? entry.shortName : null);
        }

        Object EnsureScratchObjectForType(string addr)
        {
            var t = Apply.TypeOf(addr);
            if (t == null) return null;
            EnsurePreviewScene();

            if (t == typeof(GameObject) || t == typeof(Transform))
            {
                if (typeScratchPlainGo == null)
                {
                    typeScratchPlainGo = new GameObject("TypeTarget");
                    typeScratchPlainGo.hideFlags = HideFlags.HideAndDontSave;
                    SceneManager.MoveGameObjectToScene(typeScratchPlainGo, previewScene);
                }
                return t == typeof(GameObject) ? (Object)typeScratchPlainGo : typeScratchPlainGo.transform;
            }

            if (typeScratchGo == null)
            {
                typeScratchGo = new GameObject("TypeComponentTarget", typeof(RectTransform));
                typeScratchGo.hideFlags = HideFlags.HideAndDontSave;
                SceneManager.MoveGameObjectToScene(typeScratchGo, previewScene);
            }
            if (t == typeof(RectTransform)) return typeScratchGo.GetComponent<RectTransform>();
            var existing = typeScratchGo.GetComponent(t);
            if (existing != null) return existing;
            try { return typeScratchGo.AddComponent(t); }
            catch { return null; }
        }
    }
}
