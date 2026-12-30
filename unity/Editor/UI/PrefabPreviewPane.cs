using System;
using System.Collections.Generic;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using UnityEditor;
using UnityEditor.SceneManagement;
using UnityEngine;
using UnityEngine.Rendering;
using UnityEngine.SceneManagement;
using UnityEngine.UIElements;
using Object = UnityEngine.Object;

namespace F2U
{
    sealed class PrefabPreviewPane : ViewportCanvas, IDisposable
    {
        const int PreviewLayer = 31;

        readonly Image image;
        readonly Image warnIcon;
        readonly Ticket ticket = new Ticket();

        Scene persistentScene;
        GameObject persistentCanvasGo;
        Canvas persistentCanvas;
        RectTransform persistentCanvasRt;
        GameObject persistentCamGo;
        Camera persistentCam;
        GameObject activePreviewTarget;
        RenderTexture previewRt;
        bool hasRendered;
        bool lifecycleHooked;

        protected override Vector2 ContentSize =>
            hasRendered && previewRt != null ? new Vector2(previewRt.width, previewRt.height) : Vector2.zero;

        public PrefabPreviewPane()
        {
            image = new Image { scaleMode = ScaleMode.ScaleToFit, pickingMode = PickingMode.Ignore };
            image.style.position = Position.Absolute;
            image.style.display = DisplayStyle.None;
            Add(image);

            var status = new VisualElement { pickingMode = PickingMode.Ignore };
            status.AddToClassList("f2u-viewport-status");
            warnIcon = NativeUi.Icon("console.warnicon", 1.25f);
            warnIcon.pickingMode = PickingMode.Position;
            warnIcon.style.display = DisplayStyle.None;
            status.Add(warnIcon);
            Add(status);
        }

        void EnsureLifecycleHooks()
        {
            if (lifecycleHooked) return;
            lifecycleHooked = true;
            AssemblyReloadEvents.beforeAssemblyReload += Dispose;
            EditorApplication.quitting += Dispose;
        }

        public void Dispose()
        {
            ticket.Next();
            if (lifecycleHooked)
            {
                AssemblyReloadEvents.beforeAssemblyReload -= Dispose;
                EditorApplication.quitting -= Dispose;
                lifecycleHooked = false;
            }
            ClearActiveTarget();
            if (persistentCam != null) persistentCam.targetTexture = null;
            if (previewRt != null)
            {
                previewRt.Release();
                Object.DestroyImmediate(previewRt);
                previewRt = null;
            }
            if (persistentCamGo != null)
            {
                Object.DestroyImmediate(persistentCamGo);
                persistentCamGo = null;
                persistentCam = null;
            }
            if (persistentCanvasGo != null)
            {
                Object.DestroyImmediate(persistentCanvasGo);
                persistentCanvasGo = null;
                persistentCanvas = null;
                persistentCanvasRt = null;
            }
            if (persistentScene.IsValid())
            {
                EditorSceneManager.ClosePreviewScene(persistentScene);
                persistentScene = default;
            }
            hasRendered = false;
            image.image = null;
            image.style.display = DisplayStyle.None;
        }

        void ClearActiveTarget()
        {
            if (activePreviewTarget != null)
            {
                Object.DestroyImmediate(activePreviewTarget);
                activePreviewTarget = null;
            }
        }

        void EnsurePersistentStage()
        {
            EnsureLifecycleHooks();
            if (!persistentScene.IsValid())
                persistentScene = EditorSceneManager.NewPreviewScene();

            if (persistentCanvasGo == null)
            {
                persistentCanvasGo = new GameObject("_canvas", typeof(RectTransform), typeof(Canvas))
                {
                    hideFlags = HideFlags.HideAndDontSave,
                };
                SceneManager.MoveGameObjectToScene(persistentCanvasGo, persistentScene);
                persistentCanvasRt = (RectTransform)persistentCanvasGo.transform;
                persistentCanvasRt.pivot = new Vector2(0.5f, 0.5f);
                persistentCanvas = persistentCanvasGo.GetComponent<Canvas>();
                persistentCanvas.renderMode = RenderMode.WorldSpace;
                persistentCanvasGo.layer = PreviewLayer;
            }

            if (persistentCamGo == null)
            {
                persistentCamGo = new GameObject("_cam", typeof(Camera))
                {
                    hideFlags = HideFlags.HideAndDontSave,
                };
                SceneManager.MoveGameObjectToScene(persistentCamGo, persistentScene);
                persistentCam = persistentCamGo.GetComponent<Camera>();
                persistentCam.scene = persistentScene;
                persistentCam.cameraType = CameraType.Game;
                persistentCam.orthographic = true;
                persistentCam.clearFlags = CameraClearFlags.SolidColor;
                persistentCam.cullingMask = 1 << PreviewLayer;
                persistentCam.nearClipPlane = -1000f;
                persistentCam.farClipPlane = 2000f;
                persistentCam.enabled = false;
            }

            persistentCanvas.worldCamera = persistentCam;
            persistentCam.backgroundColor = EditorGUIUtility.isProSkin
                ? new Color(0.19f, 0.19f, 0.19f, 1f)
                : new Color(0.76f, 0.76f, 0.76f, 1f);
        }

