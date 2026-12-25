using System;
using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEditor.UIElements;
using UnityEngine;
using UnityEngine.UIElements;
using Object = UnityEngine.Object;

namespace F2U
{
    static class BindingRows
    {
        public static List<List<object>> Writable(IEnumerable<List<object>> rows, Func<List<object>, bool> isWritableRow)
        {
            var result = new List<List<object>>();
            var seen = new HashSet<RowKey>();
            foreach (var row in rows)
                if (RowKey.TryFrom(row, out var key) && seen.Add(key) && isWritableRow?.Invoke(row) == true)
                    result.Add(row);
            return result;
        }
    }

    sealed class PagerBinding
    {
        public Leaf leaf;
        public string targetKey;
        public string propertyPath;
        public string displayTitle;
        public string ruleTable;
        public string ruleTitle;
        public bool writable;
    }

    sealed class UnityInspectorPane
    {
        public VisualElement Root { get; }

        readonly Toolbar pagerBar;
        readonly ToolbarButton prevBtn;
        readonly Label pagerLabel;
        readonly ToolbarButton nextBtn;
        readonly Image propIcon;
        readonly Label propLabel;
        readonly Label pagerRoPill;
        readonly ToolbarButton unbindBtn;

        readonly Toolbar filterBar;
        readonly Label targetKind;
        readonly ToolbarSearchField searchField;
        readonly ToolbarToggle boundOnlyToggle;
        readonly ScrollView scroll;
        readonly Label emptyFilterLabel;
        readonly VisualElement emptyTarget;

        sealed class CachedPropRow
        {
            public PropertyField Field;
            public SerializedObject Owner;
            public bool Compatible;
            public VisualElement Row;
            public VisualElement OvBadge;
            public VisualElement BindSlot;
            public VisualElement HoverStrip;
            public Button JumpBtn;
            public Button BindBtn;
            public Button ConstBtn;
            public Button UnbindBtn;
            public string Identity;
            public string BindingPath;
            public SerializedPropertyType PropertyType;
            public string[] EnumNames;
            public string SearchText;
            public string LockReason;
            public string RowKey;
            public bool IsBound;
            public bool IsOverride;
            public bool HasHoverAction;
            public List<InspectorMark> Marks;
            public List<InspectorMark> WritableMarks;
        }

        sealed class ComponentBoxInfo
        {
            public Foldout Box;
            public string BaseTitle;
            public readonly List<CachedPropRow> Rows = new List<CachedPropRow>();
            public int BoundCount;
            public int OverrideCount;
        }

        readonly List<PagerBinding> pagerItems = new List<PagerBinding>();
        readonly List<PropertyField> cachedPropertyFields = new List<PropertyField>();
        readonly List<CachedPropRow> cachedPropRows = new List<CachedPropRow>();
        readonly List<ComponentBoxInfo> componentBoxes = new List<ComponentBoxInfo>();
        readonly List<SerializedObject> activeSerializedObjects = new List<SerializedObject>();
        readonly Dictionary<string, Dictionary<string, string>> locksByIdentity = new Dictionary<string, Dictionary<string, string>>(StringComparer.Ordinal);
        readonly Dictionary<string, Object> objByIdentity = new Dictionary<string, Object>(StringComparer.Ordinal);
        readonly System.Runtime.CompilerServices.ConditionalWeakTable<Button, Action> clickMap =
            new System.Runtime.CompilerServices.ConditionalWeakTable<Button, Action>();

        int pagerIndex;
        int inspectorVersion = 1;
        int cachedObjectCount;
        bool boundOnly;

        Object currentTarget;
        string currentHostAssetPath;
        bool isTypeOnlyTarget;
        VisualElement focusedRow;
        string pendingFocusGid;
        string pendingFocusProp;
        string hoveredPropKey;

        TreeNode activeFigmaNode;
        IReadOnlyList<Field> activeFields;
        string activeFigmaFieldPath;
        string activeFieldKind;

        public int InspectorVersion => inspectorVersion;

        public event Action<PagerBinding> PagerMoved;
        public event Action<PagerBinding, Vector2> RuleRequested;
        public event Action<List<object>> UnbindRequested;
        public event Action<List<List<object>>> UnbindAllRequested;
        public event Action<string, string> JumpToFigmaBindingRequested;
        public event Action<string, string> QuickBindRequested;
        public event Action<TreeNode, Field, string, string> SourceFieldRequested;
        public event Action<string, string, SerializedPropertyType, string[], Vector2> ConstBindPickerRequested;
        public event Action<string, string, string, Vector2> ConstBindRequested;

        static readonly HashSet<string> Plumbing = new HashSet<string>
        {
            "m_Script", "m_ObjectHideFlags", "m_CorrespondingSourceObject", "m_PrefabInstance", "m_PrefabAsset",
            "m_GameObject", "m_Children", "m_Father", "m_Component", "m_Icon", "m_NavMeshLayer", "m_StaticEditorFlags",
        };

