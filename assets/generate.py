#!/usr/bin/env python3
"""Generate pure-SVG logo, hero banners, and social previews for figma-unity-roundtrip.

Pure Python 3 standard library; no external runtime dependencies.
"""

from __future__ import annotations

import argparse
import math
import sys
from pathlib import Path

OUT_DIR = Path(__file__).resolve().parent

# Exact Apple continuous squircle path (256x256 G2 superellipse).
TILE_D = (
    "M85.605,0L170.395,0C195.044,0 207.369,0 220.636,4.195C235.122,9.467 246.533,20.878 251.805,35.364"
    "C256,48.631 256,60.956 256,85.605L256,170.395C256,195.044 256,207.369 251.805,220.636"
    "C246.533,235.122 235.122,246.533 220.636,251.805C207.369,256 195.044,256 170.395,256"
    "L85.605,256C60.956,256 48.631,256 35.364,251.805C20.878,246.533 9.467,235.122 4.195,220.636"
    "C0,207.369 0,195.044 0,170.395L0,85.605C0,60.956 0,48.631 4.195,35.364"
    "C9.467,20.878 20.878,9.467 35.364,4.195C48.631,0 60.956,0 85.605,0Z"
)

FACE_COLORS = ("#F24E1E", "#FF7262", "#A259FF", "#0ACF83", "#1ABCFE")


def wrap_svg(w: int, h: int, inner: str, label: str = "figma-unity-roundtrip") -> str:
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" '
        f'width="{w}" height="{h}" role="img" aria-label="{label}">\n'
        f"{inner}\n"
        f"</svg>\n"
    )


def hex_pt(cx: float, cy: float, r: float, deg: float) -> tuple[float, float]:
    rad = math.radians(deg)
    return (cx + r * math.cos(rad), cy + r * math.sin(rad))


def shift_line_inward(
    p0: tuple[float, float],
    p1: tuple[float, float],
    d: float,
    interior_pt: tuple[float, float],
) -> tuple[tuple[float, float], tuple[float, float]]:
    dx, dy = p1[0] - p0[0], p1[1] - p0[1]
    length = math.hypot(dx, dy)
    nx, ny = -dy / length, dx / length
    if (interior_pt[0] - p0[0]) * nx + (interior_pt[1] - p0[1]) * ny < 0:
        nx, ny = -nx, -ny
    return (p0[0] + nx * d, p0[1] + ny * d), (p1[0] + nx * d, p1[1] + ny * d)


def intersect_lines(
    a0: tuple[float, float],
    a1: tuple[float, float],
    b0: tuple[float, float],
    b1: tuple[float, float],
) -> tuple[float, float]:
    x1, y1 = a0
    x2, y2 = a1
    x3, y3 = b0
    x4, y4 = b1
    denom = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4)
    return (
        ((x1 * y2 - y1 * x2) * (x3 - x4) - (x1 - x2) * (x3 * y4 - y3 * x4)) / denom,
        ((x1 * y2 - y1 * x2) * (y3 - y4) - (y1 - y2) * (x3 * y4 - y3 * x4)) / denom,
    )


def inset_selected_edges(
    pts: list[tuple[float, float]],
    inset_dists: list[float],
) -> list[tuple[float, float]]:
    n = len(pts)
    cx = sum(p[0] for p in pts) / n
    cy = sum(p[1] for p in pts) / n
    lines = [
        shift_line_inward(pts[i], pts[(i + 1) % n], inset_dists[i], (cx, cy))
        for i in range(n)
    ]
    return [
        intersect_lines(lines[i - 1][0], lines[i - 1][1], lines[i][0], lines[i][1])
        for i in range(n)
    ]


def rounded_polygon_path(pts: list[tuple[float, float]], r: float) -> str:
    n = len(pts)
    segs = []
    for i in range(n):
        p_prev, p, p_next = pts[i - 1], pts[i], pts[(i + 1) % n]
        v1 = (p_prev[0] - p[0], p_prev[1] - p[1])
        v2 = (p_next[0] - p[0], p_next[1] - p[1])
        l1 = math.hypot(*v1)
        l2 = math.hypot(*v2)
        rr = min(r, 0.40 * min(l1, l2))
        a = (p[0] + v1[0] / l1 * rr, p[1] + v1[1] / l1 * rr)
        b = (p[0] + v2[0] / l2 * rr, p[1] + v2[1] / l2 * rr)
        segs.append((a, p, b))
    d = [f"M {segs[0][0][0]:.2f},{segs[0][0][1]:.2f}"]
    for i in range(n):
        a, p, b = segs[i]
        if i > 0:
            d.append(f"L {a[0]:.2f},{a[1]:.2f}")
        d.append(f"Q {p[0]:.2f},{p[1]:.2f} {b[0]:.2f},{b[1]:.2f}")
    d.append("Z")
    return " ".join(d)


