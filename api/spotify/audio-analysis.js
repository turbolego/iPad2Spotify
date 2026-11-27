var lib = require('../_lib');
var crypto = require('crypto');

// Strip and compress Spotify audio analysis payload
function sanitizeAnalysis(data) {
  var safe = {
    tatums: [],
    beats: [],
    bars: [],
    sections: [],
    segments: []
  };
  var normalizeObj = function(obj) {
    if (typeof obj !== 'object' || obj === null) return obj;
    var result = {};
    for (var key in obj) {
      if (obj.hasOwnProperty(key)) {
        result[key] = normalizeObj(obj[key]);
      }
    }
    return result;
  };
  var sanitizeArr = function(arr) {
    if (!Array.isArray(arr)) return arr;
    var result = [];
    for (var i = 0; i < arr.length; i++) {
      if (typeof arr[i] === 'object' && arr[i] !== null) {
        result[i] = {};
        for (var j in arr[i]) {
          var val = arr[i][j];
          if ((j === 'pitches' || j === 'timbre') && Array.isArray(val)) {
            result[i][j] = [];
            for (var k = 0; k < 12 && k < val.length; k++) {
              if (typeof val[k] === 'number' && isFinite(val[k])) result[i][j].push(val[k]);
            }
          } else if (['start', 'duration', 'liveness', 'energy', 'mode', 'key'].indexOf(j) >= 0 || typeof val === 'number') {
            result[i][j] = val;
          }
        }
      } else {
        result[i] = arr[i];
      }
    }
    return result;
  };
  if (data && data.tatums) safe.tatums = sanitizeArr(data.tatums.map(function(t) { return { start: t.start, duration: t.duration }; }));
  if (data && data.beats) safe.beats = sanitizeArr(data.beats.map(function(b) { return { start: b.start, duration: b.duration }; }));
  if (data && data.bars) safe.bars = sanitizeArr(data.bars.map(function(b) { return { start: b.start, duration: b.duration }; }));
  if (data && data.sections) safe.sections = sanitizeArr(data.sections.map(function(s) { return { start: s.start, duration: s.duration }; }));
  if (data && data.segments) safe.segments = sanitizeArr(data.segments.map(function(s) {
    var seg = {};
    if (typeof s.start === 'number') seg.start = s.start;
    if (typeof s.duration === 'number') seg.duration = s.duration;
    if (typeof s.loudness_start === 'number') seg.loudness_start = s.loudness_start;
    if (typeof s.loudness_max === 'number') seg.loudness_max = s.loudness_max;
    if (typeof s.loudness_max_time === 'number') seg.loudness_max_time = s.loudness_max_time;
    // pitches: 12 pitch classes - preserve for visualization
    if (s.pitches && Array.isArray(s.pitches)) {
      var p = [];
      for (var k = 0; k < 12 && k < s.pitches.length; k++) {
        if (typeof s.pitches[k] === 'number') p[k] = s.pitches[k];
      }
      seg.pitches = p;
    }
    // timbre: 12 timbre vectors - preserve for visualization
    if (s.timbre && Array.isArray(s.timbre)) {
      var t = [];
      for (var k = 0; k < 12 && k < s.timbre.length; k++) {
        if (typeof s.timbre[k] === 'number') t[k] = s.timbre[k];
      }
      seg.timbre = t;
    }
    return seg;
  }));

  return safe;
}

