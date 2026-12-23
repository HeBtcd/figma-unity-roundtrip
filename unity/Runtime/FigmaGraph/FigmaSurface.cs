using System;
using System.Collections.Generic;
using System.Globalization;
using FigmaGraph;
using UnityEngine;
using UnityEngine.Sprites;
using UnityEngine.UI;
#if UNITY_EDITOR
using UnityEditor;
#endif

namespace F2U
{
    [AddComponentMenu("UI/Figma Surface")]
    [RequireComponent(typeof(CanvasRenderer))]
    [DisallowMultipleComponent]
    [ExecuteAlways]
    public partial class FigmaSurface : MaskableGraphic, IFigmaMirror, IFigmaGroupOpacity
    {
        public enum StrokeAlign { CENTER, INSIDE, OUTSIDE, OFFSET }
        public enum StrokeCap { NONE, ROUND, SQUARE, ARROW_LINES, ARROW_EQUILATERAL, TRIANGLE_ARROW_LINES, TRIANGLE_ARROW_FILLED }
        public enum StrokeJoin { MITER, BEVEL, ROUND }
        public enum WindingRule { NONZERO, EVENODD }
        public enum BooleanOperation { NONE, UNION, INTERSECT, SUBTRACT, EXCLUDE }
        public enum EffectType { DROP_SHADOW, INNER_SHADOW, LAYER_BLUR, BACKGROUND_BLUR, TEXTURE, NOISE, GLASS, CUSTOM, SHADER }
        public enum MaskType { ALPHA, OUTLINE, LUMINANCE }

        [Serializable]
        public struct Geometry
        {
            public string path;
            public WindingRule windingRule;
            public int overrideID;
        }

        [Serializable]
        public struct Effect
        {
            public EffectType type;
            public bool visible;
            public FigmaBlendMode blendMode;
            public Color color;
            public Vector2 offset;
            public float radius;
            public float spread;
            public bool showShadowBehindNode;
        }

        public Sprite sprite;
        [Range(0f, 1f)] public float opacity = 1f;
        // Only a group created for this surface may carry its opacity. An
        // existing user CanvasGroup remains independent, even after a sync.
        [SerializeField, HideInInspector] CanvasGroup opacityGroup;
        bool OwnsGroup => opacityGroup != null && opacityGroup.gameObject == gameObject;
        float SurfaceAlpha => OwnsGroup && opacityGroup.enabled ? 1f : Mathf.Clamp01(opacity);

        public bool NeedsGroupOpacity(float alpha)
        {
            if (OwnsGroup) return !Mathf.Approximately(opacityGroup.alpha, alpha);
            return alpha < 1f && transform.childCount > 0 && GetComponent<CanvasGroup>() == null;
        }

        public void SetGroupOpacity(float alpha)
        {
            if (!NeedsGroupOpacity(alpha)) return;
            if (!OwnsGroup) opacityGroup = gameObject.AddComponent<CanvasGroup>();
            opacityGroup.alpha = Mathf.Clamp01(alpha);
            SetVerticesDirty();
        }
        public FigmaPaintList fillPaints;
        public List<FigmaPaint> strokePaints = new List<FigmaPaint>();
        public float strokeWeight;
        public StrokeAlign strokeAlign;
        public StrokeCap strokeCap;
        public StrokeJoin strokeJoin;
        public float strokeMiterAngle;
        public List<float> dashPattern = new List<float>();
        public bool borderStrokeWeightsIndependent;
        public float borderTopWeight, borderRightWeight, borderBottomWeight, borderLeftWeight;
        public float cornerRadius;
        public bool rectangleCornerRadiiIndependent;
        public float rectangleTopLeftCornerRadius, rectangleTopRightCornerRadius, rectangleBottomRightCornerRadius, rectangleBottomLeftCornerRadius;
        public List<Geometry> fillGeometry = new List<Geometry>();
        public BooleanOperation booleanOperation;
        public List<Effect> effects = new List<Effect>();
        public bool mask;
        public MaskType maskType;
        public bool frameMaskDisabled = true;

        int _key;
        bool _hasKey;
        readonly List<UIVertex> _stream = new List<UIVertex>();
        readonly List<int> _indices = new List<int>();
#if UNITY_EDITOR
        bool _clipQueued;
#endif

        public Sprite EffectiveSprite
        {
            get
            {
                if (sprite != null) return sprite;
                var layers = fillPaints.layers;
                for (var i = (layers?.Count ?? 0) - 1; i >= 0; --i)
                {
                    var p = layers[i];
                    if (p.visible && p.type == FigmaPaintType.IMAGE && p.opacity > 0f) return p.sprite;
                }
                return null;
            }
        }

