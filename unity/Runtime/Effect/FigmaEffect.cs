using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.UI;

namespace F2U
{
    [AddComponentMenu("UI/Effects/Figma Effect")]
    [DisallowMultipleComponent]
    public class FigmaEffect : BaseMeshEffect, IFigmaMirror
    {
        public enum EffectType { DROP_SHADOW, INNER_SHADOW, LAYER_BLUR, BACKGROUND_BLUR, TEXTURE, NOISE, GLASS, CUSTOM }
        public enum BlendMode { PASS_THROUGH, NORMAL, DARKEN, MULTIPLY, LINEAR_BURN, COLOR_BURN, LIGHTEN, SCREEN, LINEAR_DODGE, COLOR_DODGE, OVERLAY, SOFT_LIGHT, HARD_LIGHT, DIFFERENCE, EXCLUSION, HUE, SATURATION, COLOR, LUMINOSITY, UNSET }

        [Serializable]
        public struct Effect
        {
            public EffectType type;
            public bool visible;
            public BlendMode blendMode;
            public Color color;
            public Vector2 offset;
            public float radius;
            public float spread;
            public bool showShadowBehindNode;
        }

        public List<Effect> effects = new List<Effect>();

        int _key;
        readonly List<UIVertex> _stream = new List<UIVertex>();
        readonly List<int> _indices = new List<int>();

        bool RectSilhouette => GetComponent<FigmaVector>() == null;
        bool IsTextured => graphic != null && graphic.mainTexture != null && graphic.mainTexture != Texture2D.whiteTexture;

        static string UnsupportedReason(Effect e, int i, bool rect)
        {
            if (e.type != EffectType.DROP_SHADOW && e.type != EffectType.INNER_SHADOW)
                return $"effects[{i}].type {e.type}";
            if (e.radius != 0) return $"effects[{i}].radius {e.radius}";
            if (e.type == EffectType.INNER_SHADOW && e.spread != 0) return $"effects[{i}].spread {e.spread}";
            if (e.spread != 0 && !rect) return $"effects[{i}].spread {e.spread}";
            if (e.type == EffectType.INNER_SHADOW && !rect) return $"effects[{i}].type INNER_SHADOW on vector silhouette";
            if (e.blendMode != BlendMode.NORMAL && e.blendMode != BlendMode.PASS_THROUGH)
                return $"effects[{i}].blendMode {e.blendMode}";
            if (e.type == EffectType.DROP_SHADOW && !e.showShadowBehindNode)
                return $"effects[{i}].showShadowBehindNode false";
            return null;
        }

        public IEnumerable<string> Unsupported()
        {
            if (effects == null) yield break;
            var rect = RectSilhouette;
            var anyVisible = false;
            for (var i = 0; i < effects.Count; i++)
            {
                var e = effects[i];
                if (!e.visible) continue;
                anyVisible = true;
                var reason = UnsupportedReason(e, i, rect);
                if (reason != null) yield return reason;
            }
            if (anyVisible && IsTextured)
                yield return $"{graphic.GetType().Name} is textured";
        }

        public override void ModifyMesh(VertexHelper vh)
        {
            if (!IsActive() || effects == null || effects.Count == 0) return;
            var key = Fingerprint(vh);
            if (key != _key) Rebuild(vh, key);
            if (_indices.Count == 0) return;
            vh.Clear();
            vh.AddUIVertexStream(_stream, _indices);
        }

        int Fingerprint(VertexHelper vh)
        {
            unchecked
            {
                var rect = graphic.rectTransform.rect;
                var h = rect.xMin.GetHashCode() * 31 + rect.yMin.GetHashCode();
                h = h * 31 + rect.width.GetHashCode();
                h = h * 31 + rect.height.GetHashCode();
                h = h * 31 + RectSilhouette.GetHashCode();
                var tex = graphic != null ? graphic.mainTexture : null;
                h = h * 31 + (tex == null ? 0 : tex.GetHashCode());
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
                h = h * 31 + vh.currentVertCount;
                h = h * 31 + vh.currentIndexCount;
                var vert = new UIVertex();
                for (var i = 0; i < vh.currentVertCount; i++)
                {
                    vh.PopulateUIVertex(ref vert, i);
                    h = h * 31 + vert.position.GetHashCode();
                    h = h * 31 + vert.color.GetHashCode();
                    h = h * 31 + vert.uv0.GetHashCode();
                }
                return h;
            }
        }

