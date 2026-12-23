using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using UnityEngine;
using UnityEngine.UIElements;

namespace F2U
{
    class SketchView : ViewportCanvas
    {
        const int MaxPreviewCache = 64;
        static readonly Dictionary<string, (long stamp, Texture2D texture, LinkedListNode<string> lru)> Previews =
            new Dictionary<string, (long, Texture2D, LinkedListNode<string>)>(StringComparer.OrdinalIgnoreCase);
        static readonly LinkedList<string> PreviewLru = new LinkedList<string>();
        static bool cleanupHooked;

        static void EnsureCleanupHooked()
        {
            if (cleanupHooked) return;
            cleanupHooked = true;
            UnityEditor.AssemblyReloadEvents.beforeAssemblyReload += ClearPreviewCache;
            UnityEditor.EditorApplication.quitting += ClearPreviewCache;
        }

        internal static void ClearPreviewCache()
        {
            foreach (var entry in Previews.Values)
                if (entry.texture != null) UnityEngine.Object.DestroyImmediate(entry.texture);
            Previews.Clear();
            PreviewLru.Clear();
            if (cleanupHooked)
            {
                UnityEditor.AssemblyReloadEvents.beforeAssemblyReload -= ClearPreviewCache;
                UnityEditor.EditorApplication.quitting -= ClearPreviewCache;
                cleanupHooked = false;
            }
        }

        Sketch sketch;
        readonly Image image;
        readonly VisualElement stage;
        readonly VisualElement marks;
        string irKey;
        int irTicket;

        public List<TreeNode> nodes = new List<TreeNode>();
        public string selected;
        public Action<string> picked;
        public HashSet<string> lit;
        public bool showUnpaired;

        public void Relight() => marks.MarkDirtyRepaint();

        protected override Vector2 ContentSize => sketch != null ? new Vector2(sketch.w, sketch.h) : Vector2.zero;

        public SketchView()
        {
            image = new Image { scaleMode = ScaleMode.StretchToFill, pickingMode = PickingMode.Ignore };
            image.style.position = Position.Absolute;
            Add(image);
            stage = new VisualElement { pickingMode = PickingMode.Ignore };
            stage.style.position = Position.Absolute;
            stage.style.display = DisplayStyle.None;
            Add(stage);
            marks = new VisualElement { pickingMode = PickingMode.Ignore };
            marks.style.position = Position.Absolute;
            marks.style.left = 0; marks.style.top = 0; marks.style.right = 0; marks.style.bottom = 0;
            marks.generateVisualContent += DrawMarks;
            Add(marks);
            generateVisualContent += DrawSketch;
        }

        public void Show(Sketch next, List<TreeNode> frameNodes, string selection, string docPath = null, string frameId = null, string assetDir = null)
        {
            var sketchChanged = next != sketch;
            var selChanged = !string.Equals(selected, selection, StringComparison.Ordinal);
            var nodesChanged = !ReferenceEquals(nodes, frameNodes);
            nodes = frameNodes ?? new List<TreeNode>();
            selected = selection;
            if (sketchChanged)
            {
                irTicket++;
                sketch = next;
                stage.Clear();
                stage.style.display = DisplayStyle.None;
                irKey = null;
                ++irTicket;
                image.image = PreviewOf(sketch?.preview);
                image.style.display = image.image != null ? DisplayStyle.Flex : DisplayStyle.None;
                Frame();
            }
            var key = docPath != null && frameId != null ? docPath + "#" + frameId : null;
            if (sketch != null && key != null && key != irKey && image.image == null)
            {
                irKey = key;
                // The exported Figma image already includes masks, type and effects.
                // Keep the selection overlay independent. Only reconstruct frames
                // that do not have a preview, after handling the selected layer.
                var ticket = ++irTicket;
                schedule.Execute(() =>
                {
                    if (ticket == irTicket && panel != null) _ = LoadIrAsync(docPath, frameId, ticket, assetDir);
                }).StartingIn(120);
            }
            if (sketchChanged && image.image == null && stage.style.display != DisplayStyle.Flex)
                MarkDirtyRepaint();
            if (sketchChanged || selChanged || nodesChanged)
                marks.MarkDirtyRepaint();
        }

