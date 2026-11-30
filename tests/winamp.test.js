'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const W = require('../winamp.js');
const OldMilk = require('../vendor/oldmilk/oldmilk.js');
const VisualPlan = require('../public/js/visual-plan');

const root = path.join(__dirname, '..');
const ISRC = 'USATO1400522';
const track = (over) => Object.assign({
  is_playing: true,
  progress_ms: 30000,
  item: { id: 'abc123', name: 'Song', duration_ms: 200000, external_ids: { isrc: ISRC }, album: { name: 'Album' }, artists: [{ name: 'A' }, { name: 'B' }] }
}, over);
const flatEq = () => ({ on: true, preamp: 50, bands: [50, 50, 50, 50, 50, 50, 50, 50, 50, 50] });

test('fromSpotify maps a playing track', () => {
  const s = W.fromSpotify(track(), 1000);
  assert.strictEqual(s.status, 'playing');
  assert.strictEqual(s.artist, 'A, B');
  assert.strictEqual(s.title, 'Song');
  assert.strictEqual(s.trackId, 'abc123');
  assert.strictEqual(s.durationMs, 200000);
  assert.strictEqual(s.isrc, ISRC);
  assert.strictEqual(s.progressMs, 30000);
});

test('fromSpotify maps paused, and a missing item to stopped (not "playing")', () => {
  assert.strictEqual(W.fromSpotify(track({ is_playing: false }), 0).status, 'paused');
  assert.strictEqual(W.fromSpotify({ item: null, is_playing: true }, 0).status, 'stopped');
  assert.strictEqual(W.fromSpotify({ item: null, is_playing: false }, 0).status, 'stopped');
  assert.strictEqual(W.fromSpotify(null, 0).status, 'stopped');
});

test('positionMs advances only while playing and clamps to duration', () => {
  const playing = W.fromSpotify(track(), 1000);
  assert.strictEqual(W.positionMs(playing, 6000), 35000);
  assert.strictEqual(W.positionMs(playing, 1000 + 10 * 60000), 200000);
  const paused = W.fromSpotify(track({ is_playing: false }), 1000);
  assert.strictEqual(W.positionMs(paused, 60000), 30000);
  assert.strictEqual(W.positionMs(W.fromSpotify(null, 0), 5000), 0);
});

test('fromSpotify preserves the original fetch time when entering Winamp mode', () => {
  const s = W.fromSpotify(track({ fetched_at: 1000 }), 12000);
  assert.strictEqual(s.fetchedAt, 1000);
  assert.strictEqual(W.positionMs(s, 11000), 40000);
});

test('spectrum is deterministic, bounded and track-dependent', () => {
  const p = W.trackProfile('abc123');
  const a = W.spectrum(p, 42.5, 200, flatEq(), new Array(19));
  const b = W.spectrum(W.trackProfile('abc123'), 42.5, 200, flatEq(), new Array(19));
  assert.deepStrictEqual(a, b);
  a.forEach((v) => assert.ok(v >= 0 && v <= 1));
  assert.ok(a.some((v) => v > 0.05), 'mid-song spectrum should not be silent');
  const other = W.spectrum(W.trackProfile('zzz999'), 42.5, 200, flatEq(), new Array(19));
  assert.notDeepStrictEqual(a, other);
});

test('spectrum fades in at the start and out at the end of a track', () => {
  const p = W.trackProfile('abc123');
  const sum = (arr) => arr.reduce((s, v) => s + v, 0);
  assert.strictEqual(sum(W.spectrum(p, 0, 200, flatEq(), new Array(19))), 0);
  assert.strictEqual(sum(W.spectrum(p, 200, 200, flatEq(), new Array(19))), 0);
});

test('free archive tempo, loudness and key change the bands delivered to OldMilk', () => {
  const bands = (features, time) => W.spectrum(W.trackProfile('abc123', features), time, 200, flatEq(), new Array(48));
  const base = { bpm: 120, loudness: 0.2, key: 0 };
  const quiet = bands(base, 42.5);
  assert.deepStrictEqual(quiet, bands(base, 42.5), 'seeking back must reproduce generated bands');
  assert.notDeepStrictEqual(quiet, bands({ bpm: 80, loudness: 0.2, key: 0 }, 42.5));
  assert.notDeepStrictEqual(quiet, bands({ bpm: 120, loudness: 0.2, key: 7 }, 42.5));
  const loud = bands({ bpm: 120, loudness: 0.9, key: 0 }, 42.5);
  assert.ok(loud.reduce((a, b) => a + b, 0) > quiet.reduce((a, b) => a + b, 0));
  loud.forEach((v) => assert.ok(Number.isFinite(v) && v >= 0 && v <= 1));
  assert.ok(bands(base, 200).every((v) => v === 0));
});

test('generated sensitivity keeps weak provider tracks visible without flattening beats', () => {
  const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  for (const features of [
    { bpm: 90.495, energy: 0.0304, loudness: 0.6587, danceability: 0.355 },
    { bpm: 94.969, energy: 0.741, loudness: 0.90945, danceability: 0.574 }
  ]) {
    for (const planned of [false, true]) {
      const profile = W.trackProfile('abc123', features, 'reccobeats');
      if (planned) profile.visualPlan = VisualPlan.create('abc123', 200000, features);
      const frames = Array.from({ length: 240 }, (_, i) =>
        W.spectrum(profile, 30 + i / 60, 200, flatEq(), new Array(48)));
      const bass = frames.map(bands => mean(bands.slice(0, 9)));
      assert.ok(mean(frames.map(mean)) > 0.22, 'bands must average more than 3.5 analyzer pixels');
      assert.ok(Math.max(...bass) - Math.min(...bass) > 0.15, 'bass must retain visible beat contrast');
      assert.ok(frames.flat().every(v => Number.isFinite(v) && v >= 0 && v <= 1));
      assert.ok(frames.flat().filter(v => v >= 0.98).length / (frames.length * 48) < 0.01,
        'sensitivity must not pin bands to the ceiling');
    }
  }
});

