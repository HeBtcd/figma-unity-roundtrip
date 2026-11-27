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
        Texture2D previewTex;

        protected override Vector2 ContentSize => previewTex != null ? new Vector2(previewTex.width, previewTex.height) : Vector2.zero;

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

            RegisterCallback<DetachFromPanelEvent>(_ => Dispose());
        }

        public void Dispose()
        {
            if (previewTex != null)
            {
                Object.DestroyImmediate(previewTex);
                previewTex = null;
            }
            image.image = null;
            image.style.display = DisplayStyle.None;
        }

        public void ClearPreview()
        {
            ticket.Next();
            SetResult(null, null);
        }

        protected override void PlaceContent()
        {
            if (previewTex == null) return;
            image.style.left = pan.x;
            image.style.top = pan.y;
            image.style.width = previewTex.width * zoom;
            image.style.height = previewTex.height * zoom;
        }

        void SetResult(Texture2D tex, string rawError)
        {
            if (previewTex != null && previewTex != tex)
                Object.DestroyImmediate(previewTex);
            previewTex = tex;
            image.image = tex;
            image.style.display = tex != null ? DisplayStyle.Flex : DisplayStyle.None;

            var hasErr = tex == null && !string.IsNullOrEmpty(rawError);
            warnIcon.style.display = hasErr ? DisplayStyle.Flex : DisplayStyle.None;
            warnIcon.tooltip = hasErr ? rawError : null;

            if (tex != null) Frame();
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
                SetResult(null, null);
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
                        SetResult(null, selectedNode?.unity);
                        return;
                    }
                    var refW = selectedNode != null && selectedNode.w > 1f ? selectedNode.w : 200f;
                    var refH = selectedNode != null && selectedNode.h > 1f ? selectedNode.h : 200f;
                    var tex = CaptureExistingGameObject(sourceGo, refW, refH, out var err);
                    if (!wanted()) { if (tex != null) Object.DestroyImmediate(tex); return; }
                    SetResult(tex, err);
                    return;
                }

                if (selectedNode != null && selectedNode.skip == null)
                {
                    var req = reqFactory(new Dictionary<string, object> { ["node"] = selectedNode.id });
                    var answer = await Kernel.Run("preview", req, wanted);
                    if (!wanted()) return;
                    if (!answer.At("ok").Flag())
                    {
                        if (!answer.At("superseded").Flag())
                            SetResult(null, answer.At("error").Str() ?? "preview failed");
                        return;
                    }

                    var data = PreviewAnswer.Read(answer);
                    if (data.skipped || data.added.Count == 0)
                    {
                        SetResult(null, null);
                        return;
                    }

                    var tex = CaptureDryRunPreview(answer, data, figmaKindOf, out var err);
                    if (!wanted()) { if (tex != null) Object.DestroyImmediate(tex); return; }
                    SetResult(tex, err);
                    return;
                }

                SetResult(null, null);
            }
            finally
            {
                onBusyChanged?.Invoke(false);
            }
        }

        Texture2D CaptureExistingGameObject(GameObject sourceGo, float refW, float refH, out string error)
        {
            error = null;
            var scene = EditorSceneManager.NewPreviewScene();
            try
            {
                var inst = Object.Instantiate(sourceGo);
                inst.name = sourceGo.name;
                SceneManager.MoveGameObjectToScene(inst, scene);
                return RenderInPreviewScene(scene, inst, refW, refH, out error);
            }
            catch (Exception e)
            {
                error = e.Message;
                return null;
            }
            finally
            {
                EditorSceneManager.ClosePreviewScene(scene);
            }
        }

        Texture2D CaptureDryRunPreview(Dictionary<string, object> rawAnswer, PreviewAnswer data, Func<string, string> figmaKindOf, out string error)
        {
            error = null;
            var scene = EditorSceneManager.NewPreviewScene();
            try
            {
                var holder = new GameObject("_preview_holder");
                SceneManager.MoveGameObjectToScene(holder, scene);

                Apply.Add(rawAnswer, "", holder.transform, out var made, out _, out var problem);
                if (made == null || made.Count == 0)
                {
                    error = problem ?? "empty";
                    return null;
                }

                var roots = new List<GameObject>();
                for (var i = holder.transform.childCount - 1; i >= 0; i--)
                {
                    var child = holder.transform.GetChild(i).gameObject;
                    child.transform.SetParent(null, false);
                    SceneManager.MoveGameObjectToScene(child, scene);
                    roots.Insert(0, child);
                }
                Object.DestroyImmediate(holder);
                if (roots.Count == 0) return null;

                ApplyPreviewLeaves(made, data.leaves, figmaKindOf);

                GameObject renderRoot;
                if (roots.Count == 1)
                {
                    renderRoot = roots[0];
                }
                else
                {
                    renderRoot = new GameObject("_preview_group", typeof(RectTransform));
                    SceneManager.MoveGameObjectToScene(renderRoot, scene);
                    foreach (var r in roots) r.transform.SetParent(renderRoot.transform, false);
                }

                var refW = data.w > 1f ? data.w : 200f;
                var refH = data.h > 1f ? data.h : 200f;
                return RenderInPreviewScene(scene, renderRoot, refW, refH, out error);
            }
            catch (Exception e)
            {
                error = e.Message;
                return null;
            }
            finally
            {
                EditorSceneManager.ClosePreviewScene(scene);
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
            var batch = new Apply.Batch(resolved);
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

        Texture2D RenderInPreviewScene(Scene scene, GameObject target, float refW, float refH, out string error)
        {
            error = null;
            var wrapper = new GameObject("_canvas", typeof(RectTransform), typeof(Canvas));
            SceneManager.MoveGameObjectToScene(wrapper, scene);
            var canvasRt = (RectTransform)wrapper.transform;
            canvasRt.sizeDelta = new Vector2(Mathf.Max(16f, refW), Mathf.Max(16f, refH));
            canvasRt.pivot = new Vector2(0.5f, 0.5f);

            var canvas = wrapper.GetComponent<Canvas>();
            canvas.renderMode = RenderMode.WorldSpace;

            var camGo = new GameObject("_cam", typeof(Camera));
            SceneManager.MoveGameObjectToScene(camGo, scene);
            var cam = camGo.GetComponent<Camera>();
            cam.scene = scene;
            // URP skips WorldSpace CanvasRenderer pass on CameraType.Preview; cam.scene already isolates the preview scene.
            cam.cameraType = CameraType.Game;
            cam.orthographic = true;
            cam.clearFlags = CameraClearFlags.SolidColor;
            cam.backgroundColor = EditorGUIUtility.isProSkin
                ? new Color(0.19f, 0.19f, 0.19f, 1f)
                : new Color(0.76f, 0.76f, 0.76f, 1f);
            cam.cullingMask = 1 << PreviewLayer;
            cam.nearClipPlane = -1000f;
            cam.farClipPlane = 2000f;
            canvas.worldCamera = cam;

            target.transform.SetParent(wrapper.transform, false);
            SetLayerRecursively(wrapper, PreviewLayer);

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
            cam.orthographicSize = Mathf.Max(bh * 0.5f, bw * 0.5f / aspect) * 1.08f;
            cam.transform.position = new Vector3(bounds.center.x, bounds.center.y, bounds.center.z - 500f);
            cam.transform.rotation = Quaternion.identity;

            var rt = new RenderTexture(vw, vh, 24, RenderTextureFormat.ARGB32);
            var prevActive = RenderTexture.active;
            try
            {
                if (GraphicsSettings.currentRenderPipeline != null)
                {
                    var req = new RenderPipeline.StandardRequest { destination = rt };
                    RenderPipeline.SubmitRenderRequest(cam, req);
                }
                else
                {
                    cam.targetTexture = rt;
                    cam.Render();
                    cam.targetTexture = null;
                }

                RenderTexture.active = rt;
                var tex = new Texture2D(vw, vh, TextureFormat.RGBA32, false) { hideFlags = HideFlags.HideAndDontSave };
                tex.ReadPixels(new Rect(0, 0, vw, vh), 0, 0);
                tex.Apply();
                return tex;
            }
            catch (Exception e)
            {
                error = e.Message;
                return null;
            }
            finally
            {
                RenderTexture.active = prevActive;
                rt.Release();
                Object.DestroyImmediate(rt);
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