def shift_pts(pts: list[tuple[float, float]], dx: float, dy: float) -> list[tuple[float, float]]:
    return [(x + dx, y + dy) for x, y in pts]


def iso_cube_faces(
    cx: float,
    cy: float,
    r_outer: float,
    r_hole: float,
    r_core: float,
    g_outer: float,
    g_core: float,
) -> tuple[list[list[tuple[float, float]]], list[list[tuple[float, float]]]]:
    t = hex_pt(cx, cy, r_outer, -90)
    tr = hex_pt(cx, cy, r_outer, -30)
    br = hex_pt(cx, cy, r_outer, 30)
    b = hex_pt(cx, cy, r_outer, 90)
    bl = hex_pt(cx, cy, r_outer, 150)
    tl = hex_pt(cx, cy, r_outer, 210)
    c = (cx, cy)

    ht = hex_pt(cx, cy, r_hole, -90)
    htr = hex_pt(cx, cy, r_hole, -30)
    hbr = hex_pt(cx, cy, r_hole, 30)
    hb = hex_pt(cx, cy, r_hole, 90)
    hbl = hex_pt(cx, cy, r_hole, 150)
    htl = hex_pt(cx, cy, r_hole, 210)

    top_left = inset_selected_edges([t, ht, htl, tl], [g_outer, 0.0, g_outer, 0.0])
    top_right = inset_selected_edges([t, tr, htr, ht], [0.0, g_outer, 0.0, g_outer])
    split_left = intersect_lines(hbl, hb, tl, bl)
    l_upper = inset_selected_edges([tl, htl, hbl, split_left], [g_outer, 0.0, 0.0, 0.0])

    s_ll_t0, s_ll_t1 = shift_line_inward(split_left, hb, 2.0 * g_outer, bl)
    s_ll_r0, s_ll_r1 = shift_line_inward(hb, b, g_outer, bl)
    l_lower = [
        intersect_lines(tl, bl, s_ll_t0, s_ll_t1),
        intersect_lines(s_ll_t0, s_ll_t1, s_ll_r0, s_ll_r1),
        intersect_lines(s_ll_r0, s_ll_r1, b, bl),
        bl,
    ]

    sr_t0, sr_t1 = shift_line_inward(tr, htr, g_outer, br)
    sr_b0, sr_b1 = shift_line_inward(b, hb, g_outer, br)
    r_solid = [
        intersect_lines(sr_t0, sr_t1, htr, hbr),
        intersect_lines(sr_t0, sr_t1, tr, br),
        br,
        intersect_lines(br, b, sr_b0, sr_b1),
        intersect_lines(sr_b0, sr_b1, hbr, hb),
        hbr,
    ]

    ut = hex_pt(cx, cy, r_core, -90)
    utr = hex_pt(cx, cy, r_core, -30)
    ubr = hex_pt(cx, cy, r_core, 30)
    ub = hex_pt(cx, cy, r_core, 90)
    ubl = hex_pt(cx, cy, r_core, 150)
    utl = hex_pt(cx, cy, r_core, 210)
    u_top = inset_selected_edges([c, utl, ut, utr], [g_core, 0.0, 0.0, g_core])
    u_left = inset_selected_edges([c, ub, ubl, utl], [g_core, 0.0, 0.0, g_core])
    u_right = inset_selected_edges([c, utr, ubr, ub], [g_core, 0.0, 0.0, g_core])
    return [top_left, top_right, l_upper, l_lower, r_solid], [u_top, u_left, u_right]