test('sensitivity preserves EQ attenuation and linear track-end fades', () => {
  const profile = W.trackProfile('abc123', { bpm: 120, energy: 0.03 }, 'reccobeats');
  profile.visualPlan = VisualPlan.create('abc123', 200000, { bpm: 120, energy: 0.03 });
  const flat = W.spectrum(profile, 30, 200, flatEq(), new Array(48));
  const cutEq = flatEq(); cutEq.preamp = 0;
  const cut = W.spectrum(profile, 30, 200, cutEq, new Array(48));
  const fading = W.spectrum(profile, 199, 200, flatEq(), new Array(48));
  const unfaded = W.spectrum(profile, 199, 1000, flatEq(), new Array(48));
  flat.forEach((value, i) => assert.ok(Math.abs(cut[i] - value * Math.pow(10, -12 / 20)) < 1e-12));
  fading.forEach((value, i) => assert.ok(Math.abs(value - unfaded[i] * 0.25) < 1e-12));
});

test('invalid provider tempo keeps the generated track profile', () => {
  [null, {}, { bpm: '120' }, { bpm: Infinity }, { bpm: 0 }].forEach((features) => {
    assert.deepStrictEqual(W.trackProfile('abc123', features), W.trackProfile('abc123'));
  });
});

test('OldMilk Canvas 2D safely renders strong peaks and visibly brightens for every preset', () => {
  const levels = new Array(48).fill(0.03);
  function draw(preset, bands, time = 61) {
    const output = [], stack = [];
    const ctx = {
      globalAlpha: 1,
      save() { stack.push(this.globalAlpha); },
      restore() { this.globalAlpha = stack.pop(); },
      translate() {}, scale() {}, beginPath() {}, moveTo() {}, lineTo() {},
      arc(x, y, radius) { assert.ok(radius >= 0, 'Canvas 2D cannot draw a negative radius'); },
      stroke() { output.push(this.globalAlpha); },
      fill() { output.push(this.globalAlpha); },
      fillRect() { if (!this.fillStyle.startsWith('rgba(0,0,0,')) output.push(this.globalAlpha); }
    };
    const canvas = { getContext: type => type === '2d' ? ctx : null };
    const visual = OldMilk.createVisualizer(canvas, { width: 128, height: 128 });
    visual.loadPreset(preset);
    visual.setBands(bands);
    visual.render(time);
    assert.strictEqual(ctx.globalAlpha, 1, 'rendering must restore the canvas state');
    return output.reduce((sum, alpha) => sum + alpha, 0) / output.length;
  }
  const beat = levels.slice();
  for (let i = 0; i < 9; i++) beat[i] = 0.3;
  Object.keys(OldMilk.PRESETS).forEach(preset => {
    assert.ok(draw(preset, beat) > draw(preset, levels) * 1.15, preset + ' must respond to low-frequency beats, not only time');
    assert.ok(draw(preset, new Array(48).fill(0.8)) > draw(preset, new Array(48).fill(0.55)) * 1.05,
      preset + ' must still respond when both inputs exceed the old activity ceiling');
  });
  draw('Prismatic Hourglass Tunnel', new Array(48).fill(1), Math.PI * 1.5 / (0.9 * 1.4));
});

function freeProfile(trackId, bpm, extras) {
  return { type: 'track_profile', source: 'acousticbrainz', isrc: ISRC, track_id: trackId,
    synthetic_bands: true, features: Object.assign({ bpm: bpm }, extras) };
}

test('server plans stay compact and deterministic from tiny to day-long tracks', () => {
  for (const duration of [1, 200000, 86400000]) {
    for (const bpm of [20, 137, 300]) {
      const plan = VisualPlan.create('abc123', duration, { bpm, energy: 0.8, danceability: 0.7 });
      assert.ok(VisualPlan.valid(plan, 'abc123', duration));
      assert.ok(Buffer.byteLength(JSON.stringify(plan)) < 12000);
      assert.deepStrictEqual(plan, VisualPlan.create('abc123', duration, { bpm, energy: 0.8, danceability: 0.7 }));
      assert.ok(plan.sections.length <= 65);
      assert.strictEqual(plan.sections.at(-1).at_ms, duration);
    }
  }
  const quiet = VisualPlan.create('abc123', 200000, { bpm: 120, danceability: 0, key: 0, mode: 1 });
  const dance = VisualPlan.create('abc123', 200000, { bpm: 120, danceability: 1, key: 2, mode: 1 });
  assert.ok(dance.patterns.kick.filter(Boolean).length > quiet.patterns.kick.filter(Boolean).length);
  assert.deepStrictEqual(dance.chroma, quiet.chroma.slice(-2).concat(quiet.chroma.slice(0, -2)));
  assert.notDeepStrictEqual(quiet, VisualPlan.create('other', 200000, { bpm: 120 }));
});

