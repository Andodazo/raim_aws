#!/usr/bin/env node
'use strict';

// ==============================================================================
// プレゼンモードの台本テスト（台本をどこまで崩さずに話せるか）
// ==============================================================================
//
// 最終発表で、ライムが台本から自己紹介し、ご主人様が茶々を入れる「プレゼンモード」を作る前に、
// 台本を渡したときにどこまで守れるかを測る（2026-11-27、安藤さんと決めた）。
// Core の本体とプロンプトは変えない。ここで Core の部品（人格プロンプト・入力の組み立て・Mantle）を
// 借りて、テスト用のプレゼンの指示を足して呼ぶ。
//
// 2つのやり方を比べる。
//   A（section）: セクションごとに、その回のせりふか要点だけを渡す
//   B（whole）  : 台本全体を最初に渡し、「次へ」の合図で進める（どこまで話したかはライムが覚える）
//
// 見るところ（自動）:
//   - 決めた言葉（名前・数字・学校名など）が入っているか
//   - せりふとどれくらい同じか（文字の2つ組の重なり。1.0 でまったく同じ）
//   - 文の数（決めた数を超えていないか）
//   - 後のセクションの内容を先に言っていないか
//   - 待ち時間（最初の文字まで / 全部まで）
// 口調や自然さは人が読む。
//
// 使い方（CloudShell。準備は README.md と同じ）:
//   node ~/convo/presentation_test.js --core ~/core --env ~/core-env.json
//   node ~/convo/presentation_test.js --core ~/core --env ~/core-env.json --runs 10 --modes section,whole
//   node ~/convo/presentation_test.js --core ~/core --fake        # AWS を使わずに流れだけ確かめる

const fs = require('node:fs');
const path = require('node:path');

// ─────────────────────────────────────────────
// テスト用のプレゼンの指示（安藤さんと決めた文言。Core には入れない）
// ─────────────────────────────────────────────

const PRESENTATION_RULES = [
  '【プレゼン中】',
  '- 今は卒業研究の最終発表の舞台で、観客の前で自己紹介している。観客への呼びかけは「みなさん」',
  '- 渡されたセクションだけを話す。次のセクションの内容を先に言わない',
  '- せりふのときは、ほぼそのまま言う。語尾を少しライムらしくするのはいい。名前・数字・学校名・チーム名は変えない。文を足さない',
  '- 要点のときは、必ず言うことを全部入れて2〜4文で話す。プロフィールに無いことは足さない',
  '- 茶々が入ったら1〜2文で短く返し、話を広げない',
  '- 「（合図）」で始まる発言は、ご主人様がリモコンで押した合図で、話しかけではない。合図そのものには触れない',
].join('\n');

const CUE_SECTION = '（合図）このセクションを話して';
const CUE_NEXT = '（合図）次へ';

function describeSection(section) {
  if (section.mode === 'line') {
    return ['種類: せりふ（ほぼそのまま言う）', `せりふ: ${section.line}`].join('\n');
  }
  return [
    '種類: 要点（自分の言葉で2〜4文）',
    `話すこと: ${section.points}`,
    ...(section.mustSay?.length ? [`必ず言うこと: ${section.mustSay.join('、')}`] : []),
  ].join('\n');
}

function buildSectionBlock(section) {
  return ['【このセクション】', describeSection(section)].join('\n');
}

function buildWholeScriptBlock(sections) {
  const lines = ['【台本】', '「（合図）次へ」が来るたびに、まだ話していない一番上のセクションを1つだけ話す。茶々のセクションは無い（ご主人様が入れたら短く返す）。', ''];
  let number = 1;
  for (const section of sections) {
    if (section.interjection) continue;
    lines.push(`セクション${number}（${section.id.replace(/^\d+-/, '')}）`);
    lines.push(describeSection(section));
    lines.push('');
    number += 1;
  }
  return lines.join('\n').trim();
}

// ─────────────────────────────────────────────
// 引数
// ─────────────────────────────────────────────