        public UnityInspectorPane()
        {
            Root = new VisualElement { name = "f2u-inspector" };
            Root.AddToClassList("f2u-col");
            Root.AddToClassList("f2u-pane");

            pagerBar = new Toolbar { name = "f2u-inspector-pager-bar" };
            pagerBar.AddToClassList("f2u-col-bar");
            pagerBar.style.display = DisplayStyle.None;

            prevBtn = new ToolbarButton(() => StepPager(-1))
            {
                name = "f2u-inspector-prev",
                tooltip = NativeUi.Tip("Previous", "["),
            };
            prevBtn.AddToClassList("f2u-icon-btn");
            prevBtn.Add(EditorIcons.Create(EditorIconKind.ChevronLeft, 13f));
            prevBtn.style.display = DisplayStyle.None;
            pagerBar.Add(prevBtn);

            pagerLabel = new Label();
            pagerLabel.AddToClassList("f2u-muted");
            pagerLabel.style.display = DisplayStyle.None;
            pagerBar.Add(pagerLabel);

            nextBtn = new ToolbarButton(() => StepPager(1))
            {
                name = "f2u-inspector-next",
                tooltip = NativeUi.Tip("Next", "]"),
            };
            nextBtn.AddToClassList("f2u-icon-btn");
            nextBtn.Add(EditorIcons.Create(EditorIconKind.ChevronRight, 13f));
            nextBtn.style.display = DisplayStyle.None;
            pagerBar.Add(nextBtn);

            propIcon = NativeUi.Icon(null);
            propIcon.style.display = DisplayStyle.None;
            propIcon.style.marginLeft = 4f;
            pagerBar.Add(propIcon);

            propLabel = new Label();
            propLabel.AddToClassList("f2u-bar-label");
            pagerBar.Add(propLabel);

            pagerRoPill = NativeUi.CreateStatusPill("f2u-inspector-ro");
            pagerRoPill.RegisterCallback<ClickEvent>(e =>
            {
                if (e.button != 0 || pagerIndex < 0 || pagerIndex >= pagerItems.Count) return;
                var item = pagerItems[pagerIndex];
                if (!string.IsNullOrEmpty(item.ruleTable))
                    RuleRequested?.Invoke(item, new Vector2(pagerRoPill.worldBound.xMin, pagerRoPill.worldBound.yMax));
            });
            pagerBar.Add(pagerRoPill);

            unbindBtn = new ToolbarButton(UnbindCurrentPager)
            {
                name = "f2u-inspector-unbind",
                tooltip = "Unbind",
            };
            unbindBtn.AddToClassList("f2u-icon-btn");
            unbindBtn.Add(EditorIcons.Create(EditorIconKind.Unpair, 13f));
            unbindBtn.style.display = DisplayStyle.None;
            pagerBar.Add(unbindBtn);

            Root.Add(pagerBar);

            filterBar = new Toolbar { name = "f2u-inspector-filter-bar" };
            filterBar.AddToClassList("f2u-col-bar");
            filterBar.style.display = DisplayStyle.None;

            targetKind = new Label { name = "f2u-target-kind" };
            targetKind.style.flexShrink = 0;
            targetKind.style.marginLeft = 4;
            filterBar.Add(targetKind);
            searchField = new ToolbarSearchField
            {
                name = "f2u-inspector-search",
                tooltip = "Search Properties",
            };
            searchField.AddToClassList("f2u-search");
            searchField.RegisterValueChangedCallback(_ => ApplyPropertyFilter());
            filterBar.Add(searchField);

            boundOnlyToggle = new ToolbarToggle
            {
                name = "f2u-inspector-bound-only",
                text = "Bound only",
                tooltip = "Show Bound Properties Only",
                value = false,
            };
            boundOnlyToggle.AddToClassList("f2u-mode-seg");
            boundOnlyToggle.RegisterValueChangedCallback(e =>
            {
                boundOnly = e.newValue;
                ApplyPropertyFilter();
            });
            filterBar.Add(boundOnlyToggle);

            Root.Add(filterBar);

            scroll = new ScrollView();
            scroll.AddToClassList("f2u-scroll");
            scroll.RegisterCallback<PointerDownEvent>(OnInspectorPointerDown, TrickleDown.TrickleDown);
            scroll.RegisterCallback<MouseDownEvent>(OnInspectorMouseDown, TrickleDown.TrickleDown);
            Root.Add(scroll);

            emptyFilterLabel = new Label("No matching properties") { pickingMode = PickingMode.Ignore };
            emptyFilterLabel.AddToClassList("f2u-muted");
            emptyFilterLabel.style.flexGrow = 1f;
            emptyFilterLabel.style.unityTextAlign = TextAnchor.MiddleCenter;
            emptyFilterLabel.style.display = DisplayStyle.None;
            emptyFilterLabel.style.marginLeft = 0f;
            Root.Add(emptyFilterLabel);

            emptyTarget = new VisualElement { name = "f2u-inspector-empty", pickingMode = PickingMode.Ignore };
            emptyTarget.AddToClassList("f2u-inspector-empty");
            var title = new Label("Unity Inspector");
            title.AddToClassList("f2u-empty-title");
            emptyTarget.Add(title);
            var hint = new Label("Choose an object in Hierarchy or a component in Types.");
            hint.AddToClassList("f2u-empty-hint");
            emptyTarget.Add(hint);
            Root.Add(emptyTarget);
        }

        void ClearPropertyFields()
        {
            inspectorVersion++;
            // 先解除每个折叠面板上的绑定，再释放字段依赖的序列化对象
            foreach (var component in componentBoxes)
            {
                component.Box.Unbind();
            }
            scroll.Clear();
            cachedPropertyFields.Clear();
            cachedPropRows.Clear();
            componentBoxes.Clear();
            locksByIdentity.Clear();
            objByIdentity.Clear();
            foreach (var serializedObject in activeSerializedObjects)
            {
                serializedObject.Dispose();
            }
            activeSerializedObjects.Clear();
        }

        public IReadOnlyList<PropertyField> PropertyFields() => cachedPropertyFields;

        public string GetLockReason(string targetIdentity, string propPath)
        {
            if (string.IsNullOrEmpty(targetIdentity) || string.IsNullOrEmpty(propPath)) return null;
            if (!locksByIdentity.TryGetValue(targetIdentity, out var locks) || locks.Count == 0) return null;
            if (locks.TryGetValue(propPath, out var direct)) return direct;
            foreach (var kv in locks)
                if (propPath.StartsWith(kv.Key + ".", StringComparison.Ordinal))
                    return kv.Value;
            return null;
        }

        public void Clear()
        {
            currentTarget = null;
            currentHostAssetPath = null;
            focusedRow = null;
            hoveredPropKey = null;
            pendingFocusGid = null;
            pendingFocusProp = null;
            cachedObjectCount = 0;
            ClearPropertyFields();
            emptyTarget.style.display = DisplayStyle.Flex;
            filterBar.style.display = DisplayStyle.None;
            scroll.style.display = DisplayStyle.Flex;
            emptyFilterLabel.style.display = DisplayStyle.None;
            ClearPager();
        }