        public override Texture mainTexture => EffectiveSprite != null ? EffectiveSprite.texture : s_WhiteTexture;

        bool IsVector => fillGeometry != null && fillGeometry.Count > 0;

        static bool IsGradient(FigmaPaintType t) =>
            t == FigmaPaintType.GRADIENT_LINEAR
            || t == FigmaPaintType.GRADIENT_RADIAL
            || t == FigmaPaintType.GRADIENT_ANGULAR
            || t == FigmaPaintType.GRADIENT_DIAMOND;

        static bool IsSupportedPaint(FigmaPaintType t, bool hasSprite) =>
            t == FigmaPaintType.SOLID || IsGradient(t) || (hasSprite && t == FigmaPaintType.IMAGE);

        static string EffectUnsupportedReason(Effect e, int i, bool rectSilhouette)
        {
            if (e.type != EffectType.DROP_SHADOW && e.type != EffectType.INNER_SHADOW)
                return $"effects[{i}].type {e.type}";
            if (e.radius != 0) return $"effects[{i}].radius {e.radius}";
            if (e.type == EffectType.INNER_SHADOW && e.spread != 0) return $"effects[{i}].spread {e.spread}";
            if (e.spread != 0 && !rectSilhouette) return $"effects[{i}].spread {e.spread}";
            if (e.type == EffectType.INNER_SHADOW && !rectSilhouette)
                return $"effects[{i}].type INNER_SHADOW on vector silhouette";
            if (e.blendMode != FigmaBlendMode.NORMAL && e.blendMode != FigmaBlendMode.PASS_THROUGH)
                return $"effects[{i}].blendMode {e.blendMode}";
            if (e.type == EffectType.DROP_SHADOW && !e.showShadowBehindNode)
                return $"effects[{i}].showShadowBehindNode false";
            return null;
        }

        public IEnumerable<string> Unsupported()
        {
            if (booleanOperation != BooleanOperation.NONE && !IsVector)
                yield return $"booleanOperation {booleanOperation}";

            if (mask && !TryMaskOutline(out _)) yield return $"mask geometry ({maskType})";

            var hasSprite = EffectiveSprite != null;
            var keptFills = FigmaPaints.Kept(fillPaints.layers);
            if (keptFills.FindAll(p => p.type == FigmaPaintType.IMAGE && p.opacity > 0f).Count > 1)
                yield return "Multiple image fills share one sprite. Only the top image is shown.";
            for (var i = 0; i < keptFills.Count; i++)
            {
                var p = keptFills[i];
                if (p.type == FigmaPaintType.IMAGE && p.imageScaleMode == "TILE")
                    yield return $"fillPaints[{i}] tiled image";
                if (!IsSupportedPaint(p.type, hasSprite))
                    yield return $"fillPaints[{i}].type {p.type}";
                if (p.blendMode != FigmaBlendMode.NORMAL && p.blendMode != FigmaBlendMode.PASS_THROUGH)
                    yield return $"fillPaints[{i}].blendMode {p.blendMode}";
                if (IsGradient(p.type) && (p.gradientStops == null || p.gradientStops.Count == 0))
                    yield return $"fillPaints[{i}].gradientStops empty";
            }

            var keptStrokes = FigmaPaints.Kept(strokePaints);
            for (var i = 0; i < keptStrokes.Count; i++)
            {
                var p = keptStrokes[i];
                if (p.type != FigmaPaintType.SOLID && !IsGradient(p.type))
                    yield return $"strokePaints[{i}].type {p.type}";
                if (p.blendMode != FigmaBlendMode.NORMAL && p.blendMode != FigmaBlendMode.PASS_THROUGH)
                    yield return $"strokePaints[{i}].blendMode {p.blendMode}";
                if (IsGradient(p.type) && (p.gradientStops == null || p.gradientStops.Count == 0))
                    yield return $"strokePaints[{i}].gradientStops empty";
            }

            if (dashPattern != null && dashPattern.Count > 0)
                yield return "dashPattern";

            var rectSilhouette = !IsVector;
            if (keptStrokes.Count > 0 && EffectiveStrokeWeight() > 0f)
            {
                if (rectSilhouette)
                {
                    if (strokeAlign == StrokeAlign.OFFSET)
                        yield return "strokeAlign OFFSET";
                    if (borderStrokeWeightsIndependent && !(borderTopWeight == borderRightWeight && borderTopWeight == borderBottomWeight && borderTopWeight == borderLeftWeight))
                        yield return "border weights differ";
                }
                else
                {
                    if (strokeAlign != StrokeAlign.CENTER)
                        yield return $"strokeAlign {strokeAlign}";
                    if (strokeCap != StrokeCap.NONE && strokeCap != StrokeCap.ROUND && strokeCap != StrokeCap.SQUARE)
                        yield return $"strokeCap {strokeCap}";
                }
            }

            if (IsVector)
            {
                for (var i = 1; i < fillGeometry.Count; i++)
                    if (fillGeometry[i].windingRule != fillGeometry[0].windingRule)
                    {
                        yield return "mixed windingRule";
                        break;
                    }
                List<VectorMesh.Subpath> subpaths = null;
                Path.PathError err = null;
                try { subpaths = FlattenGeometry(); }
                catch (Path.PathError e) { err = e; }
                if (err != null) yield return $"fillGeometry {err.Reason}";
                else if (keptFills.Count > 0)
                {
                    foreach (var s in subpaths)
                        if (!s.Closed) { yield return "fillGeometry open subpath"; break; }
                }
            }

            if (effects != null)
            {
                for (var i = 0; i < effects.Count; i++)
                {
                    var e = effects[i];
                    if (!e.visible) continue;
                    var reason = EffectUnsupportedReason(e, i, rectSilhouette);
                    if (reason != null) yield return reason;
                }
            }
        }