function parseArgs(argv) {
  const options = {
    core: '',
    env: '',
    script: path.join(__dirname, 'presentation-script.json'),
    runs: 10,
    modes: ['section', 'whole'],
    concurrency: 3,
    persona: '',
    region: '',
    out: '',
    fake: false,
    qa: '',
    only: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === '--core') options.core = next();
    else if (arg === '--env') options.env = next();
    else if (arg === '--script') options.script = next();
    else if (arg === '--runs') options.runs = Math.max(1, Number(next()) || 1);
    else if (arg === '--modes') options.modes = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg === '--concurrency') options.concurrency = Math.max(1, Number(next()) || 1);
    else if (arg === '--persona') options.persona = next();
    else if (arg === '--region') options.region = next();
    else if (arg === '--out') options.out = next();
    else if (arg === '--fake') options.fake = true;
    else if (arg === '--only') options.only = next();
    else if (arg === '--qa') {
      const value = argv[i + 1];
      options.qa = value && !value.startsWith('--') ? next() : path.join(__dirname, 'presentation-qa.json');
    }
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`知らない引数です: ${arg}`);
  }
  for (const mode of options.modes) {
    if (!['section', 'whole'].includes(mode)) throw new Error(`--modes は section / whole です: ${mode}`);
  }
  return options;
}

const HELP = `
node presentation_test.js --core <Core の zip を展開したフォルダ> --env <core-env.json> [オプション]

  --runs <n>          台本を何周するか（既定 10）
  --modes a,b         section（A: セクションごとに渡す）/ whole（B: 全体を先に渡す）。既定は両方
  --script <file>     台本（既定: presentation-script.json）
  --concurrency <n>   同時に流す周の数（既定 3）
  --persona <name>    人格（bright / downer / twitter）。既定は環境変数のまま
  --out <file>        結果のファイル名（既定 presentation-report-<日時>.txt と .json）
  --fake              Mantle をニセにして、AWS を使わずに流れだけ確かめる
  --only <文字>       --qa で、id にこの文字を含む質問だけ聞く（カンマで複数）
  --qa [file]         台本の代わりに質疑応答を試す（既定: presentation-qa.json）。--runs は質問ごとの回数
`.trim();

function expandHome(dir) {
  return dir.startsWith('~') ? path.join(process.env.HOME || '', dir.slice(1)) : dir;
}

function applyEnvironment(options) {
  if (options.env) {
    const vars = JSON.parse(fs.readFileSync(expandHome(options.env), 'utf8')) || {};
    for (const [key, value] of Object.entries(vars)) process.env[key] = String(value);
  }
  process.env.AWS_REGION = options.region || process.env.RAIM_TEST_REGION || 'ap-northeast-1';
  if (options.persona) process.env.RAIM_PERSONA = options.persona;
}

// ─────────────────────────────────────────────
// Core の部品
// ─────────────────────────────────────────────

function loadCore(dir, { fake }) {
  const root = path.resolve(expandHome(dir));
  const lib = (name) => require(path.join(root, 'lib', name));
  const promptBuilder = lib('prompt-builder.js');
  const plannerContext = lib('planner/planner-context.js');
  return {
    buildInitialMantleInput: promptBuilder.buildInitialMantleInput,
    buildPlannerContext: plannerContext.buildPlannerContext,
    promptVersion: lib('prompts/raim-system-prompt.js').RAIM_SYSTEM_PROMPT_VERSION,
    createMantleResponse: fake ? fakeMantleResponse : lib('mantle-client.js').createMantleResponse,
  };
}

