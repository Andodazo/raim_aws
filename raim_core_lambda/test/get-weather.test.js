'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { getWeather } = require('../lib/tools/get-weather');
const { executeTool, getToolDescription } = require('../lib/tools');

const OWM_OK = {
  name: 'Hachioji',
  sys: { country: 'JP' },
  weather: [{ main: 'Clouds', description: '曇りがち' }],
  main: { temp: 21.4, feels_like: 21.0, humidity: 70 },
  wind: { speed: 2.1 },
};

function mockFetch(t) {
  const calls = [];
  const original = global.fetch;
  global.fetch = async (url) => {
    calls.push(new URL(url));
    return { ok: true, status: 200, json: async () => OWM_OK };
  };
  t.after(() => {
    global.fetch = original;
  });
  return calls;
}

test('city が「現在地」なら現在地（緯度・経度）で引く', async (t) => {
  const calls = mockFetch(t);

  const result = await getWeather('現在地', null, 'key', {
    location: { lat: 35.7, lon: 139.3 },
  });

  assert.equal(calls[0].searchParams.get('lat'), '35.7');
  assert.equal(calls[0].searchParams.get('lon'), '139.3');
  assert.equal(calls[0].searchParams.get('q'), null);
  assert.equal(result.city, 'Hachioji');
  assert.equal(result.source, 'current_location');
});

test('都市が指定されていれば現在地より都市を優先する', async (t) => {
  const calls = mockFetch(t);

  const result = await getWeather('大阪', null, 'key', {
    location: { lat: 35.7, lon: 139.3 },
  });

  assert.equal(calls[0].searchParams.get('q'), 'Osaka');
  assert.equal(calls[0].searchParams.get('lat'), null);
  assert.equal(result.source, undefined);
});

test('場所も現在地も無ければ、API を呼ばずに聞き返すよう返す', async (t) => {
  const calls = mockFetch(t);

  const result = await getWeather(undefined, null, 'key', {});

  assert.equal(calls.length, 0);
  assert.equal(result.needs_place, true);
  // エラー扱いにしない（「調べられなかった」ではなく、場所を聞いてほしい）
  assert.equal(result.error, undefined);
});

test('executeTool が現在地を get_weather へ渡す', async (t) => {
  const calls = mockFetch(t);

  await executeTool(
    'get_weather',
    {},
    { openWeatherMapApiKey: 'key' },
    { location: { lat: 35.7, lon: 139.3 } }
  );

  assert.equal(calls[0].searchParams.get('lat'), '35.7');
});

test('場所の指定が無いときの表示文', () => {
  assert.equal(getToolDescription('get_weather', {}), '今いるあたりの天気を調べています');
  assert.equal(getToolDescription('get_weather', { city: '現在地' }), '今いるあたりの天気を調べています');
  assert.equal(getToolDescription('get_weather', { city: '東京' }), '東京の天気を調べています');
});

test('地名を英語にして引く（八王子）', async (t) => {
  const calls = mockFetch(t);

  await getWeather('八王子', null, 'key', {});

  assert.equal(calls[0].searchParams.get('q'), 'Hachioji');
});

test('空の city も現在地として扱う', async (t) => {
  const calls = mockFetch(t);

  await getWeather('', null, 'key', { location: { lat: 35.7, lon: 139.3 } });

  assert.equal(calls[0].searchParams.get('lat'), '35.7');
});

test('get_weather は city を必須にしている', () => {
  const { TOOL_DEFINITIONS } = require('../lib/tools');
  const weather = TOOL_DEFINITIONS.find((t) => t.name === 'get_weather');
  assert.deepEqual(weather.parameters.required, ['city']);
});

// ─────────────────────────────────────────────
// 今日・明日・あさっての予報（v6.18）
// ─────────────────────────────────────────────

const { summarizeDayForecast, dayOffsetOf } = require('../lib/tools/get-weather');
const { TOOL_DEFINITIONS } = require('../lib/tools');

// 日本時間の YYYY-MM-DD hh:00 を、予報の dt（秒）にする
function dtJst(date, hour) {
  return Date.parse(`${date}T${String(hour).padStart(2, '0')}:00:00+09:00`) / 1000;
}

function slot(date, hour, { main = 'Clear', description = '晴天', temp = 10, pop = 0 } = {}) {
  return {
    dt: dtJst(date, hour),
    main: { temp, temp_max: temp, temp_min: temp },
    weather: [{ main, description }],
    pop,
  };
}

// 2026-12-04 16:00（日本時間）に聞いた想定。予報は 18時から3時間ごと
const NOW = new Date('2026-12-04T16:00:00+09:00');
const FORECAST = [
  slot('2026-12-04', 18, { temp: 9 }),
  slot('2026-12-04', 21, { temp: 7 }),
  slot('2026-12-05', 0, { temp: 5, main: 'Rain', description: '小雨', pop: 0.9 }),
  slot('2026-12-05', 3, { temp: 4, main: 'Rain', description: '小雨', pop: 0.8 }),
  slot('2026-12-05', 6, { temp: 4, main: 'Clouds', description: '曇りがち', pop: 0.3 }),
  slot('2026-12-05', 9, { temp: 8, main: 'Clouds', description: '曇りがち', pop: 0.2 }),
  slot('2026-12-05', 12, { temp: 13, main: 'Clear', description: '晴天', pop: 0.1 }),
  slot('2026-12-05', 15, { temp: 14, main: 'Clouds', description: '曇りがち', pop: 0 }),
  slot('2026-12-05', 18, { temp: 10, main: 'Clear', description: '晴天', pop: 0 }),
  slot('2026-12-05', 21, { temp: 8, main: 'Clear', description: '晴天', pop: 0 }),
  slot('2026-12-06', 12, { temp: 15, main: 'Snow', description: '雪', pop: 0.6 }),
];