        protected override void OnEnable()
        {
            base.OnEnable();
            ApplyClip();
        }

#if UNITY_EDITOR
        protected override void OnValidate()
        {
            base.OnValidate();
            ApplyClip();
            SetVerticesDirty();
        }
#endif

        protected override void OnDidApplyAnimationProperties()
        {
            base.OnDidApplyAnimationProperties();
            if (OwnsGroup) opacityGroup.alpha = Mathf.Clamp01(opacity);
            ApplyClip();
        }

        void ApplyClip()
        {
            var clip = GetComponent<RectMask2D>();
            if (clip != null)
            {
                clip.enabled = !frameMaskDisabled;
                return;
            }
            if (frameMaskDisabled) return;
#if UNITY_EDITOR
            if (_clipQueued) return;
            _clipQueued = true;
            EditorApplication.delayCall += () =>
            {
                _clipQueued = false;
                if (this == null || frameMaskDisabled) return;
                var existing = GetComponent<RectMask2D>();
                if (existing == null) existing = gameObject.AddComponent<RectMask2D>();
                existing.enabled = true;
            };
#else
            gameObject.AddComponent<RectMask2D>().enabled = true;
#endif
        }

        float EffectiveStrokeWeight() => borderStrokeWeightsIndependent ? borderTopWeight : strokeWeight;

        void CornerRadii(float w, float h, out double[] radii, out bool anyRounded)
        {
            var half = Math.Min(w, h) * 0.5f;
            var tl = Math.Max(0f, Math.Min(rectangleCornerRadiiIndependent ? rectangleTopLeftCornerRadius : cornerRadius, half));
            var tr = Math.Max(0f, Math.Min(rectangleCornerRadiiIndependent ? rectangleTopRightCornerRadius : cornerRadius, half));
            var br = Math.Max(0f, Math.Min(rectangleCornerRadiiIndependent ? rectangleBottomRightCornerRadius : cornerRadius, half));
            var bl = Math.Max(0f, Math.Min(rectangleCornerRadiiIndependent ? rectangleBottomLeftCornerRadius : cornerRadius, half));
            anyRounded = tl > 1e-4f || tr > 1e-4f || br > 1e-4f || bl > 1e-4f;
            radii = new double[] { tl, tr, br, bl };
        }

        List<VectorMesh.Subpath> FlattenGeometry()
        {
            var all = new List<VectorMesh.Subpath>();
            foreach (var g in fillGeometry)
                foreach (var s in Path.Flatten(g.path, 0.1, out _))
                    all.Add(new VectorMesh.Subpath { Points = s.Points, Closed = s.Closed });
            return all;
        }

        static List<VectorMesh.Subpath> RoundedRectSubpaths(float w, float h, double[] r)
        {
            const int arcSegments = RectStroke.ArcSegments;
            var pts = new List<double>((arcSegments + 1) * 4 * 2);
            double prevX = double.NaN, prevY = double.NaN;
            void AddPt(double px, double py)
            {
                if (!double.IsNaN(prevX) && Math.Abs(px - prevX) < 1e-6 && Math.Abs(py - prevY) < 1e-6) return;
                pts.Add(px);
                pts.Add(py);
                prevX = px;
                prevY = py;
            }
            for (var c = 0; c < 4; c++)
            {
                var rad = r[c];
                double cx = (c == 0 || c == 3) ? rad : w - rad;
                double cy = (c == 0 || c == 1) ? rad : h - rad;
                if (rad <= 1e-4)
                {
                    AddPt(cx, cy);
                    continue;
                }
                double a0 = c == 0 ? Math.PI : c == 1 ? 1.5 * Math.PI : c == 2 ? 0.0 : 0.5 * Math.PI;
                for (var s = 0; s <= arcSegments; s++)
                {
                    double a = a0 + 0.5 * Math.PI * s / arcSegments;
                    AddPt(cx + rad * Math.Cos(a), cy + rad * Math.Sin(a));
                }
            }
            return new List<VectorMesh.Subpath> { new VectorMesh.Subpath { Points = pts.ToArray(), Closed = true } };
        }