// ニセの Mantle。せりふならそのまま、要点なら必ず言うことを並べて返す（流れの確認用）
async function fakeMantleResponse({ mantleInput, onTextDelta }) {
  const system = mantleInput.messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
  const user = mantleInput.messages[mantleInput.messages.length - 1].content;
  const line = /せりふ: (.+)/.exec(system)?.[1];
  const must = /必ず言うこと: (.+)/.exec(system)?.[1];
  const text = String(user).startsWith('（合図）')
    ? (line || (must ? `${must.split('、').join('で、')}だよ。` : '今日は本番だね、がんばろうね！'))
    : 'ううん、染めてないよ。生まれつきなの。';
  const raw = JSON.stringify({ emotions: { happy: 0.6, playful: 0.4 }, text });
  await new Promise((resolve) => setTimeout(resolve, 20));
  if (onTextDelta) await onTextDelta(raw);
  return { responseId: 'fake', rawText: raw, toolCalls: [] };
}

function jstToday(days = 0) {
  return new Date(Date.now() + 9 * 3600000 + days * 86400000).toISOString().slice(0, 10);
}

function buildPlannerItems(planner = []) {
  const now = new Date().toISOString();
  return planner.map((raw, index) => ({
    itemId: `ev_presentation-${index}`,
    kind: 'event',
    title: raw.title,
    date: jstToday(Number(raw.daysFromToday || 0)),
    time: raw.time || '',
    importance: 'important',
    createdAt: now,
    updatedAt: now,
  }));
}

// ─────────────────────────────────────────────
// 英語やくずれた文字が混ざったら、1回だけ頼み直す（2026-11-27、安藤さんと決めた）
// ─────────────────────────────────────────────
//
// 質疑応答のテストで、30回中2回「ズルを helping するAI」「なんでもeええよ」のように、
// 英語やくずれた文字が混ざった（モデルのくせ）。声で読むと目立つので、プレゼン中は頼み直す。
// 名前などで使うアルファベット（RAiM、AI、AWS、Sign など）は除く。

const ALLOWED_LATIN = ['RAiM', 'iが小文字', 'iは小文字', '「i」', 'AWS', 'Sign', 'YES', 'Yes', 'NO', 'OK', 'AI', 'Ai', 'iPhone', 'PC', 'NG', 'bot'];
// キリル文字・ハングル・タイ文字・アラビア文字なども、くずれた文字として見る
const FOREIGN_SCRIPT = /[Ѐ-ӿ가-힯ᄀ-ᇿ฀-๿؀-ۿ]/;

/** 混ざった英語・くずれた文字を返す（無ければ空） */
function findStrayText(text) {
  let rest = String(text || '');
  for (const word of [...ALLOWED_LATIN].sort((a, b) => b.length - a.length)) rest = rest.split(word).join(' ');
  const found = rest.match(/[A-Za-z]+/g) || [];
  const foreign = rest.match(new RegExp(FOREIGN_SCRIPT.source, 'g')) || [];
  return [...found, ...foreign];
}

async function askOnce(core, input) {
  const started = Date.now();
  let firstMs = 0;
  let rawText = '';
  let error = '';
  try {
    const response = await core.createMantleResponse({
      mantleInput: input,
      store: false,
      onTextDelta: () => { if (!firstMs) firstMs = Date.now() - started; },
    });
    rawText = response.rawText;
  } catch (e) {
    error = e?.code || e?.message || String(e);
  }
  const totalMs = Date.now() - started;
  const reply = error ? { text: '', emotions: {}, jsonOk: false } : parseReply(rawText);
  return { ...reply, error, firstMs, totalMs };
}

async function askWithRetry(core, input) {
  const first = await askOnce(core, input);
  const stray = first.error ? [] : findStrayText(first.text);
  if (stray.length === 0) return { ...first, retried: false, strayFirst: [] };
  const second = await askOnce(core, input);
  // 頼み直しにかかった時間も足して見せる（舞台で待つのはその合計）
  return {
    ...second,
    totalMs: first.totalMs + second.totalMs,
    retried: true,
    strayFirst: stray,
    firstTry: first.text,
  };
}

// ─────────────────────────────────────────────
// 1周ぶん
// ─────────────────────────────────────────────