        async System.Threading.Tasks.Task LoadIrAsync(string docPath, string frameId, int ticket, string assetDir)
        {
            var ir = await Kernel.RenderIr(docPath, frameId);
            if (ticket != irTicket || panel == null || ir == null || sketch == null || image.image != null) return;
            BuildStage(ir, assetDir ?? Path.GetDirectoryName(Path.IsPathRooted(docPath) ? docPath : Path.Combine(Kernel.ProjectRoot, docPath)));
            if (stage.childCount > 0)
            {
                stage.style.display = DisplayStyle.Flex;
                image.style.display = DisplayStyle.None;
                PlaceContent();
            }
        }

        void BuildStage(Dictionary<string, object> ir, string docDir)
        {
            stage.Clear();
            var entries = ir.At("entries").Arr();
            if (entries.Count == 0) return;
            var map = new Dictionary<string, VisualElement>();
            var rootId = entries[0].At("id").Str();
            foreach (var raw in entries)
            {
                var e = raw.Obj();
                if (e == null) continue;
                var id = e.At("id").Str();
                var parentId = e.At("parent").Str();
                var text = e.At("text").Obj();
                VisualElement el = text != null ? new Label(text.At("characters").Str() ?? "") : new VisualElement();
                el.pickingMode = PickingMode.Ignore;
                el.style.position = Position.Absolute;
                var rect = e.At("rect").Obj();
                var isRoot = id == rootId;
                el.style.left = isRoot ? 0f : (float)rect.At("x").Num();
                el.style.top = isRoot ? 0f : (float)rect.At("y").Num();
                el.style.width = (float)rect.At("w").Num();
                el.style.height = (float)rect.At("h").Num();
                if (!e.At("effectiveVisible").Flag()) el.style.display = DisplayStyle.None;
                if (e.At("opacity") is double op && op < 1.0) el.style.opacity = Mathf.Clamp01((float)op);
                if (e.At("clip").Obj() != null) el.style.overflow = Overflow.Hidden;
                var radii = e.At("radii").Arr();
                if (radii.Count == 4)
                {
                    el.style.borderTopLeftRadius = (float)radii[0].Num();
                    el.style.borderTopRightRadius = (float)radii[1].Num();
                    el.style.borderBottomRightRadius = (float)radii[2].Num();
                    el.style.borderBottomLeftRadius = (float)radii[3].Num();
                }
                if (e.At("type").Str() == "ELLIPSE")
                {
                    var rr = Mathf.Min((float)rect.At("w").Num(), (float)rect.At("h").Num()) * 0.5f;
                    NativeUi.SetRadius(el, rr);
                }
                foreach (var opRaw in e.At("ops").Arr())
                {
                    var opObj = opRaw.Obj();
                    var kind = opObj?.At("op").Str();
                    var paint = opObj?.At("paint").Obj();
                    if (paint == null) continue;
                    var pKind = paint.At("kind").Str();
                    if (kind == "fill")
                    {
                        var shape = opObj.At("shape").Str();
                        if (pKind == "solid")
                        {
                            var col = IrColor(paint.At("color").Obj());
                            if (shape == "text" && el is Label lbl) lbl.style.color = col;
                            else if (shape != "text") el.style.backgroundColor = col;
                        }
                        else if (pKind == "image" && shape != "text" && !string.IsNullOrEmpty(docDir))
                        {
                            var hash = paint.At("hash").Str();
                            if (!string.IsNullOrEmpty(hash) && hash.Length <= 128 &&
                                System.Text.RegularExpressions.Regex.IsMatch(hash, @"^[A-Za-z0-9_-]+$"))
                            {
                                var file = Path.Combine(docDir, "images", hash);
                                var tex = PreviewOf(file + ".png") ?? PreviewOf(file + ".jpg") ?? PreviewOf(file + ".jpeg");
                                if (tex != null) el.style.backgroundImage = new StyleBackground(tex);
                            }
                        }
                    }
                    else if (kind == "stroke" && pKind == "solid")
                    {
                        NativeUi.SetBorder(el, (float)opObj.At("weight").Num(), IrColor(paint.At("color").Obj()));
                    }
                }
                if (el is Label label && text != null)
                {
                    var fs = (float)text.At("fontSize").Num();
                    if (fs > 0) label.style.fontSize = fs;
                    label.style.whiteSpace = WhiteSpace.Normal;
                    NativeUi.SetZeroBox(label);
                    label.style.unityTextAlign = IrAlign(text.At("alignH").Str(), text.At("alignV").Str());
                }
                map[id] = el;
                if (parentId != null && map.TryGetValue(parentId, out var pEl)) pEl.Add(el);
                else stage.Add(el);
            }
        }

