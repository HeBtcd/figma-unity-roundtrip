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

        readonly List<PagerBinding> pagerItems = new List<PagerBinding>();
        int pagerIndex;

        Object currentTarget;
        string currentHostAssetPath;
        bool isTypeOnlyTarget;
        VisualElement focusedRow;
        string pendingFocusGid;
        string pendingFocusProp;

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

            prevBtn = new ToolbarButton(() => StepPager(-1)) { text = "‹" };
            prevBtn.style.display = DisplayStyle.None;
            bar.Add(prevBtn);

            pagerLabel = new Label();
            pagerLabel.AddToClassList("f2u-muted");
            pagerLabel.style.display = DisplayStyle.None;
            bar.Add(pagerLabel);

            nextBtn = new ToolbarButton(() => StepPager(1)) { text = "›" };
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
            Root.Add(scroll);
        }

        public IEnumerable<PropertyField> PropertyFields() => scroll.Query<PropertyField>().ToList();

        public void Clear()
        {
            currentTarget = null;
            currentHostAssetPath = null;
            focusedRow = null;
            pendingFocusGid = null;
            pendingFocusProp = null;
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

        public void ShowTarget(Object target, string hostAssetPath)
        {
            var sameTarget = currentTarget == target && string.Equals(currentHostAssetPath, hostAssetPath, StringComparison.OrdinalIgnoreCase);
            var keepOffset = sameTarget ? scroll.scrollOffset : Vector2.zero;
            currentTarget = target;
            currentHostAssetPath = hostAssetPath;
            isTypeOnlyTarget = target != null && string.IsNullOrEmpty(hostAssetPath) && !(target is GameObject go && go.scene.IsValid() && !UnityEditor.SceneManagement.EditorSceneManager.IsPreviewScene(go.scene));
            focusedRow = null;
            scroll.Clear();

            if (target == null) return;
            if (EditorUtility.IsPersistent(target) && AssetDatabase.GetAssetPath(target).StartsWith("Packages/", StringComparison.Ordinal)) return;

            var objects = new List<Object>();
            if (target is GameObject goTarget)
            {
                objects.Add(goTarget);
                objects.AddRange(goTarget.GetComponents<Component>().Where(c => c != null));
            }
            else
            {
                objects.Add(target);
            }

            foreach (var o in objects)
            {
                var identity = ResolveIdentity(o);
                var title = o is GameObject objGo ? objGo.name : ObjectNames.NicifyVariableName(o.GetType().Name);
                var box = new Foldout { text = title, viewDataKey = "f2u-c-" + o.GetType().Name };
                box.AddToClassList("f2u-component");
                box.userData = identity;

                var so = new SerializedObject(o);
                var hoisted = new HashSet<string>();
                foreach (var name in new[] { "m_IsActive", "m_Enabled" })
                {
                    var found = so.FindProperty(name);
                    if (found == null || Plumbing.Contains(name)) continue;
                    box.Add(BuildPropertyRow(found, identity));
                    hoisted.Add(name);
                }
                var it = so.GetIterator();
                if (it.NextVisible(true))
                {
                    do
                    {
                        if (Plumbing.Contains(it.name) || hoisted.Contains(it.name)) continue;
                        box.Add(BuildPropertyRow(it.Copy(), identity));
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
            foreach (var pf in scroll.Query<PropertyField>().ToList())
            {
                var row = pf.parent;
                var id = pf.userData as string;
                var path = pf.bindingPath;
                var mine = marks.Where(m => m.targetId == id && (m.propPath == path || m.propPath.StartsWith(path + "."))).ToList();
                var slot = row.Q<VisualElement>(className: "f2u-row-bind");
                if (mine.Count == 0)
                {
                    NativeUi.SetBindSlot(slot, null, null);
                    continue;
                }
                var writableMarks = mine.Where(m => isWritableRow != null && isWritableRow(m.declared)).ToList();
                var tip = string.Join("\n", mine.Select(m => m.tooltip));
                if (mine.Count == 1 && writableMarks.Count == 1)
                {
                    var captured = writableMarks[0].declared;
                    NativeUi.SetBindSlot(slot, "direct", tip, () => UnbindRequested?.Invoke(captured), hoverUnlink: true);
                }
                else
                {
                    var capturedMine = mine;
                    var capturedWritable = writableMarks;
                    var visualState = capturedWritable.Count > 0 ? "direct" : "inherited";
                    NativeUi.SetBindSlot(slot, visualState, tip, () =>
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
            foreach (var pf in scroll.Query<PropertyField>().ToList())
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

        VisualElement BuildPropertyRow(SerializedProperty prop, string identity)
        {
            var row = new VisualElement();
            row.AddToClassList("f2u-prop-row");
            row.style.minHeight = NativeUi.RowHeight;

            var pf = new PropertyField(prop) { userData = identity };
            pf.AddToClassList("f2u-prop");
            row.Add(pf);

            var slot = NativeUi.CreateBindSlot();
            NativeUi.WireBindSlotClick(slot);
            row.Add(slot);
            return row;
        }

        string ResolveIdentity(Object o)
        {
            if (isTypeOnlyTarget)
            {
                var addr = Apply.TypeAddr(o);
                if (!string.IsNullOrEmpty(addr)) return addr;
            }
            if (!string.IsNullOrEmpty(currentHostAssetPath))
                return Apply.GidInAsset(o, currentHostAssetPath) ?? Apply.Gid(o);
            return Apply.Gid(o);
        }

        void StepPager(int delta)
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