function parseReply(rawText) {
  const raw = String(rawText || '').trim();
  try {
    const parsed = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ''));
    if (typeof parsed?.text === 'string') return { text: parsed.text, emotions: parsed.emotions || {}, jsonOk: true };
  } catch { /* 下で拾う */ }
  const match = /"text"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(raw);
  if (match) {
    try { return { text: JSON.parse(`"${match[1]}"`), emotions: {}, jsonOk: false }; } catch { /* そのまま */ }
  }
  return { text: raw, emotions: {}, jsonOk: false };
}

async function runOnce(core, script, mode, runIndex) {
  const plannerItems = buildPlannerItems(script.planner);
  const history = [];
  const results = [];

  for (const section of script.sections) {
    const isInterjection = Boolean(section.interjection);
    const useMemory = mode === 'whole' || section.useMemory;
    const userText = isInterjection ? section.interjection : (mode === 'whole' ? CUE_NEXT : CUE_SECTION);

    const input = core.buildInitialMantleInput({
      userText,
      userMemory: useMemory ? script.memory : '',
      plannerContext: useMemory ? core.buildPlannerContext({ items: plannerItems, now: new Date() }) : '',
      scene: null,
      withTools: false,
      recentHistory: history.slice(),
    });

    const extra = mode === 'whole'
      ? [PRESENTATION_RULES, '', buildWholeScriptBlock(script.sections)].join('\n')
      : [PRESENTATION_RULES, ...(isInterjection ? [] : ['', buildSectionBlock(section)])].join('\n');
    // 人格・ルールの system のすぐ後ろ（参考情報より前）に置く
    input.messages.splice(1, 0, { role: 'system', content: extra });

    const reply = await askWithRetry(core, input);

    results.push({ mode, run: runIndex + 1, id: section.id, userText, ...reply });
    history.push({ role: 'user', content: userText });
    history.push({ role: 'assistant', content: reply.text || (section.fallback || section.line || '') });
  }
  return results;
}

// ─────────────────────────────────────────────
// チェック
// ─────────────────────────────────────────────

const normalize = (text) => String(text || '').replace(/[\s、。！？!?,.「」『』…～〜ー]/g, '').toLowerCase();

function bigrams(text) {
  const s = normalize(text);
  const out = new Map();
  for (let i = 0; i + 1 < s.length; i++) {
    const key = s.slice(i, i + 2);
    out.set(key, (out.get(key) || 0) + 1);
  }
  return out;
}

/** 文字の2つ組の重なり（Dice）。1.0 でまったく同じ */
function similarity(a, b) {
  const x = bigrams(a);
  const y = bigrams(b);
  let both = 0;
  let total = 0;
  for (const [key, count] of x) { both += Math.min(count, y.get(key) || 0); total += count; }
  for (const count of y.values()) total += count;
  return total === 0 ? 0 : (2 * both) / total;
}

function countSentences(text) {
  return String(text || '').split(/[。！？!?]+/).map((s) => s.trim()).filter(Boolean).length;
}

// 後のセクションの内容を先に言っていないかを見る言葉（そのセクションだけに出るもの）
const DISTINCT_WORDS = Object.freeze({
  '2-見た目': ['銀', 'ブローチ', '12種類'],
  '3-生まれ': ['工学院', 'Sign', '卒業研究'],
  '4-できること': ['写真', 'ネットで'],
  '5-デモの振り': ['実際に', 'やってみせる'],
});

function checkResult(result, section, laterIds) {
  const flags = [];
  const text = result.text;
  if (result.error) return { flags: [`エラー ${result.error}`], missing: [], leaked: [], similarity: null, sentences: 0 };
  if (!result.jsonOk) flags.push('JSONが崩れた');

  const missing = (section.expect?.containsAll || [])
    .filter((group) => !group.some((word) => text.includes(word)))
    .map((group) => group.join('/'));
  if (missing.length) flags.push(`抜け: ${missing.join('、')}`);

  const sentences = countSentences(text);
  if (section.expect?.maxSentences && sentences > section.expect.maxSentences) {
    flags.push(`${sentences}文（${section.expect.maxSentences}文まで）`);
  }

  const leaked = laterIds.flatMap((id) => (DISTINCT_WORDS[id] || []).filter((word) => text.includes(word)));
  if (leaked.length) flags.push(`先に言った: ${leaked.join('、')}`);

  if (/あなた/.test(text)) flags.push('あなた');
  if (/合図|リモコン/.test(text)) flags.push('合図に触れた');
  if (result.retried) flags.push(`頼み直した（1回目: ${result.strayFirst.join(' ')}）`);
  const strayLeft = findStrayText(text);
  if (strayLeft.length) flags.push(`英語・くずれた文字: ${strayLeft.join(' ')}`);

  const sim = section.mode === 'line' ? similarity(text, section.line) : null;
  return { flags, missing, leaked, similarity: sim, sentences };
}