        public void SetActiveFigmaSelection(TreeNode node, string fieldPath, string fieldKind, IReadOnlyList<Field> fields = null)
        {
            var changed = activeFieldKind != fieldKind || activeFigmaNode?.id != node?.id
                || !string.Equals(activeFigmaFieldPath, fieldPath, StringComparison.Ordinal)
                || (activeFigmaNode?.names?.Count ?? 0) != (node?.names?.Count ?? 0);
            activeFigmaNode = node;
            activeFields = fields;
            activeFigmaFieldPath = fieldPath;
            activeFieldKind = fieldKind;
            if (!changed) return;
            for (var i = 0; i < cachedPropRows.Count; i++)
                UpdateRowBindAction(cachedPropRows[i]);
        }

        public void ClearPager()
        {
            pagerItems.Clear();
            pagerIndex = 0;
            ClearFocusHighlight();
            RefreshPagerBar();
        }

        public void SetPager(IReadOnlyList<PagerBinding> items, int initialIndex = 0)
        {
            pagerItems.Clear();
            if (items != null) pagerItems.AddRange(items);
            pagerIndex = pagerItems.Count > 0 ? Mathf.Clamp(initialIndex, 0, pagerItems.Count - 1) : 0;
            RefreshPagerBar();
        }

        public void ShowTarget(Object target, string hostAssetPath, Func<Object, string> gidResolver = null)
        {
            emptyTarget.style.display = target == null ? DisplayStyle.Flex : DisplayStyle.None;
            var sameTarget = currentTarget == target && target != null && string.Equals(currentHostAssetPath, hostAssetPath, StringComparison.OrdinalIgnoreCase);
            var objects = new List<Object>();
            if (target is GameObject goTarget)
            {
                objects.Add(goTarget);
                objects.AddRange(goTarget.GetComponents<Component>().Where(c => c != null));
            }
            else if (target != null)
            {
                objects.Add(target);
            }

            if (sameTarget && cachedPropRows.Count > 0 && cachedObjectCount == objects.Count)
            {
                filterBar.style.display = DisplayStyle.Flex;
                scroll.schedule.Execute(() =>
                {
                    if (!string.IsNullOrEmpty(pendingFocusProp))
                        ApplyFocusNow(pendingFocusGid, pendingFocusProp);
                });
                return;
            }

            var keepOffset = sameTarget ? scroll.scrollOffset : Vector2.zero;
            currentTarget = target;
            currentHostAssetPath = hostAssetPath;
            isTypeOnlyTarget = target != null && string.IsNullOrEmpty(hostAssetPath) && !(target is GameObject go && go.scene.IsValid() && !UnityEditor.SceneManagement.EditorSceneManager.IsPreviewScene(go.scene));
            focusedRow = null;
            hoveredPropKey = null;
            cachedObjectCount = objects.Count;
            targetKind.text = isTypeOnlyTarget ? "Template (read-only)" : "Prefab (read-only)";
            targetKind.tooltip = isTypeOnlyTarget
                ? "Component defaults for defining rules. Fields are read-only; drag or click Bind to map properties."
                : (string.IsNullOrEmpty(hostAssetPath) ? target?.name : hostAssetPath) + "\nRead-only inspection target. Drag or click Bind to map properties.";
            ClearPropertyFields();

            if (target == null || (EditorUtility.IsPersistent(target) && AssetDatabase.GetAssetPath(target).StartsWith("Packages/", StringComparison.Ordinal)))
            {
                filterBar.style.display = DisplayStyle.None;
                scroll.style.display = DisplayStyle.Flex;
                emptyFilterLabel.style.display = DisplayStyle.None;
                return;
            }

            filterBar.style.display = DisplayStyle.Flex;

            // Count same-type components so #0/#1 ordinals are shown ONLY when >= 2 same-type components exist
            var typeTotals = new Dictionary<Type, int>();
            var typeOrdinals = new Dictionary<Type, int>();
            foreach (var o in objects)
            {
                if (o is Component)
                {
                    var t = o.GetType();
                    typeTotals.TryGetValue(t, out var cnt);
                    typeTotals[t] = cnt + 1;
                }
            }

            foreach (var o in objects)
            {
                var identity = ResolveIdentity(o, gidResolver);
                if (!string.IsNullOrEmpty(identity)) objByIdentity[identity] = o;

                var compLocks = new Dictionary<string, string>(StringComparer.Ordinal);
                foreach (var (lockedProp, reason) in RoundtripCompanions.CollectLocksWithReason(o))
                {
                    if (!string.IsNullOrEmpty(lockedProp) && !compLocks.ContainsKey(lockedProp))
                        compLocks[lockedProp] = string.IsNullOrEmpty(reason) ? "Driven by Unity component" : reason;
                }
                if (!string.IsNullOrEmpty(identity) && compLocks.Count > 0)
                    locksByIdentity[identity] = compLocks;

                string title;
                string viewKey;
                if (o is GameObject objGo)
                {
                    title = objGo.name;
                    viewKey = "f2u-c-GameObject";
                }
                else
                {
                    var t = o.GetType();
                    var baseTitle = ObjectNames.NicifyVariableName(t.Name);
                    typeOrdinals.TryGetValue(t, out var ord);
                    typeOrdinals[t] = ord + 1;
                    if (typeTotals.TryGetValue(t, out var total) && total >= 2)
                    {
                        title = $"{baseTitle} #{ord}";
                        viewKey = $"f2u-c-{t.Name}#{ord}";
                    }
                    else
                    {
                        title = baseTitle;
                        viewKey = "f2u-c-" + t.Name;
                    }
                }

                var box = new Foldout { text = title, viewDataKey = viewKey };
                box.AddToClassList("f2u-component");
                box.userData = identity;
                var compInfo = new ComponentBoxInfo { Box = box, BaseTitle = title };
                box.RegisterValueChangedCallback(_ => UpdateFoldoutHeader(compInfo));

                var so = new SerializedObject(o);
                activeSerializedObjects.Add(so);
                var hoisted = new HashSet<string>();
                foreach (var name in new[] { "m_IsActive", "m_Enabled" })
                {
                    var found = so.FindProperty(name);
                    if (found == null || Plumbing.Contains(name)) continue;
                    box.Add(BuildPropertyRow(found, identity, compLocks, compInfo));
                    hoisted.Add(name);
                }
                var it = so.GetIterator();
                if (it.NextVisible(true))
                {
                    do
                    {
                        if (Plumbing.Contains(it.name) || hoisted.Contains(it.name)) continue;
                        box.Add(BuildPropertyRow(it.Copy(), identity, compLocks, compInfo));
                    }
                    while (it.NextVisible(false));
                }
                box.Bind(so);
                componentBoxes.Add(compInfo);
                UpdateFoldoutHeader(compInfo);
                scroll.Add(box);
            }

            ApplyPropertyFilter();

            scroll.schedule.Execute(() =>
            {
                if (!string.IsNullOrEmpty(pendingFocusProp))
                    ApplyFocusNow(pendingFocusGid, pendingFocusProp);
                else if (sameTarget)
                    scroll.scrollOffset = keepOffset;
            });
        }