        static Color IrColor(Dictionary<string, object> c) =>
            c == null ? Color.clear : new Color((float)c.At("r").Num(), (float)c.At("g").Num(), (float)c.At("b").Num(), (float)c.At("a").Num());

        static TextAnchor IrAlign(string h, string v)
        {
            var row = v == "CENTER" ? 1 : v == "BOTTOM" ? 2 : 0;
            var col = h == "CENTER" ? 1 : h == "RIGHT" ? 2 : 0;
            return (TextAnchor)(row * 3 + col);
        }

        protected override void PlaceContent()
        {
            if (sketch == null) return;
            image.style.left = pan.x;
            image.style.top = pan.y;
            image.style.width = sketch.w * zoom;
            image.style.height = sketch.h * zoom;
            stage.style.left = pan.x;
            stage.style.top = pan.y;
            stage.style.width = sketch.w;
            stage.style.height = sketch.h;
            stage.style.transformOrigin = new TransformOrigin(0, 0);
            stage.style.scale = new Scale(new Vector3(zoom, zoom, 1));
            if (image.image == null && stage.style.display != DisplayStyle.Flex)
                MarkDirtyRepaint();
            marks.MarkDirtyRepaint();
        }

        protected override void OnCanvasClick(Vector2 localPos)
        {
            if (sketch == null) return;
            var at = (localPos - pan) / zoom;
            TreeNode best = null;
            foreach (var n in nodes)
            {
                if (!n.visible || n.w <= 0 || n.h <= 0) continue;
                if (at.x < n.x || at.y < n.y || at.x > n.x + n.w || at.y > n.y + n.h) continue;
                if (best == null || n.w * n.h <= best.w * best.h) best = n;
            }
            if (best != null) picked?.Invoke(best.id);
        }

        static Texture2D PreviewOf(string path)
        {
            if (string.IsNullOrEmpty(path) || !File.Exists(path)) return null;
            var stamp = File.GetLastWriteTimeUtc(path).Ticks;
            if (Previews.TryGetValue(path, out var cached) && cached.texture != null && cached.stamp == stamp)
            {
                PreviewLru.Remove(cached.lru);
                PreviewLru.AddLast(cached.lru);
                return cached.texture;
            }
            var bytes = File.ReadAllBytes(path);
            var texture = new Texture2D(2, 2, TextureFormat.RGBA32, false) { hideFlags = HideFlags.HideAndDontSave };
            if (!texture.LoadImage(bytes))
            {
                UnityEngine.Object.DestroyImmediate(texture);
                return null;
            }
            if (cached.texture != null)
            {
                UnityEngine.Object.DestroyImmediate(cached.texture);
                if (cached.lru != null) PreviewLru.Remove(cached.lru);
            }
            EnsureCleanupHooked();
            var node = PreviewLru.AddLast(path);
            Previews[path] = (stamp, texture, node);
            while (Previews.Count > MaxPreviewCache && PreviewLru.First != null)
            {
                var evictKey = PreviewLru.First.Value;
                PreviewLru.RemoveFirst();
                if (Previews.TryGetValue(evictKey, out var evicted))
                {
                    if (evicted.texture != null) UnityEngine.Object.DestroyImmediate(evicted.texture);
                    Previews.Remove(evictKey);
                }
            }
            return texture;
        }

        Rect View() => new Rect(0, 0, contentRect.width, contentRect.height);

        Rect RectOf(TreeNode n) => new Rect(pan.x + n.x * zoom, pan.y + n.y * zoom, n.w * zoom, n.h * zoom);

