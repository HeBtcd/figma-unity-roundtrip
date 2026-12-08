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
    sealed class PagerBinding
    {
        public Leaf leaf;
        public string targetKey;
        public string propertyPath;
        public string displayTitle;
        public bool writable;
    }

    sealed class UnityInspectorPane
    {
        public VisualElement Root { get; }

        readonly ToolbarButton prevBtn;
        readonly Label pagerLabel;
        readonly ToolbarButton nextBtn;
        readonly Image propIcon;
        readonly Label propLabel;
        readonly ToolbarButton unbindBtn;
        readonly ScrollView scroll;

        sealed class CachedPropRow
        {
            public PropertyField Field;
            public VisualElement Row;
            public VisualElement OvBadge;
            public VisualElement BindSlot;
            public string Identity;
            public string BindingPath;
        }

        readonly List<PagerBinding> pagerItems = new List<PagerBinding>();
        readonly List<PropertyField> cachedPropertyFields = new List<PropertyField>();
        readonly List<CachedPropRow> cachedPropRows = new List<CachedPropRow>();
        readonly List<SerializedObject> activeSerializedObjects = new List<SerializedObject>();
        readonly Dictionary<string, Dictionary<string, string>> locksByIdentity = new Dictionary<string, Dictionary<string, string>>(StringComparer.Ordinal);
        readonly Dictionary<string, Object> objByIdentity = new Dictionary<string, Object>(StringComparer.Ordinal);
        int pagerIndex;
        int inspectorVersion = 1;
        int cachedObjectCount;

        Object currentTarget;
        string currentHostAssetPath;
        bool isTypeOnlyTarget;
        VisualElement focusedRow;
        string pendingFocusGid;
        string pendingFocusProp;

        public int InspectorVersion => inspectorVersion;

        public event Action<PagerBinding> PagerMoved;
        public event Action<List<object>> UnbindRequested;

        static readonly HashSet<string> Plumbing = new HashSet<string>
        {
            "m_Script", "m_ObjectHideFlags", "m_CorrespondingSourceObject", "m_PrefabInstance", "m_PrefabAsset",
            "m_GameObject", "m_Children", "m_Father", "m_Component", "m_Icon", "m_NavMeshLayer", "m_StaticEditorFlags",
        };

        public UnityInspectorPane()
        {
            Root = new VisualElement();
            Root.AddToClassList("f2u-col");
            Root.AddToClassList("f2u-pane");

            var bar = new Toolbar();
            bar.AddToClassList("f2u-col-bar");

            prevBtn = new ToolbarButton(() => StepPager(-1))
            {
                text = "‹",
                tooltip = NativeUi.Tip("Previous", "["),
            };
            prevBtn.style.display = DisplayStyle.None;
            bar.Add(prevBtn);

            pagerLabel = new Label();
            pagerLabel.AddToClassList("f2u-muted");
            pagerLabel.style.display = DisplayStyle.None;
            bar.Add(pagerLabel);

            nextBtn = new ToolbarButton(() => StepPager(1))
            {
                text = "›",
                tooltip = NativeUi.Tip("Next", "]"),
            };
            nextBtn.style.display = DisplayStyle.None;
            bar.Add(nextBtn);

            propIcon = NativeUi.Icon(null);
            propIcon.style.display = DisplayStyle.None;
            propIcon.style.marginLeft = 4f;
            bar.Add(propIcon);

            propLabel = new Label();
            propLabel.AddToClassList("f2u-bar-label");
            bar.Add(propLabel);

            unbindBtn = new ToolbarButton(UnbindCurrentPager) { tooltip = "Unbind" };
            unbindBtn.Add(NativeUi.Icon("Unlinked"));
            unbindBtn.style.display = DisplayStyle.None;
            bar.Add(unbindBtn);

            Root.Add(bar);

            scroll = new ScrollView();
            scroll.AddToClassList("f2u-scroll");
            scroll.RegisterCallback<PointerDownEvent>(OnInspectorPointerDown, TrickleDown.TrickleDown);
            scroll.RegisterCallback<MouseDownEvent>(OnInspectorMouseDown, TrickleDown.TrickleDown);
            Root.RegisterCallback<DetachFromPanelEvent>(_ => DisposeSerializedObjects());
            Root.Add(scroll);
        }

        void DisposeSerializedObjects()
        {
            for (var i = 0; i < activeSerializedObjects.Count; i++)
                activeSerializedObjects[i]?.Dispose();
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
            pendingFocusGid = null;
            pendingFocusProp = null;
            cachedObjectCount = 0;
            cachedPropertyFields.Clear();
            cachedPropRows.Clear();
            locksByIdentity.Clear();
            objByIdentity.Clear();
            DisposeSerializedObjects();
            inspectorVersion++;
            scroll.Clear();
            ClearPager();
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
            cachedObjectCount = objects.Count;
            cachedPropertyFields.Clear();
            cachedPropRows.Clear();
            locksByIdentity.Clear();
            objByIdentity.Clear();
            DisposeSerializedObjects();
            inspectorVersion++;
            scroll.Clear();

            if (target == null) return;
            if (EditorUtility.IsPersistent(target) && AssetDatabase.GetAssetPath(target).StartsWith("Packages/", StringComparison.Ordinal)) return;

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

                var so = new SerializedObject(o);
                activeSerializedObjects.Add(so);
                var hoisted = new HashSet<string>();
                foreach (var name in new[] { "m_IsActive", "m_Enabled" })
                {
                    var found = so.FindProperty(name);
                    if (found == null || Plumbing.Contains(name)) continue;
                    box.Add(BuildPropertyRow(found, identity, o, compLocks));
                    hoisted.Add(name);
                }
                var it = so.GetIterator();
                if (it.NextVisible(true))
                {
                    do
                    {
                        if (Plumbing.Contains(it.name) || hoisted.Contains(it.name)) continue;
                        box.Add(BuildPropertyRow(it.Copy(), identity, o, compLocks));
                    }
                    while (it.NextVisible(false));
                }
                box.Bind(so);
                scroll.Add(box);
            }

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
            if (marks == null) return;
            var ws = Workspace.instance;

            Dictionary<string, List<InspectorMark>> byTarget = null;
            if (marks.Count > 0)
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

                    if (isWritten)
                    {
                        cr.OvBadge.style.display = DisplayStyle.Flex;
                        cr.OvBadge.style.backgroundColor = new Color(0.28f, 0.58f, 0.95f, 1f);
                        NativeUi.SetBorder(cr.OvBadge, 0f, Color.clear);
                        cr.OvBadge.tooltip = "Roundtrip-written override (reverts on Figma reset)";
                    }
                    else if (isPrefabOv)
                    {
                        cr.OvBadge.style.display = DisplayStyle.Flex;
                        cr.OvBadge.style.backgroundColor = Color.clear;
                        NativeUi.SetBorder(cr.OvBadge, 1f, new Color(0.65f, 0.65f, 0.65f, 0.9f));
                        cr.OvBadge.tooltip = "Manual Unity override (preserved by Roundtrip)";
                    }
                    else
                    {
                        cr.OvBadge.style.display = DisplayStyle.None;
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

                if (mine == null || mine.Count == 0)
                {
                    NativeUi.SetBindSlot(cr.BindSlot, null, null);
                    continue;
                }
                var writableMarks = mine.Where(m => isWritableRow != null && isWritableRow(m.declared)).ToList();
                var tip = string.Join("\n", mine.Select(m => m.tooltip));
                if (mine.Count == 1 && writableMarks.Count == 1)
                {
                    var captured = writableMarks[0].declared;
                    NativeUi.SetBindSlot(cr.BindSlot, "direct", tip, () => UnbindRequested?.Invoke(captured), hoverUnlink: true);
                }
                else
                {
                    var capturedMine = mine;
                    var capturedWritable = writableMarks;
                    var visualState = capturedWritable.Count > 0 ? "direct" : "inherited";
                    NativeUi.SetBindSlot(cr.BindSlot, visualState, tip, () =>
                    {
                        var menu = new GenericMenu();
                        if (capturedMine.Count == 1)
                        {
                            menu.AddDisabledItem(new GUIContent(NativeUi.SafeMenuText(capturedMine[0].tooltip) + " (read-only)"));
                        }
                        else
                        {
                            foreach (var m in capturedMine)
                            {
                                var isW = isWritableRow != null && isWritableRow(m.declared);
                                var itemLabel = NativeUi.SafeMenuText(m.tooltip) + (isW ? "" : " (read-only)");
                                menu.AddDisabledItem(new GUIContent(itemLabel));
                            }
                            if (capturedWritable.Count > 0)
                            {
                                menu.AddSeparator("");
                                foreach (var wm in capturedWritable)
                                {
                                    var decl = wm.declared;
                                    menu.AddItem(new GUIContent("Unbind " + NativeUi.SafeMenuText(wm.tooltip)), false,
                                        () => UnbindRequested?.Invoke(decl));
                                }
                            }
                        }
                        menu.ShowAsContext();
                    }, hoverUnlink: false);
                }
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

        VisualElement BuildPropertyRow(SerializedProperty prop, string identity, Object targetObj, Dictionary<string, string> compLocks)
        {
            var row = new VisualElement();
            row.AddToClassList("f2u-prop-row");
            row.style.minHeight = NativeUi.RowHeight;

            var ovBadge = new VisualElement { name = "f2u-ov-badge", pickingMode = PickingMode.Position };
            ovBadge.style.width = 6f;
            ovBadge.style.height = 6f;
            NativeUi.SetRadius(ovBadge, 3f);
            ovBadge.style.marginLeft = 2f;
            ovBadge.style.marginRight = 2f;
            ovBadge.style.flexShrink = 0;
            ovBadge.style.display = DisplayStyle.None;
            row.Add(ovBadge);

            var propPath = prop.propertyPath;
            var pf = new PropertyField(prop) { userData = identity };
            pf.AddToClassList("f2u-prop");
            row.Add(pf);
            cachedPropertyFields.Add(pf);

            var lockReason = FindLockReason(compLocks, propPath);
            if (!string.IsNullOrEmpty(lockReason))
            {
                var lockIcon = NativeUi.Icon("InspectorLock", 0.85f);
                lockIcon.pickingMode = PickingMode.Position;
                lockIcon.tooltip = "Driven / Claimed: " + lockReason;
                lockIcon.style.opacity = 0.8f;
                lockIcon.style.marginRight = 2f;
                row.Add(lockIcon);
                row.tooltip = "Driven / Claimed: " + lockReason;
            }

            var slot = NativeUi.CreateBindSlot();
            NativeUi.WireBindSlotClick(slot);
            row.Add(slot);
            cachedPropRows.Add(new CachedPropRow
            {
                Field = pf,
                Row = row,
                OvBadge = ovBadge,
                BindSlot = slot,
                Identity = identity,
                BindingPath = propPath,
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
                prevBtn.style.display = DisplayStyle.None;
                pagerLabel.style.display = DisplayStyle.None;
                nextBtn.style.display = DisplayStyle.None;
                propIcon.style.display = DisplayStyle.None;
                propLabel.text = "";
                unbindBtn.style.display = DisplayStyle.None;
                return;
            }

            var cur = pagerItems[Mathf.Clamp(pagerIndex, 0, count - 1)];
            var multi = count > 1;
            prevBtn.style.display = multi ? DisplayStyle.Flex : DisplayStyle.None;
            pagerLabel.style.display = multi ? DisplayStyle.Flex : DisplayStyle.None;
            nextBtn.style.display = multi ? DisplayStyle.Flex : DisplayStyle.None;
            prevBtn.SetEnabled(pagerIndex > 0);
            nextBtn.SetEnabled(pagerIndex < count - 1);
            pagerLabel.text = $"{pagerIndex + 1}/{count}";

            var compType = Apply.TypeOf(cur.targetKey);
            var tex = compType != null ? EditorGUIUtility.ObjectContent(null, compType).image : EditorGUIUtility.IconContent("Prefab Icon").image;
            propIcon.image = tex;
            propIcon.style.display = tex != null ? DisplayStyle.Flex : DisplayStyle.None;
            propLabel.text = cur.displayTitle ?? cur.propertyPath ?? "";
            propLabel.tooltip = cur.propertyPath;

            unbindBtn.style.display = DisplayStyle.Flex;
            unbindBtn.SetEnabled(cur.writable);
            unbindBtn.Q<Image>().image = EditorGUIUtility.IconContent(cur.writable ? "Unlinked" : "InspectorLock").image;
            unbindBtn.tooltip = cur.writable ? "Unbind" : cur.leaf?.Key;
        }

        static void OnInspectorPointerDown(PointerDownEvent e)
        {
            if (IsInsidePropertyField(e.target as VisualElement))
                e.StopImmediatePropagation();
        }

        static void OnInspectorMouseDown(MouseDownEvent e)
        {
            if (IsInsidePropertyField(e.target as VisualElement))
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
        public string tooltip;
        public List<object> declared;
    }
}