def build_logo() -> str:
    outer, core = iso_cube_faces(128.0, 128.0, 88.0, 40.0, 27.0, 5.0, 3.4)
    shapes = [
        f'    <path d="{rounded_polygon_path(pts, 7.0)}" fill="{col}"/>'
        for pts, col in zip(outer, FACE_COLORS)
    ]
    shapes += [
        f'    <path d="{rounded_polygon_path(pts, 3.8)}" fill="#141418"/>'
        for pts in core
    ]
    inner = (
        '  <defs>\n'
        '    <linearGradient id="bg" x1="0.15" y1="0" x2="0.85" y2="1">\n'
        '      <stop offset="0%" stop-color="#FFFFFF"/>\n'
        '      <stop offset="100%" stop-color="#EFF2F6"/>\n'
        '    </linearGradient>\n'
        f'    <clipPath id="tile"><path d="{TILE_D}"/></clipPath>\n'
        '  </defs>\n'
        f'  <path d="{TILE_D}" fill="url(#bg)"/>\n'
        '  <g clip-path="url(#tile)">\n'
        + "\n".join(shapes)
        + "\n  </g>\n"
        f'  <path d="{TILE_D}" fill="none" stroke="#CBD3DF" stroke-width="4" clip-path="url(#tile)"/>'
    )
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256" '
        'width="256" height="256" fill="none" role="img" aria-label="figma-unity-roundtrip">\n'
        f"{inner}\n"
        "</svg>\n"
    )