        RenderTexture EnsureRenderTexture(int vw, int vh)
        {
            if (previewRt != null && previewRt.width == vw && previewRt.height == vh && previewRt.IsCreated())
                return previewRt;

            if (persistentCam != null) persistentCam.targetTexture = null;
            if (previewRt != null)
            {
                previewRt.Release();
                Object.DestroyImmediate(previewRt);
            }
            previewRt = new RenderTexture(vw, vh, 24, RenderTextureFormat.ARGB32)
            {
                hideFlags = HideFlags.HideAndDontSave,
                antiAliasing = 1,
            };
            previewRt.Create();
            return previewRt;
        }

        public void ClearPreview()
        {
            ticket.Next();
            ClearActiveTarget();
            SetResult(false, null);
        }

        protected override void PlaceContent()
        {
            if (!hasRendered || previewRt == null) return;
            image.style.left = pan.x;
            image.style.top = pan.y;
            image.style.width = previewRt.width * zoom;
            image.style.height = previewRt.height * zoom;
        }

        internal string PreviewError { get; private set; }

        void SetResult(bool ok, string rawError)
        {
            hasRendered = ok && previewRt != null;
            image.image = hasRendered ? (Texture)previewRt : null;
            image.style.display = hasRendered ? DisplayStyle.Flex : DisplayStyle.None;

            PreviewError = hasRendered ? null : rawError;
            var hasErr = !string.IsNullOrEmpty(PreviewError);
            warnIcon.style.display = hasErr ? DisplayStyle.Flex : DisplayStyle.None;
            warnIcon.tooltip = hasErr ? "Preview unavailable. Select the prefab again to retry." : null;

            if (hasRendered)
            {
                Frame();
                image.MarkDirtyRepaint();
            }
        }

        public async Task RenderAsync(TreeNode selectedNode, GameObject unityObj,
            Func<Dictionary<string, object>, Dictionary<string, object>> reqFactory,
            Func<string, string> figmaKindOf,
            Action<bool> onBusyChanged = null)
        {
            var t = ticket.Next();
            Func<bool> wanted = () => ticket.Current(t);

            if (selectedNode == null && unityObj == null)
            {
                ClearActiveTarget();
                SetResult(false, null);
                return;
            }

            onBusyChanged?.Invoke(true);
            try
            {
                if ((selectedNode != null && selectedNode.unity != null) || (selectedNode == null && unityObj != null))
                {
                    var sourceGo = unityObj;
                    if (sourceGo == null && selectedNode != null)
                    {
                        var resolved = Apply.Resolve(selectedNode.unity);
                        sourceGo = resolved as GameObject ?? (resolved as Component)?.gameObject;
                    }
                    if (sourceGo == null)
                    {
                        SetResult(false, "Target object not found");
                        return;
                    }
                    var refW = selectedNode != null && selectedNode.w > 1f ? selectedNode.w : 200f;
                    var refH = selectedNode != null && selectedNode.h > 1f ? selectedNode.h : 200f;
                    var rendered = CaptureExistingGameObject(sourceGo, refW, refH, out var err);
                    if (!wanted()) return;
                    SetResult(rendered, err);
                    return;
                }

                if (selectedNode != null && selectedNode.skip == null)
                {
                    var req = reqFactory(new Dictionary<string, object> { ["node"] = selectedNode.id });
                    var answer = await Kernel.Run("preview", req, ticket, t);
                    if (!wanted()) return;
                    if (!answer.At("ok").Flag())
                    {
                        if (!answer.At("superseded").Flag())
                            SetResult(false, answer.At("error").Str() ?? "Preview failed");
                        return;
                    }

                    var data = PreviewAnswer.Read(answer);
                    if (data.skipped || data.added.Count == 0)
                    {
                        SetResult(false, null);
                        return;
                    }

                    var rendered = CaptureDryRunPreview(answer, data, figmaKindOf, out var err);
                    if (!wanted()) return;
                    SetResult(rendered, err);
                    return;
                }

                SetResult(false, null);
            }
            finally
            {
                onBusyChanged?.Invoke(false);
            }
        }