        int Fingerprint()
        {
            unchecked
            {
                var rect = rectTransform.rect;
                var h = rect.xMin.GetHashCode() * 31 + rect.yMin.GetHashCode();
                h = h * 31 + rect.width.GetHashCode();
                h = h * 31 + rect.height.GetHashCode();
                h = h * 31 + color.GetHashCode();
                h = h * 31 + SurfaceAlpha.GetHashCode();
                h = h * 31 + mask.GetHashCode();
                h = h * 31 + (sprite != null ? sprite.GetInstanceID() : 0);
                h = h * 31 + strokeWeight.GetHashCode();
                h = h * 31 + (int)strokeAlign;
                h = h * 31 + (int)strokeCap;
                h = h * 31 + (int)strokeJoin;
                h = h * 31 + strokeMiterAngle.GetHashCode();
                h = h * 31 + (int)booleanOperation;
                h = h * 31 + (dashPattern == null ? 0 : dashPattern.Count);
                h = h * 31 + borderStrokeWeightsIndependent.GetHashCode();
                h = h * 31 + borderTopWeight.GetHashCode();
                h = h * 31 + borderRightWeight.GetHashCode();
                h = h * 31 + borderBottomWeight.GetHashCode();
                h = h * 31 + borderLeftWeight.GetHashCode();
                h = h * 31 + cornerRadius.GetHashCode();
                h = h * 31 + rectangleCornerRadiiIndependent.GetHashCode();
                h = h * 31 + rectangleTopLeftCornerRadius.GetHashCode();
                h = h * 31 + rectangleTopRightCornerRadius.GetHashCode();
                h = h * 31 + rectangleBottomRightCornerRadius.GetHashCode();
                h = h * 31 + rectangleBottomLeftCornerRadius.GetHashCode();
                if (fillPaints.layers != null)
                    foreach (var p in fillPaints.layers) h = h * 31 + FigmaPaints.PaintHash(p);
                if (strokePaints != null)
                    foreach (var p in strokePaints) h = h * 31 + FigmaPaints.PaintHash(p);
                if (fillGeometry != null)
                    foreach (var g in fillGeometry)
                    {
                        h = h * 31 + (g.path == null ? 0 : g.path.GetHashCode());
                        h = h * 31 + (int)g.windingRule;
                    }
                if (effects != null)
                    foreach (var e in effects)
                    {
                        h = h * 31 + (int)e.type;
                        h = h * 31 + e.visible.GetHashCode();
                        h = h * 31 + (int)e.blendMode;
                        h = h * 31 + e.color.GetHashCode();
                        h = h * 31 + e.offset.GetHashCode();
                        h = h * 31 + e.radius.GetHashCode();
                        h = h * 31 + e.spread.GetHashCode();
                        h = h * 31 + e.showShadowBehindNode.GetHashCode();
                    }
                return h;
            }
        }

        protected override void OnPopulateMesh(VertexHelper vh)
        {
            vh.Clear();
            // The exported path already contains the boolean result. Keep
            // operands editable, but do not paint them over that result.
            // If tessellation failed, retain the previous operand fallback.
            for (var p = transform.parent; p != null; p = p.parent)
            {
                if (p.TryGetComponent<FigmaSurface>(out var parent) && parent.isActiveAndEnabled &&
                    parent.booleanOperation != BooleanOperation.NONE && parent.IsVector)
                {
                    parent.PrepareMesh();
                    if (parent._resolvedBoolean) return;
                }
                if (p.TryGetComponent<Canvas>(out _)) break;
            }
            PrepareMesh();
            if (_indices.Count > 0) SubmitClipped(vh);
        }

        bool _resolvedBoolean;
        void PrepareMesh()
        {
            var key = Fingerprint();
            if (!_hasKey || key != _key) Rebuild(key);
        }