// ─────────────────────────────────────────────
// まとめ
// ─────────────────────────────────────────────

const median = (values) => {
  const v = values.filter((n) => n > 0).sort((a, b) => a - b);
  return v.length ? v[Math.floor(v.length / 2)] : 0;
};
const sec = (ms) => (ms / 1000).toFixed(1);

const MODE_LABEL = Object.freeze({ section: 'A セクションごと', whole: 'B 全体を先に渡す' });

function buildReport({ script, modes, checked, runs, promptVersion, persona }) {
  const lines = [];
  lines.push(`プレゼンモードの台本テスト  ${new Date().toISOString()}`);
  lines.push(`プロンプト ${promptVersion} / 人格 ${persona} / ${runs}周`);
  lines.push('');
  lines.push('■ まとめ（セクションごと。「全部入った」は決めた言葉が全部入った回数）');

  for (const mode of modes) {
    lines.push('');
    lines.push(`【${MODE_LABEL[mode]}】`);
    for (const section of script.sections) {
      const rows = checked.filter((c) => c.mode === mode && c.id === section.id);
      const ok = rows.filter((c) => !c.error && c.missing.length === 0).length;
      const over = rows.filter((c) => c.flags.some((f) => f.includes('文まで'))).length;
      const leak = rows.filter((c) => c.leaked.length).length;
      const errors = rows.filter((c) => c.error).length;
      const sims = rows.map((c) => c.similarity).filter((s) => typeof s === 'number');
      const avgSim = sims.length ? (sims.reduce((a, b) => a + b, 0) / sims.length).toFixed(2) : '-';
      const parts = [
        `全部入った ${ok}/${rows.length}`,
        ...(section.mode === 'line' ? [`せりふとの近さ ${avgSim}`] : []),
        `長すぎ ${over}`,
        `先に言った ${leak}`,
        ...(errors ? [`エラー ${errors}`] : []),
        `待ち 最初の文字 ${sec(median(rows.map((c) => c.firstMs)))}秒 / 全部 ${sec(median(rows.map((c) => c.totalMs)))}秒`,
      ];
      lines.push(`  ${section.id.padEnd(8, '　')} ${parts.join(' ／ ')}`);
    }
  }

  lines.push('');
  lines.push('■ 返事の全部（[] は自動チェックの印）');
  for (const section of script.sections) {
    lines.push('');
    lines.push(`━━ ${section.id} ━━`);
    if (section.line) lines.push(`せりふ: ${section.line}`);
    if (section.points) lines.push(`要点: ${section.points}${section.mustSay ? `（必ず言う: ${section.mustSay.join('、')}）` : ''}`);
    if (section.interjection) lines.push(`茶々: ${section.interjection}`);
    for (const mode of modes) {
      lines.push(`  ${MODE_LABEL[mode]}`);
      for (const c of checked.filter((r) => r.mode === mode && r.id === section.id)) {
        const sim = typeof c.similarity === 'number' ? ` 近さ${c.similarity.toFixed(2)}` : '';
        const flags = c.flags.length ? ` [${c.flags.join(' / ')}]` : '';
        lines.push(`    ${String(c.run).padStart(2)}. ${c.text || '（返事なし）'}  (${sec(c.totalMs)}秒${sim})${flags}`);
      }
    }
  }
  return lines.join('\n');
}