        void Rebuild(VertexHelper vh, int key)
        {
            _key = key;
            _stream.Clear();
            _indices.Clear();
            if (IsTextured) return;

            var rectOK = RectSilhouette;
            var supported = new List<Effect>();
            for (var i = 0; i < effects.Count; i++)
            {
                var fx = effects[i];
                if (fx.visible && UnsupportedReason(fx, i, rectOK) == null) supported.Add(fx);
            }
            if (supported.Count == 0) return;

            var n = vh.currentVertCount;
            if (n == 0) return;
            var origVerts = new UIVertex[n];
            for (var i = 0; i < n; i++) vh.PopulateUIVertex(ref origVerts[i], i);

            var mesh = new Mesh();
            vh.FillMesh(mesh);
            var tris = mesh.triangles;
            DestroyImmediate(mesh);
            var rect = graphic.rectTransform.rect;

            foreach (var fx in supported)
            {
                if (fx.type != EffectType.DROP_SHADOW || fx.color.a <= 0) continue;
                var c = (Color32)fx.color;
                var off = new Vector3(fx.offset.x, -fx.offset.y, 0f);
                if (fx.spread == 0 || !rectOK)
                {
                    var b = _stream.Count;
                    for (var i = 0; i < n; i++)
                    {
                        var sv = origVerts[i];
                        sv.position += off;
                        sv.color = c;
                        _stream.Add(sv);
                    }
                    for (var i = 0; i < tris.Length; i++) _indices.Add(b + tris[i]);
                }
                else if (FigmaEffectMath.TrySpreadRect(rect.xMin, rect.yMin, rect.xMax, rect.yMax, fx.spread,
                    out var sx0, out var sy0, out var sx1, out var sy1))
                {
                    Quad(sx0 + off.x, sy0 + off.y, sx1 + off.x, sy1 + off.y, c);
                }
            }

            var b0 = _stream.Count;
            for (var i = 0; i < n; i++) _stream.Add(origVerts[i]);
            for (var i = 0; i < tris.Length; i++) _indices.Add(b0 + tris[i]);

            foreach (var fx in supported)
            {
                if (fx.type != EffectType.INNER_SHADOW || fx.color.a <= 0) continue;
                var c = (Color32)fx.color;
                FigmaEffectMath.ComputeInnerShadowBands(rect.xMin, rect.yMin, rect.xMax, rect.yMax,
                    fx.offset.x, fx.offset.y, out var xBandL, out var xBandR, out var yBandB, out var yBandT);
                if (xBandL > rect.xMin) Quad(rect.xMin, rect.yMin, xBandL, rect.yMax, c);
                if (xBandR < rect.xMax) Quad(xBandR, rect.yMin, rect.xMax, rect.yMax, c);
                var mx0 = Math.Max(rect.xMin, xBandL);
                var mx1 = Math.Min(rect.xMax, xBandR);
                if (mx1 > mx0)
                {
                    if (yBandB > rect.yMin) Quad(mx0, rect.yMin, mx1, yBandB, c);
                    if (yBandT < rect.yMax) Quad(mx0, yBandT, mx1, rect.yMax, c);
                }
            }
        }

        void Quad(float x0, float y0, float x1, float y1, Color32 c)
        {
            var b = _stream.Count;
            var sv = UIVertex.simpleVert;
            sv.color = c;
            sv.position = new Vector3(x0, y0); _stream.Add(sv);
            sv.position = new Vector3(x0, y1); _stream.Add(sv);
            sv.position = new Vector3(x1, y1); _stream.Add(sv);
            sv.position = new Vector3(x1, y0); _stream.Add(sv);
            _indices.Add(b); _indices.Add(b + 1); _indices.Add(b + 2);
            _indices.Add(b); _indices.Add(b + 2); _indices.Add(b + 3);
        }
    }
}