        void Rebuild(int key)
        {
            _key = key;
            _hasKey = true;
            _resolvedBoolean = false;
            _stream.Clear();
            _indices.Clear();

            var rect = rectTransform.rect;
            var sprite = EffectiveSprite;
            var w = rect.width;
            var h = rect.height;
            if (w <= 0f || h <= 0f || mask) return;

            var rectSilhouette = !IsVector;
            CornerRadii(w, h, out var radii, out var anyRounded);

            // Prepare base fill silhouette mesh (used for fill AND vector/rounded drop shadows)
            var keptFills = FigmaPaints.Kept(fillPaints.layers);
            VectorMesh.Mesh? fillMesh = null;
            List<VectorMesh.Subpath> vectorSubpaths = null;
            if (IsVector)
            {
                var badVector = false;
                for (var i = 1; i < fillGeometry.Count && !badVector; i++)
                    if (fillGeometry[i].windingRule != fillGeometry[0].windingRule) badVector = true;
                if (!badVector)
                {
                    try { vectorSubpaths = FlattenGeometry(); }
                    catch (Path.PathError ex)
                    {
                        Debug.LogError($"Figma Surface '{name}' fillGeometry error: {ex.Message}", this);
                    }
                }
                if (vectorSubpaths != null && keptFills.Count > 0 && CanShadePaints(keptFills, sprite != null))
                {
                    var allClosed = true;
                    foreach (var s in vectorSubpaths) if (!s.Closed) { allClosed = false; break; }
                    if (allClosed)
                    {
                        var fillRule = fillGeometry[0].windingRule == WindingRule.EVENODD ? "evenodd" : "nonzero";
                        try { fillMesh = VectorMesh.FillMesh(vectorSubpaths, fillRule); }
                        catch (VectorMesh.MeshError ex)
                        {
                            if (ex.Reason == "OverlappingRings" && FigmaVectorMath.TryOverlappingFill(
                                vectorSubpaths.ConvertAll(path => path.Points), fillRule == "evenodd", out var vertices, out var indices))
                                fillMesh = new VectorMesh.Mesh { Vertices = vertices, Indices = indices };
                            else Debug.LogError($"Figma Surface '{name}' fill mesh error: {ex.Message}", this);
                        }
                    }
                }
            }
            else if (sprite == null && keptFills.Count > 0 && CanShadePaints(keptFills, false) && anyRounded)
            {
                try
                {
                    var rSubs = RoundedRectSubpaths(w, h, radii);
                    fillMesh = VectorMesh.FillMesh(rSubs, "nonzero");
                }
                catch (Exception ex) when (ex is Path.PathError || ex is VectorMesh.MeshError)
                {
                    Debug.LogError($"Figma Surface '{name}' rounded fill error: {ex.Message}", this);
                }
            }

            _resolvedBoolean = booleanOperation != BooleanOperation.NONE && fillMesh.HasValue;
            var effColor = new Color(color.r, color.g, color.b, color.a * SurfaceAlpha);

            // Stage 1: Drop Shadows (behind node fill)
            if (effects != null)
            {
                for (var i = 0; i < effects.Count; i++)
                {
                    var fx = effects[i];
                    if (!fx.visible || fx.type != EffectType.DROP_SHADOW || fx.color.a <= 0f) continue;
                    if (EffectUnsupportedReason(fx, i, rectSilhouette) != null) continue;
                    var sc = (Color32)(fx.color * effColor);
                    var off = new Vector2(fx.offset.x, -fx.offset.y);
                    if (fillMesh.HasValue && (fx.spread == 0f || !rectSilhouette))
                    {
                        EmitVectorMeshSolid(fillMesh.Value, rect, off, sc);
                    }
                    else if (rectSilhouette && FigmaEffectMath.TrySpreadRect(rect.xMin, rect.yMin, rect.xMax, rect.yMax, fx.spread,
                        out var sx0, out var sy0, out var sx1, out var sy1))
                    {
                        EmitQuad(sx0 + off.x, sy0 + off.y, sx1 + off.x, sy1 + off.y, sc);
                    }
                }
            }

            // Stage 2: Fill
            if (sprite != null)
            {
                var uv = DataUtility.GetOuterUV(sprite);
                var tint = effColor;
                int imageIndex = keptFills.FindLastIndex(p => p.type == FigmaPaintType.IMAGE && p.opacity > 0f);
                if (imageIndex >= 0)
                {
                    var imagePaint = keptFills[imageIndex];
                    tint.a *= imagePaint.opacity;
                    EmitImage(rect, uv, imagePaint, tint, sprite);
                }
                else
                {
                    if (keptFills.Count > 0 && CanShadePaints(keptFills, true))
                        tint *= FigmaPaints.Composite(keptFills, new Vector2(0.5f, 0.5f));
                    EmitQuadUv(rect.xMin, rect.yMin, rect.xMax, rect.yMax, uv.x, uv.y, uv.z, uv.w, (Color32)tint);
                }
            }
            else if (keptFills.Count > 0 && CanShadePaints(keptFills, false))
            {
                if (fillMesh.HasValue)
                {
                    EmitGradientShadedMesh(fillMesh.Value, keptFills, rect, w, h);
                }
                else if (rectSilhouette)
                {
                    var rectMesh = BuildRectFillGrid(w, h, keptFills);
                    EmitGradientShadedMesh(rectMesh, keptFills, rect, w, h);
                }
            }

            // Stage 3: Inner Shadows (rect silhouette)
            if (rectSilhouette && effects != null)
            {
                for (var i = 0; i < effects.Count; i++)
                {
                    var fx = effects[i];
                    if (!fx.visible || fx.type != EffectType.INNER_SHADOW || fx.color.a <= 0f) continue;
                    if (EffectUnsupportedReason(fx, i, true) != null) continue;
                    var c = (Color32)(fx.color * effColor);
                    FigmaEffectMath.ComputeInnerShadowBands(rect.xMin, rect.yMin, rect.xMax, rect.yMax,
                        fx.offset.x, fx.offset.y, out var xBandL, out var xBandR, out var yBandB, out var yBandT);
                    if (xBandL > rect.xMin) EmitQuad(rect.xMin, rect.yMin, xBandL, rect.yMax, c);
                    if (xBandR < rect.xMax) EmitQuad(xBandR, rect.yMin, rect.xMax, rect.yMax, c);
                    var mx0 = Math.Max(rect.xMin, xBandL);
                    var mx1 = Math.Min(rect.xMax, xBandR);
                    if (mx1 > mx0)
                    {
                        if (yBandB > rect.yMin) EmitQuad(mx0, rect.yMin, mx1, yBandB, c);
                        if (yBandT < rect.yMax) EmitQuad(mx0, yBandT, mx1, rect.yMax, c);
                    }
                }
            }

            // Stage 4: Stroke
            var weight = EffectiveStrokeWeight();
            var keptStrokes = FigmaPaints.Kept(strokePaints);
            var dashBad = dashPattern != null && dashPattern.Count > 0;
            if (weight > 0f && !dashBad && keptStrokes.Count > 0 && CanShadeStrokes(keptStrokes))
            {
                if (IsVector)
                {
                    var capOk = strokeCap == StrokeCap.NONE || strokeCap == StrokeCap.ROUND || strokeCap == StrokeCap.SQUARE;
                    if (vectorSubpaths != null && strokeAlign == StrokeAlign.CENTER && capOk)
                    {
                        var cap = strokeCap == StrokeCap.ROUND ? "round" : strokeCap == StrokeCap.SQUARE ? "square" : "none";
                        var join = strokeJoin == StrokeJoin.ROUND ? "round" : strokeJoin == StrokeJoin.MITER ? "miter" : "bevel";
                        var miterLimit = FigmaVectorMath.MiterLimitFromAngle(strokeMiterAngle);
                        foreach (var s in vectorSubpaths)
                        {
                            try
                            {
                                var sm = VectorMesh.StrokeMesh(s.Points, weight, cap, join, miterLimit, s.Closed);
                                EmitShadedMeshDirect(sm, keptStrokes, rect, w, h);
                            }
                            catch (VectorMesh.MeshError ex)
                            {
                                Debug.LogError($"Figma Surface '{name}' vector stroke error: {ex.Message}", this);
                            }
                        }
                    }
                }
                else
                {
                    var weightsMatch = !borderStrokeWeightsIndependent
                        || (borderTopWeight == borderRightWeight && borderTopWeight == borderBottomWeight && borderTopWeight == borderLeftWeight);
                    if (strokeAlign != StrokeAlign.OFFSET && weightsMatch)
                    {
                        try
                        {
                            var sm = RectStroke.Build(w, h, radii, weight, (RectStroke.Align)(int)strokeAlign, (RectStroke.Join)(int)strokeJoin);
                            EmitShadedMeshDirect(sm, keptStrokes, rect, w, h);
                        }
                        catch (RectStroke.StrokeError ex)
                        {
                            Debug.LogError($"Figma Surface '{name}' rect stroke error: {ex.Message}", this);
                        }
                    }
                }
            }
        }

