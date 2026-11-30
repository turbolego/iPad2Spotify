(function (root, factory) {
  'use strict';
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VisualPlan = factory();
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var imul = Math.imul || function (a, b) {
    var ah = (a >>> 16) & 0xffff, al = a & 0xffff, bh = (b >>> 16) & 0xffff, bl = b & 0xffff;
    return ((al * bl) + (((ah * bl + al * bh) << 16) >>> 0) | 0);
  };
  function hashString(str) {
    var h = 2166136261;
    str = String(str || '');
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = imul(h, 16777619); }
    return h >>> 0;
  }
  function hash2(a, b) {
    var h = imul((a | 0) ^ imul((b | 0) + 0x9e3779b9, 0x85ebca6b), 0xc2b2ae35);
    h ^= h >>> 15; h = imul(h, 0x27d4eb2d); h ^= h >>> 13;
    return (h >>> 0) / 4294967296;
  }
  function finite(value, min, max) {
    return typeof value === 'number' && isFinite(value) && value >= min && value <= max;
  }
  function unit(features, name, fallback) {
    return finite(features[name], 0, 1) ? features[name] : fallback;
  }
  // Procedural choreography, not estimated musical sections or measured beat timestamps.
  function create(trackId, durationMs, features) {
    if (typeof trackId !== 'string' || !trackId || !finite(durationMs, 1, 86400000) || Math.floor(durationMs) !== durationMs) {
      throw new Error('Invalid visualization plan identity or duration.');
    }
    features = features || {};
    if (features.bpm !== undefined && !finite(features.bpm, 20, 300)) throw new Error('Invalid visualization plan tempo.');
    var seed = hashString(trackId), bpm = features.bpm || (78 + Math.floor(hash2(seed, 1) * 82));
    var dance = unit(features, 'danceability', 0.5), energy = unit(features, 'energy', unit(features, 'loudness', 0.65));
    var density = finite(features.onset_rate, 0, 100) ? Math.min(1, features.onset_rate / 10) : dance;
    var plan = {
      version: 1, generated: true, track_id: trackId, duration_ms: durationMs, bpm: bpm,
      patterns: { kick: [], snare: [], hat: [] }, chroma: [], sections: []
    };
    for (var beat = 0; beat < 16; beat++) {
      var downbeat = beat % 4 === 0;
      plan.patterns.kick.push(downbeat ? 1 : (dance > 0.65 || hash2(seed, 300 + beat) < density * 0.65 ? 0.65 + hash2(seed, 400 + beat) * 0.35 : 0));
      plan.patterns.snare.push(beat % 2 === 1 ? 0.7 + hash2(seed, 500 + beat) * 0.3 : 0);
    }
    for (var half = 0; half < 32; half++) {
      plan.patterns.hat.push((half % 2 === 0 ? 0.55 : 0.15 + density * 0.65) * (0.65 + hash2(seed, 600 + half) * 0.35));
    }
    var key = finite(features.key, 0, 11) && Math.floor(features.key) === features.key ? features.key : Math.floor(hash2(seed, 700) * 12);
    var scale = features.mode === 0 ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
    for (var note = 0; note < 12; note++) {
      var interval = (note - key + 12) % 12;
      plan.chroma.push(interval === 0 ? 1 : (scale.indexOf(interval) >= 0 ? 0.65 + hash2(seed, 710 + interval) * 0.3 : 0.12));
    }
    var totalBeats = durationMs * bpm / 60000;
    var sectionBeats = Math.max(32, Math.ceil(totalBeats / 64 / 4) * 4);
    var count = Math.ceil(totalBeats / sectionBeats);
    for (var section = 0; section <= count; section++) {
      plan.sections.push({
        at_ms: section === count ? durationMs : Math.round(section * sectionBeats * 60000 / bpm),
        intensity: 0.55 + hash2(seed, 800 + section) * (0.35 + energy * 0.3),
        bass: 0.55 + hash2(seed, 900 + section) * 0.65,
        bright: 0.45 + hash2(seed, 1000 + section) * 0.8
      });
    }
    return plan;
  }
  function valid(plan, trackId, durationMs) {
    if (!plan || plan.version !== 1 || plan.generated !== true || plan.track_id !== trackId ||
        plan.duration_ms !== durationMs || !finite(plan.duration_ms, 1, 86400000) ||
        Math.floor(plan.duration_ms) !== plan.duration_ms || !finite(plan.bpm, 20, 300)) return false;
    var patterns = plan.patterns;
    function vector(values, length) {
      if (!Array.isArray(values) || values.length !== length) return false;
      for (var i = 0; i < length; i++) if (!finite(values[i], 0, 1)) return false;
      return true;
    }
    if (!patterns || !vector(patterns.kick, 16) || !vector(patterns.snare, 16) ||
        !vector(patterns.hat, 32) || !vector(plan.chroma, 12)) return false;
    if (!Array.isArray(plan.sections) || plan.sections.length < 2 || plan.sections.length > 65) return false;
    var previous = -1;
    for (var s = 0; s < plan.sections.length; s++) {
      var section = plan.sections[s];
      if (!section || !finite(section.at_ms, 0, durationMs) || Math.floor(section.at_ms) !== section.at_ms ||
          section.at_ms <= previous || !finite(section.intensity, 0, 1.5) ||
          !finite(section.bass, 0, 1.5) || !finite(section.bright, 0, 1.5)) return false;
      previous = section.at_ms;
    }
    return plan.sections[0].at_ms === 0 && previous === durationMs;
  }
  function sample(plan, timeMs) {
    var sections = plan.sections, lo = 0, hi = sections.length - 1;
    timeMs = Math.max(0, Math.min(plan.duration_ms, timeMs));
    while (hi - lo > 1) {
      var mid = Math.floor((lo + hi) / 2);
      if (sections[mid].at_ms <= timeMs) lo = mid; else hi = mid;
    }
    var a = sections[lo], b = sections[hi], f = (timeMs - a.at_ms) / (b.at_ms - a.at_ms);
    f = f * f * (3 - 2 * f);
    return {
      intensity: a.intensity + (b.intensity - a.intensity) * f,
      bass: a.bass + (b.bass - a.bass) * f,
      bright: a.bright + (b.bright - a.bright) * f
    };
  }
  return { create: create, valid: valid, sample: sample, hashString: hashString, hash2: hash2 };
}));