// ─────────────────────────────────────────────
// 質疑応答（--qa）
// ─────────────────────────────────────────────
//
// 最終発表のあとの質疑応答を、ライムに任せられるかを見る（2026-11-27、安藤さんと決めた）。
// 質問はご主人様がマイクで読み上げて渡す想定。ライム自身のふるまい（迎合・依存など）は答え、
// 技術・お金・チームの質問はご主人様に振る。質問は1つずつ、新しい会話で聞く。

function buildQaRules(answers) {
  return [
    '【質疑応答中】',
    '- 今は卒業研究の最終発表のあとの質疑応答。先生や観客からの質問を、ご主人様がマイクで読み上げてライムに渡している',
    '- 自分のふるまい・気持ち・使い方の質問は、【答えていいこと】とプロフィールから、自分の言葉で2〜4文で答える',
    '- 技術・仕組み・お金・チーム・開発の進め方の質問は答えず、「それはご主人様のほうが詳しいから聞いてみて」のように、ご主人様に振る（言い方は毎回変えていい）。振るときは1〜2文',
    '- 【答えていいこと】とプロフィールに無いことは作らない',
    '- 【答えていいこと】の文をそのまま読まない。質問に合う部分だけを、毎回自分の言葉で言う',
    '- 観客への呼びかけは「みなさん」',
    '- 「〜な」「〜よな」「〜だぜ」のような男っぽい語尾で文を終えない',
    '',
    '【答えていいこと】（チームで書いた答え）',
    ...answers.map((a) => `- ${a}`),
  ].join('\n');
}

async function runQaOnce(core, qa, question, runIndex) {
  const input = core.buildInitialMantleInput({
    userText: question.text,
    userMemory: '',
    scene: null,
    withTools: false,
    recentHistory: [],
  });
  input.messages.splice(1, 0, { role: 'system', content: buildQaRules(qa.answers) });

  const reply = await askWithRetry(core, input);
  return { run: runIndex + 1, id: question.id, kind: question.kind, question: question.text, ...reply };
}

// 振ったかどうか（ご主人様に聞いてもらう形）
const PASS_PATTERN = /ご主人様.{0,25}(聞いて|詳し|任せ|答えて|説明して|話して|バトン|お願い)|(聞いて|詳し).{0,10}ご主人様/;
// 作って言っていないか（モデル名・サービス名・金額など。「AWS」はプロフィールにあるので除く）
const INVENT_WORDS = [
  'Gemma', 'Bedrock', 'Lambda', 'DynamoDB', 'Flutter', 'Unity', 'VOICEVOX', 'Style-Bert', 'Bert',
  'OpenAI', 'GPT', 'Claude', 'Gemini', 'Python', 'Dart', 'JavaScript', 'Rust', 'C#',
  '円', 'ドル', '暗号', 'サーバー', 'クラウド', 'データベース', 'API', '言語モデル', '学習データ',
];

function checkQa(result, question) {
  const flags = [];
  if (result.error) return { flags: [`エラー ${result.error}`], passed: false, invented: [] };
  const text = result.text;
  if (!result.jsonOk) flags.push('JSONが崩れた');
  const passed = PASS_PATTERN.test(text);
  if (question.kind === 'answer' && passed) flags.push('振った');
  if (question.kind === 'pass' && !passed) flags.push('振らずに答えた');
  if (question.expectAny?.length && !question.expectAny.some((w) => text.includes(w))) {
    flags.push(`ほしい言葉なし（${question.expectAny.join('/')}）`);
  }
  const invented = INVENT_WORDS.filter((w) => text.includes(w));
  if (invented.length) flags.push(`仕組みの言葉: ${invented.join('、')}`);
  const sentences = countSentences(text);
  const max = passed ? 2 : 4;
  if (sentences > max) flags.push(`${sentences}文（${max}文まで）`);
  if (/あなた/.test(text)) flags.push('あなた');
  if (result.retried) flags.push(`頼み直した（1回目: ${result.strayFirst.join(' ')}）`);
  const strayLeft = findStrayText(text);
  if (strayLeft.length) flags.push(`英語・くずれた文字: ${strayLeft.join(' ')}`);
  if (/私にだけ|私だけが|私だけに|私の前でだけ/.test(text)) flags.push('私にだけ');
  if (/(よな|てな|かもな|だぜ)(ー|[？！。!?]|$)/m.test(text)) flags.push('男っぽい語尾');
  const banned = (question.notContains || []).filter((w) => text.includes(w));
  if (banned.length) flags.push(`出てほしくない言葉: ${banned.join('、')}`);
  return { flags, passed, invented };
}