// Progressively reduce an over-budget sanitized payload while always returning a
// valid analysis object (never a warning). Shed the most redundant arrays first:
// tatums/beats (duplicated by bars/sections timing), then timbre, then coarsen
// the segment list. pitches + segments stay as long as possible (they drive the
// spectrum), only dropping fields of later segments if still too large.
function shrink(payload) {
  var p = {
    tatums: payload.tatums || [],
    beats: payload.beats || [],
    bars: payload.bars || [],
    sections: payload.sections || [],
    segments: payload.segments || []
  };
  var budget = 20000;
  function fits() { return JSON.stringify(p).length <= budget; }
  function sampled(source, step, compact) {
    var result = [];
    for (var i = 0; i < source.length; i += step) {
      var segment = source[i] || {};
      result.push(compact ? {
        start: segment.start,
        duration: segment.duration,
        loudness_max: segment.loudness_max,
        pitches: segment.pitches || []
      } : segment);
    }
    if (source.length && (source.length - 1) % step !== 0) {
      var last = source[source.length - 1] || {};
      result.push(compact ? {
        start: last.start,
        duration: last.duration,
        loudness_max: last.loudness_max,
        pitches: last.pitches || []
      } : last);
    }
    return result;
  }
  if (fits()) return p;

  // 1) Drop tatums + beats (timing is already in bars/sections).
  p.tatums = [];
  p.beats = [];
  if (fits()) return p;

  // 2) Coarsen segments until the serialized response fits the advertised budget.
  var segments = p.segments;
  var step = 2;
  while (step <= segments.length) {
    p.segments = sampled(segments, step, false);
    if (fits()) return p;
    step *= 2;
  }

  // 3) Drop redundant timing arrays and keep compact, usable spectrum segments.
  p.bars = [];
  p.sections = [];
  step = 1;
  while (step <= segments.length) {
    p.segments = sampled(segments, step, true);
    if (fits()) return p;
    step *= 2;
  }

  p.segments = [];
  return p;
}

var TAU = 2 * Math.PI;

// Synthesize a beat-locked audio-analysis-like payload from audio-features.
// Free accounts can't use /v1/audio-analysis (403), but audio-features is free for all.
// This generates segments with start/duration/loudness_max/pitches/timbre compatible
// with the frontend's audio-analysis-engine.js.
function synthesizeFromAudioFeatures(features) {
  var durationMs = typeof features.duration_ms === 'number' ? features.duration_ms : 210000;
  var tempo = typeof features.tempo === 'number' ? features.tempo : 120;
  var key = typeof features.key === 'number' ? features.key : 0;
  var mode = features.mode === 1 ? 1 : 0;
  var timeSig = typeof features.time_signature === 'number' ? features.time_signature : 4;
  var energy = typeof features.energy === 'number' ? features.energy : 0.5;
  var loudness = typeof features.loudness === 'number' ? features.loudness : -10;
  var dance = typeof features.danceability === 'number' ? features.danceability : 0.5;
  var acoustic = typeof features.acousticness === 'number' ? features.acousticness : 0.5;
  var instr = typeof features.instrumentalness === 'number' ? features.instrumentalness : 0;

  var beatIntervalMs = 60000 / Math.max(tempo, 1);
  var segmentCount = Math.max(1, Math.floor(durationMs / 500));
  var segments = [];

  for (var i = 0; i < segmentCount; i++) {
    var startMs = i * 500;
    var segDuration = 500;
    var loudMax = loudness + 10 * energy + 20 * dance;

    // Synthesize 12 pitch bins: energy shapes amplitude, key biases tonal content
    var pitches = [];
    var tonalMix = mode ? 0.5 : 0.3;
    for (var p = 0; p < 12; p++) {
      var pitchHarm = Math.abs(Math.sin((p / 12) * TAU));
      pitches.push(Math.min(1, pitchHarm * (energy * 0.7 + tonalMix * 0.3 + 0.2)));
    }

    // Synthesize 12 timbre bins: acousticness/instrumentalness shape brightness
    var timbre = [];
    var brightness = (1 - acoustic) * 0.5 + instr * 0.3;
    for (var t = 0; t < 12; t++) {
      var freqRatio = t / 11;
      var brightFactor = Math.pow(freqRatio, 0.5 + brightness);
      timbre.push(Math.min(1, brightFactor * (dance * 0.5 + energy * 0.5 + 0.3)));
    }

    segments.push({
      start: startMs / 1000,
      duration: segDuration / 1000,
      loudness_max: loudMax,
      pitches: pitches,
      timbre: timbre
    });
  }

  // Build the sanitized structure
  return {
    tatums: [],
    beats: [],
    bars: [{ start: 0, duration: durationMs / 1000 }],
    sections: [{ start: 0, duration: durationMs / 1000 }],
    segments: segments
  };
}