        bool CaptureExistingGameObject(GameObject sourceGo, float refW, float refH, out string error)
        {
            error = null;
            try
            {
                EnsurePersistentStage();
                ClearActiveTarget();
                var inst = Object.Instantiate(sourceGo);
                inst.name = sourceGo.name;
                inst.hideFlags = HideFlags.HideAndDontSave;
                SceneManager.MoveGameObjectToScene(inst, persistentScene);
                activePreviewTarget = inst;
                return RenderInPersistentStage(inst, refW, refH, out error);
            }
            catch (Exception e)
            {
                error = e.Message;
                return false;
            }
        }

        bool CaptureDryRunPreview(Dictionary<string, object> rawAnswer, PreviewAnswer data, Func<string, string> figmaKindOf, out string error)
        {
            error = null;
            try
            {
                EnsurePersistentStage();
                ClearActiveTarget();

                var holder = new GameObject("_preview_holder") { hideFlags = HideFlags.HideAndDontSave };
                SceneManager.MoveGameObjectToScene(holder, persistentScene);

                Apply.Add(rawAnswer, "", holder.transform, out var made, out _, out var problem);
                if (made == null || made.Count == 0)
                {
                    Object.DestroyImmediate(holder);
                    error = problem ?? "Nothing to preview";
                    return false;
                }

                var roots = new List<GameObject>();
                for (var i = holder.transform.childCount - 1; i >= 0; i--)
                {
                    var child = holder.transform.GetChild(i).gameObject;
                    child.transform.SetParent(null, false);
                    SceneManager.MoveGameObjectToScene(child, persistentScene);
                    roots.Insert(0, child);
                }
                Object.DestroyImmediate(holder);
                if (roots.Count == 0) return false;

                ApplyPreviewLeaves(made, data.leaves, figmaKindOf);

                GameObject renderRoot;
                if (roots.Count == 1)
                {
                    renderRoot = roots[0];
                }
                else
                {
                    renderRoot = new GameObject("_preview_group", typeof(RectTransform)) { hideFlags = HideFlags.HideAndDontSave };
                    SceneManager.MoveGameObjectToScene(renderRoot, persistentScene);
                    foreach (var r in roots) r.transform.SetParent(renderRoot.transform, false);
                }
                renderRoot.hideFlags = HideFlags.HideAndDontSave;
                activePreviewTarget = renderRoot;

                var refW = data.w > 1f ? data.w : 200f;
                var refH = data.h > 1f ? data.h : 200f;
                return RenderInPersistentStage(renderRoot, refW, refH, out error);
            }
            catch (Exception e)
            {
                error = e.Message;
                return false;
            }
        }

        static void ApplyPreviewLeaves(List<GameObject> made, List<PreviewLeaf> previewLeaves, Func<string, string> figmaKindOf)
        {
            if (previewLeaves == null || previewLeaves.Count == 0) return;
            var resolved = new Dictionary<string, Object>();
            var leaves = new List<Leaf>();

            foreach (var pl in previewLeaves)
            {
                if (pl.index < 0 || pl.index >= made.Count) continue;
                var go = made[pl.index];
                if (go == null) continue;
                var targetType = Apply.TypeOf(pl.type);
                if (targetType == null) continue;

                Object targetObj = null;
                if (targetType == typeof(GameObject)) targetObj = go;
                else if (targetType == typeof(Transform)) targetObj = go.transform;
                else targetObj = go.GetComponent(targetType);
                if (targetObj == null) continue;

                var synKey = $"p:{pl.index}:{pl.type}";
                resolved[synKey] = targetObj;
                leaves.Add(new Leaf
                {
                    pair = new List<object> { "", pl.field, synKey, pl.property },
                    value = pl.value,
                    box = pl.box,
                });
            }

            if (leaves.Count == 0) return;
            using var batch = new Apply.Batch(resolved);
            using (var scratch = new Land.Scratch())
            {
                var placed = Land.Materialize(leaves, figmaKindOf, resolved, scratch);
                var order = leaves.Where(l => !placed.Contains(l))
                    .Concat(scratch.Objects.SelectMany(t => leaves.Where(l => placed.Contains(l) && (l.resolution as Land.LandedResolution)?.target == (Object)t)));

                Transform last = null;
                foreach (var l in order.ToList())
                {
                    var r = l.resolution as Land.LandedResolution;
                    if (r == null || r.Broken || !r.Landed || r.matches) continue;
                    var o = r.target;
                    if (o is Transform t && placed.Contains(l) && t != last)
                    {
                        if (last != null) batch.Flush(last);
                        last = t;
                    }
                    var p = batch.Find(l.Unity, l.Property);
                    if (p != null) p.serializedObject.CopyFromSerializedProperty(r.value);
                }
            }
            batch.Done();
        }

