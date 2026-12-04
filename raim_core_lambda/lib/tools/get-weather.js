// lib/tools/get-weather.js
// ==============================================================================
// OpenWeatherMap API を使った天気取得ツール（v2 日本語都市名対応版）
// ==============================================================================
//
// 【v2 での変更点】
// - 日本語都市名（"東京"、"大阪"等）が来た時に英語名（"Tokyo", "Osaka"）に自動変換
// - OpenWeatherMap は日本語に対応していないため、これがないと404になる
//
// 【マッピングの方針】
// よく使われる主要都市は事前定義。マイナーな都市はそのまま渡す（API がローマ字対応する場合あり）。
// プロンプトでも「英語名で指定」と LLM に指示してるので、基本は最初から英語で来るはず。
// このマッピングはフォールバック的な位置づけ。

'use strict';

const { todayJst, addDays } = require('../planner/planner-dates');

const OWM_API_URL = 'https://api.openweathermap.org/data/2.5/weather';
// 今日・明日・あさっての予報（3時間ごと・5日分。朝のまとめと同じ API。無料の範囲）
const OWM_FORECAST_URL = 'https://api.openweathermap.org/data/2.5/forecast';

// 外部 API の応答を待つ上限
const TOOL_TIMEOUT_MS = Number(process.env.TOOL_TIMEOUT_MS || 8000);

// ─────────────────────────────────────────────
// 日本語 → 英語都市名マッピング
// ─────────────────────────────────────────────
// OpenWeatherMap が認識する英語/ローマ字表記
// 主要都市のみ。網羅じゃなく実用優先
const JP_TO_EN_CITY = {
  // 47都道府県庁所在地
  '東京': 'Tokyo',
  '札幌': 'Sapporo',
  '青森': 'Aomori',
  '盛岡': 'Morioka',
  '仙台': 'Sendai',
  '秋田': 'Akita',
  '山形': 'Yamagata',
  '福島': 'Fukushima',
  '水戸': 'Mito',
  '宇都宮': 'Utsunomiya',
  '前橋': 'Maebashi',
  'さいたま': 'Saitama',
  '埼玉': 'Saitama',
  '千葉': 'Chiba',
  '横浜': 'Yokohama',
  '新潟': 'Niigata',
  '富山': 'Toyama',
  '金沢': 'Kanazawa',
  '福井': 'Fukui',
  '甲府': 'Kofu',
  '長野': 'Nagano',
  '岐阜': 'Gifu',
  '静岡': 'Shizuoka',
  '名古屋': 'Nagoya',
  '津': 'Tsu',
  '大津': 'Otsu',
  '京都': 'Kyoto',
  '大阪': 'Osaka',
  '神戸': 'Kobe',
  '奈良': 'Nara',
  '和歌山': 'Wakayama',
  '鳥取': 'Tottori',
  '松江': 'Matsue',
  '岡山': 'Okayama',
  '広島': 'Hiroshima',
  '山口': 'Yamaguchi',
  '徳島': 'Tokushima',
  '高松': 'Takamatsu',
  '松山': 'Matsuyama',
  '高知': 'Kochi',
  '福岡': 'Fukuoka',
  '佐賀': 'Saga',
  '長崎': 'Nagasaki',
  '熊本': 'Kumamoto',
  '大分': 'Oita',
  '宮崎': 'Miyazaki',
  '鹿児島': 'Kagoshima',
  '那覇': 'Naha',
  '沖縄': 'Okinawa',
  // よく話題になる地名
  '渋谷': 'Shibuya',
  '新宿': 'Shinjuku',
  '池袋': 'Ikebukuro',
  '秋葉原': 'Akihabara',
  '梅田': 'Umeda',
  // 東京の多摩地域（学校の周り）
  '八王子': 'Hachioji',
  '立川': 'Tachikawa',
  '町田': 'Machida',
  '府中': 'Fuchu',
  '調布': 'Chofu',
  '吉祥寺': 'Kichijoji',
};

/**
 * 都市名を OpenWeatherMap が認識できる形式に正規化
 * 日本語の場合は英語に変換、それ以外はそのまま返す
 */
function normalizeCityName(city) {
  if (!city || typeof city !== 'string') return city;
  const trimmed = city.trim();
  // マッピングにあれば変換
  if (JP_TO_EN_CITY[trimmed]) {
    console.log(`  [get_weather] City name normalized: ${trimmed} → ${JP_TO_EN_CITY[trimmed]}`);
    return JP_TO_EN_CITY[trimmed];
  }
  // 「東京都」「大阪府」「〇〇市」等の末尾を削って再試行
  const stripped = trimmed.replace(/(都|府|県|市|町|村)$/, '');
  if (stripped !== trimmed && JP_TO_EN_CITY[stripped]) {
    console.log(`  [get_weather] City name normalized: ${trimmed} → ${JP_TO_EN_CITY[stripped]}`);
    return JP_TO_EN_CITY[stripped];
  }
  // マッピングになければそのまま渡す
  return trimmed;
}