        static bool Off(Rect r, Rect vis) => r.xMax < 0 || r.yMax < 0 || r.x > vis.width || r.y > vis.height;

        void DrawSketch(MeshGenerationContext context)
        {
            if (sketch == null || image.image != null || stage.style.display == DisplayStyle.Flex) return;
            var painter = context.painter2D;
            var vis = View();
            if (float.IsNaN(vis.width) || vis.width <= 0) return;
            var spent = 0;
            foreach (var raw in sketch.items)
            {
                var item = raw.Arr();
                if (item.Count < 6) continue;
                var x = pan.x + (float)item[0].Num() * zoom;
                var y = pan.y + (float)item[1].Num() * zoom;
                var w = (float)item[2].Num() * zoom;
                var h = (float)item[3].Num() * zoom;
                if (w < 0.8f && h < 0.8f) continue;
                if (x + w < 0 || y + h < 0 || x > vis.width || y > vis.height) continue;
                var pill = item.Count >= 7 && w >= 8 && h >= 8;
                if (spent + (pill ? 128 : 32) > 55000) break;
                spent += pill ? 128 : 32;
                var color = ColorOf(item[4].Str());
                if (pill)
                {
                    var size = Mathf.Max(1.5f, (float)item[5].Num() * zoom * 0.55f);
                    var length = Mathf.Min(w, (item[6].Str() ?? "").Length * size * 1.1f);
                    color.a *= 0.8f;
                    Box(painter, x, y + Mathf.Max(0, (h - size) / 2), Mathf.Max(length, size), Mathf.Min(size, h), size / 2, color);
                }
                else Box(painter, x, y, w, h, (float)item[5].Num() * zoom, color);
            }
        }

        static readonly Color Accent = new Color(0.33f, 0.59f, 0.9f, 1);
        static readonly Color Unpaired = new Color(0.95f, 0.65f, 0.2f, 0.5f);

        static List<TreeNode> CollectUnpairedFrontier(List<TreeNode> frameNodes)
        {
            var result = new List<TreeNode>();
            if (frameNodes == null || frameNodes.Count == 0) return result;

            var byId = new Dictionary<string, TreeNode>(frameNodes.Count);
            foreach (var n in frameNodes)
                if (!string.IsNullOrEmpty(n.id)) byId[n.id] = n;

            var hasPairedMemo = new Dictionary<string, bool>(frameNodes.Count);
            bool HasPaired(TreeNode n)
            {
                if (n == null || string.IsNullOrEmpty(n.id)) return false;
                if (hasPairedMemo.TryGetValue(n.id, out var cached)) return cached;
                hasPairedMemo[n.id] = false;
                var hit = n.state == "paired";
                if (!hit && n.children != null)
                {
                    foreach (var ch in n.children)
                    {
                        if (HasPaired(ch)) { hit = true; break; }
                    }
                }
                hasPairedMemo[n.id] = hit;
                return hit;
            }

            bool IsActionable(TreeNode n) =>
                n != null
                && n.state == "unpaired"
                && n.visible
                && !n.inPairedComponent
                && string.IsNullOrEmpty(n.skip)
                && string.IsNullOrEmpty(n.pass)
                && !HasPaired(n);

            var actionableIds = new HashSet<string>();
            foreach (var n in frameNodes)
                if (IsActionable(n) && !string.IsNullOrEmpty(n.id))
                    actionableIds.Add(n.id);

            foreach (var n in frameNodes)
            {
                if (!actionableIds.Contains(n.id)) continue;
                var hiddenByAncestor = false;
                for (var cur = n.parent; !string.IsNullOrEmpty(cur) && byId.TryGetValue(cur, out var p); cur = p.parent)
                {
                    if (actionableIds.Contains(p.id)) { hiddenByAncestor = true; break; }
                }
                if (!hiddenByAncestor) result.Add(n);
            }
            return result;
        }