test('day の読み方（英語・日本語、今の天気は null）', () => {
  assert.equal(dayOffsetOf('today'), 0);
  assert.equal(dayOffsetOf('tomorrow'), 1);
  assert.equal(dayOffsetOf('day_after'), 2);
  assert.equal(dayOffsetOf('明日'), 1);
  assert.equal(dayOffsetOf('あさって'), 2);
  assert.equal(dayOffsetOf(undefined), null);
  assert.equal(dayOffsetOf('now'), null);
  assert.equal(dayOffsetOf('しあさって'), null);
});

test('明日の予報: 主な天気は昼（6〜21時）でいちばん多いもの、気温は1日全部、降水確率は昼の最大', () => {
  const result = summarizeDayForecast(FORECAST, 1, NOW);
  assert.equal(result.date, '2026-12-05');
  // 夜中の小雨は主な天気にも降水確率にも入れない。昼は 曇り3（6,9,15時）と 晴れ3（12,18,21時）で同数 → 早い方の曇り
  assert.equal(result.description, '曇りがち');
  assert.equal(result.weather, 'Clouds');
  assert.equal(result.max, 14);
  assert.equal(result.min, 4);
  assert.equal(result.rain_chance, 30);
});

test('夜に「今日」と聞かれて昼の予報がもう無ければ、残りの時間で決める', () => {
  const late = new Date('2026-12-04T22:30:00+09:00');
  const list = [slot('2026-12-04', 23, { temp: 6, main: 'Rain', description: '小雨', pop: 0.5 }), ...FORECAST.slice(2)];
  const result = summarizeDayForecast(list, 0, late);
  assert.equal(result.date, '2026-12-04');
  assert.equal(result.description, '小雨');
  assert.equal(result.rain_chance, 50);
});

test('その日の予報が無ければ null', () => {
  assert.equal(summarizeDayForecast(FORECAST, 2, new Date('2026-12-06T16:00:00+09:00')), null);
  assert.equal(summarizeDayForecast([], 1, NOW), null);
});

test('day があれば予報の API を引き、その日のまとめを返す', async (t) => {
  const calls = [];
  const original = global.fetch;
  global.fetch = async (url) => {
    calls.push(new URL(url));
    return { ok: true, status: 200, json: async () => ({ city: { name: 'Hachioji', country: 'JP' }, list: FORECAST }) };
  };
  t.after(() => { global.fetch = original; });

  const result = await getWeather('八王子', null, 'key', { day: 'tomorrow', now: NOW });

  assert.equal(calls[0].pathname, '/data/2.5/forecast');
  assert.equal(calls[0].searchParams.get('q'), 'Hachioji');
  assert.equal(result.city, 'Hachioji');
  assert.equal(result.day, '明日');
  assert.equal(result.date, '2026-12-05');
  assert.equal(result.max, 14);
  assert.equal(result.rain_chance, 30);
});

test('現在地でも予報を引ける', async (t) => {
  const calls = [];
  const original = global.fetch;
  global.fetch = async (url) => {
    calls.push(new URL(url));
    return { ok: true, status: 200, json: async () => ({ city: { name: 'Hachioji', country: 'JP' }, list: FORECAST }) };
  };
  t.after(() => { global.fetch = original; });

  const result = await getWeather('現在地', null, 'key', { day: 'day_after', now: NOW, location: { lat: 35.7, lon: 139.3 } });

  assert.equal(calls[0].pathname, '/data/2.5/forecast');
  assert.equal(calls[0].searchParams.get('lat'), '35.7');
  assert.equal(result.source, 'current_location');
  assert.equal(result.day, 'あさって');
  assert.equal(result.description, '雪');
});

test('day が無ければ今までどおり今の天気の API を引く', async (t) => {
  const calls = mockFetch(t);
  await getWeather('八王子', null, 'key', {});
  assert.equal(calls[0].pathname, '/data/2.5/weather');
});

test('予報が無い日は、天気を作らないよう失敗として返す', async (t) => {
  const original = global.fetch;
  global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ city: { name: 'Hachioji' }, list: [] }) });
  t.after(() => { global.fetch = original; });

  const result = await getWeather('八王子', null, 'key', { day: 'tomorrow', now: NOW });
  assert.equal(result.error, true);
  assert.match(result.message, /明日の予報/);
});

test('executeTool が day を渡し、表示文にもいつの天気かが入る', async (t) => {
  const calls = [];
  const original = global.fetch;
  global.fetch = async (url) => {
    calls.push(new URL(url));
    return { ok: true, status: 200, json: async () => ({ city: { name: 'Hachioji' }, list: FORECAST }) };
  };
  t.after(() => { global.fetch = original; });

  await executeTool('get_weather', { city: 'Hachioji', day: 'tomorrow' }, { openWeatherMapApiKey: 'key' }, {});
  assert.equal(calls[0].pathname, '/data/2.5/forecast');
  assert.equal(getToolDescription('get_weather', { city: '八王子', day: 'tomorrow' }), '八王子の明日の天気を調べています');
  assert.equal(getToolDescription('get_weather', { city: '八王子' }), '八王子の天気を調べています');
});

test('get_weather の定義に day（today / tomorrow / day_after）がある', () => {
  const def = TOOL_DEFINITIONS.find((d) => d.name === 'get_weather');
  assert.deepEqual(def.parameters.properties.day.enum, ['today', 'tomorrow', 'day_after']);
  assert.deepEqual(def.parameters.required, ['city']);
});