/**
 * city が「現在地」を表すか（空も含む）。
 *
 * ライムには、地名を言われていないときは city に "現在地" と入れるよう
 * 伝えている。空にさせる作りにしたら、地名を言われていても空で呼ぶことが
 * あったため（「今日の八王子の天気は」で八王子が抜けた）。
 */
const CURRENT_LOCATION_WORDS = Object.freeze([
  '現在地',
  '今いるところ',
  'ここ',
  'current',
  'current location',
  'here',
]);

function isCurrentLocation(city) {
  if (typeof city !== 'string') return true;
  const text = city.trim().toLowerCase();
  return text === '' || CURRENT_LOCATION_WORDS.includes(text);
}

/**
 * いつの天気か（day）を、今日から何日後かにする。今の天気なら null。
 *
 * 以前は今の天気しか返せず、「明日の八王子の天気は？」ではライムが web_search に切り替え、
 * 「雨のち晴れか、ずっと晴れみたい」のようなあいまいな答えになっていた
 * （2026-11-27 のプレゼンのデモのテストで10回とも）。あさってまでは予報を返す。
 */
const DAY_OFFSETS = Object.freeze({
  today: 0,
  tomorrow: 1,
  day_after: 2,
  今日: 0,
  明日: 1,
  あした: 1,
  あさって: 2,
  明後日: 2,
});
const DAY_LABELS = Object.freeze(['今日', '明日', 'あさって']);

function dayOffsetOf(day) {
  if (typeof day !== 'string') return null;
  const key = day.trim().toLowerCase();
  if (key === '' || key === 'now' || key === '今') return null;
  return Object.prototype.hasOwnProperty.call(DAY_OFFSETS, key) ? DAY_OFFSETS[key] : null;
}

// 日本時間の何時か（予報の時刻から）
function jstHour(date) {
  return new Date(date.getTime() + 9 * 3600000).getUTCHours();
}

// 昼（6〜21時）の予報で、主な天気・降水確率を決める
const DAY_START_HOUR = 6;
const DAY_END_HOUR = 21;

/**
 * 予報の一覧から、ある日（今日から offset 日後、日本時間）の天気をまとめる。その日の予報が無ければ null。
 *
 * 主な天気は昼（6〜21時）にいちばん多いもの（同じ数なら早い時刻のもの）。夜遅くに「今日」と聞かれて
 * 昼の予報がもう無いときは、残っている時間で決める。最高・最低気温はその日の予報全部から。
 * 降水確率は昼の予報でいちばん高い値（%）。
 */
function summarizeDayForecast(list, offset, now = new Date()) {
  const target = addDays(todayJst(now), offset);
  const slots = (Array.isArray(list) ? list : [])
    .filter((slot) => Number.isFinite(slot?.dt) && todayJst(new Date(slot.dt * 1000)) === target);
  if (slots.length === 0) return null;

  const daytime = slots.filter((slot) => {
    const hour = jstHour(new Date(slot.dt * 1000));
    return hour >= DAY_START_HOUR && hour <= DAY_END_HOUR;
  });
  const main = daytime.length > 0 ? daytime : slots;

  const counts = new Map();
  for (const slot of main) {
    const w = slot.weather?.[0];
    if (!w) continue;
    const key = w.description || w.main || '';
    const entry = counts.get(key) || { count: 0, main: w.main || '', description: w.description || '' };
    entry.count += 1;
    counts.set(key, entry);
  }
  let top = null;
  for (const entry of counts.values()) {
    if (!top || entry.count > top.count) top = entry;
  }

  const temps = (key) => slots.map((s) => Number(s.main?.[key])).filter(Number.isFinite);
  const highs = [...temps('temp_max'), ...temps('temp')];
  const lows = [...temps('temp_min'), ...temps('temp')];
  const pops = main.map((s) => Number(s.pop)).filter(Number.isFinite);

  return {
    date: target,
    weather: top?.main || 'unknown',
    description: top?.description || '',
    max: highs.length ? Math.round(Math.max(...highs)) : null,
    min: lows.length ? Math.round(Math.min(...lows)) : null,
    rain_chance: pops.length ? Math.round(Math.max(...pops) * 100) : null,
  };
}

