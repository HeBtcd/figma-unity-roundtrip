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
        readonly List<UIVertex> _stream = new List<UIVertex>();
        readonly List<int> _indices = new List<int>();
        bool _active;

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
            if (!_active) return;
            vh.Clear();
            if (_indices.Count > 0) vh.AddUIVertexStream(_stream, _indices);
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
                h = h * 31 + vh.currentIndexCount;
                var vert = new UIVertex();
                for (var i = 0; i < vh.currentVertCount; i++)
                {
                    vh.PopulateUIVertex(ref vert, i);
                    h = h * 31 + vert.position.GetHashCode();
                }
                var tex = graphic != null ? graphic.mainTexture : null;
                h = h * 31 + (tex == null ? 0 : tex.GetHashCode());
                if (fillPaints.layers != null)
                    foreach (var p in fillPaints.layers) h = h * 31 + FigmaPaints.PaintHash(p);
                return h;
            }
        }

        void Rebuild(VertexHelper vh, int key)
        {
            _key = key;
            _stream.Clear();
            _indices.Clear();
            _active = false;
            using (var e = Unsupported().GetEnumerator()) if (e.MoveNext()) return;

            var kept = FigmaPaints.Kept(fillPaints.layers);
            var n = vh.currentVertCount;
            if (n == 0) return;

            var mesh = new Mesh();
            vh.FillMesh(mesh);
            var tris = mesh.triangles;
            DestroyImmediate(mesh);

            var gverts = new List<GradientVertex>(n);
            var vert = new UIVertex();
            for (var i = 0; i < n; i++)
            {
                vh.PopulateUIVertex(ref vert, i);
                gverts.Add(ToGradientVertex(vert));
            }
            var gtris = new List<int>(tris);

            var rect = graphic.rectTransform.rect;
            var w = rect.width;
            var h = rect.height;
            foreach (var p in kept)
            {
                if (p.type != FigmaPaintType.GRADIENT_LINEAR || p.gradientStops == null || p.gradientStops.Count <= 2) continue;
                var stops = new List<float>(p.gradientStops.Count);
                foreach (var s in p.gradientStops) stops.Add(s.position);
                var affine = p.gradientTransform;
                FigmaGradientMesh.SplitTriangles(gverts, gtris, stops, gv =>
                {
                    var uv = new Vector2(w != 0 ? (gv.X - rect.xMin) / w : 0f, h != 0 ? (rect.yMax - gv.Y) / h : 0f);
                    return affine.Apply(uv).x;
                });
            }

            foreach (var gv in gverts)
            {
                var uv = new Vector2(w != 0 ? (gv.X - rect.xMin) / w : 0f, h != 0 ? (rect.yMax - gv.Y) / h : 0f);
                var col = (Color32)FigmaPaints.Composite(kept, uv);
                _stream.Add(ToUiVertex(gv, col));
            }
            _indices.AddRange(gtris);
            _active = true;
        }

        static GradientVertex ToGradientVertex(UIVertex v) => new GradientVertex
        {
            X = v.position.x, Y = v.position.y, Z = v.position.z,
            Nx = v.normal.x, Ny = v.normal.y, Nz = v.normal.z,
            Tx = v.tangent.x, Ty = v.tangent.y, Tz = v.tangent.z, Tw = v.tangent.w,
            U0x = v.uv0.x, U0y = v.uv0.y,
            U1x = v.uv1.x, U1y = v.uv1.y,
            U2x = v.uv2.x, U2y = v.uv2.y,
            U3x = v.uv3.x, U3y = v.uv3.y,
            R = v.color.r, G = v.color.g, B = v.color.b, A = v.color.a,
        };

        static UIVertex ToUiVertex(GradientVertex g, Color32 color) => new UIVertex
        {
            position = new Vector3(g.X, g.Y, g.Z),
            normal = new Vector3(g.Nx, g.Ny, g.Nz),
            tangent = new Vector4(g.Tx, g.Ty, g.Tz, g.Tw),
            uv0 = new Vector4(g.U0x, g.U0y, 0f, 0f),
            uv1 = new Vector4(g.U1x, g.U1y, 0f, 0f),
            uv2 = new Vector4(g.U2x, g.U2y, 0f, 0f),
            uv3 = new Vector4(g.U3x, g.U3y, 0f, 0f),
            color = color,
        };
    }
}
