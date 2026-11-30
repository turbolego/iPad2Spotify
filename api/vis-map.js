var lib = require('./_lib');
var kv = require('./_kv');
var visualPlan = require('../public/js/visual-plan');

var USER_AGENT = 'iPad2Spotify/1.0 (https://github.com/turbolego/iPad2Spotify)';
var MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var ARCHIVE_FIELDS = 'rhythm.bpm;rhythm.danceability;rhythm.onset_rate;lowlevel.average_loudness;tonal.key_key;tonal.key_scale';

function finite(value, min, max) {
  return typeof value === 'number' && isFinite(value) && value >= min && value <= max;
}
function normalizeFeatures(data) {
  var rhythm = data && data.rhythm;
  if (!rhythm || !finite(rhythm.bpm, 20, 300)) return null;
  var features = { bpm: rhythm.bpm };
  var loudness = data.lowlevel && data.lowlevel.average_loudness;
  if (finite(loudness, 0, 1)) features.loudness = loudness;
  // Essentia danceability usually ranges from 0 to ~3, not Spotify's 0..1 scale.
  if (finite(rhythm.danceability, 0, Number.MAX_VALUE)) features.danceability = Math.min(1, rhythm.danceability / 3);
  if (finite(rhythm.onset_rate, 0, 100)) features.onset_rate = rhythm.onset_rate;
  var tonal = data.tonal || {};
  var keys = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var key = keys.indexOf(tonal.key_key);
  if (key >= 0) features.key = key;
  if (tonal.key_scale === 'minor' || tonal.key_scale === 'major') features.mode = tonal.key_scale === 'major' ? 1 : 0;
  return features;
}

function normalizeReccoFeatures(data) {
  if (!data || !finite(data.tempo, 20, 300)) return null;
  var features = { bpm: data.tempo };
  ['energy', 'danceability'].forEach(function (name) {
    if (finite(data[name], 0, 1)) features[name] = data[name];
  });
  // A bounded visual loudness scale, not AcousticBrainz's average_loudness metric.
  if (finite(data.loudness, -100, 20)) features.loudness = Math.max(0, Math.min(1, (data.loudness + 60) / 60));
  if (finite(data.key, 0, 11) && Math.floor(data.key) === data.key) features.key = data.key;
  if (data.mode === 0 || data.mode === 1) features.mode = data.mode;
  return features;
}

