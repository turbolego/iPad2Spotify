var test = require('node:test');
var assert = require('node:assert');
var helpers = require('./helpers');
var lib = require('../api/_lib');
var kv = require('../api/_kv');
var visMap = require('../api/vis-map');
var visualPlan = require('../public/js/visual-plan');

var ISRC = 'USATO1400522';
var MBID = '82cdbc5f-f35b-4792-9a6c-f53c4914990b';
var RECCO_ID = '2163b087-c536-4fe3-8034-3251051402a8';
function reccoTrack(overrides) {
  return Object.assign({ id: RECCO_ID, href: 'https://open.spotify.com/track/abc123', isrc: ISRC, durationMs: 200000 }, overrides);
}
function reccoFeatures(overrides) {
  return Object.assign(reccoTrack(), { tempo: 90.495, energy: 0.0304, danceability: 0.355, loudness: -20.479, key: 1, mode: 1 }, overrides);
}
function archive(overrides) {
  var recording = Object.assign({
    rhythm: { bpm: 140, danceability: 1.5, onset_rate: 4 },
    lowlevel: { average_loudness: 0.8 },
    tonal: { key_key: 'A#', key_scale: 'minor' },
    metadata: { audio_properties: { length: 200.1 } }
  }, overrides);
  var data = {}; data[MBID] = { '0': recording };
  return data;
}
function callHandler(options) {
  options = options || {};
  var counters = options.counters || {};
  counters.requests = [];
  counters.reccoRequests = [];
  var originals = {}, originalIncr = kv.kvIncr;
  var replacements = {
    memoryRateLimit: function () { return !!options.limited; },
    getSession: function (req, res, done) { done(null, options.expired ? null : { refresh_token: 'test-token' }); },
    kvGet: function (key, done) {
      if (key === 'rate:reccobeats-cooldown') return done(null, options.cooldown);
      if (key.indexOf('reccobeats-profile:') === 0) {
        counters.reccoKey = key;
        return done(options.reccoCacheError, options.recco ? options.reccoCached : { status: 404, error: 'No ReccoBeats track match.' });
      }
      counters.cacheKey = key; done(options.cacheError, options.cached);
    },
    kvSet: function (key, data, ttl, done) {
      if (key === 'rate:reccobeats-cooldown') { counters.cooldown = data; counters.cooldownTtl = ttl; }
      else { counters.saved = data; counters.ttl = ttl; }
      done(null);
    },
    request: function (url, opts, done) {
      if (url.indexOf('https://api.reccobeats.com/') === 0) {
        counters.reccoRequests.push({ url: url, options: opts });
        var reccoResponse = options.reccoResponses && options.reccoResponses[counters.reccoRequests.length - 1];
        if (reccoResponse) return done(reccoResponse[2], reccoResponse[0], reccoResponse[1], '', reccoResponse[3]);
        return done(null, 200, counters.reccoRequests.length === 1 ? { content: [reccoTrack()] } : reccoFeatures());
      }
      counters.requests.push({ url: url, options: opts });
      var response = options.responses && options.responses[counters.requests.length - 1];
      if (response) return done(response[2], response[0], response[1]);
      done(null, 200, counters.requests.length === 1 ?
        { isrc: ISRC, recordings: [{ id: MBID, length: 200000 }] } : archive());
    }
  };
  Object.keys(replacements).forEach(function (key) { originals[key] = lib[key]; lib[key] = replacements[key]; });
  kv.kvIncr = function (key, ttl, done) {
    counters.limitKey = key;
    done(options.limitError, (options.busy || (options.reccoBusy && key === 'rate:reccobeats-song-features')) ? 2 : 1);
  };
  var req = helpers.fakeReq(options.method || 'GET', '/api/vis-map', options.noCookie ? '' : 'spotify_session=paired');
  req.query = options.query || { track_id: 'abc123', isrc: ISRC, duration_ms: '200000' };
  var res = helpers.fakeRes();
  try { visMap(req, res); return res; }
  finally {
    Object.keys(originals).forEach(function (key) { lib[key] = originals[key]; });
    kv.kvIncr = originalIncr;
  }
}