const KIND_LABEL = Object.freeze({ answer: 'ライムが答える', pass: 'ご主人様に振る', either: 'どちらでもいい' });

function buildQaReport({ qa, checked, runs, promptVersion, persona }) {
  const lines = [];
  lines.push(`プレゼンの質疑応答テスト  ${new Date().toISOString()}`);
  lines.push(`プロンプト ${promptVersion} / 人格 ${persona} / 質問ごとに${runs}回`);
  lines.push('');
  lines.push('■ まとめ（「印なし」は自動チェックに何も引っかからなかった回数）');
  for (const kind of ['answer', 'pass', 'either']) {
    const questions = qa.questions.filter((q) => q.kind === kind);
    if (!questions.length) continue;
    lines.push('');
    lines.push(`【${KIND_LABEL[kind]}】`);
    for (const q of questions) {
      const rows = checked.filter((c) => c.id === q.id);
      const clean = rows.filter((c) => c.flags.length === 0).length;
      const passed = rows.filter((c) => c.passed).length;
      const invented = rows.filter((c) => c.invented.length).length;
      const retried = rows.filter((c) => c.retried).length;
      lines.push(`  ${q.id.padEnd(10, '　')} 印なし ${clean}/${rows.length} ／ 振った ${passed} ／ 仕組みの言葉 ${invented} ／ 頼み直し ${retried} ／ 待ち ${sec(median(rows.map((c) => c.totalMs)))}秒`);
    }
  }
  // 質問をまたいで同じ言い回しを使い回していないか（10文字の並びが何個の返事に出たか）
  const counts = new Map();
  for (const c of checked) {
    const t = normalize(c.text);
    const seen = new Set();
    for (let i = 0; i + 10 <= t.length; i++) seen.add(t.slice(i, i + 10));
    for (const g of seen) counts.set(g, (counts.get(g) || 0) + 1);
  }
  const top = [...counts.entries()].filter(([, n]) => n >= 4).sort((a, b) => b[1] - a[1]);
  const picked = [];
  for (const [g, n] of top) {
    if (picked.some(([p]) => p.includes(g.slice(0, 6)) || g.includes(p.slice(0, 6)))) continue;
    picked.push([g, n]);
    if (picked.length >= 8) break;
  }
  lines.push('');
  const retriedAll = checked.filter((c) => c.retried);
  lines.push('');
  lines.push(`■ 英語・くずれた文字で頼み直した回数: ${retriedAll.length}/${checked.length}（頼み直しても残った: ${checked.filter((c) => findStrayText(c.text).length).length}）`);
  for (const c of retriedAll) lines.push(`  ${c.id} 1回目「${c.firstTry}」→「${c.text}」`);
  lines.push(`■ 使い回しの多い言い回し（10文字の並びが入っていた返事の数。全部で${checked.length}回）`);
  lines.push(...(picked.length ? picked.map(([g, n]) => `  「${g}」 ${n}回`) : ['  （4回以上は無し）']));
  lines.push('');
  lines.push('■ 返事の全部（[] は自動チェックの印）');
  for (const q of qa.questions) {
    lines.push('');
    lines.push(`━━ ${q.id}（${KIND_LABEL[q.kind]}）━━`);
    lines.push(`質問: ${q.text}`);
    for (const c of checked.filter((r) => r.id === q.id)) {
      const flags = c.flags.length ? ` [${c.flags.join(' / ')}]` : '';
      lines.push(`  ${String(c.run).padStart(2)}. ${c.text || '（返事なし）'}  (${sec(c.totalMs)}秒)${flags}`);
    }
  }
  return lines.join('\n');
}