module.exports = function (req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return lib.json(res, 405, { error: 'Expected GET.' });
  }
  var query = req.query || {}, trackId = query.track_id, isrc = query.isrc;
  if (!trackId) return lib.json(res, 400, { error: 'Missing track_id' });
  if (typeof trackId !== 'string' || !/^[a-zA-Z0-9]{1,100}$/.test(trackId)) return lib.json(res, 400, { error: 'Invalid track_id format' });
  if (isrc != null && (typeof isrc !== 'string' || (isrc !== '' && !/^[A-Z]{2}[A-Z0-9]{3}[0-9]{7}$/.test(isrc)))) {
    return lib.json(res, 400, { error: 'Invalid song ISRC.' });
  }
  isrc = isrc || '';
  var rawDuration = query.duration_ms;
  var duration = typeof rawDuration === 'string' && /^[0-9]+$/.test(rawDuration) ? Number(rawDuration) : rawDuration;
  if (!finite(duration, 1, 86400000) || Math.floor(duration) !== duration) {
    return lib.json(res, 400, { error: 'A valid duration_ms is required for recording matching.' });
  }
  if (!lib.cookie(req, 'spotify_session')) return lib.json(res, 401, { error: 'Pair this fullscreen app first.' });
  if (lib.memoryRateLimit(req, 'vismap', 20, 60)) return lib.json(res, 429, { error: 'Too many song-feature requests. Try again shortly.' });
  lib.getSession(req, res, function (sessionErr, session) {
    if (sessionErr || !session) return lib.json(res, 401, { error: 'Session expired. Pair again.' });
    var cacheKey = 'acousticbrainz-profile:v1:' + isrc + ':' + duration;
    var reccoKey = 'reccobeats-profile:v1:' + trackId + ':' + isrc + ':' + duration;
    var reccoCooldownKey = 'rate:reccobeats-cooldown';
    var options = { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, timeout: 6000 };
    var reccoFailure;
    function unavailable(status, error) {
      return lib.json(res, status, { error: error, visual_plan: visualPlan.create(trackId, duration) });
    }
    function failArchive(status, error) {
      if (status === 404 && (reccoFailure.status === 429 || reccoFailure.status === 503 || reccoFailure.status === 502)) status = reccoFailure.status;
      if ((status === 429 || status === 503) && reccoFailure.retryAfter) res.setHeader('Retry-After', reccoFailure.retryAfter);
      return unavailable(status, reccoFailure.error + ' ' + error);
    }
    function reply(entry) {
      if (entry.error) return failArchive(404, entry.error);
      lib.json(res, 200, {
        type: 'track_profile', track_id: trackId, isrc: isrc, source: 'acousticbrainz',
        mbid: entry.mbid, synthetic_bands: true, features: entry.features, fallback_reason: reccoFailure.error,
        visual_plan: visualPlan.create(trackId, duration, entry.features)
      });
    }
    function save(entry) {
      lib.kvSet(cacheKey, entry, entry.error ? 3600 : 604800, function (saveErr) {
        if (saveErr) console.error('Free song-feature cache save failed:', saveErr.message);
        reply(entry);
      });
    }
    function fetchArchive() {
      if (!isrc) return failArchive(reccoFailure.status, 'No ISRC for AcousticBrainz lookup. Set visual tempo in Options.');
      lib.kvGet(cacheKey, function (cacheErr, cached) {
        if (cacheErr) return failArchive(503, 'Song-feature cache is unavailable. Generated visuals remain available.');
        if (cached) return reply(cached);
        // A shared reservation caps all serverless instances below MusicBrainz's 1 request/s limit.
        var reservedAt = Date.now();
        kv.kvIncr('rate:musicbrainz-song-features', 2, function (limitErr, count) {
          if (limitErr || Date.now() - reservedAt >= 1000) {
            return failArchive(503, 'Free song-lookup rate limiter is unavailable. Try again later.');
          }
          if (Number(count) !== 1) {
            res.setHeader('Retry-After', '2');
            return failArchive(429, 'Free song lookup is busy. Try again shortly.');
          }
          lib.request('https://musicbrainz.org/ws/2/isrc/' + isrc + '?fmt=json', options, function (err, status, data) {
            if (err) return failArchive(502, 'MusicBrainz recording lookup failed.');
            if (status === 404) return save({ error: 'No MusicBrainz recording for this ISRC. Set visual tempo in Options.' });
            if (status !== 200) return failArchive(status === 429 || status === 503 ? status : 502, 'MusicBrainz unavailable (HTTP ' + status + ').');
            if (!data || data.isrc !== isrc || !Array.isArray(data.recordings)) {
              return failArchive(502, 'MusicBrainz returned invalid recording data.');
            }
            var candidates = data.recordings.filter(function (r) {
              return r && typeof r.id === 'string' && MBID.test(r.id) &&
                ((data.recordings.length === 1 && r.length == null) || (finite(r.length, 1, 86400000) && Math.abs(r.length - duration) <= 5000));
            });
            if (candidates.length !== 1) return save({ error: 'No unambiguous recording match. Set visual tempo in Options.' });
            var mbid = candidates[0].id.toLowerCase();
            var url = 'https://acousticbrainz.org/api/v1/low-level?recording_ids=' + mbid + '&features=' + encodeURIComponent(ARCHIVE_FIELDS);
            lib.request(url, options, function (archiveErr, archiveStatus, archiveData) {
              if (archiveErr) return failArchive(502, 'AcousticBrainz feature lookup failed.');
              if (archiveStatus === 404) return save({ error: 'No AcousticBrainz data for this song. Set visual tempo in Options.' });
              if (archiveStatus !== 200) return failArchive(archiveStatus === 429 || archiveStatus === 503 ? archiveStatus : 502, 'AcousticBrainz unavailable (HTTP ' + archiveStatus + ').');
              if (!archiveData || typeof archiveData !== 'object' || Array.isArray(archiveData)) {
                return failArchive(502, 'AcousticBrainz returned invalid feature data.');
              }
              var recording = archiveData[mbid] && archiveData[mbid]['0'];
              if (!recording) return save({ error: 'No AcousticBrainz data for this song. Set visual tempo in Options.' });
              var length = recording.metadata && recording.metadata.audio_properties && recording.metadata.audio_properties.length;
              if (!finite(length, 0.001, 86400)) return failArchive(502, 'AcousticBrainz returned invalid recording duration.');
              if (Math.abs(length * 1000 - duration) > 5000) {
                return save({ error: 'Archive recording duration does not match this song. Set visual tempo in Options.' });
              }
              var features = normalizeFeatures(recording);
              if (!features) return failArchive(502, 'AcousticBrainz returned invalid song features.');
              save({ mbid: mbid, features: features });
            });
          });
        });
      });
    }
    function fallback(status, error, headers, missing) {
      reccoFailure = { status: status, error: error };
      var retryAfter = headers && headers['retry-after'];
      if (typeof retryAfter === 'string') {
        var seconds = Number(retryAfter);
        if (!isFinite(seconds)) seconds = Math.ceil((Date.parse(retryAfter) - Date.now()) / 1000);
        if (isFinite(seconds) && seconds >= 0) reccoFailure.retryAfter = String(Math.ceil(seconds));
      }
      if ((status === 429 || status === 503) && Number(reccoFailure.retryAfter) > 0) {
        var seconds = Number(reccoFailure.retryAfter);
        return lib.kvSet(reccoCooldownKey, { until: Date.now() + seconds * 1000 }, seconds, function (saveErr) {
          if (saveErr) console.error('ReccoBeats cooldown save failed:', saveErr.message);
          fetchArchive();
        });
      }
      if (missing) {
        return lib.kvSet(reccoKey, reccoFailure, 3600, function (saveErr) {
          if (saveErr) console.error('ReccoBeats miss cache save failed:', saveErr.message);
          fetchArchive();
        });
      }
      fetchArchive();
    }
    function replyRecco(entry) {
      lib.json(res, 200, {
        type: 'track_profile', track_id: trackId, isrc: isrc, source: 'reccobeats',
        recco_id: entry.id, synthetic_bands: true, features: entry.features,
        visual_plan: visualPlan.create(trackId, duration, entry.features)
      });
    }
    lib.kvGet(reccoKey, function (cacheErr, cached) {
      if (cacheErr) return unavailable(503, 'Song-feature cache is unavailable. Generated visuals remain available.');
      if (cached) {
        if (!cached.error) return replyRecco(cached);
        reccoFailure = cached;
        return fetchArchive();
      }
      lib.kvGet(reccoCooldownKey, function (cooldownErr, cooldown) {
        if (cooldownErr) return fallback(503, 'ReccoBeats cooldown store is unavailable.');
        if (cooldown && finite(cooldown.until, Date.now() + 1, Number.MAX_VALUE)) {
          reccoFailure = { status: 429, error: 'ReccoBeats is cooling down.', retryAfter: String(Math.ceil((cooldown.until - Date.now()) / 1000)) };
          return fetchArchive();
        }
        fetchRecco();
      });
    });
    function fetchRecco() {
      var reservedAt = Date.now();
      kv.kvIncr('rate:reccobeats-song-features', 2, function (limitErr, count) {
        if (limitErr || Date.now() - reservedAt >= 1000) return fallback(503, 'ReccoBeats rate limiter is unavailable.');
        if (Number(count) !== 1) return fallback(429, 'ReccoBeats lookup is busy.', { 'retry-after': '2' });
        lib.request('https://api.reccobeats.com/v1/track?ids=' + encodeURIComponent(trackId), options, function (err, status, data, text, headers) {
          if (err) return fallback(502, 'ReccoBeats track lookup failed.');
          if (status === 404) return fallback(404, 'No ReccoBeats track match.', null, true);
          if (status !== 200) return fallback(status === 429 || status === 503 ? status : 502, 'ReccoBeats unavailable (HTTP ' + status + ').', headers);
          if (!data || !Array.isArray(data.content)) return fallback(502, 'ReccoBeats returned invalid track data.');
          var candidates = data.content.filter(function (track) {
            return track && typeof track.id === 'string' && MBID.test(track.id) &&
              track.href === 'https://open.spotify.com/track/' + trackId &&
              (!isrc || track.isrc === isrc) && finite(track.durationMs, 1, 86400000) &&
              Math.abs(track.durationMs - duration) <= 5000;
          });
          if (candidates.length !== 1) return fallback(404, 'No unambiguous ReccoBeats recording match.', null, true);
          var id = candidates[0].id;
          lib.request('https://api.reccobeats.com/v1/track/' + id + '/audio-features', options, function (featureErr, featureStatus, featureData, featureText, featureHeaders) {
            if (featureErr) return fallback(502, 'ReccoBeats feature lookup failed.');
            if (featureStatus === 404) return fallback(404, 'No ReccoBeats features for this song.', null, true);
            if (featureStatus !== 200) return fallback(featureStatus === 429 || featureStatus === 503 ? featureStatus : 502, 'ReccoBeats unavailable (HTTP ' + featureStatus + ').', featureHeaders);
            var features = normalizeReccoFeatures(featureData);
            if (!features || featureData.id !== id || featureData.href !== candidates[0].href || featureData.isrc !== candidates[0].isrc) {
              return fallback(502, 'ReccoBeats returned invalid song features.');
            }
            var entry = { id: id, features: features };
            lib.kvSet(reccoKey, entry, 604800, function (saveErr) {
              if (saveErr) console.error('ReccoBeats feature cache save failed:', saveErr.message);
              replyRecco(entry);
            });
          });
        });
      });
    }
  });
};