test('plan interpolation supports seeking and rejects unsafe or mismatched timelines', () => {
  const plan = VisualPlan.create('abc123', 200000, { bpm: 120 });
  const section = plan.sections[1], sample = VisualPlan.sample(plan, section.at_ms);
  assert.deepStrictEqual(sample, { intensity: section.intensity, bass: section.bass, bright: section.bright });
  assert.deepStrictEqual(VisualPlan.sample(plan, -100), VisualPlan.sample(plan, 0));
  assert.deepStrictEqual(VisualPlan.sample(plan, 300000), VisualPlan.sample(plan, 200000));
  assert.ok(!VisualPlan.valid(plan, 'other', 200000));
  assert.ok(!VisualPlan.valid(plan, 'abc123', 200001));
  for (const corrupt of [
    p => { p.version = 2; }, p => { p.sections[1].at_ms = 0; },
    p => { p.patterns.kick.pop(); }, p => { p.chroma[0] = null; }
  ]) {
    const invalid = JSON.parse(JSON.stringify(plan));
    corrupt(invalid);
    assert.ok(!VisualPlan.valid(invalid, 'abc123', 200000));
  }
});

test('server drum patterns and envelopes materially change bands without breaking EQ or seek determinism', () => {
  const features = { bpm: 120, energy: 0.8, loudness: 0.9 };
  const profile = W.trackProfile('abc123', features, 'reccobeats');
  profile.visualPlan = VisualPlan.create('abc123', 200000, features);
  const peak = W.spectrum(profile, 4, 200, flatEq(), new Array(48));
  const quiet = JSON.parse(JSON.stringify(profile));
  quiet.visualPlan.patterns.kick.fill(0);
  const noKick = W.spectrum(quiet, 4, 200, flatEq(), new Array(48));
  assert.ok(peak[0] - noKick[0] > 0.15, 'server kick data must reach the low-frequency bands');
  assert.deepStrictEqual(peak, W.spectrum(profile, 4, 200, flatEq(), new Array(48)));
  const silent = JSON.parse(JSON.stringify(profile));
  silent.visualPlan.sections.forEach(s => { s.intensity = 0; });
  assert.ok(W.spectrum(silent, 4, 200, flatEq(), new Array(48)).every(v => v === 0));
  assert.ok(W.spectrum(profile, 200, 200, flatEq(), new Array(48)).every(v => v === 0));
  assert.ok(peak.every(v => Number.isFinite(v) && v >= 0 && v <= 1));
});

function featureVisualizer(options) {
  options = options || {};
  const nodes = {}, timers = new Map(), frames = new Map(), requests = [], rendered = [];
  let nextId = 0, lastBands;
  function node(name) {
    if (!nodes[name]) nodes[name] = {
      className: '', style: {}, width: 256, height: 200,
      querySelector: node, querySelectorAll: () => [], getElementsByTagName: () => [],
      addEventListener: () => {}, getContext: () => null
    };
    return nodes[name];
  }
  function XHR() { requests.push(this); }
  XHR.prototype.open = function (method, url) { this.url = url; };
  XHR.prototype.send = function () {};
  const milk = {
    resize: () => {}, clear: () => {}, loadPreset: () => {},
    setBands: (bands) => { lastBands = bands.slice(); },
    render: (time) => { rendered.push({ time: time, bands: lastBands }); }
  };
  const win = {
    document: { documentElement: {}, addEventListener: () => {}, hidden: false },
    innerWidth: 1024, innerHeight: 768, addEventListener: () => {}, XMLHttpRequest: XHR,
    setTimeout: (cb, delay) => { const id = ++nextId; timers.set(id, { cb: cb, delay: delay }); return id; },
    clearTimeout: (id) => timers.delete(id),
    requestAnimationFrame: (cb) => { const id = ++nextId; frames.set(id, cb); return id; },
    cancelAnimationFrame: (id) => frames.delete(id),
    prompt: () => options.promptValue,
    OldMilk: { createVisualizer: () => milk }
  };
  const mode = W.create({ root: node('root'), window: win, storage: options.storage || null });
  return {
    mode: mode, requests: requests, rendered: rendered, status: () => node('.wa-md-info').textContent,
    action: (action) => node('root').onclick({
      target: { getAttribute: (name) => name === 'data-action' ? action : null, parentNode: node('.wa-menu') }
    }),
    respond: (index, status, data, headers) => {
      const xhr = requests[index];
      xhr.getResponseHeader = (name) => headers && headers[name];
      xhr.status = status; xhr.responseText = JSON.stringify(data); xhr.onload();
    },
    initMilk: () => {
      const [id, timer] = Array.from(timers.entries()).find((entry) => entry[1].delay === 0);
      timers.delete(id); timer.cb();
    },
    frame: () => {
      const [id, cb] = frames.entries().next().value;
      frames.delete(id); cb();
    },
    retry: (delay = 2100) => {
      const entry = Array.from(timers.entries()).find((item) => item[1].delay === delay);
      if (!entry) return false;
      timers.delete(entry[0]); entry[1].cb();
      return true;
    }
  };
}