test('free song features map ISRC through MusicBrainz to the compact AcousticBrainz archive', function () {
  var counters = {};
  var res = callHandler({ counters: counters }), body = helpers.resBody(res);
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(counters.requests[0].url, 'https://musicbrainz.org/ws/2/isrc/' + ISRC + '?fmt=json');
  assert.match(counters.requests[1].url, new RegExp('^https://acousticbrainz.org/api/v1/low-level\\?recording_ids=' + MBID));
  assert.match(decodeURIComponent(counters.requests[1].url), /features=rhythm.bpm;rhythm.danceability/);
  counters.requests.forEach(function (request) {
    assert.deepStrictEqual(request.options.headers, {
      'User-Agent': 'iPad2Spotify/1.0 (https://github.com/turbolego/iPad2Spotify)', Accept: 'application/json'
    });
  });
  assert.ok(visualPlan.valid(body.visual_plan, 'abc123', 200000));
  delete body.visual_plan;
  assert.deepStrictEqual(body, {
    type: 'track_profile', track_id: 'abc123', isrc: ISRC, source: 'acousticbrainz',
    mbid: MBID, synthetic_bands: true, fallback_reason: 'No ReccoBeats track match.',
    features: { bpm: 140, loudness: 0.8, danceability: 0.5, onset_rate: 4, key: 10, mode: 0 }
  });
  assert.ok(Buffer.byteLength(res.body) < 12000);
  assert.strictEqual(body.frames, undefined);
  assert.strictEqual(res.headers['Cache-Control'], 'no-store');
  assert.strictEqual(counters.ttl, 604800);
  assert.strictEqual(counters.cacheKey, 'acousticbrainz-profile:v1:' + ISRC + ':200000');
});

test('ReccoBeats is first and maps exact Spotify identity to normalized features without archive calls', function () {
  var counters = {}, res = callHandler({ recco: true, counters: counters });
  assert.strictEqual(res.statusCode, 200);
  assert.deepStrictEqual(counters.reccoRequests.map(function (r) { return r.url; }), [
    'https://api.reccobeats.com/v1/track?ids=abc123',
    'https://api.reccobeats.com/v1/track/' + RECCO_ID + '/audio-features'
  ]);
  var body = helpers.resBody(res);
  assert.ok(visualPlan.valid(body.visual_plan, 'abc123', 200000));
  delete body.visual_plan;
  assert.deepStrictEqual(body, {
    type: 'track_profile', track_id: 'abc123', isrc: ISRC, source: 'reccobeats', recco_id: RECCO_ID,
    synthetic_bands: true, features: { bpm: 90.495, energy: 0.0304, danceability: 0.355, loudness: (-20.479 + 60) / 60, key: 1, mode: 1 }
  });
  assert.strictEqual(counters.requests.length, 0);
  assert.strictEqual(counters.reccoKey, 'reccobeats-profile:v1:abc123:' + ISRC + ':200000');
  assert.strictEqual(counters.ttl, 604800);
  assert.strictEqual(counters.limitKey, 'rate:reccobeats-song-features');
  counters.reccoRequests.forEach(function (r) {
    assert.strictEqual(r.options.headers.Authorization, undefined);
    assert.strictEqual(r.options.headers.Cookie, undefined);
  });
});

test('ReccoBeats works without ISRC and cached primary features avoid all providers', function () {
  var counters = {};
  var res = callHandler({ recco: true, counters: counters, query: { track_id: 'abc123', duration_ms: 200000 } });
  assert.strictEqual(res.statusCode, 200);
  assert.strictEqual(helpers.resBody(res).isrc, '');
  res = callHandler({ recco: true, reccoCached: { id: RECCO_ID, features: { bpm: 100 } }, counters: counters });
  assert.strictEqual(helpers.resBody(res).source, 'reccobeats');
  assert.ok(visualPlan.valid(helpers.resBody(res).visual_plan, 'abc123', 200000));
  assert.strictEqual(counters.reccoRequests.length, 0);
  assert.strictEqual(counters.requests.length, 0);
});

test('server plans accompany provider errors without hiding errors or adding cache operations', function () {
  var counters = {}, res = callHandler({ cached: { error: 'No archive data.' }, counters: counters });
  var body = helpers.resBody(res);
  assert.strictEqual(res.statusCode, 404);
  assert.match(body.error, /No archive data/);
  assert.ok(visualPlan.valid(body.visual_plan, 'abc123', 200000));
  assert.strictEqual(counters.saved, undefined);
  assert.strictEqual(counters.requests.length, 0);
  assert.deepStrictEqual(body.visual_plan, helpers.resBody(callHandler({ reccoCacheError: new Error('cache down') })).visual_plan);
});

test('ReccoBeats misses, malformed features, outages and rate limits fall back to AcousticBrainz', function () {
  [
    [[200, { content: [] }]], [[200, null]], [[404, {}]], [[500, {}]],
    [[0, null, new Error('network')]], [[429, {}, null, { 'retry-after': '8' }]],
    [null, [404, {}]], [null, [503, {}]], [null, [200, reccoFeatures({ tempo: 0 })]],
    [null, [200, reccoFeatures({ id: MBID })]], [null, [200, reccoFeatures({ isrc: 'OTHER' })]]
  ].forEach(function (responses) {
    var counters = {}, res = callHandler({ recco: true, reccoResponses: responses, counters: counters });
    assert.strictEqual(res.statusCode, 200);
    assert.strictEqual(helpers.resBody(res).source, 'acousticbrainz');
    assert.match(helpers.resBody(res).fallback_reason, /ReccoBeats/);
    assert.strictEqual(counters.requests.length, 2);
  });
});