def build_exploded_blueprint(
    w: int,
    h: int,
    theme: str,
    *,
    grid_spacing: float,
    grid_b_min: int,
    grid_b_max: int,
    reg_inset: int,
    reg_arm: int,
    reg_sw: float,
    r_outer: float,
    r_hole: float,
    r_core: float,
    g_outer: float,
    g_core: float,
    explode_scale: float,
    axis_len: float,
    axis_sw: float,
    axis_dash: str,
    outer_fillet: float,
    core_fillet: float,
    sel_pad: float,
    sel_sw: float,
    sel_half: float,
    sel_handle_sw: float,
    bez_sw: float,
    bez_r: float,
    bez_handle_sw: float,
    bez_sq_half: float,
    bez_sq_sw: float,
    node_half: float,
    node_sw: float,
) -> str:
    is_dark = theme == "dark"
    bg = "#0D1117" if is_dark else "#FAFBFD"
    grid_c = "#1B222C" if is_dark else "#E4E9F1"
    axis_c = "#3F4B5E" if is_dark else "#B4C0D2"
    core_c = "#F5F5F7" if is_dark else "#141418"
    frame_c = "#2D3746" if is_dark else "#C7D0DC"
    node_fill = bg
    accent = "#1ABCFE"

    dx_iso = math.cos(math.radians(30))
    dy_iso = math.sin(math.radians(30))
    slope = math.tan(math.radians(30))

    grid_els = []
    for b in range(grid_b_min, grid_b_max, int(grid_spacing)):
        grid_els.append(
            f'  <line x1="0" y1="{b:.1f}" x2="{w}" y2="{b + slope * w:.1f}" stroke="{grid_c}" stroke-width="1"/>'
        )
        grid_els.append(
            f'  <line x1="0" y1="{b:.1f}" x2="{w}" y2="{b - slope * w:.1f}" stroke="{grid_c}" stroke-width="1"/>'
        )
    vstep = grid_spacing * dx_iso
    xv = 0.0
    while xv <= w + vstep:
        grid_els.append(
            f'  <line x1="{xv:.1f}" y1="0" x2="{xv:.1f}" y2="{h}" stroke="{grid_c}" stroke-width="1" stroke-opacity="0.55"/>'
        )
        xv += vstep

    reg = [
        f'  <path d="M{rx - reg_arm},{ry} L{rx + reg_arm},{ry} M{rx},{ry - reg_arm} L{rx},{ry + reg_arm}" '
        f'stroke="{frame_c}" stroke-width="{reg_sw}"/>'
        for rx, ry in [
            (reg_inset, reg_inset),
            (w - reg_inset, reg_inset),
            (reg_inset, h - reg_inset),
            (w - reg_inset, h - reg_inset),
        ]
    ]

    def make_exploded(cx: float, cy: float) -> tuple[list[list[tuple[float, float]]], list[list[tuple[float, float]]]]:
        outer, cores = iso_cube_faces(cx, cy, r_outer, r_hole, r_core, g_outer, g_core)
        top_left, top_right, l_upper, l_lower, r_solid = outer
        sf = explode_scale
        return (
            [
                shift_pts(top_left, -28 * sf * dx_iso, -28 * sf * dy_iso - 14 * sf),
                shift_pts(top_right, 8 * sf * dx_iso, -12 * sf * dy_iso),
                shift_pts(l_upper, -40 * sf * dx_iso, -10 * sf * dy_iso),
                shift_pts(l_lower, -30 * sf * dx_iso, 28 * sf * dy_iso),
                shift_pts(r_solid, 14 * sf * dx_iso, 8 * sf * dy_iso),
            ],
            cores,
        )

    f0, _ = make_exploded(0.0, 0.0)
    pts0 = [pt for poly in f0 for pt in poly]
    cx = w * 0.5 - (min(p[0] for p in pts0) + max(p[0] for p in pts0)) * 0.5
    cy = h * 0.5 - (min(p[1] for p in pts0) + max(p[1] for p in pts0)) * 0.5
    faces, cores = make_exploded(cx, cy)
    top_left_exp, _top_right_exp, l_upper_exp, l_lower_exp, _r_solid_exp = faces

    axes = [
        f'  <line x1="{cx:.1f}" y1="{cy:.1f}" x2="{hex_pt(cx, cy, axis_len, deg)[0]:.1f}" '
        f'y2="{hex_pt(cx, cy, axis_len, deg)[1]:.1f}" stroke="{axis_c}" stroke-width="{axis_sw}" '
        f'stroke-dasharray="{axis_dash}"/>'
        for deg in (-90, -30, 30, 90, 150, 210)
    ]

    face_els = [
        f'  <path d="{rounded_polygon_path(pts, outer_fillet)}" fill="{col}"/>'
        for pts, col in zip(faces, FACE_COLORS)
    ]
    core_els = [
        f'  <path d="{rounded_polygon_path(pts, core_fillet)}" fill="{core_c}"/>'
        for pts in cores
    ]

    xs = [p[0] for p in top_left_exp]
    ys = [p[1] for p in top_left_exp]
    x0, y0, x1, y1 = min(xs), min(ys), max(xs), max(ys)
    figma_overlay = [
        f'  <rect x="{x0 - sel_pad:.1f}" y="{y0 - sel_pad:.1f}" '
        f'width="{x1 - x0 + 2 * sel_pad:.1f}" height="{y1 - y0 + 2 * sel_pad:.1f}" '
        f'fill="none" stroke="{accent}" stroke-width="{sel_sw}" stroke-opacity="0.78"/>'
    ]
    for vx, vy in [
        (x0 - sel_pad, y0 - sel_pad),
        (x1 + sel_pad, y0 - sel_pad),
        (x0 - sel_pad, y1 + sel_pad),
        (x1 + sel_pad, y1 + sel_pad),
    ]:
        figma_overlay.append(
            f'  <rect x="{vx - sel_half:.1f}" y="{vy - sel_half:.1f}" '
            f'width="{2 * sel_half:.1f}" height="{2 * sel_half:.1f}" '
            f'fill="{node_fill}" stroke="{accent}" stroke-width="{sel_handle_sw}"/>'
        )

    p_bez = l_upper_exp[0]
    h1 = (p_bez[0] - 48 * explode_scale * dx_iso, p_bez[1] - 48 * explode_scale * dy_iso)
    h2 = (p_bez[0], p_bez[1] + 58 * explode_scale)
    figma_overlay += [
        f'  <line x1="{h1[0]:.1f}" y1="{h1[1]:.1f}" x2="{p_bez[0]:.1f}" y2="{p_bez[1]:.1f}" stroke="{accent}" stroke-width="{bez_sw}"/>',
        f'  <line x1="{h2[0]:.1f}" y1="{h2[1]:.1f}" x2="{p_bez[0]:.1f}" y2="{p_bez[1]:.1f}" stroke="{accent}" stroke-width="{bez_sw}"/>',
        f'  <circle cx="{h1[0]:.1f}" cy="{h1[1]:.1f}" r="{bez_r}" fill="{node_fill}" stroke="{accent}" stroke-width="{bez_handle_sw}"/>',
        f'  <circle cx="{h2[0]:.1f}" cy="{h2[1]:.1f}" r="{bez_r}" fill="{node_fill}" stroke="{accent}" stroke-width="{bez_handle_sw}"/>',
        f'  <rect x="{p_bez[0] - bez_sq_half:.1f}" y="{p_bez[1] - bez_sq_half:.1f}" '
        f'width="{2 * bez_sq_half:.1f}" height="{2 * bez_sq_half:.1f}" '
        f'fill="{accent}" stroke="{node_fill}" stroke-width="{bez_sq_sw}"/>',
    ]
    for vx, vy in l_lower_exp:
        figma_overlay.append(
            f'  <rect x="{vx - node_half:.1f}" y="{vy - node_half:.1f}" '
            f'width="{2 * node_half:.1f}" height="{2 * node_half:.1f}" '
            f'fill="{node_fill}" stroke="#0ACF83" stroke-width="{node_sw}"/>'
        )

    inner = (
        f'  <rect width="{w}" height="{h}" fill="{bg}"/>\n'
        + "\n".join(grid_els)
        + "\n"
        + "\n".join(reg)
        + "\n"
        + "\n".join(axes)
        + "\n"
        + "\n".join(face_els)
        + "\n"
        + "\n".join(core_els)
        + "\n"
        + "\n".join(figma_overlay)
    )
    return wrap_svg(w, h, inner)