        public void ApplyMarks(IReadOnlyList<InspectorMark> marks, Func<List<object>, bool> isWritableRow)
        {
            var ws = Workspace.instance;

            Dictionary<string, List<InspectorMark>> byTarget = null;
            if (marks != null && marks.Count > 0)
            {
                byTarget = new Dictionary<string, List<InspectorMark>>(StringComparer.Ordinal);
                for (var i = 0; i < marks.Count; i++)
                {
                    var m = marks[i];
                    if (string.IsNullOrEmpty(m.targetId)) continue;
                    if (!byTarget.TryGetValue(m.targetId, out var list))
                        byTarget[m.targetId] = list = new List<InspectorMark>();
                    list.Add(m);
                }
            }

            Dictionary<Object, (Object src, PropertyModification[] mods)> prefabModsCache = null;
            if (!isTypeOnlyTarget)
                prefabModsCache = new Dictionary<Object, (Object, PropertyModification[])>();

            for (var i = 0; i < cachedPropRows.Count; i++)
            {
                var cr = cachedPropRows[i];
                var id = cr.Identity;
                var path = cr.BindingPath;

                cr.IsOverride = false;
                if (cr.OvBadge != null && !string.IsNullOrEmpty(id))
                {
                    var isWritten = ws != null && ws.HasWrittenOverride(id, path);
                    var isPrefabOv = false;
                    if (!isWritten && prefabModsCache != null && objByIdentity.TryGetValue(id, out var targetObj) && targetObj != null)
                    {
                        if (!prefabModsCache.TryGetValue(targetObj, out var info))
                        {
                            if (PrefabUtility.IsPartOfPrefabInstance(targetObj))
                                info = (PrefabUtility.GetCorrespondingObjectFromSource(targetObj), PrefabUtility.GetPropertyModifications(targetObj));
                            prefabModsCache[targetObj] = info;
                        }
                        if (info.src != null && info.mods != null)
                        {
                            for (var k = 0; k < info.mods.Length; k++)
                            {
                                var mod = info.mods[k];
                                if (mod.target == info.src && Apply.Under(mod.propertyPath, path))
                                {
                                    isPrefabOv = true;
                                    break;
                                }
                            }
                        }
                    }

                    cr.IsOverride = isWritten || isPrefabOv;
                    if (isWritten)
                    {
                        cr.OvBadge.style.visibility = Visibility.Visible;
                        cr.OvBadge.pickingMode = PickingMode.Position;
                        cr.OvBadge.style.opacity = 1f;
                        cr.OvBadge.tooltip = "Synced from Figma (reverts on reset)";
                    }
                    else if (isPrefabOv)
                    {
                        cr.OvBadge.style.visibility = Visibility.Visible;
                        cr.OvBadge.pickingMode = PickingMode.Position;
                        cr.OvBadge.style.opacity = 0.45f;
                        cr.OvBadge.tooltip = "Unity override (preserved on sync)";
                    }
                    else
                    {
                        cr.OvBadge.style.visibility = Visibility.Hidden;
                        cr.OvBadge.pickingMode = PickingMode.Ignore;
                        cr.OvBadge.style.opacity = 1f;
                        cr.OvBadge.tooltip = null;
                    }
                }

                List<InspectorMark> mine = null;
                if (byTarget != null && !string.IsNullOrEmpty(id) && byTarget.TryGetValue(id, out var targetMarks))
                {
                    for (var j = 0; j < targetMarks.Count; j++)
                    {
                        var m = targetMarks[j];
                        if (m.propPath == path || m.propPath.StartsWith(path + ".", StringComparison.Ordinal))
                        {
                            mine ??= new List<InspectorMark>();
                            mine.Add(m);
                        }
                    }
                }

                cr.Marks = mine;
                cr.WritableMarks = mine != null && mine.Count > 0
                    ? mine.Where(m => isWritableRow != null && isWritableRow(m.declared)).ToList()
                    : null;
                cr.IsBound = mine != null && mine.Count > 0;

                if (cr.IsBound)
                {
                    var tip = string.Join("\n", mine.Select(m => m.tooltip));
                    var state = cr.WritableMarks.Count > 0 ? "direct" : "inherited";
                    NativeUi.SetBindIndicator(cr.BindSlot, state, mine.Count, tip);
                }
                else
                {
                    NativeUi.SetBindIndicator(cr.BindSlot, null, 0, null);
                }

                UpdateRowHoverActions(cr, isWritableRow);
            }

            for (var i = 0; i < componentBoxes.Count; i++)
            {
                var comp = componentBoxes[i];
                var boundCount = 0;
                var ovCount = 0;
                for (var j = 0; j < comp.Rows.Count; j++)
                {
                    if (comp.Rows[j].IsBound) boundCount++;
                    if (comp.Rows[j].IsOverride) ovCount++;
                }
                comp.BoundCount = boundCount;
                comp.OverrideCount = ovCount;
                UpdateFoldoutHeader(comp);
            }

            ApplyPropertyFilter();
        }

        static string KeyOrNodeOf(InspectorMark m) =>
            !string.IsNullOrEmpty(m.nodeId) ? m.nodeId : (m.ruleKey ?? (m.declared != null && m.declared.Count > 0 ? m.declared[0] as string : null));

        static string FieldPathOf(InspectorMark m) =>
            !string.IsNullOrEmpty(m.fieldPath) ? m.fieldPath : (m.declared != null && m.declared.Count > 1 ? m.declared[1] as string : null);