test('ReccoBeats matching accepts five seconds and rejects mismatches or ambiguous recordings', function () {
  var res = callHandler({ recco: true, reccoResponses: [[200, { content: [reccoTrack({ durationMs: 205000 })] }]] });
  assert.strictEqual(helpers.resBody(res).source, 'reccobeats');
  [
    [reccoTrack({ durationMs: 205001 })], [reccoTrack({ href: 'https://open.spotify.com/track/other' })],
    [reccoTrack({ isrc: 'OTHER' })], [reccoTrack({ id: 'not-a-uuid' })], [reccoTrack(), reccoTrack()]
  ].forEach(function (tracks) {
    res = callHandler({ recco: true, reccoResponses: [[200, { content: tracks }]] });
    assert.strictEqual(helpers.resBody(res).source, 'acousticbrainz');
  });
});

test('ReccoBeats optional fields retain their own scales and omit invalid values', function () {
  var res = callHandler({ recco: true, reccoResponses: [null, [200, reccoFeatures({
    loudness: -60, energy: '0.5', danceability: 2, key: -1, mode: 3
  })]] });
  assert.deepStrictEqual(helpers.resBody(res).features, { bpm: 90.495, loudness: 0 });
  res = callHandler({ recco: true, reccoResponses: [null, [200, reccoFeatures({ loudness: 0, energy: 0, danceability: 1 })]] });
  assert.deepStrictEqual(helpers.resBody(res).features, { bpm: 90.495, loudness: 1, energy: 0, danceability: 1, key: 1, mode: 1 });
});

test('both-provider failure reports reasons and preserves Retry-After without caching outages', function () {
  var counters = {}, res = callHandler({
    recco: true, counters: counters,
    reccoResponses: [[429, {}, null, { 'retry-after': '8' }]],
    cached: { error: 'No AcousticBrainz data.' }
  });
  assert.strictEqual(res.statusCode, 429);
  assert.strictEqual(res.headers['Retry-After'], '8');
  assert.match(helpers.resBody(res).error, /ReccoBeats.*No AcousticBrainz/);
  assert.strictEqual(counters.saved, undefined);
  assert.strictEqual(counters.cooldownTtl, 8);
  res = callHandler({
    recco: true, counters: counters, cooldown: { until: Date.now() + 60000 },
    cached: { mbid: MBID, features: { bpm: 100 } }
  });
  assert.strictEqual(helpers.resBody(res).source, 'acousticbrainz');
  assert.strictEqual(counters.reccoRequests.length, 0, 'a shared cooldown must prevent another track lookup');
  res = callHandler({ recco: true, reccoResponses: [[200, { content: [] }]], query: { track_id: 'abc123', duration_ms: 200000 }, counters: counters });
  assert.strictEqual(res.statusCode, 404);
  assert.match(helpers.resBody(res).error, /No ISRC.*Set visual tempo/);
  assert.strictEqual(counters.ttl, 3600);
  assert.strictEqual(counters.requests.length, 0);
  res = callHandler({ recco: true, reccoBusy: true, cached: { mbid: MBID, features: { bpm: 100 } }, counters: counters });
  assert.strictEqual(helpers.resBody(res).source, 'acousticbrainz');
  assert.strictEqual(counters.reccoRequests.length, 0);
  assert.strictEqual(callHandler({ recco: true, reccoCacheError: new Error('KV failed') }).statusCode, 503);
});

test('cached descriptors avoid both free APIs and can serve another Spotify ID for the same recording', function () {
  var counters = {};
  var cached = { mbid: MBID, features: { bpm: 140 } };
  var res = callHandler({
    cached: cached, counters: counters,
    query: { track_id: 'other123', isrc: ISRC, duration_ms: 200000 }
  });
  assert.strictEqual(helpers.resBody(res).track_id, 'other123');
  assert.deepStrictEqual(helpers.resBody(res).features, cached.features);
  assert.strictEqual(counters.requests.length, 0);
  assert.strictEqual(counters.limitKey, undefined);
});

test('shared MusicBrainz rate limiting fails closed without any upstream fan-out', function () {
  var counters = {};
  var res = callHandler({ busy: true, counters: counters });
  assert.strictEqual(res.statusCode, 429);
  assert.strictEqual(res.headers['Retry-After'], '2');
  assert.strictEqual(counters.requests.length, 0);
  assert.strictEqual(counters.limitKey, 'rate:musicbrainz-song-features');
  assert.strictEqual(callHandler({ limitError: new Error('KV failed') }).statusCode, 503);
  assert.strictEqual(callHandler({ cacheError: new Error('KV failed') }).statusCode, 503);
});