        void DrawMarks(MeshGenerationContext context)
        {
            if (sketch == null) return;
            var painter = context.painter2D;
            var vis = View();
            if (float.IsNaN(vis.width) || vis.width <= 0) return;
            const int Budget = 55000, StrokeCost = 64, SpeckCost = 32;
            var spent = 0;
            if (showUnpaired)
            {
                painter.lineWidth = 1;
                painter.strokeColor = Unpaired;
                var hasVisual = image.image != null || stage.style.display == DisplayStyle.Flex;
                foreach (var n in CollectUnpairedFrontier(nodes))
                {
                    var r = RectOf(n);
                    if (Off(r, vis) || r.width < 0.8f || r.height < 0.8f) continue;
                    var outline = r.width >= (hasVisual ? 24 : 8) && r.height >= (hasVisual ? 24 : 8);
                    if (!outline && hasVisual) continue;
                    var cost = outline ? StrokeCost : SpeckCost;
                    if (spent + cost > Budget) break;
                    spent += cost;
                    if (outline) Outline(painter, r);
                    else Box(painter, r.x + r.width / 2 - 1, r.y + r.height / 2 - 1, 2, 2, 0, Unpaired);
                }
            }
            if (lit != null)
            {
                painter.lineWidth = 2;
                painter.strokeColor = Accent;
                foreach (var n in nodes)
                {
                    if (!lit.Contains(n.id)) continue;
                    var r = RectOf(n);
                    if (Off(r, vis) || r.width < 1 || r.height < 1) continue;
                    if (spent + SpeckCost + StrokeCost > Budget) break;
                    spent += SpeckCost + StrokeCost;
                    Box(painter, r.x, r.y, r.width, r.height, 0, new Color(Accent.r, Accent.g, Accent.b, 0.35f));
                    Outline(painter, r);
                }
            }
            var sel = nodes.Find(n => n.id == selected);
            if (sel == null) return;
            var selRect = RectOf(sel);
            if (!Off(selRect, vis) && selRect.width >= 1 && selRect.height >= 1)
                Box(painter, selRect.x, selRect.y, selRect.width, selRect.height, 0, new Color(Accent.r, Accent.g, Accent.b, 0.14f));
            painter.lineWidth = 2;
            painter.strokeColor = Accent;
            Outline(painter, selRect);
        }

        void Outline(Painter2D painter, Rect r)
        {
            if (r.width < 1 || r.height < 1) return;
            painter.BeginPath();
            painter.MoveTo(new Vector2(r.x, r.y));
            painter.LineTo(new Vector2(r.xMax, r.y));
            painter.LineTo(new Vector2(r.xMax, r.yMax));
            painter.LineTo(new Vector2(r.x, r.yMax));
            painter.ClosePath();
            painter.Stroke();
        }

        static void Box(Painter2D painter, float x, float y, float w, float h, float radius, Color color)
        {
            if (w <= 0.2f || h <= 0.2f) return;
            radius = Mathf.Min(radius, Mathf.Min(w, h) / 2);
            if (Mathf.Min(w, h) < 8) radius = 0;
            painter.fillColor = color;
            painter.BeginPath();
            if (radius < 0.6f)
            {
                painter.MoveTo(new Vector2(x, y));
                painter.LineTo(new Vector2(x + w, y));
                painter.LineTo(new Vector2(x + w, y + h));
                painter.LineTo(new Vector2(x, y + h));
            }
            else
            {
                painter.MoveTo(new Vector2(x + radius, y));
                painter.ArcTo(new Vector2(x + w, y), new Vector2(x + w, y + h), radius);
                painter.ArcTo(new Vector2(x + w, y + h), new Vector2(x, y + h), radius);
                painter.ArcTo(new Vector2(x, y + h), new Vector2(x, y), radius);
                painter.ArcTo(new Vector2(x, y), new Vector2(x + w, y), radius);
            }
            painter.ClosePath();
            painter.Fill();
        }

        static Color ColorOf(string hex)
        {
            if (hex == null || hex.Length < 6) return new Color(0.5f, 0.5f, 0.5f, 1);
            float Channel(int at) => int.Parse(hex.Substring(at, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture) / 255f;
            return new Color(Channel(0), Channel(2), Channel(4), hex.Length >= 8 ? Channel(6) : 1);
        }
    }
}