test('Winamp requests independent features only while active and renders them through OldMilk', () => {
  const h = featureVisualizer();
  h.mode.update(track());
  assert.strictEqual(h.requests.length, 0);
  h.mode.show();
  assert.strictEqual(h.requests[0].url, '/api/vis-map?track_id=abc123&isrc=' + ISRC + '&duration_ms=200000');
  h.respond(0, 200, freeProfile('abc123', 140, { loudness: 0.8, key: 7 }));
  h.initMilk();
  h.frame(); h.frame();
  assert.match(h.status(), /AcousticBrainz 140\.0 BPM - generated bands/);
  const frame = h.rendered[0];
  assert.deepStrictEqual(frame.bands, W.spectrum(W.trackProfile('abc123', { bpm: 140, loudness: 0.8, key: 7 }), frame.time, 200, flatEq(), new Array(48)));
  const count = h.rendered.length;
  h.mode.update(track({ is_playing: false }));
  assert.strictEqual(h.rendered.length, count, 'paused playback must not render');
  h.mode.hide();
  h.mode.show();
  assert.strictEqual(h.requests.length, 1, 'cached song must not be requested again');
  h.mode.hide();
});

test('ReccoBeats features drive OldMilk and manual BPM survives a primary-provider response', () => {
  const h = featureVisualizer({ promptValue: '95' });
  h.mode.update(track()); h.mode.show();
  const data = freeProfile('abc123', 90.495, { energy: 0.0304, loudness: 0.6587, danceability: 0.355, key: 1 });
  data.source = 'reccobeats';
  h.respond(0, 200, data);
  h.initMilk(); h.frame(); h.frame();
  assert.match(h.status(), /ReccoBeats 90\.5 BPM - generated bands/);
  const frame = h.rendered[0];
  assert.deepStrictEqual(frame.bands, W.spectrum(W.trackProfile('abc123', data.features, 'reccobeats'), frame.time, 200, flatEq(), new Array(48)));
  const quiet = W.trackProfile('abc123', data.features, 'reccobeats');
  const energetic = W.trackProfile('abc123', Object.assign({}, data.features, { energy: 0.9 }), 'reccobeats');
  assert.ok(energetic.energy > quiet.energy);
  h.mode.hide();
  const pending = featureVisualizer({ promptValue: '95' });
  pending.mode.update(track()); pending.mode.show(); pending.action('visual-tempo');
  pending.respond(0, 200, data);
  assert.match(pending.status(), /Manual 95\.0 BPM/);
  pending.action('visual-tempo-auto');
  assert.match(pending.status(), /ReccoBeats 90\.5 BPM/);
  pending.mode.hide();
});

test('OldMilk consumes server plans across errors, retries and temporary manual tempo', () => {
  const h = featureVisualizer({ promptValue: '95' });
  h.mode.update(track()); h.mode.show(); h.action('visual-tempo');
  h.respond(0, 503, { error: 'Provider busy', visual_plan: VisualPlan.create('abc123', 200000) });
  assert.match(h.status(), /Manual 95\.0 BPM.*Provider busy.*server plan/);
  assert.ok(h.retry());
  const data = freeProfile('abc123', 140, { loudness: 0.8, key: 7 });
  data.visual_plan = VisualPlan.create('abc123', 200000, data.features);
  h.respond(1, 200, data);
  h.initMilk(); h.frame(); h.frame();
  const profile = W.trackProfile('abc123', data.features);
  profile.bpm = 95; profile.visualPlan = data.visual_plan;
  assert.deepStrictEqual(h.rendered[0].bands, W.spectrum(profile, h.rendered[0].time, 200, flatEq(), new Array(48)));
  h.action('visual-tempo-auto');
  assert.match(h.status(), /AcousticBrainz 140\.0 BPM.*server plan/);
  h.mode.hide();
  const unavailable = featureVisualizer();
  unavailable.mode.update(track()); unavailable.mode.show();
  unavailable.respond(0, 404, { error: 'No provider coverage', visual_plan: VisualPlan.create('abc123', 200000) });
  assert.match(unavailable.status(), /Generated visuals.*No provider coverage.*server plan/);
  unavailable.mode.hide();
});

test('invalid server plans and late plans for a changed duration never reach OldMilk', () => {
  const h = featureVisualizer();
  h.mode.update(track()); h.mode.show();
  const data = freeProfile('abc123', 140);
  data.visual_plan = VisualPlan.create('other', 200000, data.features);
  h.respond(0, 200, data);
  assert.match(h.status(), /invalid server visualization plan/);
  const changed = track(); changed.item.duration_ms = 210000;
  h.mode.update(changed);
  data.visual_plan = VisualPlan.create('abc123', 200000, data.features);
  h.respond(1, 200, data);
  assert.match(h.status(), /invalid server visualization plan/);
  const late = featureVisualizer();
  late.mode.update(track()); late.mode.show();
  late.mode.update(changed);
  late.respond(0, 200, data);
  assert.doesNotMatch(late.status(), /server plan/);
  h.mode.hide(); late.mode.hide();
});

test('late song-feature responses cannot replace the current song or survive a cleared session', () => {
  const h = featureVisualizer();
  h.mode.update(track()); h.mode.show();
  const other = track();
  other.item.id = 'def456';
  h.mode.update(other);
  h.respond(0, 200, freeProfile('abc123', 80));
  assert.doesNotMatch(h.status(), /80/);
  h.respond(1, 200, freeProfile('def456', 160));
  assert.match(h.status(), /160/);
  h.mode.update(track());
  assert.match(h.status(), /80/);
  h.mode.update(null);
  h.mode.update(other);
  const pending = h.requests.length - 1;
  h.mode.update(null);
  h.respond(pending, 200, freeProfile('def456', 99));
  assert.strictEqual(h.status(), 'Nothing playing');
  h.mode.update(other);
  assert.doesNotMatch(h.status(), /99/);
  h.mode.hide();
});