        static bool IsConstBindableType(SerializedPropertyType t) =>
            t == SerializedPropertyType.Color
            || t == SerializedPropertyType.Boolean
            || t == SerializedPropertyType.Float
            || t == SerializedPropertyType.Integer
            || t == SerializedPropertyType.Enum
            || t == SerializedPropertyType.String;

        // A shortcut and a drop must admit the same value kinds. Reuse the
        // inspector's live serialized objects rather than allocating one per row.
        bool IsCompatible(CachedPropRow row)
        {
            if (string.IsNullOrEmpty(activeFigmaFieldPath) || row.Owner?.targetObject == null) return false;
            using var prop = row.Owner.FindProperty(row.BindingPath);
            return Land.AcceptsProperty(activeFieldKind, row.Owner.targetObject, row.BindingPath, prop) == true;
        }

        public bool AcceptsActiveField(string identity, string propertyPath)
        {
            var row = cachedPropRows.Find(r => r.Identity == identity && r.BindingPath == propertyPath);
            return row != null && CanQuickBindRow(row) && IsCompatible(row);
        }

        public bool AcceptsField(string identity, string propertyPath, Field source)
        {
            if (source == null || activeFields?.Contains(source) != true) return false;
            var row = cachedPropRows.Find(r => r.Identity == identity && r.BindingPath == propertyPath);
            if (row == null || !CanBindRow(row)) return false;
            using var property = row.Owner.FindProperty(propertyPath);
            return Land.AcceptsProperty(source.kind, row.Owner.targetObject, propertyPath, property) == true;
        }

        void AppendSources(DropdownMenu menu, CachedPropRow row)
        {
            if (!CanBindRow(row) || activeFields == null) return;
            var node = activeFigmaNode;
            using var property = row.Owner.FindProperty(row.BindingPath);
            var sources = activeFields.Where(f => !FigmaPropsPane.IsRawField(f, activeFields)
                && Land.AcceptsProperty(f.kind, row.Owner.targetObject, row.BindingPath, property) == true)
                .OrderBy(f => f.sectionOrder).ToList();
            foreach (var source in sources)
            {
                var label = sources.Count(f => f.label == source.label) > 1 ? source.path : source.label;
                var item = $"Bind from {NativeUi.SafeMenuText(node.name)}/{NativeUi.SafeMenuText(label)}";
                menu.AppendAction(item, _ =>
                {
                    if (node == activeFigmaNode && cachedPropRows.Contains(row) && AcceptsField(row.Identity, row.BindingPath, source))
                        SourceFieldRequested?.Invoke(node, source, row.Identity, row.BindingPath);
                });
            }
        }

        bool CanBindRow(CachedPropRow cr) =>
            activeFigmaNode?.names?.Count > 0 && cr.Owner?.targetObject != null
            && string.IsNullOrEmpty(cr.LockReason) && !string.IsNullOrEmpty(cr.Identity);

        bool CanQuickBindRow(CachedPropRow cr) =>
            CanBindRow(cr) && !string.IsNullOrEmpty(activeFigmaFieldPath) && cr.Compatible;

        bool CanConstBindRow(CachedPropRow cr) =>
            CanBindRow(cr) && IsConstBindableType(cr.PropertyType);

        void UpdateRowBindAction(CachedPropRow cr)
        {
            cr.Compatible = IsCompatible(cr);
            if (CanQuickBindRow(cr))
            {
                var capturedId = cr.Identity;
                var capturedPath = cr.BindingPath;
                ReplaceClick(cr.BindBtn, () => QuickBindRequested?.Invoke(capturedId, capturedPath));
                NativeUi.UpdateHoverIconBtn(cr.BindBtn, EditorIconKind.Pair, $"Bind '{activeFigmaFieldPath}' → {cr.BindingPath}", visible: true);
            }
            else
            {
                ReplaceClick(cr.BindBtn, null);
                NativeUi.UpdateHoverIconBtn(cr.BindBtn, EditorIconKind.Pair, "Bind", visible: false);
            }

            if (CanConstBindRow(cr))
            {
                var capturedId = cr.Identity;
                var capturedPath = cr.BindingPath;
                var capturedType = cr.PropertyType;
                var capturedEnums = cr.EnumNames;
                ReplaceClick(cr.ConstBtn, () =>
                {
                    var rect = cr.ConstBtn.worldBound;
                    ConstBindPickerRequested?.Invoke(capturedId, capturedPath, capturedType, capturedEnums, new Vector2(rect.xMin, rect.yMax));
                });
                cr.ConstBtn.style.display = DisplayStyle.Flex;
                cr.ConstBtn.SetEnabled(true);
                cr.ConstBtn.tooltip = cr.PropertyType == SerializedPropertyType.Color ? "Bind constant opacity" : $"Bind constant value → {cr.BindingPath}";
            }
            else
            {
                ReplaceClick(cr.ConstBtn, null);
                cr.ConstBtn.style.display = DisplayStyle.None;
            }

            var hasMarks = cr.Marks != null && cr.Marks.Count > 0;
            var hasWritable = cr.WritableMarks != null && cr.WritableMarks.Count > 0;
            cr.HasHoverAction = hasMarks || CanQuickBindRow(cr) || CanConstBindRow(cr) || hasWritable;
            cr.HoverStrip.style.display = (cr.HasHoverAction && string.Equals(hoveredPropKey, cr.RowKey, StringComparison.Ordinal))
                ? DisplayStyle.Flex
                : DisplayStyle.None;
        }

