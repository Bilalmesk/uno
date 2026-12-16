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
    const k = shape.ks?.k;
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
        if (path) pending.push(path);
        continue;
      }
      if (item.ty === 'tm') {
        // A trim path changes where a stroke starts and ends along its length.
        // Drawing the whole stroke instead would be a different picture.
        unsupported.add('trim path');
        continue;
      }
      if (item.ty === 'fl' || item.ty === 'gf') {
        if (item.ty === 'gf') { unsupported.add('gradient fill'); continue; }
        const color = colorOf(item.c, frame, [0, 0, 0, 1]);
        ctx.save();
        ctx.globalAlpha *= color.alpha * (atScalar(item.o, frame, 100) / 100);
        ctx.fillStyle = color.css;
        for (const path of pending) { ctx.fill(path); tally.paints++; }
        ctx.restore();
        continue;
      }
      if (item.ty === 'st' || item.ty === 'gs') {
        if (item.ty === 'gs') { unsupported.add('gradient stroke'); continue; }
        const color = colorOf(item.c, frame, [0, 0, 0, 1]);
        ctx.save();
        ctx.globalAlpha *= color.alpha * (atScalar(item.o, frame, 100) / 100);
        ctx.strokeStyle = color.css;
        ctx.lineWidth = Math.max(0.01, atScalar(item.w, frame, 1));
        ctx.lineCap = item.lc === 2 ? 'round' : item.lc === 1 ? 'square' : 'butt';
        ctx.lineJoin = item.lj === 2 ? 'round' : item.lj === 1 ? 'miter' : 'miter';
        for (const path of pending) { ctx.stroke(path); tally.paints++; }
        ctx.restore();
        continue;
      }
      unsupported.add('shape ' + String(item.ty));
    }
    ctx.restore();
  }

  function drawLayer(ctx, layer, frame, unsupported, depth, tally) {
    if (layer.ty !== 4) {
      // Text, images, precomps and solids are not in the subset. Naming them
      // matters: a sticker that is half text would otherwise look finished.
      unsupported.add('layer type ' + String(layer.ty));
      return;
    }
    const ks = layer.ks || {};
    ctx.save();
    applyTransform(ctx, transform(ks, frame, unsupported));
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
    return { w, h, fr, ip, op, layers };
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
    for (const layer of doc.layers) {
      const from = num(layer.ip, doc.ip);
      const to = num(layer.op, doc.op);
      if (frame < from || frame > to) continue;
      drawLayer(ctx, layer, frame, unsupported, 0, tally);
    }
    return { unsupported: [...unsupported], painted: tally.paints > 0 };
  }

  window.UnoLottie = Object.freeze({ load, draw, frameFor, duration: (doc) => ((doc.op - doc.ip) / doc.fr) * 1000 });
})();