def build_hero(theme: str) -> str:
    sf = 112.0 / 205.0
    return build_exploded_blueprint(
        880,
        336,
        theme,
        grid_spacing=44.0,
        grid_b_min=-600,
        grid_b_max=1200,
        reg_inset=24,
        reg_arm=7,
        reg_sw=1.2,
        r_outer=112.0,
        r_hole=51.0,
        r_core=33.5,
        g_outer=5.8,
        g_core=3.9,
        explode_scale=sf,
        axis_len=185,
        axis_sw=1.1,
        axis_dash="4,5",
        outer_fillet=14.5 * sf,
        core_fillet=7.8 * sf,
        sel_pad=5.0,
        sel_sw=1.3,
        sel_half=2.8,
        sel_handle_sw=1.4,
        bez_sw=1.3,
        bez_r=3.2,
        bez_handle_sw=1.4,
        bez_sq_half=3.0,
        bez_sq_sw=1.1,
        node_half=2.3,
        node_sw=1.3,
    )


def build_og(theme: str) -> str:
    return build_exploded_blueprint(
        1280,
        640,
        theme,
        grid_spacing=64.0,
        grid_b_min=-900,
        grid_b_max=1800,
        reg_inset=34,
        reg_arm=10,
        reg_sw=1.5,
        r_outer=205.0,
        r_hole=93.0,
        r_core=61.0,
        g_outer=10.5,
        g_core=7.0,
        explode_scale=1.0,
        axis_len=340,
        axis_sw=1.3,
        axis_dash="5,6",
        outer_fillet=14.5,
        core_fillet=7.8,
        sel_pad=8.0,
        sel_sw=1.6,
        sel_half=4.2,
        sel_handle_sw=1.9,
        bez_sw=1.7,
        bez_r=4.8,
        bez_handle_sw=1.9,
        bez_sq_half=4.6,
        bez_sq_sw=1.5,
        node_half=3.6,
        node_sw=1.8,
    )


def render_all() -> dict[str, str]:
    return {
        "logo.svg": build_logo(),
        "hero-dark.svg": build_hero("dark"),
        "hero-light.svg": build_hero("light"),
        "og-dark.svg": build_og("dark"),
        "og-light.svg": build_og("light"),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--check",
        action="store_true",
        help="Verify on-disk SVGs match generated output byte-for-byte.",
    )
    args = parser.parse_args(argv)

    assets = render_all()
    if args.check:
        ok = True
        for name, content in assets.items():
            path = OUT_DIR / name
            if not path.exists():
                print(f"MISSING {name}", file=sys.stderr)
                ok = False
            elif path.read_text(encoding="utf-8") != content:
                print(f"DIFF {name}", file=sys.stderr)
                ok = False
            else:
                print(f"OK {name} ({len(content.encode('utf-8'))} B)")
        return 0 if ok else 1

    for name, content in assets.items():
        path = OUT_DIR / name
        path.write_text(content, encoding="utf-8")
        print(f"WROTE {name} ({len(content.encode('utf-8'))} B)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