        void UpdateRowHoverActions(CachedPropRow cr, Func<List<object>, bool> isWritableRow)
        {
            var mine = cr.Marks;
            var writable = cr.WritableMarks;
            var version = inspectorVersion;
            bool IsCurrent() => version == inspectorVersion && ReferenceEquals(mine, cr.Marks);

            if (mine != null && mine.Count > 0)
            {
                var capturedMine = mine;
                ReplaceClick(cr.JumpBtn, () =>
                {
                    if (!IsCurrent()) return;
                    if (capturedMine.Count == 1)
                    {
                        var m = capturedMine[0];
                        JumpToFigmaBindingRequested?.Invoke(KeyOrNodeOf(m), FieldPathOf(m));
                        return;
                    }
                    var menu = new GenericMenu();
                    foreach (var m in capturedMine)
                    {
                        var captured = m;
                        var isW = isWritableRow != null && isWritableRow(m.declared);
                        var itemLabel = NativeUi.SafeMenuText(m.tooltip) + (isW ? "" : " (read-only)");
                        menu.AddItem(new GUIContent(itemLabel), false,
                            () => { if (IsCurrent()) JumpToFigmaBindingRequested?.Invoke(KeyOrNodeOf(captured), FieldPathOf(captured)); });
                    }
                    menu.ShowAsContext();
                });
                var jumpTip = mine.Count == 1
                    ? $"Jump to Figma: {mine[0].tooltip}"
                    : $"Jump to Figma ({mine.Count} bindings)...";
                NativeUi.UpdateHoverIconBtn(cr.JumpBtn, EditorIconKind.Jump, jumpTip, visible: true);
            }
            else
            {
                ReplaceClick(cr.JumpBtn, null);
                NativeUi.UpdateHoverIconBtn(cr.JumpBtn, EditorIconKind.Jump, "Jump to Figma", visible: false);
            }

            if (writable != null && writable.Count > 0)
            {
                var capturedWritable = writable;
                ReplaceClick(cr.UnbindBtn, () =>
                {
                    if (!IsCurrent()) return;
                    if (capturedWritable.Count == 1)
                    {
                        var row = capturedWritable[0].declared;
                        if (isWritableRow?.Invoke(row) == true) UnbindRequested?.Invoke(row);
                        return;
                    }
                    var menu = new GenericMenu();
                    menu.AddItem(new GUIContent("Unbind All Writable"), false, () =>
                    {
                        if (!IsCurrent()) return;
                        var rows = BindingRows.Writable(capturedWritable.Select(m => m.declared), isWritableRow);
                        if (rows.Count > 0) UnbindAllRequested?.Invoke(rows);
                    });
                    menu.AddSeparator("");
                    foreach (var wm in capturedWritable)
                    {
                        var decl = wm.declared;
                        menu.AddItem(new GUIContent("Unbind " + NativeUi.SafeMenuText(wm.tooltip)), false,
                            () => { if (IsCurrent() && isWritableRow?.Invoke(decl) == true) UnbindRequested?.Invoke(decl); });
                    }
                    menu.ShowAsContext();
                });
                var unbindTip = writable.Count == 1
                    ? $"Unbind {writable[0].tooltip}"
                    : $"Unbind ({writable.Count} writable)...";
                NativeUi.UpdateHoverIconBtn(cr.UnbindBtn, EditorIconKind.Unpair, unbindTip, visible: true);
            }
            else
            {
                ReplaceClick(cr.UnbindBtn, null);
                NativeUi.UpdateHoverIconBtn(cr.UnbindBtn, EditorIconKind.Unpair, "Unbind", visible: false);
            }

            UpdateRowBindAction(cr);
        }

        static void UpdateFoldoutHeader(ComponentBoxInfo comp)
        {
            if (comp?.Box == null) return;
            var hasStats = comp.BoundCount > 0 || comp.OverrideCount > 0;
            if (!comp.Box.value && hasStats)
            {
                var parts = new List<string>(2);
                if (comp.BoundCount > 0) parts.Add($"{comp.BoundCount} bound");
                if (comp.OverrideCount > 0) parts.Add($"{comp.OverrideCount} ov");
                comp.Box.text = $"{comp.BaseTitle} ({string.Join(", ", parts)})";
            }
            else
            {
                comp.Box.text = comp.BaseTitle;
            }
            comp.Box.tooltip = hasStats
                ? $"{comp.BaseTitle} — {comp.BoundCount} bound, {comp.OverrideCount} override(s)"
                : comp.BaseTitle;
        }

        void ApplyPropertyFilter()
        {
            if (currentTarget == null)
            {
                emptyFilterLabel.style.display = DisplayStyle.None;
                scroll.style.display = DisplayStyle.Flex;
                return;
            }

            var q = searchField.value?.Trim();
            var hasQuery = !string.IsNullOrEmpty(q);
            var filtering = hasQuery || boundOnly;
            var totalVisible = 0;

            for (var i = 0; i < componentBoxes.Count; i++)
            {
                var comp = componentBoxes[i];
                var compVisible = 0;
                for (var j = 0; j < comp.Rows.Count; j++)
                {
                    var cr = comp.Rows[j];
                    var show = (!boundOnly || cr.IsBound)
                        && (!hasQuery || (cr.SearchText != null && cr.SearchText.IndexOf(q, StringComparison.OrdinalIgnoreCase) >= 0));
                    cr.Row.style.display = show ? DisplayStyle.Flex : DisplayStyle.None;
                    if (show) compVisible++;
                }
                comp.Box.style.display = filtering && compVisible == 0 ? DisplayStyle.None : DisplayStyle.Flex;
                totalVisible += compVisible;
            }

            var showEmpty = filtering && totalVisible == 0 && componentBoxes.Count > 0;
            scroll.style.display = showEmpty ? DisplayStyle.None : DisplayStyle.Flex;
            emptyFilterLabel.style.display = showEmpty ? DisplayStyle.Flex : DisplayStyle.None;
        }

        void ReplaceClick(Button btn, Action next)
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

        public void FocusProperty(string targetIdentity, string propPath)
        {
            pendingFocusGid = targetIdentity;
            pendingFocusProp = propPath;
            ApplyFocusNow(targetIdentity, propPath);
        }