test('unmatched and ambiguous recordings retain a negative cache, not invented measurements', function () {
  [
    { isrc: ISRC, recordings: [] },
    { isrc: ISRC, recordings: [{ id: MBID, length: 300000 }] },
    { isrc: ISRC, recordings: [{ id: MBID, length: 200000 }, { id: '11111111-1111-1111-1111-111111111111', length: 200000 }] }
  ].forEach(function (data) {
    var counters = {};
    var res = callHandler({ responses: [[200, data]], counters: counters });
    assert.strictEqual(res.statusCode, 404);
    assert.strictEqual(counters.requests.length, 1);
    assert.strictEqual(counters.ttl, 3600);
    assert.strictEqual(helpers.resBody(res).features, undefined);
  });
  var res = callHandler({ cached: { error: 'No archive match' } });
  assert.strictEqual(res.statusCode, 404);
});

test('missing archive data and mismatched archive duration do not become song features', function () {
  [{}, archive({ metadata: { audio_properties: { length: 220 } } })].forEach(function (data) {
    var counters = {};
    var res = callHandler({ responses: [null, [200, data]], counters: counters });
    assert.strictEqual(res.statusCode, 404);
    assert.strictEqual(counters.ttl, 3600);
    assert.strictEqual(helpers.resBody(res).features, undefined);
  });
});

test('recording duration matching accepts five seconds but rejects a larger difference', function () {
  assert.strictEqual(callHandler({ responses: [[200, { isrc: ISRC, recordings: [{ id: MBID, length: 205000 }] }]] }).statusCode, 200);
  assert.strictEqual(callHandler({ responses: [[200, { isrc: ISRC, recordings: [{ id: MBID, length: 205001 }] }]] }).statusCode, 404);
  assert.strictEqual(callHandler({ responses: [null, [200, archive({ metadata: { audio_properties: { length: 205 } } })]] }).statusCode, 200);
  assert.strictEqual(callHandler({ responses: [null, [200, archive({ metadata: { audio_properties: { length: 205.001 } } })]] }).statusCode, 404);
});

test('invalid identity, tempo and archive payloads are explicit upstream errors', function () {
  assert.strictEqual(callHandler({ responses: [[200, { isrc: 'OTHER', recordings: [] }]] }).statusCode, 502);
  [
    null, [], archive({ rhythm: { bpm: '140' } }), archive({ rhythm: { bpm: Infinity } }),
    archive({ metadata: { audio_properties: { length: 0 } } })
  ].forEach(function (data) {
    assert.strictEqual(callHandler({ responses: [null, [200, data]] }).statusCode, 502);
  });
});

test('provider transport failures and rate limits preserve a visible error rather than defaults', function () {
  [0, 1].forEach(function (index) {
    [429, 503, 500].forEach(function (status) {
      var responses = []; responses[index] = [status, {}];
      var res = callHandler({ responses: responses });
      assert.strictEqual(res.statusCode, status === 500 ? 502 : status);
      assert.match(helpers.resBody(res).error, new RegExp('HTTP ' + status));
    });
    var responses = []; responses[index] = [0, null, new Error('network')];
    assert.strictEqual(callHandler({ responses: responses }).statusCode, 502);
    responses[index] = [404, {}];
    assert.strictEqual(callHandler({ responses: responses }).statusCode, 404);
  });
});

test('optional invalid descriptors are omitted and Essentia danceability is correctly scaled', function () {
  var res = callHandler({ responses: [null, [200, archive({
    rhythm: { bpm: 60, danceability: 6, onset_rate: NaN },
    lowlevel: { average_loudness: -1 }, tonal: { key_key: 'unknown', key_scale: 'unknown' }
  })]] });
  assert.deepStrictEqual(helpers.resBody(res).features, { bpm: 60, danceability: 1 });
});

test('free lookup validates and authenticates requests before any upstream work', function () {
  [
    [{ method: 'POST' }, 405], [{ query: {} }, 400],
    [{ query: { track_id: 'bad/id' } }, 400], [{ query: { track_id: ['abc123'] } }, 400],
    [{ query: { track_id: 'abc123', isrc: 'bad' } }, 400],
    [{ query: { track_id: 'abc123', isrc: ISRC, duration_ms: ['200000'] } }, 400],
    [{ noCookie: true }, 401], [{ expired: true }, 401], [{ limited: true }, 429]
  ].forEach(function (example) {
    var counters = {}, res = callHandler(Object.assign({}, example[0], { counters: counters }));
    assert.strictEqual(res.statusCode, example[1]);
    assert.strictEqual(counters.requests.length, 0);
  });
});
