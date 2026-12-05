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

        public IEnumerable<string> Unsupported()
        {
            var rect = RectSilhouette;
            for (var i = 0; i < effects.Count; i++)
            {
                var e = effects[i];
                if (!e.visible) continue;
                if (e.type != EffectType.DROP_SHADOW && e.type != EffectType.INNER_SHADOW)
                    yield return $"effects[{i}].type {e.type}";
                if (e.radius != 0) yield return $"effects[{i}].radius {e.radius}";
                if (e.type == EffectType.INNER_SHADOW && e.spread != 0) yield return $"effects[{i}].spread {e.spread}";
                if (e.spread != 0 && !rect) yield return $"effects[{i}].spread {e.spread}";
                if (e.type == EffectType.INNER_SHADOW && !rect) yield return $"effects[{i}].type INNER_SHADOW on vector silhouette";
                if (e.blendMode != BlendMode.NORMAL && e.blendMode != BlendMode.PASS_THROUGH)
                    yield return $"effects[{i}].blendMode {e.blendMode}";
                if (e.type == EffectType.DROP_SHADOW && !e.showShadowBehindNode)
                    yield return $"effects[{i}].showShadowBehindNode false";
            }
        }

        public override void ModifyMesh(VertexHelper vh)
        {
            if (!IsActive() || effects.Count == 0) return;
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
                }
                return h;
            }
        }

        void Rebuild(VertexHelper vh, int key)
        {
            _key = key;
            _stream.Clear();
            _indices.Clear();
            using (var e = Unsupported().GetEnumerator()) if (e.MoveNext()) return;

            var mesh = new Mesh();
            vh.FillMesh(mesh);
            var verts = mesh.vertices;
            var cols = mesh.colors32;
            var tris = mesh.triangles;
            DestroyImmediate(mesh);
            var n = verts.Length;
            var rect = graphic.rectTransform.rect;
            var rectOK = RectSilhouette;

            foreach (var fx in effects)
            {
                if (!fx.visible || fx.type != EffectType.DROP_SHADOW || fx.color.a <= 0) continue;
                var c = (Color32)fx.color;
                var off = new Vector3(fx.offset.x, -fx.offset.y, 0f);
                if (fx.spread == 0 || !rectOK)
                {
                    var b = _stream.Count;
                    for (var i = 0; i < n; i++) { var sv = UIVertex.simpleVert; sv.position = verts[i] + off; sv.color = c; _stream.Add(sv); }
                    for (var i = 0; i < tris.Length; i++) _indices.Add(b + tris[i]);
                }
                else
                {
                    var r = rect;
                    r.xMin -= fx.spread; r.xMax += fx.spread;
                    r.yMin -= fx.spread; r.yMax += fx.spread;
                    Quad(r.xMin + off.x, r.yMin + off.y, r.xMax + off.x, r.yMax + off.y, c);
                }
            }

            var b0 = _stream.Count;
            for (var i = 0; i < n; i++) { var sv = UIVertex.simpleVert; sv.position = verts[i]; sv.color = cols[i]; _stream.Add(sv); }
            for (var i = 0; i < tris.Length; i++) _indices.Add(b0 + tris[i]);

            foreach (var fx in effects)
            {
                if (!fx.visible || fx.type != EffectType.INNER_SHADOW || fx.color.a <= 0) continue;
                var c = (Color32)fx.color;
                float xBandL = rect.xMin + Mathf.Max(0, fx.offset.x);
                float xBandR = rect.xMax + Mathf.Min(0, fx.offset.x);
                float yBandT = rect.yMax - Mathf.Max(0, fx.offset.y);
                float yBandB = rect.yMin - Mathf.Min(0, fx.offset.y);
                if (xBandL > rect.xMin) Quad(rect.xMin, rect.yMin, xBandL, rect.yMax, c);
                if (xBandR < rect.xMax) Quad(xBandR, rect.yMin, rect.xMax, rect.yMax, c);
                float mx0 = Mathf.Max(rect.xMin, xBandL), mx1 = Mathf.Min(rect.xMax, xBandR);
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