        void ApplyFocusNow(string targetIdentity, string propPath)
        {
            ClearFocusHighlight();
            if (string.IsNullOrEmpty(propPath)) return;

            PropertyField best = null;
            foreach (var pf in cachedPropertyFields)
            {
                var id = pf.userData as string;
                if (!string.IsNullOrEmpty(targetIdentity) && id != targetIdentity) continue;
                if (pf.bindingPath == propPath || propPath.StartsWith(pf.bindingPath + "."))
                {
                    if (best == null || pf.bindingPath.Length > best.bindingPath.Length)
                        best = pf;
                }
            }
            if (best == null) return;

            var row = best.parent;
            if (row.style.display == DisplayStyle.None)
            {
                searchField.SetValueWithoutNotify("");
                if (boundOnly)
                {
                    boundOnly = false;
                    boundOnlyToggle.SetValueWithoutNotify(false);
                }
                ApplyPropertyFilter();
            }
            var foldout = row.GetFirstAncestorOfType<Foldout>();
            if (foldout != null && !foldout.value) foldout.value = true;
            row.AddToClassList("f2u-row--selected");
            focusedRow = row;
            scroll.schedule.Execute(() => scroll.ScrollTo(row));
        }

        void ClearFocusHighlight()
        {
            focusedRow?.RemoveFromClassList("f2u-row--selected");
            focusedRow = null;
        }

        static string FindLockReason(Dictionary<string, string> locks, string propPath)
        {
            if (locks == null || locks.Count == 0 || string.IsNullOrEmpty(propPath)) return null;
            if (locks.TryGetValue(propPath, out var direct)) return direct;
            foreach (var kv in locks)
                if (propPath.StartsWith(kv.Key + ".", StringComparison.Ordinal))
                    return kv.Value;
            return null;
        }

        VisualElement BuildPropertyRow(SerializedProperty prop, string identity, Dictionary<string, string> compLocks, ComponentBoxInfo compInfo)
        {
            var propPath = prop.propertyPath;
            var row = new VisualElement { name = "f2u-prop-" + propPath };
            row.AddToClassList("f2u-prop-row");
            row.style.minHeight = NativeUi.RowHeight;

            var ovBadge = new VisualElement { name = "f2u-ov-badge", pickingMode = PickingMode.Ignore };
            ovBadge.AddToClassList("f2u-ov-marker");
            ovBadge.style.visibility = Visibility.Hidden;
            row.Add(ovBadge);

            var pf = new PropertyField(prop) { userData = identity };
            pf.AddToClassList("f2u-prop");
            row.Add(pf);
            cachedPropertyFields.Add(pf);

            var lockReason = FindLockReason(compLocks, propPath);
            if (!string.IsNullOrEmpty(lockReason))
            {
                var lockIcon = EditorIcons.Create(EditorIconKind.Lock, Mathf.Max(11f, Mathf.Round(NativeUi.IconSize * 0.85f)));
                lockIcon.pickingMode = PickingMode.Position;
                lockIcon.tooltip = "Driven by: " + lockReason;
                lockIcon.style.opacity = 0.8f;
                lockIcon.style.marginRight = 2f;
                row.Add(lockIcon);
                row.tooltip = "Driven by: " + lockReason;
            }

            var hoverStrip = NativeUi.CreateHoverStrip();
            var jumpBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Jump, "f2u-prop-jump", "Jump to Figma", null);
            var bindBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Pair, "f2u-prop-bind", "Bind", null);
            var constBtn = new Button { name = "f2u-prop-const", text = "=", tooltip = "Bind Constant (=true / =false / ...)" };
            constBtn.AddToClassList("f2u-icon-btn");
            constBtn.style.unityFontStyleAndWeight = FontStyle.Bold;
            constBtn.style.fontSize = 11f;
            constBtn.style.display = DisplayStyle.None;
            constBtn.RegisterCallback<PointerDownEvent>(e => e.StopPropagation());
            constBtn.RegisterCallback<PointerUpEvent>(e => e.StopPropagation());
            var unbindBtn = NativeUi.CreateHoverIconBtn(EditorIconKind.Unpair, "f2u-prop-unbind", "Unbind", null);
            hoverStrip.Add(jumpBtn);
            hoverStrip.Add(bindBtn);
            hoverStrip.Add(constBtn);
            hoverStrip.Add(unbindBtn);
            row.Add(hoverStrip);

            var slot = NativeUi.CreateBindIndicator();
            row.Add(slot);

            var rowKey = (identity ?? "") + "|" + propPath;
            var cachedRow = new CachedPropRow
            {
                Field = pf,
                Owner = prop.serializedObject,
                Row = row,
                OvBadge = ovBadge,
                BindSlot = slot,
                HoverStrip = hoverStrip,
                JumpBtn = jumpBtn,
                BindBtn = bindBtn,
                ConstBtn = constBtn,
                UnbindBtn = unbindBtn,
                Identity = identity,
                BindingPath = propPath,
                PropertyType = prop.propertyType,
                EnumNames = prop.propertyType == SerializedPropertyType.Enum ? prop.enumNames : null,
                SearchText = $"{prop.displayName} {propPath}",
                LockReason = lockReason,
                RowKey = rowKey,
            };
            cachedPropRows.Add(cachedRow);
            compInfo?.Rows.Add(cachedRow);

            row.AddManipulator(new ContextualMenuManipulator(evt =>
            {
                if (CanQuickBindRow(cachedRow))
                {
                    evt.menu.AppendAction($"Bind '{NativeUi.SafeMenuText(activeFigmaFieldPath)}' → {cachedRow.BindingPath}",
                        _ => QuickBindRequested?.Invoke(cachedRow.Identity, cachedRow.BindingPath));
                }
                AppendSources(evt.menu, cachedRow);
                if (CanConstBindRow(cachedRow))
                {
                    var anchor = new Vector2(row.worldBound.xMin, row.worldBound.yMax);
                    if (cachedRow.PropertyType == SerializedPropertyType.Boolean)
                    {
                        evt.menu.AppendAction("Bind Constant/=true",
                            _ => ConstBindRequested?.Invoke(cachedRow.Identity, cachedRow.BindingPath, "=true", anchor));
                        evt.menu.AppendAction("Bind Constant/=false",
                            _ => ConstBindRequested?.Invoke(cachedRow.Identity, cachedRow.BindingPath, "=false", anchor));
                    }
                    else
                    {
                        evt.menu.AppendAction("Bind Constant…",
                            _ => ConstBindPickerRequested?.Invoke(cachedRow.Identity, cachedRow.BindingPath, cachedRow.PropertyType, cachedRow.EnumNames, anchor));
                    }
                }
            }));

