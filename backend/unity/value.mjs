const AUTORESIZE = new Set(['NONE', 'HEIGHT', 'TRUNCATE', 'WIDTH_AND_HEIGHT']);
const H_ALIGN = new Set(['LEFT', 'CENTER', 'RIGHT', 'JUSTIFIED']);
const V_ALIGN = new Set(['TOP', 'CENTER', 'BOTTOM']);

const isObj = v => v != null && typeof v === 'object' && !Array.isArray(v);
const num = (v, d = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : d);

const runsOf = ctx => {
  const ids = ctx?.cells?.get('textData.characterStyleIDs');
  const table = ctx?.cells?.get('textData.styleOverrideTable');
  if (Array.isArray(ids) && ids.length && isObj(table)) {
    const runs = [];
    for (let i = 0; i < ids.length; i++) {
      const last = runs[runs.length - 1];
      if (last && last.id === ids[i]) last.end = i + 1;
      else runs.push({ start: i, end: i + 1, id: ids[i], style: table[`${ids[i]}`] ?? table[ids[i]] });
    }
    return runs;
  }
  const segs = ctx?.cells?.get('styledTextSegments');
  if (Array.isArray(segs) && segs.length) {
    return segs.filter(s => typeof s?.start === 'number' && typeof s?.end === 'number' && s.end > s.start)
      .sort((a, b) => a.start - b.start)
      .map(s => {
        const style = isObj(s.style) ? { ...s.style } : {};
        // TMP uses the resolved paints. A Figma style reference is metadata, not a TMP tag.
        if (typeof style.fillStyleId === 'string' && Array.isArray(style.fillPaints ?? style.fills))
          delete style.fillStyleId;
        return { start: s.start, end: s.end, style };
      });
  }
  return null;
};

const miss = what => ({ missing: what });

const passthroughEnum = field => value =>
  value === undefined ? miss(`${field} undefined`) : { v: value };

const matrix = cells => Object.fromEntries(['m00', 'm01', 'm10', 'm11']
  .map(k => [k, num(cells?.get(`transform.${k}`), k === 'm00' || k === 'm11' ? 1 : 0)]));

const paintsOf = (value, ctx) => {
  if (!Array.isArray(value)) return { v: { layers: [] } };
  const layers = value.map(p => {
    if (!isObj(p)) return p;
    const hash = p.image?.hash ?? p.imageHash;
    if (p.type === 'IMAGE' && hash && typeof ctx?.image === 'function')
      return { ...p, sprite: ctx.image(hash) ?? null };
    return p;
  });
  return { v: { layers } };
};

const SAY = {
  'ref.component': (_, ctx) => ctx.asset ? { v: ctx.asset } : miss(ctx.component),
  'font.name': (value, ctx) => {
    const key = `font:${value?.family ?? ''}/${value?.style ?? ''}`;
    const v = ctx.font(key);
    return v ? { v } : miss(key);
  },
  rotation: (_, ctx) => ({ v: matrix(ctx.cells) }),
  paints: paintsOf,
  string: value => ({ v: `${value ?? ''}` }),
  'text.figma': (value, ctx) => ({
    v: { characters: `${value ?? ''}`, runs: runsOf(ctx) ?? [] },
  }),
  autoresize: passthroughEnum('textAutoResize'),
  'align.h': passthroughEnum('textAlignHorizontal'),
  'align.v': passthroughEnum('textAlignVertical'),
};

export const valueOf = (kind, value, ctx) => (SAY[kind] ?? (v => ({ v })))(value, ctx);