/**
 * OpenWeatherMap で現在の天気を取得する。
 *
 * city があればその都市。無ければ options.location（アプリの現在地、
 * 約10kmに丸めたもの）の天気。どちらも無ければ、ライムに場所を聞くよう返す。
 *
 * 以前は city が必須で、場所を言わずに「今日の天気は？」と聞くと、
 * ライムがどこかの都市を勝手に選んで答えていた。
 *
 * options.day が today / tomorrow / day_after（日本語の「明日」なども可）なら、
 * 今の天気ではなくその日の予報を返す（summarizeDayForecast）。
 */
async function getWeather(city, countryCode = null, injectedApiKey = null, options = {}) {
  // Lambdaでは環境変数へ平文保存せず、Secrets Managerから取得したキーを注入する。
  // ローカル検証用に環境変数フォールバックも残す。
  const apiKey = injectedApiKey || process.env.OPENWEATHERMAP_API_KEY;
  if (!apiKey) {
    throw new Error('OPENWEATHERMAP_API_KEY is not configured');
  }
  const hasCity = !isCurrentLocation(city);
  const location = options.location;
  const hasLocation = Boolean(
    location && Number.isFinite(location.lat) && Number.isFinite(location.lon)
  );

  if (!hasCity && !hasLocation) {
    // エラーにはしない。エラーだと「うまく調べられなかった」と言ってしまうが、
    // ここでしてほしいのは場所を聞き返すこと
    return {
      needs_place: true,
      message: 'どこの天気か分かりません（アプリから現在地が届いていません）。都市を決めつけず、どこの天気が知りたいかユーザーに聞いてください。',
    };
  }

  const dayOffset = dayOffsetOf(options.day);
  const url = new URL(dayOffset === null ? OWM_API_URL : OWM_FORECAST_URL);
  let normalizedCity = '';

  if (hasCity) {
    // 都市名を正規化（日本語→英語）
    normalizedCity = normalizeCityName(city);
    const queryParam = countryCode ? `${normalizedCity},${countryCode}` : normalizedCity;
    url.searchParams.set('q', queryParam);
  } else {
    // 現在地の天気。位置はログに出さない
    url.searchParams.set('lat', String(location.lat));
    url.searchParams.set('lon', String(location.lon));
  }

  url.searchParams.set('appid', apiKey);
  url.searchParams.set('units', 'metric');
  url.searchParams.set('lang', 'ja');

  // Node の fetch は既定でタイムアウトしない。
  // 相手が応答しないと Lambda 自身のタイムアウトまで待つことになる。
  const res = await fetch(url.toString(), {
    signal: AbortSignal.timeout(TOOL_TIMEOUT_MS),
  });

  if (!res.ok) {
    if (res.status === 404) {
      throw new Error(hasCity
        ? `都市が見つかりません: ${city} (正規化後: ${normalizedCity})`
        : '現在地の天気が見つかりません');
    }
    if (res.status === 401) {
      throw new Error('OPENWEATHERMAP_API_KEY が無効、または有効化前です（登録後数時間〜半日かかる場合あり）');
    }
    const errText = await res.text();
    throw new Error(`OpenWeatherMap API error: ${res.status} ${errText}`);
  }

  const data = await res.json();

  if (dayOffset !== null) {
    const summary = summarizeDayForecast(data?.list, dayOffset, options.now || new Date());
    if (!summary) {
      return {
        error: true,
        message: `${DAY_LABELS[dayOffset]}の予報が見つからなかった。天気を作らずに、調べられなかったと伝える`,
        tool: 'get_weather',
      };
    }
    return {
      city: data.city?.name || normalizedCity || '',
      ...(hasCity ? {} : { source: 'current_location' }),
      country: data.city?.country || 'unknown',
      day: DAY_LABELS[dayOffset],
      ...summary,
    };
  }

  return {
    city: data.name,
    // 現在地で調べたか（ライムが「今いるあたり」と言えるように）
    ...(hasCity ? {} : { source: 'current_location' }),
    country: data.sys?.country || 'unknown',
    weather: data.weather?.[0]?.main || 'unknown',
    description: data.weather?.[0]?.description || '',
    temp: Math.round(data.main?.temp ?? 0),
    feels_like: Math.round(data.main?.feels_like ?? 0),
    humidity: data.main?.humidity ?? 0,
    wind_speed: data.wind?.speed ?? 0,
    timestamp: new Date().toISOString(),
  };
}

module.exports = { getWeather, isCurrentLocation, dayOffsetOf, summarizeDayForecast };