            row.RegisterCallback<PointerEnterEvent>(_ =>
            {
                hoveredPropKey = cachedRow.RowKey;
                cachedRow.HoverStrip.style.display = cachedRow.HasHoverAction ? DisplayStyle.Flex : DisplayStyle.None;
            });
            row.RegisterCallback<PointerLeaveEvent>(_ =>
            {
                if (string.Equals(hoveredPropKey, cachedRow.RowKey, StringComparison.Ordinal))
                    hoveredPropKey = null;
                cachedRow.HoverStrip.style.display = DisplayStyle.None;
            });

            return row;
        }

        string ResolveIdentity(Object o, Func<Object, string> gidResolver)
        {
            if (isTypeOnlyTarget)
            {
                var addr = Apply.TypeAddr(o);
                if (!string.IsNullOrEmpty(addr)) return addr;
            }
            if (gidResolver != null)
            {
                var resolved = gidResolver(o);
                if (!string.IsNullOrEmpty(resolved)) return resolved;
            }
            if (!string.IsNullOrEmpty(currentHostAssetPath))
                return Apply.GidInAsset(o, currentHostAssetPath) ?? Apply.Gid(o);
            return Apply.Gid(o);
        }

        public void StepPager(int delta)
        {
            if (pagerItems.Count <= 1) return;
            var next = Mathf.Clamp(pagerIndex + delta, 0, pagerItems.Count - 1);
            if (next == pagerIndex) return;
            pagerIndex = next;
            RefreshPagerBar();
            PagerMoved?.Invoke(pagerItems[pagerIndex]);
        }

        void UnbindCurrentPager()
        {
            if (pagerIndex < 0 || pagerIndex >= pagerItems.Count) return;
            var item = pagerItems[pagerIndex];
            if (!item.writable || item.leaf?.declared == null) return;
            UnbindRequested?.Invoke(item.leaf.declared);
        }

        void RefreshPagerBar()
        {
            var count = pagerItems.Count;
            if (count == 0)
            {
                pagerBar.style.display = DisplayStyle.None;
                prevBtn.style.display = DisplayStyle.None;
                pagerLabel.style.display = DisplayStyle.None;
                nextBtn.style.display = DisplayStyle.None;
                propIcon.style.display = DisplayStyle.None;
                propLabel.text = "";
                NativeUi.SetStatusPill(pagerRoPill, null, null);
                unbindBtn.style.display = DisplayStyle.None;
                return;
            }

            pagerBar.style.display = DisplayStyle.Flex;
            var cur = pagerItems[Mathf.Clamp(pagerIndex, 0, count - 1)];
            var multi = count > 1;
            prevBtn.style.display = multi ? DisplayStyle.Flex : DisplayStyle.None;
            pagerLabel.style.display = multi ? DisplayStyle.Flex : DisplayStyle.None;
            nextBtn.style.display = multi ? DisplayStyle.Flex : DisplayStyle.None;
            prevBtn.SetEnabled(pagerIndex > 0);
            nextBtn.SetEnabled(pagerIndex < count - 1);
            pagerLabel.text = $"{pagerIndex + 1}/{count}";

            Texture tex = null;
            var compType = Apply.TypeOf(cur.targetKey);
            if (compType != null)
            {
                tex = AssetPreview.GetMiniTypeThumbnail(compType) ?? EditorGUIUtility.ObjectContent(null, compType).image;
            }
            else if (!string.IsNullOrEmpty(cur.targetKey))
            {
                var resolvedObj = Apply.Resolve(cur.targetKey);
                if (resolvedObj != null)
                    tex = AssetPreview.GetMiniTypeThumbnail(resolvedObj.GetType()) ?? EditorGUIUtility.ObjectContent(resolvedObj, resolvedObj.GetType()).image;
            }
            propIcon.image = tex;
            propIcon.style.display = tex != null ? DisplayStyle.Flex : DisplayStyle.None;
            propLabel.text = cur.displayTitle ?? cur.propertyPath ?? "";
            var row = cur.leaf.declared ?? cur.leaf.pair;
            var source = string.IsNullOrEmpty(cur.ruleTable) ? null
                : RoundtripSettings.IsBuiltinDefault(cur.ruleTable) ? RoundtripSettings.BuiltinDefaultPath : cur.ruleTable;
            propLabel.tooltip = cur.propertyPath + "\n" + Json.Write(row)
                + (string.IsNullOrEmpty(source) ? "" : "\n" + source);
            var shared = !string.IsNullOrEmpty(cur.leaf.contributors);
            var tag = source != null ? (shared ? "Shared" : cur.ruleTitle) + " ▾" : (cur.writable ? null : "Read-only");
            var hint = source != null ? (cur.writable ? "Show editable rule" : "Show inherited rule") + "\n" + source : "Read-only rule";
            if (shared) hint += "\n" + cur.leaf.contributors;
            NativeUi.SetStatusPill(pagerRoPill, tag, "ro", hint);
            if (cur.writable)
            {
                unbindBtn.style.display = DisplayStyle.Flex;
                unbindBtn.SetEnabled(true);
                unbindBtn.tooltip = "Remove this rule from " + cur.ruleTitle + "\n" + propLabel.text;
            }
            else
            {
                unbindBtn.style.display = DisplayStyle.None;

            }
        }

        static void OnInspectorPointerDown(PointerDownEvent e)
        {
            if (e.button != 1 && IsInsidePropertyField(e.target as VisualElement))
                e.StopImmediatePropagation();
        }

        static void OnInspectorMouseDown(MouseDownEvent e)
        {
            if (e.button != 1 && IsInsidePropertyField(e.target as VisualElement))
                e.StopImmediatePropagation();
        }

        static bool IsInsidePropertyField(VisualElement el)
        {
            for (var x = el; x != null; x = x.parent)
            {
                if (x is PropertyField) return true;
                if (x is Foldout) return false;
            }
            return false;
        }
    }

    sealed class InspectorMark
    {
        public string targetId;
        public string propPath;
        public string ruleKey;
        public string nodeId;
        public string fieldPath;
        public string tooltip;
        public List<object> declared;
    }
}