test('missing archive coverage visibly retains generated visuals without disabling other songs', () => {
  const h = featureVisualizer();
  h.mode.update(track()); h.mode.show();
  h.respond(0, 404, { error: 'No archive data for this song' });
  assert.match(h.status(), /Generated visuals.*No archive data/);
  h.initMilk(); h.frame(); h.frame();
  assert.ok(h.rendered[0].bands.some((v) => v > 0));
  const other = track(); other.item.id = 'def456';
  h.mode.update(other);
  assert.strictEqual(h.requests.length, 2);
  h.respond(1, 200, freeProfile('def456', 90));
  assert.match(h.status(), /AcousticBrainz 90/);
  h.mode.hide();
});

test('song-feature timeouts and mismatched responses keep an explicit generated fallback', () => {
  const h = featureVisualizer();
  h.mode.update(track()); h.mode.show();
  h.requests[0].ontimeout();
  assert.match(h.status(), /Generated visuals.*timed out/);
  h.respond(0, 200, freeProfile('abc123', 140));
  assert.doesNotMatch(h.status(), /AcousticBrainz 140/);
  const other = track(); other.item.id = 'def456';
  h.mode.update(other);
  h.respond(1, 200, freeProfile('abc123', 140));
  assert.match(h.status(), /Generated visuals.*invalid song features/);
  h.mode.hide();
});

test('manual tempo applies only to the current track and never writes to storage', () => {
  const saved = {};
  const options = { promptValue: '110', storage: {
    getItem: (key) => saved[key] || null,
    setItem: (key, value) => { saved[key] = value; }
  } };
  const h = featureVisualizer(options);
  h.mode.update(track()); h.mode.show();
  h.action('visual-tempo');
  assert.match(h.status(), /Manual 110\.0 BPM/);
  h.respond(0, 200, freeProfile('abc123', 140, { loudness: 0.8 }));
  assert.match(h.status(), /Manual 110\.0 BPM/);
  h.mode.update(track({ is_playing: false }));
  assert.match(h.status(), /Manual 110\.0 BPM/);
  h.mode.update(track());
  h.initMilk(); h.frame(); h.frame();
  const expected = W.trackProfile('abc123', { bpm: 140, loudness: 0.8 }); expected.bpm = 110;
  assert.deepStrictEqual(h.rendered[0].bands, W.spectrum(expected, h.rendered[0].time, 200, flatEq(), new Array(48)));
  h.action('visual-tempo-auto');
  assert.match(h.status(), /AcousticBrainz 140\.0 BPM/);
  options.promptValue = '999';
  h.action('visual-tempo');
  assert.match(h.status(), /AcousticBrainz 140\.0 BPM/);
  options.promptValue = '110';
  h.action('visual-tempo');
  const other = track(); other.item.id = 'def456';
  h.mode.update(other);
  assert.doesNotMatch(h.status(), /Manual/);
  h.mode.update(track());
  assert.match(h.status(), /AcousticBrainz 140\.0 BPM/);
  h.action('visual-tempo');
  h.mode.update(null);
  h.mode.update(track());
  assert.doesNotMatch(h.status(), /Manual/);
  h.action('visual-tempo');
  h.mode.hide();
  const reloaded = featureVisualizer(options);
  reloaded.mode.update(track()); reloaded.mode.show();
  assert.doesNotMatch(reloaded.status(), /Manual/);
  assert.deepStrictEqual(saved, {}, 'setting or clearing manual BPM must not store anything');
  reloaded.mode.hide();
});

test('loading settings removes legacy saved tempos while preserving other settings', () => {
  const old = { remaining: true, vis: 'oscilloscope', tempos: [{ trackId: 'abc123', bpm: 110 }] };
  let saved = JSON.stringify(old);
  const settings = W.loadSettings({
    getItem: () => saved,
    setItem: (key, value) => { assert.strictEqual(key, 'ipad2spotify.winamp'); saved = value; }
  });
  assert.deepStrictEqual(JSON.parse(saved), { remaining: true, vis: 'oscilloscope' });
  assert.strictEqual(settings.remaining, true);
  assert.strictEqual(settings.vis, 'oscilloscope');
  assert.strictEqual(settings.tempos, undefined);
});

test('missing ISRC still looks up ReccoBeats and preserves manual tempo across ISRC enrichment', () => {
  const h = featureVisualizer({ promptValue: '95' });
  const data = track(); delete data.item.external_ids;
  h.mode.update(data); h.mode.show();
  assert.strictEqual(h.requests.length, 1);
  assert.match(h.requests[0].url, /isrc=&duration_ms=200000/);
  const primary = freeProfile('abc123', 100);
  primary.source = 'reccobeats'; primary.isrc = '';
  h.respond(0, 200, primary);
  assert.match(h.status(), /ReccoBeats 100\.0 BPM/);
  h.action('visual-tempo');
  assert.match(h.status(), /Manual 95\.0 BPM/);
  h.mode.update(track());
  assert.strictEqual(h.requests.length, 2);
  h.respond(1, 200, freeProfile('abc123', 140));
  assert.match(h.status(), /Manual 95\.0 BPM/);
  h.mode.hide();
});