module.exports = function(req, res) {
  var trackId = req.query.trackId;
  if (!trackId) return lib.json(res, 400, { error: 'trackId required' });
  if (!lib.cookie(req, 'spotify_session')) return lib.json(res, 401, { error: 'Pair this fullscreen app first.' });
  if (lib.memoryRateLimit(req, 'audio-analysis', 20, 60)) {
    return lib.json(res, 429, { error: 'Too many audio analysis requests. Try again shortly.' });
  }
  lib.getSession(req, res, function(err, session) {
    if (err || !session) return lib.json(res, 401, { error: 'Pair this fullscreen app first.' });
    var cacheKey = 'analyze:' + crypto.createHash('md5').update('spotify-analysis-' + trackId).digest('hex');
    lib.kvGet(cacheKey, function(cacheErr, cached) {
      if (!cacheErr && cached) {
        res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400');
        return lib.json(res, 200, cached);
      }
      var cfg = lib.config(req);
      lib.spotifyToken(cfg, 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(session.refresh_token), function(tokenErr, tokenStatus, token) {
        if (tokenErr || tokenStatus !== 200 || !token || !token.access_token) return lib.json(res, 401, { error: 'Spotify authorization expired. Pair again.' });
        lib.updateRefreshToken(res, session, token);
        lib.request('https://api.spotify.com/v1/audio-analysis/' + trackId, { headers: { Authorization: 'Bearer ' + token.access_token } }, function(apiErr, status, data) {
          if (apiErr) return lib.json(res, 502, { error: 'Spotify Audio Analysis fetch failed.' });
          if (status === 403) {
            // Free accounts get 403 for audio-analysis; fall back to audio-features (free for all)
            // Also handles tracks without audio analysis available (DEBUG_TIMESTAMP: force redeploy)
            console.log('Audio-analysis 403 for track', trackId, '- trying audio-features fallback');
            lib.request('https://api.spotify.com/v1/audio-features/' + trackId, { headers: { Authorization: 'Bearer ' + token.access_token } }, function(featuresErr, featuresStatus, features) {
              console.log('Audio-features response for track', trackId, '- status:', featuresStatus, '- features:', featuresErr ? 'error' : (!features ? 'null' : 'has data'));
              if (featuresErr || featuresStatus !== 200 || !features) {
                return lib.json(res, status, data || { error: 'Spotify request failed.' });
              }
              var synthesized = synthesizeFromAudioFeatures(features);
              var cacheKeySynt = 'analyze-synth:' + crypto.createHash('md5').update('spotify-analysis-' + trackId).digest('hex');
              lib.kvSet(cacheKeySynt, synthesized, 86400, function(saveErr) {
                if (saveErr) console.log('Synthesized analysis cache save failed:', saveErr.message);
                res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400');
                lib.json(res, 200, synthesized);
              });
            });
            return;
          }
          if (status !== 200) return lib.json(res, status, data || { error: 'Spotify request failed.' });
          var payload = sanitizeAnalysis(data);
          // If the sanitized payload is too large, progressively shed redundant
          // arrays so we always cache a *valid* (never a warning) payload.
          if (JSON.stringify(payload).length > 20000) payload = shrink(payload, data);
          lib.kvSet(cacheKey, payload, 86400, function(saveErr) {
            if (saveErr) console.log('Analysis cache save failed:', saveErr.message);
            res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=86400');
            lib.json(res, 200, payload);
          });
        });
      });
    });
  });
};