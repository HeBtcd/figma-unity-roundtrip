using System;
using System.Collections.Generic;
using UnityEngine;
using UnityEngine.UI;

namespace F2U
{
    [AddComponentMenu("UI/Effects/Figma Fill")]
    [DisallowMultipleComponent]
    public class FigmaFill : BaseMeshEffect, IFigmaMirror
    {
        public FigmaPaintList fillPaints;

        int _key;
        Color32[] _cols = new Color32[0];

        public IEnumerable<string> Unsupported()
        {
            var kept = FigmaPaints.Kept(fillPaints.layers);
            for (var i = 0; i < kept.Count; i++)
            {
                var p = kept[i];
                if (p.type != FigmaPaintType.SOLID && p.type != FigmaPaintType.GRADIENT_LINEAR)
                    yield return $"fillPaints[{i}].type {p.type}";
                if (p.blendMode != FigmaBlendMode.NORMAL && p.blendMode != FigmaBlendMode.PASS_THROUGH)
                    yield return $"fillPaints[{i}].blendMode {p.blendMode}";
                if (p.type != FigmaPaintType.SOLID && (p.gradientStops == null || p.gradientStops.Count == 0))
                    yield return $"fillPaints[{i}].gradientStops empty";
            }
            if (graphic != null && graphic.mainTexture != null && graphic.mainTexture != Texture2D.whiteTexture)
                yield return $"{graphic.GetType().Name} is textured";
        }

        public override void ModifyMesh(VertexHelper vh)
        {
            if (!IsActive() || fillPaints.layers == null || fillPaints.layers.Count == 0) return;
            var key = Fingerprint(vh);
            if (key != _key) Rebuild(vh, key);
            var vert = new UIVertex();
            for (var i = 0; i < vh.currentVertCount && i < _cols.Length; i++)
            {
                vh.PopulateUIVertex(ref vert, i);
                vert.color = _cols[i];
                vh.SetUIVertex(vert, i);
            }
        }

        int Fingerprint(VertexHelper vh)
        {
            unchecked
            {
                var rect = graphic.rectTransform.rect;
                var h = rect.xMin.GetHashCode() * 31 + rect.yMin.GetHashCode();
                h = h * 31 + rect.width.GetHashCode();
                h = h * 31 + rect.height.GetHashCode();
                h = h * 31 + vh.currentVertCount;
                var vert = new UIVertex();
                for (var i = 0; i < vh.currentVertCount; i++)
                {
                    vh.PopulateUIVertex(ref vert, i);
                    h = h * 31 + vert.position.GetHashCode();
                }
                var tex = graphic != null ? graphic.mainTexture : null;
                h = h * 31 + (tex == null ? 0 : tex.GetHashCode());
                foreach (var p in fillPaints.layers)
                {
                    h = h * 31 + (int)p.type;
                    h = h * 31 + p.color.GetHashCode();
                    h = h * 31 + p.opacity.GetHashCode();
                    h = h * 31 + p.visible.GetHashCode();
                    h = h * 31 + (int)p.blendMode;
                    if (p.gradientStops != null)
                        foreach (var s in p.gradientStops)
                            h = h * 31 + s.position.GetHashCode() * 31 + s.color.GetHashCode();
                    h = h * 31 + p.gradientTransform.m00.GetHashCode();
                    h = h * 31 + p.gradientTransform.m01.GetHashCode();
                    h = h * 31 + p.gradientTransform.m02.GetHashCode();
                    h = h * 31 + p.gradientTransform.m10.GetHashCode();
                    h = h * 31 + p.gradientTransform.m11.GetHashCode();
                    h = h * 31 + p.gradientTransform.m12.GetHashCode();
                }
                return h;
            }
        }

        void Rebuild(VertexHelper vh, int key)
        {
            _key = key;
            _cols = new Color32[vh.currentVertCount];
            var vert = new UIVertex();
            for (var i = 0; i < _cols.Length; i++)
            {
                vh.PopulateUIVertex(ref vert, i);
                _cols[i] = vert.color;
            }
            using (var e = Unsupported().GetEnumerator()) if (e.MoveNext()) return;

            var kept = FigmaPaints.Kept(fillPaints.layers);
            var rect = graphic.rectTransform.rect;
            var w = rect.width;
            var h = rect.height;
            for (var i = 0; i < vh.currentVertCount; i++)
            {
                vh.PopulateUIVertex(ref vert, i);
                var uv = new Vector2(w != 0 ? (vert.position.x - rect.xMin) / w : 0f,
                                     h != 0 ? (rect.yMax - vert.position.y) / h : 0f);
                _cols[i] = FigmaPaints.Composite(kept, uv);
            }
        }
    }
}