        static void EnsureCanvasRenderers(GameObject target)
        {
            foreach (var c in target.GetComponentsInChildren<Component>(true))
            {
                if (c != null && Apply.IsUiGraphic(c.GetType()) && c.gameObject.GetComponent<CanvasRenderer>() == null)
                    c.gameObject.AddComponent<CanvasRenderer>();
            }
        }

        bool RenderInPersistentStage(GameObject target, float refW, float refH, out string error)
        {
            error = null;
            try
            {
                EnsureCanvasRenderers(target);
                persistentCanvasRt.sizeDelta = new Vector2(Mathf.Max(16f, refW), Mathf.Max(16f, refH));
                target.transform.SetParent(persistentCanvasGo.transform, false);
                SetLayerRecursively(target, PreviewLayer);

                Canvas.ForceUpdateCanvases();
                ForceLayoutAndText(target);
                Canvas.ForceUpdateCanvases();

                var bounds = ComputeBounds(target, refW, refH);
                var ppp = EditorGUIUtility.pixelsPerPoint;
                var vw = !float.IsNaN(layout.width) && layout.width > 16f ? Mathf.Clamp(Mathf.RoundToInt(layout.width * ppp), 128, 2048) : 512;
                var vh = !float.IsNaN(layout.height) && layout.height > 16f ? Mathf.Clamp(Mathf.RoundToInt(layout.height * ppp), 128, 2048) : 512;
                var aspect = (float)vw / vh;

                var bw = Mathf.Max(8f, bounds.size.x);
                var bh = Mathf.Max(8f, bounds.size.y);
                persistentCam.orthographicSize = Mathf.Max(bh * 0.5f, bw * 0.5f / aspect) * 1.08f;
                persistentCam.transform.position = new Vector3(bounds.center.x, bounds.center.y, bounds.center.z - 500f);
                persistentCam.transform.rotation = Quaternion.identity;

                var rt = EnsureRenderTexture(vw, vh);
                if (GraphicsSettings.currentRenderPipeline != null)
                {
                    var req = new RenderPipeline.StandardRequest { destination = rt };
                    RenderPipeline.SubmitRenderRequest(persistentCam, req);
                }
                else
                {
                    persistentCam.targetTexture = rt;
                    persistentCam.Render();
                    persistentCam.targetTexture = null;
                }
                return true;
            }
            catch (Exception e)
            {
                error = e.Message;
                return false;
            }
            finally
            {
                ClearActiveTarget();
            }
        }

        static MethodInfo layoutRebuildMethod;
        static readonly Dictionary<Type, MethodInfo> forceMeshMethods = new Dictionary<Type, MethodInfo>();

        static void ForceLayoutAndText(GameObject root)
        {
            if (layoutRebuildMethod == null)
            {
                var lrType = Type.GetType("UnityEngine.UI.LayoutRebuilder, UnityEngine.UI");
                layoutRebuildMethod = lrType?.GetMethod("ForceRebuildLayoutImmediate", BindingFlags.Public | BindingFlags.Static, null, new[] { typeof(RectTransform) }, null);
            }
            if (layoutRebuildMethod != null && root.transform is RectTransform rootRt)
                layoutRebuildMethod.Invoke(null, new object[] { rootRt });

            foreach (var c in root.GetComponentsInChildren<Component>(true))
            {
                if (c == null) continue;
                var t = c.GetType();
                if (!forceMeshMethods.TryGetValue(t, out var m))
                {
                    m = t.GetMethod("ForceMeshUpdate", BindingFlags.Public | BindingFlags.Instance, null, new[] { typeof(bool), typeof(bool) }, null);
                    forceMeshMethods[t] = m;
                }
                if (m != null) m.Invoke(c, new object[] { true, true });
            }
        }

        static void SetLayerRecursively(GameObject go, int layer)
        {
            go.layer = layer;
            foreach (Transform c in go.transform) SetLayerRecursively(c.gameObject, layer);
        }

        static Bounds ComputeBounds(GameObject root, float refW, float refH)
        {
            var has = false;
            var b = new Bounds(root.transform.position, Vector3.zero);
            var corners = new Vector3[4];
            foreach (var rt in root.GetComponentsInChildren<RectTransform>(true))
            {
                rt.GetWorldCorners(corners);
                foreach (var c in corners)
                {
                    if (!has) { b = new Bounds(c, Vector3.zero); has = true; }
                    else b.Encapsulate(c);
                }
            }
            if (!has || b.size.sqrMagnitude < 0.01f)
            {
                foreach (var r in root.GetComponentsInChildren<Renderer>(true))
                {
                    if (!has) { b = r.bounds; has = true; }
                    else b.Encapsulate(r.bounds);
                }
            }
            if (!has || b.size.sqrMagnitude < 0.01f)
                b = new Bounds(root.transform.position, new Vector3(refW, refH, 1f));
            return b;
        }
    }
}