        static bool CanShadePaints(List<FigmaPaint> kept, bool hasSprite)
        {
            foreach (var p in kept)
            {
                if (!IsSupportedPaint(p.type, hasSprite)) return false;
                if (p.blendMode != FigmaBlendMode.NORMAL && p.blendMode != FigmaBlendMode.PASS_THROUGH) return false;
                if (IsGradient(p.type) && (p.gradientStops == null || p.gradientStops.Count == 0)) return false;
            }
            return true;
        }

        static bool CanShadeStrokes(List<FigmaPaint> kept)
        {
            foreach (var p in kept)
            {
                if (p.type != FigmaPaintType.SOLID && !IsGradient(p.type)) return false;
                if (p.blendMode != FigmaBlendMode.NORMAL && p.blendMode != FigmaBlendMode.PASS_THROUGH) return false;
                if (IsGradient(p.type) && (p.gradientStops == null || p.gradientStops.Count == 0)) return false;
            }
            return true;
        }

        static VectorMesh.Mesh BuildRectFillGrid(float w, float h, List<FigmaPaint> kept)
        {
            var nonLinearGradient = false;
            foreach (var p in kept)
                if (p.type == FigmaPaintType.GRADIENT_RADIAL || p.type == FigmaPaintType.GRADIENT_ANGULAR || p.type == FigmaPaintType.GRADIENT_DIAMOND)
                { nonLinearGradient = true; break; }

            var nx = nonLinearGradient ? 12 : 1;
            var ny = nonLinearGradient ? 12 : 1;
            var verts = new double[(nx + 1) * (ny + 1) * 2];
            for (var iy = 0; iy <= ny; iy++)
            {
                var y = h * iy / ny;
                for (var ix = 0; ix <= nx; ix++)
                {
                    var x = w * ix / nx;
                    var idx = (iy * (nx + 1) + ix) * 2;
                    verts[idx] = x;
                    verts[idx + 1] = y;
                }
            }
            var tris = new int[nx * ny * 6];
            var k = 0;
            for (var iy = 0; iy < ny; iy++)
                for (var ix = 0; ix < nx; ix++)
                {
                    var a = iy * (nx + 1) + ix;
                    var b = a + 1;
                    var c = a + nx + 1;
                    var d = c + 1;
                    tris[k++] = a; tris[k++] = b; tris[k++] = d;
                    tris[k++] = a; tris[k++] = d; tris[k++] = c;
                }
            return new VectorMesh.Mesh { Vertices = verts, Indices = tris };
        }