test('provider Retry-After delays the single browser retry', () => {
  const h = featureVisualizer();
  h.mode.update(track()); h.mode.show();
  h.respond(0, 429, { error: 'ReccoBeats busy' }, { 'Retry-After': '8' });
  assert.strictEqual(h.retry(), false);
  assert.strictEqual(h.retry(8000), true);
  assert.strictEqual(h.requests.length, 2);
  h.mode.hide();
});

test('busy free APIs retry once and never retry a previous or hidden song', () => {
  const h = featureVisualizer();
  h.mode.update(track()); h.mode.show();
  h.respond(0, 429, { error: 'Free lookup busy' });
  assert.strictEqual(h.retry(), true);
  assert.strictEqual(h.requests.length, 2);
  h.respond(1, 503, { error: 'Free lookup unavailable' });
  assert.strictEqual(h.retry(), false, 'second failure must not schedule another retry');
  const other = track(); other.item.id = 'def456';
  h.mode.update(other);
  h.respond(2, 429, { error: 'Free lookup busy' });
  h.mode.hide();
  h.retry();
  assert.strictEqual(h.requests.length, 3, 'hiding Winamp must suppress queued retries');
});

test('EQ shapes the spectrum and can be switched off', () => {
  const p = W.trackProfile('abc123');
  const boosted = flatEq();
  boosted.bands[0] = 100;
  const flat = W.spectrum(p, 42.5, 200, flatEq(), new Array(19));
  const bass = W.spectrum(p, 42.5, 200, boosted, new Array(19));
  assert.ok(bass[0] >= flat[0]);
  assert.ok(bass[0] > flat[0] || flat[0] === 1);
  assert.strictEqual(W.eqGainDb(Object.assign(boosted, { on: false }), 0), 0);
  assert.strictEqual(W.eqGainDb(boosted, 0), 0);
  boosted.on = true;
  assert.strictEqual(W.eqGainDb(boosted, 0), 12);
});

test('slider/dB conversion matches Winamp range', () => {
  assert.strictEqual(W.sliderToDb(0), -12);
  assert.strictEqual(W.sliderToDb(50), 0);
  assert.strictEqual(W.sliderToDb(100), 12);
  assert.strictEqual(W.dbToSlider(-12), 0);
  assert.strictEqual(W.dbToSlider(12), 100);
  W.EQ_PRESETS.forEach((p) => p.bands.forEach((db) => assert.ok(Math.abs(db) <= 12, p.name)));
});

test('text glyphs map to TEXT.BMP cells, folding accents and unknown characters', () => {
  assert.deepStrictEqual(W.textGlyphs('A1:'), [[0, 0], [1, 1], [1, 12]]);
  assert.deepStrictEqual(W.textGlyphs('é'), [[0, 4]]);
  assert.deepStrictEqual(W.textGlyphs('Ö'), [[2, 1]]);
  assert.deepStrictEqual(W.textGlyphs('\u4e2d'), [[0, 30]]);
});

test('clock digits and marquee text', () => {
  assert.deepStrictEqual(W.clockDigits(65000), [0, 1, 0, 5]);
  assert.deepStrictEqual(W.clockDigits(200 * 60000), [9, 9, 5, 9]);
  assert.strictEqual(W.marqueeText(W.fromSpotify(track(), 0)), 'A, B - Song (3:20)');
  assert.match(W.marqueeText(W.fromSpotify(null, 0)), /nothing playing/);
});

test('layout docks windows and fits the viewport', () => {
  const all = W.computeLayout({ eq: true, pl: true, md: true }, 1024, 768);
  assert.deepStrictEqual(all.pos.eq, { x: 0, y: 116 });
  assert.deepStrictEqual(all.pos.pl, { x: 0, y: 232 });
  assert.deepStrictEqual(all.pos.md, { x: 275, y: 0, h: 348 });
  assert.ok(all.width * all.scale <= 1024 && all.height * all.scale <= 768);
  const portrait = W.computeLayout({ eq: true, pl: true, md: true }, 768, 1024);
  assert.deepStrictEqual(portrait.pos.md, { x: 0, y: 348, h: 232 });
  assert.ok(portrait.scale > (768 / 550) * 0.96, "stacking beats side-by-side in portrait");
  const main = W.computeLayout({}, 1024, 768);
  assert.strictEqual(main.height, 116);
  assert.strictEqual(main.scale, 3);
  assert.strictEqual(main.pos.md, undefined);
});

test('settings fall back to defaults on corrupt storage', () => {
  const bad = { getItem: () => '{not json' };
  const s = W.loadSettings(bad);
  assert.strictEqual(s.eq.bands.length, 10);
  assert.strictEqual(s.vis, 'analyzer');
  assert.strictEqual(W.loadSettings(null).open.md, true);
});

test('index.html wires Winamp mode without the removed winamp2-js port', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  assert.match(html, /id="winamp-toggle"/);
  assert.match(html, /id="winamp"/);
  assert.match(html, /name="mobile-web-app-capable" content="yes"/);
  assert.match(html, /id="audio-analysis-status" class="message hidden" aria-live="polite"/);
  assert.match(html, /href="winamp\.css/);
  assert.ok(html.indexOf('oldmilk.js') < html.indexOf('winamp.js') && html.indexOf('winamp.js') < html.indexOf('app.js'));
  assert.doesNotMatch(html, /winamp2-js/);
});

test('every skin image referenced by winamp.css exists', () => {
  const css = fs.readFileSync(path.join(root, 'winamp.css'), 'utf8');
  const urls = Array.from(new Set((css.match(/url\(([^)]+)\)/g) || []).map((u) => u.slice(4, -1))));
  assert.ok(urls.length > 10);
  urls.forEach((u) => assert.ok(fs.existsSync(path.join(root, u)), u));
});

