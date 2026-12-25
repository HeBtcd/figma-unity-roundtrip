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
        public readonly Type type;
        public readonly Texture icon;

        public TypeEntry(string shortName, string groupName, string addr, Type type, Texture icon)
        {
            this.shortName = shortName;
            this.groupName = groupName;
            this.addr = addr;
            this.type = type;
            this.icon = icon;
        }
    }

    static class UnityTypeCatalog
    {
        static List<TypeEntry> cachedComponentTypes;
        static List<TypeEntry> cachedAllTargetTypes;
        static readonly Dictionary<Type, string> resolvedAddrs = new Dictionary<Type, string>();

        public static IReadOnlyList<TypeEntry> GetComponentTypes()
        {
            EnsureBuilt();
            return cachedComponentTypes;
        }

        public static IReadOnlyList<TypeEntry> GetTargetTypes()
        {
            EnsureBuilt();
            return cachedAllTargetTypes;
        }

        static void EnsureBuilt()
        {
            if (cachedComponentTypes != null && cachedAllTargetTypes != null) return;

            var compList = new List<TypeEntry>();
            var seen = new HashSet<Type>();

            foreach (var t in Apply.BuiltinTypes)
            {
                if (t == null || !seen.Add(t)) continue;
                var addr = Apply.TypeAddr(t);
                if (string.IsNullOrEmpty(addr)) continue;
                resolvedAddrs[t] = addr;
                compList.Add(new TypeEntry(t.Name, "Unity", addr, t, EditorGUIUtility.ObjectContent(null, t).image));
            }

            foreach (var c in TypeCache.GetTypesDerivedFrom<MonoBehaviour>())
            {
                if (c == null || c.IsAbstract || c.IsGenericTypeDefinition || !seen.Add(c)) continue;
                var ns = c.Namespace ?? "";
                if (ns.StartsWith("UnityEditor", StringComparison.Ordinal) || c.Assembly.GetName().Name.Contains("Editor")) continue;
                var icon = EditorGUIUtility.ObjectContent(null, c).image ?? EditorGUIUtility.IconContent("cs Script Icon").image;
                compList.Add(new TypeEntry(c.Name, ns, null, c, icon));
            }

            compList.Sort((a, b) => string.Compare(a.shortName, b.shortName, StringComparison.OrdinalIgnoreCase));
            cachedComponentTypes = compList;

            var allList = new List<TypeEntry>(compList.Count + 2);
            allList.AddRange(compList);
            foreach (var extra in new[] { typeof(RectTransform), typeof(GameObject) })
            {
                if (!seen.Add(extra)) continue;
                var addr = Apply.TypeAddr(extra);
                if (string.IsNullOrEmpty(addr)) continue;
                resolvedAddrs[extra] = addr;
                allList.Add(new TypeEntry(extra.Name, "Unity", addr, extra, EditorGUIUtility.ObjectContent(null, extra).image));
            }
            allList.Sort((a, b) => string.Compare(a.shortName, b.shortName, StringComparison.OrdinalIgnoreCase));
            cachedAllTargetTypes = allList;
        }

        public static string ResolveAddr(TypeEntry entry)
        {
            if (!string.IsNullOrEmpty(entry.addr)) return entry.addr;
            return ResolveAddr(entry.type);
        }

        public static string ResolveAddr(Type t)
        {
            if (t == null) return null;
            if (resolvedAddrs.TryGetValue(t, out var hit)) return hit;

            if (!typeof(MonoBehaviour).IsAssignableFrom(t))
            {
                var built = Apply.TypeAddr(t);
                if (!string.IsNullOrEmpty(built)) resolvedAddrs[t] = built;
                return built;
            }

            // Targeted search by type name first (usually 1-2 assets instead of scanning all MonoScripts in Assets/)
            foreach (var guid in AssetDatabase.FindAssets($"t:MonoScript {t.Name}"))
            {
                var script = AssetDatabase.LoadAssetAtPath<MonoScript>(AssetDatabase.GUIDToAssetPath(guid));
                if (script != null && script.GetClass() == t)
                {
                    var addr = "type:114:" + guid;
                    resolvedAddrs[t] = addr;
                    return addr;
                }
            }

            // Fallback: instantiate temporarily on a hidden GameObject to ask MonoScript.FromMonoBehaviour directly
            var tmp = new GameObject("_f2u_type_probe") { hideFlags = HideFlags.HideAndDontSave };
            try
            {
                var comp = tmp.AddComponent(t);
                var addr = comp != null ? Apply.TypeAddr(comp) : null;
                if (!string.IsNullOrEmpty(addr)) resolvedAddrs[t] = addr;
                return addr;
            }
            catch
            {
                return null;
            }
            finally
            {
                Object.DestroyImmediate(tmp);
            }
        }
    }

    sealed class UnityTargetPane : IDisposable
    {
        sealed class TargetRowRefs
        {
            public Image Thumb;
            public Label Name;
            public Label Group;
            public VisualElement HoverStrip;
            public Button JumpBtn;
            public Button PairBtn;
            public Button UnbindBtn;
            public Button AddBtn;
            public Button RemoveBtn;
            public VisualElement BindSlot;
            public bool HasHoverAction;
        }

        public VisualElement Root { get; }

        readonly ToolbarToggle hierToggle;
        readonly ToolbarToggle typeToggle;
        readonly ObjectField rootPickerField;
        readonly Toolbar hierSearchBar;
        readonly ToolbarSearchField hierSearchField;
        readonly ToolbarSearchField typeSearchField;
        readonly TreeView treeView;
        readonly ListView typeListView;
        readonly VisualElement emptyStateBox;
        readonly Label emptyStateLabel;
        readonly Button emptyResetBtn;

        readonly Dictionary<GameObject, int> treeIds = new Dictionary<GameObject, int>();
        readonly HashSet<GameObject> filteredMatches = new HashSet<GameObject>();
        readonly Dictionary<Object, string> gidByPreviewObj = new Dictionary<Object, string>();
        readonly Dictionary<string, Object> previewObjByGid = new Dictionary<string, Object>(StringComparer.Ordinal);
        readonly Dictionary<string, GameObject> previewGoByGid = new Dictionary<string, GameObject>(StringComparer.Ordinal);
        readonly System.Runtime.CompilerServices.ConditionalWeakTable<VisualElement, TargetRowRefs> rowRefsTable =
            new System.Runtime.CompilerServices.ConditionalWeakTable<VisualElement, TargetRowRefs>();

        readonly List<TypeEntry> shownTypes = new List<TypeEntry>();
        bool typesLoaded;

        Scene previewScene;
        GameObject previewRoot;
        string hostAssetPath;
        GameObject typeScratchGo;
        GameObject typeScratchPlainGo;
        TargetPaneMode mode = TargetPaneMode.Hierarchy;
        int targetVersion = 1;

        GameObject selectedGo;
        string selectedTypeAddr;
        GameObject hoveredGo;
        string hoveredTypeKey;
        bool suppressing;

        TreeNode activeFigmaNode;
        IReadOnlyDictionary<string, List<TreeNode>> byUnity = new Dictionary<string, List<TreeNode>>();
        readonly HashSet<Type> activeNodeTypes = new HashSet<Type>();
        readonly HashSet<string> activeNodeTypeAddrs = new HashSet<string>(StringComparer.Ordinal);
        readonly Dictionary<Type, string> activeAddrByType = new Dictionary<Type, string>();
        readonly Func<List<object>, bool> isRowWritable = _ => false;

        public GameObject SelectedGameObject => selectedGo;
        public string HostAssetPath => hostAssetPath;
        public TargetPaneMode Mode => mode;
        public int TargetVersion => targetVersion;

        public event Action<Object, string> TargetSelected;
        public event Action<TreeNode, List<object>> UnpairRequested;
        public event Action<string> JumpToFigmaNodeRequested;
        public event Action<string> QuickPairRequested;
        public event Action<string> QuickAddComponentRequested;
        public event Action<string> QuickRemoveComponentRequested;

        public UnityTargetPane(Func<List<object>, bool> isRowWritable)
        {
            this.isRowWritable = isRowWritable ?? (_ => false);

            Root = new VisualElement();
            Root.AddToClassList("f2u-pane");

            var bar = new Toolbar();
            bar.AddToClassList("f2u-col-bar");

            var seg = new VisualElement();
            seg.style.flexDirection = FlexDirection.Row;
            seg.style.flexShrink = 0f;

            hierToggle = new ToolbarToggle
            {
                name = "f2u-target-mode-hierarchy",
                text = "Hierarchy",
                tooltip = "Unity Prefab Hierarchy",
                value = true,
            };
            hierToggle.AddToClassList("f2u-mode-seg");
            hierToggle.RegisterValueChangedCallback(e =>
            {
                if (e.newValue) SetMode(TargetPaneMode.Hierarchy);
                else if (mode == TargetPaneMode.Hierarchy) hierToggle.SetValueWithoutNotify(true);
            });
            seg.Add(hierToggle);

            typeToggle = new ToolbarToggle
            {
                name = "f2u-target-mode-types",
                text = "Types",
                tooltip = "Unity Component Types",
                value = false,
            };
            typeToggle.AddToClassList("f2u-mode-seg");
            typeToggle.RegisterValueChangedCallback(e =>
            {
                if (e.newValue) SetMode(TargetPaneMode.TypePicker);
                else if (mode == TargetPaneMode.TypePicker) typeToggle.SetValueWithoutNotify(true);
            });
            seg.Add(typeToggle);
            bar.Add(seg);

            rootPickerField = new ObjectField
            {
                name = "f2u-target-root",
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

            typeSearchField = new ToolbarSearchField
            {
                name = "f2u-target-type-search",
                tooltip = "Search Types",
            };
            typeSearchField.AddToClassList("f2u-search");
            typeSearchField.style.display = DisplayStyle.None;
            typeSearchField.RegisterValueChangedCallback(_ => FilterTypes());
            bar.Add(typeSearchField);

            Root.Add(bar);

            hierSearchBar = new Toolbar();
            hierSearchBar.AddToClassList("f2u-col-bar");
            hierSearchBar.style.display = DisplayStyle.None;

            hierSearchField = new ToolbarSearchField
            {
                name = "f2u-target-hier-search",
                tooltip = "Search Hierarchy",
            };
            hierSearchField.AddToClassList("f2u-search");
            hierSearchField.RegisterValueChangedCallback(_ => RebuildTree());
            hierSearchBar.Add(hierSearchField);
            Root.Add(hierSearchBar);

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
                    var addr = UnityTypeCatalog.ResolveAddr(entry);
                    if (string.IsNullOrEmpty(addr)) return;
                    selectedGo = null;
                    selectedTypeAddr = addr;
                    var obj = EnsureScratchObjectForType(addr);
                    if (obj != null) TargetSelected?.Invoke(obj, null);
                }
            };
            Root.Add(typeListView);

            emptyStateBox = new VisualElement { pickingMode = PickingMode.Ignore };
            emptyStateBox.style.flexGrow = 1f;
            emptyStateBox.style.flexDirection = FlexDirection.Column;
            emptyStateBox.style.alignItems = Align.Center;
            emptyStateBox.style.justifyContent = Justify.Center;
            emptyStateBox.style.paddingLeft = 12f;
            emptyStateBox.style.paddingRight = 12f;

            emptyStateLabel = new Label("Pick a Prefab or select a paired Figma node") { pickingMode = PickingMode.Ignore };
            emptyStateLabel.AddToClassList("f2u-muted");
            emptyStateLabel.style.unityTextAlign = TextAnchor.MiddleCenter;
            emptyStateLabel.style.whiteSpace = WhiteSpace.Normal;
            emptyStateLabel.style.marginLeft = 0f;
            emptyStateBox.Add(emptyStateLabel);

            emptyResetBtn = new Button(() =>
            {
                if (mode == TargetPaneMode.Hierarchy)
                    hierSearchField.value = "";
                else
                    typeSearchField.value = "";
            })
            {
                name = "f2u-target-reset-search",
                text = "Reset",
                tooltip = "Clear search filter",
            };
            emptyResetBtn.style.marginTop = 6f;
            emptyResetBtn.style.display = DisplayStyle.None;
            emptyStateBox.Add(emptyResetBtn);
            Root.Add(emptyStateBox);

            UpdateVisibility();
        }

        public string CachedGidOf(Object o)
        {
            if (o == null) return null;
            if (gidByPreviewObj.TryGetValue(o, out var cached)) return cached;
            var gid = !string.IsNullOrEmpty(hostAssetPath) ? (Apply.GidInAsset(o, hostAssetPath) ?? Apply.Gid(o)) : Apply.Gid(o);
            if (!string.IsNullOrEmpty(gid) && previewRoot != null)
                gidByPreviewObj[o] = gid;
            return gid;
        }

        void EnsureTypesLoaded()
        {
            if (typesLoaded) return;
            typesLoaded = true;
            FilterTypes();
        }

        public void SetMode(TargetPaneMode next)
        {
            if (mode != next)
            {
                targetVersion++;
                hoveredGo = null;
                hoveredTypeKey = null;
            }
            mode = next;
            if (next == TargetPaneMode.TypePicker) EnsureTypesLoaded();
            hierToggle.SetValueWithoutNotify(next == TargetPaneMode.Hierarchy);
            typeToggle.SetValueWithoutNotify(next == TargetPaneMode.TypePicker);
            UpdateVisibility();
        }

        void UpdateVisibility()
        {
            var isHier = mode == TargetPaneMode.Hierarchy;
            rootPickerField.style.display = isHier ? DisplayStyle.Flex : DisplayStyle.None;
            hierSearchBar.style.display = isHier && previewRoot != null ? DisplayStyle.Flex : DisplayStyle.None;
            typeSearchField.style.display = !isHier ? DisplayStyle.Flex : DisplayStyle.None;

            if (isHier)
            {
                typeListView.style.display = DisplayStyle.None;
                if (previewRoot == null)
                {
                    treeView.style.display = DisplayStyle.None;
                    emptyStateLabel.text = "Pick a Prefab or select a paired Figma node";
                    emptyResetBtn.style.display = DisplayStyle.None;
                    emptyStateBox.style.display = DisplayStyle.Flex;
                }
                else if (treeView.itemsSource == null || treeView.itemsSource.Count == 0)
                {
                    treeView.style.display = DisplayStyle.None;
                    emptyStateLabel.text = "No matching GameObjects";
                    emptyResetBtn.style.display = DisplayStyle.Flex;
                    emptyStateBox.style.display = DisplayStyle.Flex;
                }
                else
                {
                    treeView.style.display = DisplayStyle.Flex;
                    emptyStateBox.style.display = DisplayStyle.None;
                }
            }
            else
            {
                treeView.style.display = DisplayStyle.None;
                if (shownTypes.Count == 0)
                {
                    typeListView.style.display = DisplayStyle.None;
                    emptyStateLabel.text = "No matching types";
                    emptyResetBtn.style.display = DisplayStyle.Flex;
                    emptyStateBox.style.display = DisplayStyle.Flex;
                }
                else
                {
                    typeListView.style.display = DisplayStyle.Flex;
                    emptyStateBox.style.display = DisplayStyle.None;
                }
            }
        }

        public void SetActiveFigmaNode(TreeNode node)
        {
            var changed = activeFigmaNode?.id != node?.id
                || !string.Equals(activeFigmaNode?.unity, node?.unity, StringComparison.Ordinal)
                || !string.Equals(activeFigmaNode?.skip, node?.skip, StringComparison.Ordinal)
                || (activeFigmaNode?.names?.Count ?? 0) != (node?.names?.Count ?? 0);
            activeFigmaNode = node;
            if (!changed) return;
            if (previewRoot != null) treeView.RefreshItems();
            if (typesLoaded) typeListView.RefreshItems();
        }

        public void SetPairingIndex(IReadOnlyDictionary<string, List<TreeNode>> byUnity, IReadOnlyCollection<string> activeNodeTypesAddrs)
        {
            this.byUnity = byUnity ?? new Dictionary<string, List<TreeNode>>();
            activeNodeTypeAddrs.Clear();
            activeNodeTypes.Clear();
            activeAddrByType.Clear();
            if (activeNodeTypesAddrs != null)
            {
                foreach (var addr in activeNodeTypesAddrs)
                {
                    if (string.IsNullOrEmpty(addr)) continue;
                    activeNodeTypeAddrs.Add(addr);
                    var t = Apply.TypeOf(addr);
                    if (t != null)
                    {
                        activeNodeTypes.Add(t);
                        if (!activeAddrByType.ContainsKey(t)) activeAddrByType[t] = addr;
                    }
                }
            }
            treeView.RefreshItems();
            if (typesLoaded) typeListView.RefreshItems();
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
            hoveredGo = null;
            targetVersion++;
            rootPickerField.SetValueWithoutNotify(null);
            rootPickerField.tooltip = "Prefab";
            hierSearchField.SetValueWithoutNotify("");
            treeView.SetRootItems(new List<TreeViewItemData<GameObject>>());
            treeView.Rebuild();
            UpdateVisibility();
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

                if (previewObjByGid.TryGetValue(gid, out var cachedObj) && previewGoByGid.TryGetValue(gid, out var cachedGo) && cachedObj != null && cachedGo != null)
                {
                    SelectTreeGameObjectWithoutNotify(cachedGo);
                    return cachedObj;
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

            var targetType = Apply.TypeOf(typeAddr);
            var idx = shownTypes.FindIndex(e => (targetType != null && e.type == targetType) || string.Equals(e.addr, typeAddr, StringComparison.Ordinal));
            if (idx < 0 && !string.IsNullOrEmpty(typeSearchField.value))
            {
                typeSearchField.SetValueWithoutNotify("");
                FilterTypes();
                idx = shownTypes.FindIndex(e => (targetType != null && e.type == targetType) || string.Equals(e.addr, typeAddr, StringComparison.Ordinal));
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
            targetVersion++;
            rootPickerField.SetValueWithoutNotify(asset);
            rootPickerField.tooltip = assetPath ?? "Prefab";
            BuildBatchedGidCache(asset, assetPath);
            RebuildTree();
        }

        void BuildBatchedGidCache(GameObject assetRoot, string assetPath)
        {
            gidByPreviewObj.Clear();
            previewObjByGid.Clear();
            previewGoByGid.Clear();
            if (previewRoot == null || assetRoot == null || string.IsNullOrEmpty(assetPath)) return;

            var hostGuid = AssetDatabase.AssetPathToGUID(assetPath);
            var previewObjs = new List<Object>();
            var previewGos = new List<GameObject>();
            var assetObjs = new List<Object>();

            void Walk(Transform previewT, Transform assetT)
            {
                if (previewT == null || assetT == null) return;
                var pGo = previewT.gameObject;
                var aGo = assetT.gameObject;
                previewObjs.Add(pGo);
                previewGos.Add(pGo);
                assetObjs.Add(aGo);

                var pComps = pGo.GetComponents<Component>();
                var aComps = aGo.GetComponents<Component>();
                var byTypeCount = new Dictionary<Type, int>();
                var aByType = new Dictionary<Type, List<Component>>();
                for (var i = 0; i < aComps.Length; i++)
                {
                    var ac = aComps[i];
                    if (ac == null) continue;
                    var at = ac.GetType();
                    if (!aByType.TryGetValue(at, out var list))
                        aByType[at] = list = new List<Component>();
                    list.Add(ac);
                }
                for (var i = 0; i < pComps.Length; i++)
                {
                    var pc = pComps[i];
                    if (pc == null) continue;
                    var pt = pc.GetType();
                    byTypeCount.TryGetValue(pt, out var ord);
                    byTypeCount[pt] = ord + 1;
                    if (aByType.TryGetValue(pt, out var aList) && ord < aList.Count)
                    {
                        previewObjs.Add(pc);
                        previewGos.Add(pGo);
                        assetObjs.Add(aList[ord]);
                    }
                }

                var n = Math.Min(previewT.childCount, assetT.childCount);
                for (var i = 0; i < n; i++)
                    Walk(previewT.GetChild(i), assetT.GetChild(i));
            }

            Walk(previewRoot.transform, assetRoot.transform);
            if (assetObjs.Count == 0) return;

            var assetArr = assetObjs.ToArray();
            var ids = new GlobalObjectId[assetArr.Length];
            GlobalObjectId.GetGlobalObjectIdsSlow(assetArr, ids);

            for (var i = 0; i < ids.Length; i++)
            {
                var id = ids[i];
                if (id.identifierType == 0) continue;
                var gid = id.identifierType == 1 && id.targetPrefabId != 0
                    ? Gids.Asset(hostGuid, id.targetObjectId, id.targetPrefabId)
                    : id.ToString();
                if (string.IsNullOrEmpty(gid)) continue;
                gidByPreviewObj[previewObjs[i]] = gid;
                previewObjByGid[gid] = previewObjs[i];
                previewGoByGid[gid] = previewGos[i];
            }
        }

        void ClosePreviewRootOnly()
        {
            if (previewRoot != null)
            {
                Object.DestroyImmediate(previewRoot);
                previewRoot = null;
            }
            treeIds.Clear();
            gidByPreviewObj.Clear();
            previewObjByGid.Clear();
            previewGoByGid.Clear();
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

        TreeViewItemData<GameObject>? BuildItem(GameObject go, string query)
        {
            var selfMatches = string.IsNullOrEmpty(query) || go.name.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0;
            if (selfMatches) filteredMatches.Add(go);

            var children = new List<TreeViewItemData<GameObject>>();
            foreach (Transform t in go.transform)
            {
                var child = BuildItem(t.gameObject, query);
                if (child.HasValue) children.Add(child.Value);
            }

            if (!selfMatches && children.Count == 0) return null;
            return new TreeViewItemData<GameObject>(IdOf(go), go, children);
        }

        void RebuildTree()
        {
            treeIds.Clear();
            filteredMatches.Clear();
            suppressing = true;
            try
            {
                if (previewRoot == null)
                {
                    treeView.SetRootItems(new List<TreeViewItemData<GameObject>>());
                    treeView.Rebuild();
                    UpdateVisibility();
                    return;
                }

                var q = hierSearchField.value?.Trim();
                var rootItem = BuildItem(previewRoot, q);
                var roots = rootItem.HasValue
                    ? new List<TreeViewItemData<GameObject>> { rootItem.Value }
                    : new List<TreeViewItemData<GameObject>>();

                treeView.SetRootItems(roots);
                treeView.Rebuild();
                if (!string.IsNullOrEmpty(q))
                    treeView.ExpandAll();
                else if (rootItem.HasValue)
                    treeView.ExpandItem(IdOf(previewRoot));

                if (selectedGo != null && treeIds.TryGetValue(selectedGo, out var selId))
                    treeView.SetSelectionByIdWithoutNotify(new[] { selId });

                UpdateVisibility();
            }
            finally { suppressing = false; }
        }

        void SelectTreeGameObjectWithoutNotify(GameObject go)
        {
            selectedGo = go;
            selectedTypeAddr = null;
            if (go != null && !treeIds.ContainsKey(go) && !string.IsNullOrEmpty(hierSearchField.value))
            {
                hierSearchField.SetValueWithoutNotify("");
                RebuildTree();
            }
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

        static bool IsExcludedNode(TreeNode n) =>
            n != null && (!string.IsNullOrEmpty(n.skip)
                || (n.pair != null && n.pair.Count >= 3 && string.Equals(n.pair[2] as string, "none", StringComparison.Ordinal)));

        bool CanPairActiveNodeTo(string gid) =>
            !string.IsNullOrEmpty(gid)
            && Apply.Named(gid)
            && activeFigmaNode != null
            && activeFigmaNode.names != null
            && activeFigmaNode.names.Count > 0
            && !IsExcludedNode(activeFigmaNode)
            && !string.Equals(activeFigmaNode.unity, gid, StringComparison.Ordinal);

        bool IsTypeRuleWritable(string typeAddr)
        {
            if (string.IsNullOrEmpty(typeAddr) || activeFigmaNode?.names == null) return false;
            for (var i = 0; i < activeFigmaNode.names.Count; i++)
            {
                var key = activeFigmaNode.names[i];
                if (!string.IsNullOrEmpty(key) && isRowWritable(new List<object> { key, "", typeAddr, "" }))
                    return true;
            }
            return false;
        }

        public event Action<string, DropdownMenu> PrefabMenu;

        VisualElement MakeTreeRow()
        {
            var row = new VisualElement();
            row.AddToClassList("f2u-row");
            row.AddToClassList("f2u-urow");

            var thumb = NativeUi.TextureIcon(null);
            thumb.style.marginRight = 4f;
            row.Add(thumb);

            var nameLabel = new Label { pickingMode = PickingMode.Ignore };
            nameLabel.AddToClassList("f2u-name");
            row.Add(nameLabel);

            var spacer = new VisualElement { pickingMode = PickingMode.Ignore };
            spacer.style.flexGrow = 1f;
            spacer.style.flexShrink = 1f;
            spacer.style.minWidth = 0f;
            row.Add(spacer);

            var hoverStrip = NativeUi.CreateHoverStrip();
            var jumpBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Jump, "f2u-urow-jump", "Jump to Figma", null);
            var pairBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Pair, "f2u-urow-pair", "Pair active Figma node", null);
            var unbindBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Unpair, "f2u-urow-unbind", "Unpair", null);
            hoverStrip.Add(jumpBtn);
            hoverStrip.Add(pairBtn);
            hoverStrip.Add(unbindBtn);
            row.Add(hoverStrip);

            var bindSlot = NativeUi.CreateBindIndicator();
            row.Add(bindSlot);

            var refs = new TargetRowRefs
            {
                Thumb = thumb,
                Name = nameLabel,
                HoverStrip = hoverStrip,
                JumpBtn = jumpBtn,
                PairBtn = pairBtn,
                UnbindBtn = unbindBtn,
                BindSlot = bindSlot,
            };
            rowRefsTable.Add(row, refs);

            row.RegisterCallback<PointerEnterEvent>(_ =>
            {
                if (row.userData is GameObject go) hoveredGo = go;
                refs.HoverStrip.style.display = refs.HasHoverAction ? DisplayStyle.Flex : DisplayStyle.None;
            });
            row.RegisterCallback<PointerLeaveEvent>(_ =>
            {
                if (row.userData is GameObject go && ReferenceEquals(hoveredGo, go)) hoveredGo = null;
                refs.HoverStrip.style.display = DisplayStyle.None;
            });

            row.AddManipulator(new ContextualMenuManipulator(e =>
            {
                if (row.userData is GameObject go && go == previewRoot && !string.IsNullOrEmpty(hostAssetPath))
                    PrefabMenu?.Invoke(hostAssetPath, e.menu);
            }));
            return row;
        }

        void BindTreeRow(VisualElement row, GameObject go)
        {
            row.userData = go;
            if (!rowRefsTable.TryGetValue(row, out var refs)) return;
            if (go == null)
            {
                row.name = "";
                refs.HasHoverAction = false;
                refs.HoverStrip.style.display = DisplayStyle.None;
                NativeUi.SetBindIndicator(refs.BindSlot, null, 0, null);
                return;
            }

            row.name = "f2u-urow-" + go.name;
            refs.Thumb.image = AssetPreview.GetMiniThumbnail(go);
            refs.Name.text = go.name;
            var hidden = !ActiveInTree(go);
            refs.Thumb.EnableInClassList("f2u-name--hidden", hidden);
            refs.Name.EnableInClassList("f2u-name--hidden", hidden);
            var isSearchFiltering = !string.IsNullOrEmpty(hierSearchField.value?.Trim());
            refs.Name.EnableInClassList("f2u-name--ancestor", isSearchFiltering && !filteredMatches.Contains(go));
            row.EnableInClassList("f2u-row--component", PrefabUtility.IsAnyPrefabInstanceRoot(go) && go != previewRoot);

            var gid = CachedGidOf(go);
            List<TreeNode> hits = null;
            var hasHits = gid != null && byUnity.TryGetValue(gid, out hits) && hits != null && hits.Count > 0;
            var directHits = hasHits
                ? hits.Where(n => n.pair != null && isRowWritable(n.pair)).ToList()
                : new List<TreeNode>(0);

            if (hasHits)
            {
                var tip = string.Join("\n", hits.Select(h => h.name));
                NativeUi.SetBindIndicator(refs.BindSlot, directHits.Count > 0 ? "direct" : "inherited", hits.Count, tip);

                var capturedHits = hits;
                ReplaceClick(refs.JumpBtn, () =>
                {
                    if (capturedHits.Count == 1)
                    {
                        JumpToFigmaNodeRequested?.Invoke(capturedHits[0].id);
                        return;
                    }
                    var menu = new GenericMenu();
                    foreach (var h in capturedHits)
                    {
                        var nid = h.id;
                        var isW = h.pair != null && isRowWritable(h.pair);
                        var itemText = NativeUi.SafeMenuText(h.name) + (isW ? "" : " (inherited)");
                        menu.AddItem(new GUIContent(itemText), false, () => JumpToFigmaNodeRequested?.Invoke(nid));
                    }
                    menu.ShowAsContext();
                });
                var jumpTip = hits.Count == 1
                    ? $"Jump to Figma: {hits[0].name}"
                    : $"Jump to Figma ({hits.Count} bindings)...";
                NativeUi.UpdateHoverIconBtn(refs.JumpBtn, EditorIconKind.Jump, jumpTip, visible: true);
            }
            else
            {
                NativeUi.SetBindIndicator(refs.BindSlot, null, 0, null);
                ReplaceClick(refs.JumpBtn, null);
                NativeUi.UpdateHoverIconBtn(refs.JumpBtn, EditorIconKind.Jump, "Jump to Figma", visible: false);
            }

            var canPair = CanPairActiveNodeTo(gid);
            if (canPair)
            {
                var capturedGid = gid;
                ReplaceClick(refs.PairBtn, () => QuickPairRequested?.Invoke(capturedGid));
                NativeUi.UpdateHoverIconBtn(refs.PairBtn, EditorIconKind.Pair, $"Pair '{activeFigmaNode.name}' → '{go.name}'", visible: true);
            }
            else
            {
                ReplaceClick(refs.PairBtn, null);
                NativeUi.UpdateHoverIconBtn(refs.PairBtn, EditorIconKind.Pair, "Pair", visible: false);
            }

            if (directHits.Count > 0)
            {
                var capturedDirect = directHits;
                ReplaceClick(refs.UnbindBtn, () =>
                {
                    if (capturedDirect.Count == 1)
                    {
                        UnpairRequested?.Invoke(capturedDirect[0], capturedDirect[0].pair);
                        return;
                    }
                    var menu = new GenericMenu();
                    menu.AddItem(new GUIContent("Unpair All"), false, () =>
                    {
                        foreach (var dn in capturedDirect)
                            UnpairRequested?.Invoke(dn, dn.pair);
                    });
                    menu.AddSeparator("");
                    foreach (var dn in capturedDirect)
                    {
                        var capturedNode = dn;
                        menu.AddItem(new GUIContent("Unpair " + NativeUi.SafeMenuText(dn.name)), false,
                            () => UnpairRequested?.Invoke(capturedNode, capturedNode.pair));
                    }
                    menu.ShowAsContext();
                });
                var unbindTip = directHits.Count == 1
                    ? $"Unpair '{directHits[0].name}'"
                    : $"Unpair ({directHits.Count})...";
                NativeUi.UpdateHoverIconBtn(refs.UnbindBtn, EditorIconKind.Unpair, unbindTip, visible: true);
            }
            else
            {
                ReplaceClick(refs.UnbindBtn, null);
                NativeUi.UpdateHoverIconBtn(refs.UnbindBtn, EditorIconKind.Unpair, "Unpair", visible: false);
            }

            refs.HasHoverAction = hasHits || canPair || directHits.Count > 0;
            refs.HoverStrip.style.display = (refs.HasHoverAction && ReferenceEquals(hoveredGo, go)) ? DisplayStyle.Flex : DisplayStyle.None;
        }

        static bool ActiveInTree(GameObject go)
        {
            for (var t = go.transform; t != null; t = t.parent)
                if (!t.gameObject.activeSelf) return false;
            return true;
        }

        void FilterTypes()
        {
            shownTypes.Clear();
            var q = typeSearchField.value?.Trim();
            foreach (var entry in UnityTypeCatalog.GetTargetTypes())
            {
                if (!string.IsNullOrEmpty(q)
                    && entry.shortName.IndexOf(q, StringComparison.OrdinalIgnoreCase) < 0
                    && entry.groupName.IndexOf(q, StringComparison.OrdinalIgnoreCase) < 0)
                    continue;
                shownTypes.Add(entry);
            }
            typeListView.RefreshItems();
            if (mode == TargetPaneMode.TypePicker) UpdateVisibility();
        }

        static string TypeKeyOf(TypeEntry entry) =>
            !string.IsNullOrEmpty(entry.addr) ? entry.addr : (entry.type?.FullName ?? entry.shortName ?? "");

        VisualElement MakeTypeRow()
        {
            var row = new VisualElement();
            row.AddToClassList("f2u-row");
            row.AddToClassList("f2u-trow");

            var icon = NativeUi.TextureIcon(null);
            icon.style.marginRight = 4f;
            row.Add(icon);

            var nameLabel = new Label { pickingMode = PickingMode.Ignore };
            nameLabel.AddToClassList("f2u-name");
            row.Add(nameLabel);

            var groupLabel = new Label { pickingMode = PickingMode.Ignore };
            groupLabel.AddToClassList("f2u-muted");
            row.Add(groupLabel);

            var spacer = new VisualElement { pickingMode = PickingMode.Ignore };
            spacer.style.flexGrow = 1f;
            spacer.style.flexShrink = 1f;
            spacer.style.minWidth = 0f;
            row.Add(spacer);

            var hoverStrip = NativeUi.CreateHoverStrip();
            var addBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Add, "f2u-trow-add", "Add Component Rule", null);
            var removeBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Remove, "f2u-trow-remove", "Remove Component Rule", null);
            hoverStrip.Add(addBtn);
            hoverStrip.Add(removeBtn);
            row.Add(hoverStrip);

            var bindSlot = NativeUi.CreateBindIndicator();
            row.Add(bindSlot);

            var refs = new TargetRowRefs
            {
                Thumb = icon,
                Name = nameLabel,
                Group = groupLabel,
                HoverStrip = hoverStrip,
                AddBtn = addBtn,
                RemoveBtn = removeBtn,
                BindSlot = bindSlot,
            };
            rowRefsTable.Add(row, refs);

            row.RegisterCallback<PointerEnterEvent>(_ =>
            {
                if (row.userData is TypeEntry e) hoveredTypeKey = TypeKeyOf(e);
                refs.HoverStrip.style.display = refs.HasHoverAction ? DisplayStyle.Flex : DisplayStyle.None;
            });
            row.RegisterCallback<PointerLeaveEvent>(_ =>
            {
                if (row.userData is TypeEntry e && string.Equals(hoveredTypeKey, TypeKeyOf(e), StringComparison.Ordinal))
                    hoveredTypeKey = null;
                refs.HoverStrip.style.display = DisplayStyle.None;
            });

            return row;
        }

        void BindTypeRow(VisualElement row, int idx)
        {
            var entry = shownTypes[idx];
            row.userData = entry;
            if (!rowRefsTable.TryGetValue(row, out var refs)) return;

            refs.Thumb.image = entry.icon;
            refs.Name.text = entry.shortName;
            refs.Group.text = entry.groupName;
            row.tooltip = string.IsNullOrEmpty(entry.groupName) ? entry.shortName : entry.groupName + "." + entry.shortName;

            var resolvedActiveAddr = !string.IsNullOrEmpty(entry.addr) && activeNodeTypeAddrs.Contains(entry.addr)
                ? entry.addr
                : (entry.type != null && activeAddrByType.TryGetValue(entry.type, out var byTypeAddr) ? byTypeAddr : null);
            var bound = resolvedActiveAddr != null;
            var writable = bound && IsTypeRuleWritable(resolvedActiveAddr);

            NativeUi.SetBindIndicator(
                refs.BindSlot,
                bound ? (writable ? "direct" : "inherited") : null,
                1,
                bound ? $"{entry.shortName} {(writable ? "(direct)" : "(inherited)")}" : null);

            var canHaveComponentRule = activeFigmaNode != null
                && activeFigmaNode.names != null
                && activeFigmaNode.names.Count > 0
                && !IsExcludedNode(activeFigmaNode)
                && entry.type != typeof(GameObject)
                && !string.Equals(entry.addr, "type:1", StringComparison.Ordinal);

            var canAdd = canHaveComponentRule && !(bound && writable);
            if (canAdd)
            {
                var capturedEntry = entry;
                ReplaceClick(refs.AddBtn, () =>
                {
                    var addr = UnityTypeCatalog.ResolveAddr(capturedEntry);
                    if (!string.IsNullOrEmpty(addr)) QuickAddComponentRequested?.Invoke(addr);
                });
                NativeUi.UpdateHoverIconBtn(refs.AddBtn, EditorIconKind.Add, $"Add {entry.shortName} to '{activeFigmaNode.name}'", visible: true);
            }
            else
            {
                ReplaceClick(refs.AddBtn, null);
                NativeUi.UpdateHoverIconBtn(refs.AddBtn, EditorIconKind.Add, "Add Component Rule", visible: false);
            }

            var canRemove = bound && writable;
            if (canRemove)
            {
                var capturedAddr = resolvedActiveAddr;
                ReplaceClick(refs.RemoveBtn, () => QuickRemoveComponentRequested?.Invoke(capturedAddr));
                NativeUi.UpdateHoverIconBtn(refs.RemoveBtn, EditorIconKind.Remove, $"Remove {entry.shortName}", visible: true);
            }
            else
            {
                ReplaceClick(refs.RemoveBtn, null);
                NativeUi.UpdateHoverIconBtn(refs.RemoveBtn, EditorIconKind.Remove, "Remove Component Rule", visible: false);
            }

            refs.HasHoverAction = canAdd || canRemove;
            refs.HoverStrip.style.display = (refs.HasHoverAction && string.Equals(hoveredTypeKey, TypeKeyOf(entry), StringComparison.Ordinal))
                ? DisplayStyle.Flex
                : DisplayStyle.None;
        }

        static readonly System.Runtime.CompilerServices.ConditionalWeakTable<Button, Action> clickMap =
            new System.Runtime.CompilerServices.ConditionalWeakTable<Button, Action>();

        static void ReplaceClick(Button btn, Action next)
        {
            if (clickMap.TryGetValue(btn, out var prev) && prev != null)
                btn.clicked -= prev;
            clickMap.Remove(btn);
            if (next != null)
            {
                clickMap.Add(btn, next);
                btn.clicked += next;
            }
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
            try { return Apply.AddComponentSafe(typeScratchGo, t); }
            catch { return null; }
        }
    }
}