        void EmitGradientShadedMesh(VectorMesh.Mesh mesh, List<FigmaPaint> kept, Rect rect, float w, float h)
        {
            var vCount = mesh.Vertices.Length / 2;
            var gverts = new List<GradientVertex>(vCount);
            for (var i = 0; i < vCount; i++)
            {
                var fx = (float)mesh.Vertices[i * 2];
                var fy = (float)mesh.Vertices[i * 2 + 1];
                gverts.Add(new GradientVertex { X = rect.xMin + fx, Y = rect.yMax - fy });
            }
            var gtris = new List<int>(mesh.Indices);
            foreach (var p in kept)
            {
                if (p.type != FigmaPaintType.GRADIENT_LINEAR || p.gradientStops == null || p.gradientStops.Count <= 2) continue;
                var stops = new List<float>(p.gradientStops.Count);
                foreach (var s in p.gradientStops) stops.Add(s.position);
                var affine = p.gradientTransform;
                FigmaGradientMesh.SplitTriangles(gverts, gtris, stops, gv =>
                {
                    var uv = new Vector2(w != 0f ? (gv.X - rect.xMin) / w : 0f, h != 0f ? (rect.yMax - gv.Y) / h : 0f);
                    return affine.Apply(uv).x;
                });
            }
            var effColor = new Color(color.r, color.g, color.b, color.a * SurfaceAlpha);
            var b = _stream.Count;
            foreach (var gv in gverts)
            {
                var uv = new Vector2(w != 0f ? (gv.X - rect.xMin) / w : 0f, h != 0f ? (rect.yMax - gv.Y) / h : 0f);
                var vert = UIVertex.simpleVert;
                vert.position = new Vector3(gv.X, gv.Y, gv.Z);
                vert.color = (Color32)(FigmaPaints.Composite(kept, uv) * effColor);
                _stream.Add(vert);
            }
            for (var i = 0; i < gtris.Count; i++)
                _indices.Add(b + gtris[i]);
        }

        void EmitShadedMeshDirect(VectorMesh.Mesh mesh, List<FigmaPaint> paints, Rect rect, float w, float h)
        {
            var effColor = new Color(color.r, color.g, color.b, color.a * SurfaceAlpha);
            var b = _stream.Count;
            var vCount = mesh.Vertices.Length / 2;
            for (var i = 0; i < vCount; i++)
            {
                var fx = (float)mesh.Vertices[i * 2];
                var fy = (float)mesh.Vertices[i * 2 + 1];
                var uv = new Vector2(w != 0f ? fx / w : 0f, h != 0f ? fy / h : 0f);
                var vert = UIVertex.simpleVert;
                vert.position = new Vector3(rect.xMin + fx, rect.yMax - fy, 0f);
                vert.color = (Color32)(FigmaPaints.Composite(paints, uv) * effColor);
                _stream.Add(vert);
            }
            for (var i = 0; i < mesh.Indices.Length; i++)
                _indices.Add(b + mesh.Indices[i]);
        }

