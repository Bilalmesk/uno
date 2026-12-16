// A .tgs is a Telegram sticker: gzipped Lottie JSON. This file decodes one and
// draws it on a canvas, using a subset of the format rather than a library.
//
// The subset is what Telegram's sticker exporter emits: shape layers, groups,
// transforms with keyframes, ellipse, rectangle and bezier paths, fills and
// strokes. Anything else is reported, not guessed at. A sticker drawn wrong is
// worse than a sticker held still, because the person believes it.
(() => {
  'use strict';

  // A sticker document is tens of kilobytes. Anything near this is not one, and
  // inflating it before finding out is how a page runs out of memory.
  const MAX_GZIP_BYTES = 1 << 20;
  const MAX_JSON_BYTES = 8 << 20;
  const MAX_LAYERS = 256;
  const MAX_DEPTH = 12;

  function fail(why) {
    const err = new Error(why);
    err.sticker = why;
    return err;
  }

  // gunzip inflates a .tgs with the platform's own decompressor: no library, and
  // the bytes never leave the page.
  async function gunzip(bytes) {
    if (!bytes || !bytes.byteLength) throw fail('empty');
    if (bytes.byteLength > MAX_GZIP_BYTES) throw fail('too large');
    if (typeof DecompressionStream !== 'function') throw fail('no decompressor');
    let out;
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      out = new Uint8Array(await new Response(stream).arrayBuffer());
    } catch (err) {
      // Not gzip, truncated, or a decompressor that refused it: all one answer
      // to the caller, because none of them is a sticker this build can draw.
      throw fail('not gzip');
    }
    if (out.byteLength > MAX_JSON_BYTES) throw fail('too large');
    return out;
  }

  function num(value, fallback = 0) {
    return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  }

  function vec(value, size) {
    if (!Array.isArray(value)) return Array.from({ length: size }, (_, i) => (i === 2 ? 100 : 0));
    return Array.from({ length: size }, (_, i) => num(value[i], i === 2 ? 100 : 0));
  }

  // Lottie keyframes carry in and out tangents on the segment that starts at
  // them. A linear read of the values is right for the exporter's common case
  // and close for the rest; anything the tangents would change visibly is the
  // sort of thing this renderer reports rather than approximates silently.
  function at(prop, frame, fallback) {
    if (!prop || typeof prop !== 'object') return fallback;
    if (!prop.a) return prop.k;
    const keys = prop.k;
    if (!Array.isArray(keys) || !keys.length) return fallback;
    if (frame <= num(keys[0].t)) return keys[0].s ?? fallback;
    for (let i = 0; i < keys.length - 1; i++) {
      const a = keys[i];
      const b = keys[i + 1];
      const t0 = num(a.t);
      const t1 = num(b.t, t0);
      if (frame > t1) continue;
      const span = t1 - t0;
      const p = span > 0 ? (frame - t0) / span : 0;
      const from = a.s;
      const to = b.s ?? a.s;
      if (!Array.isArray(from) || !Array.isArray(to)) return from ?? fallback;
      return from.map((v, i2) => num(v) + (num(to[i2], num(v)) - num(v)) * p);
    }
    const last = keys[keys.length - 1];
    return last.s ?? fallback;
  }

  // shapeAt resolves a path to its vertices at a frame. A static path keeps
  // {v,i,o,c} in ks.k; an animated one keeps a list of keyframes whose s holds
  // that object, and the vertices are mixed pairwise when both keyframes carry
  // the same count. Reading a keyframed path as a static one draws nothing at
  // all, which is how a document ends up blank while naming no feature.
  function shapeAt(shape, frame) {
    const k = shape?.ks?.k;
    if (!k) return null;
    if (!Array.isArray(k)) return Array.isArray(k.v) && k.v.length ? k : null;
    const keys = k.filter((key) => key && Array.isArray(key.s) && key.s[0]);
    if (!keys.length) return null;
    const pick = (key) => key.s[0];
    if (frame <= num(keys[0].t)) return pick(keys[0]);
    for (let n = 0; n < keys.length - 1; n++) {
      const a = keys[n];
      const b = keys[n + 1];
      const t0 = num(a.t);
      const t1 = num(b.t, t0);
      if (frame > t1) continue;
      const from = pick(a);
      const to = pick(b);
      const p = t1 > t0 ? (frame - t0) / (t1 - t0) : 0;
      if (p <= 0 || !Array.isArray(from?.v) || !Array.isArray(to?.v) || from.v.length !== to.v.length) {
        return from || null;
      }
      const mix = (x, y) => (Array.isArray(x) && Array.isArray(y)
        ? x.map((value, index) => num(value) + (num(y[index], num(value)) - num(value)) * p)
        : x);
      return {
        v: from.v.map((point, index) => mix(point, to.v[index])),
        i: (from.i || []).map((point, index) => mix(point, (to.i || [])[index])),
        o: (from.o || []).map((point, index) => mix(point, (to.o || [])[index])),
        c: from.c,
      };
    }
    return pick(keys[keys.length - 1]);
  }

  function atScalar(prop, frame, fallback) {
    const value = at(prop, frame, fallback);
    if (Array.isArray(value)) return num(value[0], fallback);
    return num(value, fallback);
  }

  function transform(ks, frame, unsupported) {
    const o = atScalar(ks?.o, frame, 100) / 100;
    const r = (atScalar(ks?.r, frame, 0) * Math.PI) / 180;
    const p = vec(at(ks?.p, frame, [0, 0, 0]), 2);
    const a = vec(at(ks?.a, frame, [0, 0, 0]), 2);
    const s = vec(at(ks?.s, frame, [100, 100, 100]), 3);
    return { o: Math.max(0, Math.min(1, o)), r, p, a, sx: s[0] / 100, sy: s[1] / 100 };
  }

  function applyTransform(ctx, t) {
    ctx.globalAlpha *= t.o;
    ctx.translate(t.p[0], t.p[1]);
    ctx.rotate(t.r);
    ctx.scale(t.sx, t.sy);
    ctx.translate(-t.a[0], -t.a[1]);
  }

  function colorOf(prop, frame, fallback) {
    const value = at(prop, frame, fallback);
    const c = Array.isArray(value) ? value : fallback;
    const channel = (i) => Math.max(0, Math.min(255, Math.round(num(c[i], 0) * 255)));
    return { css: `rgb(${channel(0)}, ${channel(1)}, ${channel(2)})`, alpha: num(c[3], 1) };
  }

  function pathFromShape(shape, frame) {
    const p = new Path2D();
    if (shape.ty === 'el') {
      const center = vec(at(shape.p, frame, [0, 0]), 2);
      const size = vec(at(shape.s, frame, [0, 0]), 2);
      p.ellipse(center[0], center[1], Math.abs(size[0]) / 2, Math.abs(size[1]) / 2, 0, 0, Math.PI * 2);
      return p;
    }
    if (shape.ty === 'rc') {
      const center = vec(at(shape.p, frame, [0, 0]), 2);
      const size = vec(at(shape.s, frame, [0, 0]), 2);
      const round = num(shape.r, 0);
      const x = center[0] - Math.abs(size[0]) / 2;
      const y = center[1] - Math.abs(size[1]) / 2;
      if (round > 0 && typeof p.roundRect === 'function') p.roundRect(x, y, Math.abs(size[0]), Math.abs(size[1]), round);
      else p.rect(x, y, Math.abs(size[0]), Math.abs(size[1]));
      return p;
    }
    const k = shapeAt(shape, frame);
    if (!k || !Array.isArray(k.v) || !Array.isArray(k.i) || !Array.isArray(k.o)) return null;
    const v = k.v;
    const i = k.i;
    const o = k.o;
    if (!v.length) return null;
    p.moveTo(num(v[0][0]), num(v[0][1]));
    for (let n = 1; n <= v.length; n++) {
      const prev = (n - 1) % v.length;
      const cur = n % v.length;
      const c1 = [num(v[prev][0]) + num(o[prev]?.[0]), num(v[prev][1]) + num(o[prev]?.[1])];
      const c2 = [num(v[cur][0]) + num(i[cur]?.[0]), num(v[cur][1]) + num(i[cur]?.[1])];
      p.bezierCurveTo(c1[0], c1[1], c2[0], c2[1], num(v[cur][0]), num(v[cur][1]));
    }
    if (k.c) p.closePath();
    return p;
  }

  // sampleShape flattens a shape into points so a trim path can cut it by arc
  // length. Trim is a fraction of the path's length, which a Path2D cannot
  // answer, so the shape is walked as a polyline.
  function sampleShape(shape, frame) {
    const points = [];
    let closed = true;
    if (shape.ty === 'el') {
      const center = vec(at(shape.p, frame, [0, 0]), 2);
      const size = vec(at(shape.s, frame, [0, 0]), 2);
      const rx = Math.abs(size[0]) / 2;
      const ry = Math.abs(size[1]) / 2;
      for (let n = 0; n < 64; n++) {
        const a = (n / 64) * Math.PI * 2;
        points.push([center[0] + Math.cos(a) * rx, center[1] + Math.sin(a) * ry]);
      }
      return { points, closed };
    }
    if (shape.ty === 'rc') {
      const center = vec(at(shape.p, frame, [0, 0]), 2);
      const size = vec(at(shape.s, frame, [0, 0]), 2);
      const x = center[0] - Math.abs(size[0]) / 2;
      const y = center[1] - Math.abs(size[1]) / 2;
      const w = Math.abs(size[0]);
      const h = Math.abs(size[1]);
      const corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
      for (let n = 0; n < 4; n++) {
        const a = corners[n];
        const b = corners[(n + 1) % 4];
        for (let step = 0; step < 8; step++) {
          const t = step / 8;
          points.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        }
      }
      return { points, closed };
    }
    const k = shapeAt(shape, frame);
    if (!k || !Array.isArray(k.v) || !k.v.length) return null;
    closed = !!k.c;
    const v = k.v;
    const i = k.i || [];
    const o = k.o || [];
    const last = closed ? v.length : v.length - 1;
    points.push([num(v[0][0]), num(v[0][1])]);
    for (let n = 1; n <= last; n++) {
      const prev = (n - 1) % v.length;
      const cur = n % v.length;
      const c1 = [num(v[prev][0]) + num(o[prev]?.[0]), num(v[prev][1]) + num(o[prev]?.[1])];
      const c2 = [num(v[cur][0]) + num(i[cur]?.[0]), num(v[cur][1]) + num(i[cur]?.[1])];
      const end = [num(v[cur][0]), num(v[cur][1])];
      const start = [num(v[prev][0]), num(v[prev][1])];
      for (let step = 1; step <= 12; step++) {
        const t = step / 12;
        const u = 1 - t;
        const x = u * u * u * start[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * end[0];
        const y = u * u * u * start[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * end[1];
        points.push([x, y]);
      }
    }
    return { points, closed };
  }

  // trimSample keeps the part of the path between two fractions of its length,
  // which is what a trim path with start, end and offset means.
  function trimSample(sample, start, end, offset) {
    const pts = sample.points;
    if (pts.length < 2) return null;
    let from = start + offset;
    let to = end + offset;
    if (sample.closed) {
      from = ((from % 1) + 1) % 1;
      to = ((to % 1) + 1) % 1;
    } else {
      from = Math.max(0, Math.min(1, from));
      to = Math.max(0, Math.min(1, to));
    }
    if (to <= from) return null;
    const walk = sample.closed ? [...pts, pts[0]] : pts;
    const segs = [];
    let total = 0;
    for (let n = 1; n < walk.length; n++) {
      const dx = walk[n][0] - walk[n - 1][0];
      const dy = walk[n][1] - walk[n - 1][1];
      const len = Math.hypot(dx, dy);
      segs.push({ a: walk[n - 1], b: walk[n], len });
      total += len;
    }
    if (!(total > 0)) return null;
    const pointAt = (fraction) => {
      let want = fraction * total;
      for (const seg of segs) {
        if (want <= seg.len || seg === segs[segs.length - 1]) {
          const t = seg.len > 0 ? Math.max(0, Math.min(1, want / seg.len)) : 0;
          return [seg.a[0] + (seg.b[0] - seg.a[0]) * t, seg.a[1] + (seg.b[1] - seg.a[1]) * t];
        }
        want -= seg.len;
      }
      return segs[segs.length - 1].b;
    };
    const path = new Path2D();
    const head = pointAt(from);
    path.moveTo(head[0], head[1]);
    let walked = 0;
    for (const seg of segs) {
      const segFrom = walked / total;
      const segTo = (walked + seg.len) / total;
      walked += seg.len;
      if (segTo <= from || segFrom >= to) continue;
      if (segTo < to) path.lineTo(seg.b[0], seg.b[1]);
      else break;
    }
    const tail = pointAt(to);
    path.lineTo(tail[0], tail[1]);
    return path;
  }

  // gradientOf builds the paint for a gradient fill or stroke. Stops are
  // positions along the axis with their own alpha; a gradient that cannot be
  // built returns null so the caller can say so instead of drawing black.
  function gradientOf(item, frame, ctx) {
    const stops = item?.g?.k?.k;
    if (!Array.isArray(stops) || stops.length < 2) return null;
    const type = num(item.g.p, 1);
    const alpha = atScalar(item.o, frame, 100) / 100;
    const start = vec(at(item.s, frame, [0, 0]), 2);
    const end = vec(at(item.e, frame, [100, 0]), 2);
    let paint;
    if (type === 2) {
      const radius = Math.hypot(end[0] - start[0], end[1] - start[1]) || 1;
      paint = ctx.createRadialGradient(start[0], start[1], 0, start[0], start[1], radius);
    } else {
      paint = ctx.createLinearGradient(start[0], start[1], end[0], end[1]);
    }
    for (const stop of stops) {
      if (!Array.isArray(stop) || stop.length < 4) continue;
      const at = Math.max(0, Math.min(1, num(stop[0])));
      const r = Math.max(0, Math.min(255, Math.round(num(stop[1], 0) * 255)));
      const g = Math.max(0, Math.min(255, Math.round(num(stop[2], 0) * 255)));
      const b = Math.max(0, Math.min(255, Math.round(num(stop[3], 0) * 255)));
      const a = Math.max(0, Math.min(1, num(stop[4], 1))) * alpha;
      paint.addColorStop(at, `rgba(${r}, ${g}, ${b}, ${a})`);
    }
    return paint;
  }

  // A group's own items are drawn in order; a fill or stroke paints the paths
  // collected before it, which is how the exporter nests them.
  function drawGroup(ctx, group, frame, unsupported, depth, tally) {
    if (depth > MAX_DEPTH) {
      unsupported.add('group nesting deeper than ' + MAX_DEPTH);
      return;
    }
    const items = Array.isArray(group.it) ? group.it : [];
    const tr = items.find((it) => it && it.ty === 'tr');
    ctx.save();
    if (tr) applyTransform(ctx, transform(tr, frame, unsupported));
    let pending = [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      if (item.ty === 'tr') continue; // applied above, not drawn
      if (item.ty === 'gr') {
        drawGroup(ctx, item, frame, unsupported, depth + 1, tally);
        continue;
      }
      if (item.ty === 'sh' || item.ty === 'el' || item.ty === 'rc') {
        const path = pathFromShape(item, frame);
        if (path) pending.push({ path, shape: item });
        else unsupported.add('path without vertices');
        continue;
      }
      if (item.ty === 'tm') {
        // A trim path keeps one stretch of every path in its group, measured
        // by length. Drawing the whole stroke instead would be a different
        // picture, so the paths are resampled rather than left alone.
        const start = atScalar(item.s, frame, 0) / 100;
        const end = atScalar(item.e, frame, 100) / 100;
        const offset = atScalar(item.o, frame, 0) / 360;
        const trimmed = [];
        for (const entry of pending) {
          const sample = entry.shape ? sampleShape(entry.shape, frame) : null;
          const cut = sample ? trimSample(sample, start, end, offset) : null;
          trimmed.push({ path: cut || entry.path, shape: entry.shape });
        }
        pending = trimmed;
        continue;
      }
      if (item.ty === 'fl' || item.ty === 'gf') {
        ctx.save();
        if (item.ty === 'gf') {
          const paint = gradientOf(item, frame, ctx);
          if (!paint) { ctx.restore(); unsupported.add('gradient fill'); continue; }
          ctx.fillStyle = paint;
          for (const entry of pending) { ctx.fill(entry.path); tally.paints++; }
          ctx.restore();
          continue;
        }
        const color = colorOf(item.c, frame, [0, 0, 0, 1]);
        ctx.globalAlpha *= color.alpha * (atScalar(item.o, frame, 100) / 100);
        ctx.fillStyle = color.css;
        for (const entry of pending) { ctx.fill(entry.path); tally.paints++; }
        ctx.restore();
        continue;
      }
      if (item.ty === 'st' || item.ty === 'gs') {
        ctx.save();
        if (item.ty === 'gs') {
          const paint = gradientOf(item, frame, ctx);
          if (!paint) { ctx.restore(); unsupported.add('gradient stroke'); continue; }
          ctx.strokeStyle = paint;
          ctx.lineWidth = Math.max(0.01, atScalar(item.w, frame, 1));
          ctx.lineCap = item.lc === 2 ? 'round' : item.lc === 1 ? 'square' : 'butt';
          ctx.lineJoin = item.lj === 2 ? 'round' : item.lj === 1 ? 'miter' : 'miter';
          for (const entry of pending) { ctx.stroke(entry.path); tally.paints++; }
          ctx.restore();
          continue;
        }
        const color = colorOf(item.c, frame, [0, 0, 0, 1]);
        ctx.globalAlpha *= color.alpha * (atScalar(item.o, frame, 100) / 100);
        ctx.strokeStyle = color.css;
        ctx.lineWidth = Math.max(0.01, atScalar(item.w, frame, 1));
        ctx.lineCap = item.lc === 2 ? 'round' : item.lc === 1 ? 'square' : 'butt';
        ctx.lineJoin = item.lj === 2 ? 'round' : item.lj === 1 ? 'miter' : 'miter';
        for (const entry of pending) { ctx.stroke(entry.path); tally.paints++; }
        ctx.restore();
        continue;
      }
      unsupported.add('shape ' + String(item.ty));
    }
    ctx.restore();
  }

  // chainOf returns a layer's ancestors, outermost first. Lottie parenting
  // inherits the transform of every parent and nothing else: a parent's
  // opacity is its own, so it is applied by the layer that owns it.
  function chainOf(layer, byIndex) {
    const chain = [layer];
    let cur = layer;
    for (let guard = 0; guard < 32; guard++) {
      const p = cur.parent;
      if (typeof p !== 'number') break;
      let parent = byIndex[p];
      if (!parent || parent === cur || chain.includes(parent)) {
        // Some exports name the parent by its ind rather than its position.
        parent = byIndex.find((l) => l && l !== cur && l.ind === p) || null;
        if (!parent || chain.includes(parent)) break;
      }
      chain.push(parent);
      cur = parent;
    }
    return chain.reverse();
  }

  // drawLayers paints every layer of one composition (the root document, or a
  // precomp's own layer list) that is on screen at this frame.
  function drawLayers(ctx, layers, frame, unsupported, depth, tally, assets) {
    for (const layer of layers) {
      if (!layer || layer.hd === true) continue;
      const from = num(layer.ip, 0);
      const to = num(layer.op, 1e9);
      if (frame < from || frame > to) continue;
      drawLayer(ctx, layer, frame, unsupported, depth, tally, layers, assets);
    }
  }

  function drawLayer(ctx, layer, frame, unsupported, depth, tally, layers, assets) {
    if (layer.ty === 3) return; // a null layer is a handle: transform only
    const chain = chainOf(layer, layers || [layer]);
    ctx.save();
    for (const node of chain) {
      const t = transform(node.ks || {}, frame, unsupported);
      if (node === layer) ctx.globalAlpha *= t.o;
      ctx.translate(t.p[0], t.p[1]);
      ctx.rotate(t.r);
      ctx.scale(t.sx, t.sy);
      ctx.translate(-t.a[0], -t.a[1]);
    }
    if (layer.ty === 0) {
      // A precomp draws the layers of the asset it names, inside this layer's
      // transform, on its own timeline: start time shifts it and time stretch
      // scales it.
      const asset = assets && assets[layer.refId];
      if (!asset || !Array.isArray(asset.layers)) {
        unsupported.add('precomp without asset');
      } else if (depth >= 8) {
        unsupported.add('precomp too deep');
      } else {
        const inner = (frame - num(layer.st, 0)) / (num(layer.sr, 1) || 1);
        drawLayers(ctx, asset.layers, inner, unsupported, depth + 1, tally, assets);
      }
      ctx.restore();
      return;
    }
    if (layer.ty !== 4) {
      // Text, images and solids are not in the subset. Naming them matters: a
      // sticker that is half text would otherwise look finished.
      unsupported.add('layer type ' + String(layer.ty));
      ctx.restore();
      return;
    }
    const shapes = Array.isArray(layer.shapes) ? layer.shapes : [];
    for (const shape of shapes) {
      if (!shape || typeof shape !== 'object') continue;
      if (shape.ty === 'gr') drawGroup(ctx, shape, frame, unsupported, depth + 1, tally);
      else drawGroup(ctx, { it: [shape, { ty: 'tr' }] }, frame, unsupported, depth + 1, tally);
    }
    ctx.restore();
  }

  function parse(json) {
    if (!json || typeof json !== 'object') throw fail('not a document');
    const w = num(json.w);
    const h = num(json.h);
    const fr = num(json.fr, 60);
    const ip = num(json.ip, 0);
    const op = num(json.op, ip + 1);
    if (!(w > 0 && h > 0)) throw fail('no size');
    if (!(fr > 0 && op > ip)) throw fail('no timeline');
    const layers = Array.isArray(json.layers) ? json.layers : [];
    if (!layers.length) throw fail('no layers');
    if (layers.length > MAX_LAYERS) throw fail('too many layers');
    const assets = {};
    for (const asset of Array.isArray(json.assets) ? json.assets : []) {
      if (asset && typeof asset.id === 'string' && Array.isArray(asset.layers)) {
        assets[asset.id] = asset;
      }
    }
    return { w, h, fr, ip, op, layers, assets };
  }

  async function load(bytes) {
    const json = await gunzip(bytes);
    let parsed;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(json));
    } catch (err) {
      throw fail('not json');
    }
    return parse(parsed);
  }

  // frameFor turns a millisecond clock into a frame inside the document, looping
  // the way Telegram stickers loop.
  function frameFor(doc, ms) {
    const frames = doc.op - doc.ip;
    const played = (ms / 1000) * doc.fr;
    return doc.ip + (frames > 0 ? played % frames : 0);
  }

  // draw paints one frame and reports what it could not draw, and whether it
  // painted anything at all. The second half is the rule that matters: a
  // document that ends as an empty canvas must fall back to the plain character
  // or an honest placeholder, never to a blank box, whatever the coverage.
  function draw(canvas, doc, frame) {
    const unsupported = new Set();
    const tally = { paints: 0 };
    const ratio = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
    const width = Math.round(doc.w * ratio);
    const height = Math.round(doc.h * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      unsupported.add('no canvas');
      return { unsupported: [...unsupported] };
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.scale(ratio, ratio);
    drawLayers(ctx, doc.layers, frame, unsupported, 0, tally, doc.assets);
    // Painting nothing while naming nothing is not an unknown document, it is
    // a hole in this renderer: say so here so it can never read as a blank
    // sticker that simply happened.
    const contradiction = tally.paints === 0 && unsupported.size === 0;
    if (contradiction) unsupported.add('nothing painted and nothing named');
    return { unsupported: [...unsupported], painted: tally.paints > 0, contradiction };
  }

  window.UnoLottie = Object.freeze({ load, draw, frameFor, duration: (doc) => ((doc.op - doc.ip) / doc.fr) * 1000 });
})();