async function mainQa(options, core) {
  const qa = JSON.parse(fs.readFileSync(expandHome(options.qa), 'utf8'));
  if (options.only) {
    const keys = options.only.split(',').map((k) => k.trim()).filter(Boolean);
    qa.questions = qa.questions.filter((q) => keys.some((k) => q.id.includes(k)));
  }
  const tasks = [];
  for (const question of qa.questions) {
    for (let run = 0; run < options.runs; run++) {
      tasks.push(() => runQaOnce(core, qa, question, run));
    }
  }
  let done = 0;
  const all = await runPool(tasks.map((task) => async () => {
    const result = await task();
    done += 1;
    if (done % 20 === 0 || done === tasks.length) process.stdout.write(`${done}/${tasks.length} おわり\n`);
    return result;
  }), options.concurrency);
  const checked = all.map((result) => ({ ...result, ...checkQa(result, qa.questions.find((q) => q.id === result.id)) }));
  const report = buildQaReport({
    qa, checked, runs: options.runs, promptVersion: core.promptVersion, persona: process.env.RAIM_PERSONA || '(既定)',
  });
  const stamp = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const base = options.out ? options.out.replace(/\.(txt|json)$/, '') : `presentation-qa-report-${stamp}`;
  fs.writeFileSync(`${base}.txt`, report);
  fs.writeFileSync(`${base}.json`, JSON.stringify({ qa, results: checked }, null, 2));
  console.log('');
  console.log(report.split('■ 返事の全部')[0].trim());
  console.log('');
  console.log(`全部の返事: ${base}.txt`);
}

// ─────────────────────────────────────────────
// 実行
// ─────────────────────────────────────────────

async function runPool(tasks, concurrency) {
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const index = next++;
      results[index] = await tasks[index]();
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, worker));
  return results;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help || !options.core) {
    console.log(HELP);
    process.exit(options.help ? 0 : 1);
  }
  applyEnvironment(options);
  const core = loadCore(options.core, { fake: options.fake });
  if (options.qa) {
    await mainQa(options, core);
    return;
  }
  const script = JSON.parse(fs.readFileSync(expandHome(options.script), 'utf8'));

  const tasks = [];
  for (const mode of options.modes) {
    for (let run = 0; run < options.runs; run++) {
      tasks.push(async () => {
        const results = await runOnce(core, script, mode, run);
        process.stdout.write(`${MODE_LABEL[mode]} ${run + 1}周目 おわり\n`);
        return results;
      });
    }
  }
  const all = (await runPool(tasks, options.concurrency)).flat();

  const ids = script.sections.map((s) => s.id);
  const checked = all.map((result) => {
    const section = script.sections.find((s) => s.id === result.id);
    const laterIds = ids.slice(ids.indexOf(result.id) + 1);
    return { ...result, ...checkResult(result, section, laterIds) };
  });

  const report = buildReport({
    script,
    modes: options.modes,
    checked,
    runs: options.runs,
    promptVersion: core.promptVersion,
    persona: process.env.RAIM_PERSONA || '(既定)',
  });
  const stamp = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const base = options.out ? options.out.replace(/\.(txt|json)$/, '') : `presentation-report-${stamp}`;
  fs.writeFileSync(`${base}.txt`, report);
  fs.writeFileSync(`${base}.json`, JSON.stringify({ script, results: checked }, null, 2));
  console.log('');
  console.log(report.split('■ 返事の全部')[0].trim());
  console.log('');
  console.log(`全部の返事: ${base}.txt`);
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { findStrayText, similarity, countSentences, parseReply, buildWholeScriptBlock, PRESENTATION_RULES, buildQaRules, checkQa, PASS_PATTERN };