        void EmitVectorMeshSolid(VectorMesh.Mesh mesh, Rect rect, Vector2 off, Color32 c)
        {
            var b = _stream.Count;
            var vCount = mesh.Vertices.Length / 2;
            for (var i = 0; i < vCount; i++)
            {
                var vert = UIVertex.simpleVert;
                vert.position = new Vector3(rect.xMin + (float)mesh.Vertices[i * 2] + off.x, rect.yMax - (float)mesh.Vertices[i * 2 + 1] + off.y, 0f);
                vert.color = c;
                _stream.Add(vert);
            }
            for (var i = 0; i < mesh.Indices.Length; i++)
                _indices.Add(b + mesh.Indices[i]);
        }

        void EmitQuad(float x0, float y0, float x1, float y1, Color32 c)
        {
            var b = _stream.Count;
            var sv = UIVertex.simpleVert;
            sv.color = c;
            sv.position = new Vector3(x0, y0, 0f); _stream.Add(sv);
            sv.position = new Vector3(x0, y1, 0f); _stream.Add(sv);
            sv.position = new Vector3(x1, y1, 0f); _stream.Add(sv);
            sv.position = new Vector3(x1, y0, 0f); _stream.Add(sv);
            _indices.Add(b); _indices.Add(b + 1); _indices.Add(b + 2);
            _indices.Add(b); _indices.Add(b + 2); _indices.Add(b + 3);
        }

        void EmitImage(Rect rect, Vector4 uv, FigmaPaint paint, Color32 tint, Sprite sprite)
        {
            var aspect = sprite.rect.width / Mathf.Max(1f, sprite.rect.height);
            var ratio = rect.width / rect.height / aspect;
            if (paint.imageScaleMode == "FIT")
            {
                var center = rect.center;
                if (ratio > 1f) rect.width /= ratio;
                else rect.height *= ratio;
                rect.center = center;
            }
            else if (paint.imageScaleMode == "CROP")
            {
                // The exported normalized transform uses a top-left origin.
                var start = _stream.Count;
                EmitQuadUv(rect.xMin, rect.yMin, rect.xMax, rect.yMax, 0, 0, 1, 1, tint);
                for (int i = start; i < start + 4; i++)
                {
                    var vertex = _stream[i];
                    var at = paint.gradientTransform.Apply(new Vector2(vertex.uv0.x, 1f - vertex.uv0.y));
                    vertex.uv0 = new Vector4(Mathf.LerpUnclamped(uv.x, uv.z, at.x),
                        Mathf.LerpUnclamped(uv.w, uv.y, at.y), 0, 0);
                    _stream[i] = vertex;
                }
                return;
            }
            else
            {
                float dx = (uv.z - uv.x) * (1f - Mathf.Min(1f, ratio)) * 0.5f;
                float dy = (uv.w - uv.y) * (1f - Mathf.Min(1f, 1f / ratio)) * 0.5f;
                uv += new Vector4(dx, dy, -dx, -dy);
            }
            EmitQuadUv(rect.xMin, rect.yMin, rect.xMax, rect.yMax, uv.x, uv.y, uv.z, uv.w, tint);
        }

        void EmitQuadUv(float x0, float y0, float x1, float y1, float u0, float v0, float u1, float v1, Color32 c)
        {
            var b = _stream.Count;
            var sv = UIVertex.simpleVert;
            sv.color = c;
            sv.position = new Vector3(x0, y0, 0f); sv.uv0 = new Vector4(u0, v0, 0f, 0f); _stream.Add(sv);
            sv.position = new Vector3(x0, y1, 0f); sv.uv0 = new Vector4(u0, v1, 0f, 0f); _stream.Add(sv);
            sv.position = new Vector3(x1, y1, 0f); sv.uv0 = new Vector4(u1, v1, 0f, 0f); _stream.Add(sv);
            sv.position = new Vector3(x1, y0, 0f); sv.uv0 = new Vector4(u1, v0, 0f, 0f); _stream.Add(sv);
            _indices.Add(b); _indices.Add(b + 1); _indices.Add(b + 2);
            _indices.Add(b); _indices.Add(b + 2); _indices.Add(b + 3);
        }
    }
}