test('front-end scripts stay ES5 for iOS 9 Safari', () => {
  ['winamp.js', 'app.js', 'vendor/oldmilk/oldmilk.js', 'public/js/visual-plan.js', 'public/js/audio-analysis-engine.js', 'public/js/winamp-vis-renderer.js'].forEach((file) => {
    const src = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(src, /(^|[^.\w])(let|const|class)\s/m, file);
    assert.doesNotMatch(src, /=>|`/, file);
  });
});

test('OldMilk exposes host-driven rendering and no longer starts its own loop', () => {
  const src = fs.readFileSync(path.join(root, 'vendor/oldmilk/oldmilk.js'), 'utf8');
  assert.match(src, /setBands:/);
  assert.match(src, /function render\(timeSec\)/);
  assert.doesNotMatch(src, /requestAnimationFrame/);
  assert.doesNotMatch(src, /__oldmilk/);
});

test('Milkdrop WebGL initialization is deferred outside the animation frame', () => {
  const src = fs.readFileSync(path.join(root, 'winamp.js'), 'utf8');
  const renderStart = src.indexOf('function renderMilk(tSec)');
  const renderEnd = src.indexOf('// Single owner of all animation', renderStart);
  assert.ok(renderStart >= 0 && renderEnd > renderStart);
  assert.doesNotMatch(src.slice(renderStart, renderEnd), /createVisualizer/);
  assert.match(src, /function scheduleMilkInit\(\) \{[\s\S]*?win\.setTimeout\(function \(\) \{[\s\S]*?createVisualizer/);
});

test('windows snap to each other and to the screen edges like Webamp', () => {
  const main = { x: 100, y: 100, width: 275, height: 116 };
  assert.deepStrictEqual(W.snapBox({ x: 110, y: 222, width: 275, height: 116 }, main), { x: 100, y: 216 });
  assert.deepStrictEqual(W.snapBox({ x: 385, y: 105, width: 275, height: 116 }, main), { x: 375, y: 100 });
  assert.deepStrictEqual(W.snapBox({ x: 600, y: 600, width: 275, height: 116 }, main), { x: undefined, y: undefined });
  assert.deepStrictEqual(W.snapWithin({ x: 8, y: 590, width: 275, height: 116 }, 1000, 700), { x: 0, y: 584 });
});

test('dragging the main window brings docked windows along; others move alone', () => {
  const main = { key: 'main', x: 0, y: 0, width: 275, height: 116 };
  const eq = { key: 'eq', x: 0, y: 116, width: 275, height: 116 };
  const md = { key: 'md', x: 275, y: 0, width: 275, height: 232 };
  const far = { key: 'pl', x: 600, y: 500, width: 275, height: 116 };
  const group = W.connectedWindows([main, eq, md, far], main).map((b) => b.key).sort();
  assert.deepStrictEqual(group, ['eq', 'main', 'md']);
  // A free drag keeps the proposed offset; near another window it snaps flush.
  assert.deepStrictEqual(W.dragOffset([far], [main], { x: -100, y: -100 }, 2000, 2000), { x: -100, y: -100 });
  const snapped = W.dragOffset([far], [main], { x: -320, y: -380 }, 2000, 2000);
  assert.deepStrictEqual({ x: far.x + snapped.x, y: far.y + snapped.y }, { x: 275, y: 116 });
  const clampedToEdge = W.dragOffset([far], [], { x: 0, y: 190 }, 1000, 800);
  assert.strictEqual(far.y + clampedToEdge.y, 800 - 116);
});

test('saved window positions are validated', () => {
  const store = { getItem: () => JSON.stringify({ positions: { main: { x: 10.4, y: 20 }, eq: { x: 'a', y: 1 } } }) };
  const s = W.loadSettings(store);
  assert.deepStrictEqual(s.positions.main, { x: 10, y: 20 });
  assert.strictEqual(s.positions.eq, undefined);
  assert.strictEqual(W.loadSettings(null).positions, null);
});

test('background images are downscaled keeping their aspect ratio', () => {
  assert.deepStrictEqual(W.fitWithin(4000, 3000, 1024), { width: 1024, height: 768 });
  assert.deepStrictEqual(W.fitWithin(800, 600, 1024), { width: 800, height: 600 });
});

test('main menu offers Options, Set background and Exit; no separate exit button', () => {
  const src = fs.readFileSync(path.join(root, 'winamp.js'), 'utf8');
  assert.match(src, />Options<ul>/);
  assert.match(src, /Set background\.\.\.<input type="file" accept="image\/\*"/);
  assert.match(src, /data-action="exit">Exit</);
  assert.doesNotMatch(src, /wa-exit/);
  const vercel = fs.readFileSync(path.join(root, 'vercel.json'), 'utf8');
  assert.match(vercel, /img-src 'self' data:/);
});

// Visualizer bridge: engine exposes getAudioAnalysisBands; winamp.js prefers
// those real bands over the deterministic pseudo-spectrum via realBands().
test('audio analysis engine exposes getAudioAnalysisBands and syncs clock', () => {
  // Evaluate the engine in an isolated scope with only the global we care about.
  const engineSrc = fs.readFileSync(path.join(root, 'public/js/audio-analysis-engine.js'), 'utf8');
  const engine = new Function(
    'window',
    engineSrc
      .replace(/document\.getElementById/g, '(typeof document!=="undefined"&&document.getElementById)')
      .replace(/performance\.now/g, '(()=>0)')
      .replace(/requestAnimationFrame/g, '(f=>setTimeout(f,0))')
      + '\nreturn window.audioAnalysis;'
  );
  const scope = {
    audioAnalysis: null,
    currentTrackId: null,
    requestAudioAnalysis: null,
    audioClock: null,
    eqBands: null,
    setEQGain: null,
    getEQGain: null,
    analyzeNow: null,
    getAudioAnalysisBands: null
  };
  // The engine writes to window.*, so we pass our object as window.
  const fakeWindow = Object.create(null);
  engine(fakeWindow);
  const ae = fakeWindow.audioAnalysis;
  assert.ok(ae, 'engine self-initialises');
  assert.strictEqual(typeof fakeWindow.analyzeNow, 'function');
  assert.strictEqual(typeof fakeWindow.getAudioAnalysisBands, 'function');
  // No segments loaded → null bands.
  assert.strictEqual(fakeWindow.getAudioAnalysisBands(), null);
  // Load segments and switch track: bands are available with current track id.
  const fakeClock = {
    isPlaying: false,
    setProgress: function (ms) { this._ms = ms; },
    getCurrentTime: function () { return this._ms || 0; },
    pause: function () { this._paused = this._ms; this.isPlaying = false; },
    resume: function () { this._ms = this._paused; this.isPlaying = true; },
    setPausedAt: function (ms) { this._paused = ms; }
  };
  // Replace the module's internal clock with the test clock so we can drive it.
  Object.defineProperty(fakeWindow, 'audioClock', { value: fakeClock, writable: true });
  fakeClock.setProgress(0);
  fakeClock.resume();
  fakeWindow.currentTrackId = 'abc123';
  ae.loadAnalysis({
    segments: [
      { start: 0, duration: 2, loudness_max: -12, pitches: [0.8,0.6,0.4,0.2,0.1,0.05,0.03,0.02,0.01,0.01,0.01,0.01], timbre: [10,8,6,4,2,1,0.5,0.3,0.2,0.1,0.1,0.1] },
      { start: 2, duration: 2, loudness_max: -20, pitches: [0.2,0.3,0.5,0.6,0.7,0.8,0.9,0.95,0.98,0.99,0.99,0.99], timbre: [1,2,3,4,5,6,7,8,9,10,10,10] }
    ]
  });
  fakeClock.setProgress(0);
  const first = fakeWindow.getAudioAnalysisBands().frequencies;
  fakeClock.setProgress(1000);
  const bands = fakeWindow.getAudioAnalysisBands();
  assert.ok(bands);
  assert.strictEqual(bands.trackId, 'abc123');
  assert.strictEqual(bands.frequencies.length, 19);
  assert.ok(bands.frequencies.some((v) => v > 0), 'bands should not be all-zero with non-zero pitches');
  fakeClock.setProgress(2000);
  const second = fakeWindow.getAudioAnalysisBands().frequencies;
  assert.ok(bands.frequencies[0] < first[0] && bands.frequencies[0] > second[0],
    'spectrum blends neighboring segment values between their starts');
  fakeClock.setProgress(4500);
  assert.ok(fakeWindow.getAudioAnalysisBands().frequencies.every((v) => v === 0),
    'spectrum is silent after the final segment ends');
  // Track id is carried through so winamp.js's guard (trackId === state.trackId)
  // can drop stale data; the engine itself just reflects the current track.
  fakeWindow.currentTrackId = 'def456';
  const mismatched = fakeWindow.getAudioAnalysisBands();
  assert.strictEqual(mismatched.trackId, 'def456');
});

test('winamp.js realBands resamples and applies EQ, falls back when empty', () => {
  const eq = { on: true, preamp: 50, bands: [50, 50, 50, 50, 50, 50, 50, 50, 50, 50] };
  const out = new Array(19);
  // Empty source → no override (renderer must fallback).
  assert.strictEqual(W.realBands([], eq, out), false);
  assert.strictEqual(W.realBands(null, eq, out), false);
  // Valid 19-band source → filled output in [0,1] and returns true.
  const src = new Array(19).fill(0);
  src[0] = 0.5; src[9] = 0.25; src[18] = 0.1;
  assert.strictEqual(W.realBands(src, eq, out), true);
  assert.ok(out.every((v) => v >= 0 && v <= 1));
  // EQ OFF bypass: yields a flat scale (eqGainDb returns 0 -> multiplier 1).
  const off = { on: false, preamp: 50, bands: [50, 50, 50, 50, 50, 50, 50, 50, 50, 50] };
  W.realBands(src, off, out);
  assert.ok(out.every((v) => v >= 0 && v <= 1), 'EQ-off bins stay in [0,1]');
  assert.ok(Math.max.apply(null, out) > 0, 'EQ-off still renders non-zero bins');
  // A boost (bands above 50) scales up vs a cut; both stay bounded.
  const boost = { on: true, preamp: 80, bands: [80, 80, 80, 80, 80, 80, 80, 80, 80, 80] };
  const boosted = new Array(19);
  W.realBands(src, boost, boosted);
  assert.ok(Math.max.apply(null, boosted) > Math.max.apply(null, out), 'boost raises bins');
  assert.ok(boosted.every((v) => v <= 1), 'boosted bins clamp at 1');
});
