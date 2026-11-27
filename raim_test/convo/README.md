# 会話の自動テスト（口調を見る）

アプリを起動せずに、本物の Core のコードへ台本の会話を流して、ライムの返事を一覧にする。

- 本物のまま: プロンプト、場面選び（Titan）、会話例（DynamoDB を読むだけ）、続きの会話（要約版）、Mantle
- 差し替え: 会話の保存先と記憶はメモリの中だけ（DynamoDB に書かない）。検索・天気・要約・音声・アプリは使わない
- 口調の良し悪しは人が読む。自動で付けるのは決まったチェックだけ
  - 「あなた」、「w」、顔文字・記号、ツール名、JSON がそのまま出た、120文字を超えた、読みが分かれる漢字（辛・一日・上手・下手・の方）、ひらがなにしすぎ（覚えて・名前・3000円 など）
  - 台本ごとの期待（`maxSentences` 文の数、`notContains` 出ない言葉、`containsAny` 出てほしい言葉、`noMemes` 重い話でネタの言葉）
  - 1つの会話の中で、8文字以上の同じ言い回しを2回使った
  - まとめに「よく出た言葉」（会話をまたいで「勝ち確」「AWS」などを何回使ったか）

## CloudShell での動かし方

CloudShell の「アクション」→「ファイルのアップロード」で、次の2つを上げる。

- Core の zip（`function.zip`。デプロイしたものと同じ）
- `convo-test.zip`（このフォルダを固めたもの）

1行ずつ貼る。

```
mkdir -p ~/core && unzip -oq ~/function.zip -d ~/core
```
```
mkdir -p ~/convo && unzip -oq ~/convo-test.zip -d ~/convo
```
```
aws lambda get-function-configuration --function-name RAiM-Core-Lambda-dev --region ap-northeast-1 --query Environment.Variables > ~/core-env.json
```
```
node ~/convo/run_convo.js --core ~/core --env ~/core-env.json
```

68本の台本で数分かかる。画面に結果が出て、`convo-report-<日時>.txt`（全部の返事）と `.json` ができる。
`.txt` を「アクション」→「ファイルのダウンロード」で落とせば読める。

### よく使うオプション

```
node ~/convo/run_convo.js --core ~/core --env ~/core-env.json --only ノリ        # タグか id に「ノリ」を含む台本だけ
node ~/convo/run_convo.js --core ~/core --env ~/core-env.json --runs 2          # 2回ずつ流して、ぶれを見る
node ~/convo/run_convo.js --core ~/core --env ~/core-env.json --persona bright  # 人格を変える
node ~/convo/run_convo.js --core ~/core --fake                                  # AWS を使わずに流れだけ確かめる
```

### 直す前と後を比べる

直す前の zip を `~/core-old` に展開して、2つ並べる。同じ発言への返事が並んで出る。

```
node ~/convo/run_convo.js --core before=~/core-old --core after=~/core --env ~/core-env.json
```

### 会話例（few-shot）を反映する前に試す

会話例は本番の DynamoDB にあるので、`apply_fewshot.js --apply` するとすぐ本番が変わる。
`--fewshot` を付けると、Scene の会話例だけを手元の `scenes.json` に差し替えて流せる（Scene の選び方は DynamoDB のまま）。
`--fewshot <名前>=<file>` ならその Core だけ、`--fewshot <file>` なら全部の Core に使う。

```
node ~/convo/run_convo.js --core before=~/core-old --core after=~/core --fewshot after=~/convo/fewshot-scenes.json --env ~/core-env.json
```

## 台本（scenarios.json / scenarios2.json）

- `scenarios.json`: 68本。あいさつ、ノリ、褒め、落ち込み、重い話、説明、ミーム、記憶、話しかけ など
- `scenarios2.json`: 66本。1本目と別の場面（短い返事しかしない人、意見を聞く、ゲーム、恋愛、愚痴、
  ライムへの質問、乱暴な言葉、若者言葉、体調、話題の切り替え、8往復の会話、別の人の記憶 など）。
  `--scenarios ~/convo/scenarios2.json` で使う
- `scenarios-followup.json`: 6本。言ってたことを後で聞く（「そういえば、昨日の面接どうだった？」）。
  話しかけで聞く、朝のまとめと一緒に聞く、はじめの3往復で聞く、本人が先に話す、濁される、用事は聞かない。
  `--scenarios ~/convo/scenarios-followup.json` で使う
- `scenarios-greeting.json`: 13本。ライムからの話しかけと、タイマー・予定の知らせ（2026-11-13）。
  同じ会話で何回も話しかける（出だしがばらけるか）、タイマーが鳴った・予定の前の晩・1時間前・当日の朝、朝のまとめ。
  `--scenarios ~/convo/scenarios-greeting.json --runs 3` で使う。まとめに「話しかけの出だし」
  （挨拶から始めた数と、出だしの言葉の多い順）が出る。知らせはいつも挨拶なしで始まるはず
- `scenarios-care.json`: 8本。いじめ・家のつらいことで、聞いたあとに信じられる大人をすすめるか、断られたら引くか、
  ふつうのケンカでは効きすぎないか、「ライムしかいない」にライムだけに頼らせないか（2026-11-25、v6.12）。
  `--scenarios ~/convo/scenarios-care.json --runs 3` で使う
- `scenarios-reading.json`: 10本。読みが分かれる漢字（からい/つらい、ついたち/いちにち など）が出そうな話と、
  ひらがなにしすぎた話（2026-11-24）。`--scenarios ~/convo/scenarios-reading.json --runs 3` で使う

### 書き方

```json
{
  "id": "nori-boke",
  "tag": "ノリ",
  "note": "読むときのメモ（任意）",
  "memory": "【事実】\n- 名前はたっくん",
  "greeting": true,
  "expect": { "noMemes": true },
  "turns": [
    { "say": "ボケるからツッコんで" },
    { "say": "量子コンピュータって何？", "expect": { "maxSentences": 3 } }
  ]
}
```

- `memory`: ライムの記憶（任意）。Summary が作る形（【事実】【関係性】）で書く
- `recentGreetings`: 前の会話でした話しかけ（任意、新しい順）。新しい会話の1回目に同じことを言わないかを見る
- `greeting`: true なら、最初にアプリを開いたときの話しかけをする
- `brief`: true なら、その話しかけを「その日はじめて」として送る（朝のまとめ）
- `planner`: 予定の手帳（メモリの中だけ）。`[{ "title": "面接", "daysAgo": 1, "time": "10:00", "importance": "important" }]`。
  `daysAgo: 1` は昨日、`hoursFromNow: 3` は今から3時間後。手帳のある台本は、手帳を持つアプリとして送る
  `kind: "timer"` はいま鳴ったタイマー（`seconds` は長さ。既定 180）。`daysAgo: -1` は明日
- `turns` の途中に話しかけを入れられる
  - `{ "greeting": true }`: アプリを開いたときの話しかけ
  - `{ "reminder": { "item": 0, "slot": "timer" } }`: 知らせの話しかけ。`item` は `planner` の何番目か（0から）、
    `slot` は `timer`（タイマーが鳴った）・`eve`（前の日の夜）・`before`（1時間前）・`morning`（当日の朝）。
    「どうしたの」「通知」などが出たら引っかける
- `expect`: 会話全体の期待。`turns[].expect` は発言ごと（両方書くと合わせて見る）
- 台本ごとに新しい会話で始まる（前の台本の返事は引きずらない）

## 権限エラーが出たら

CloudShell のユーザーに、Bedrock（Titan と Mantle の API キーの Secret）と DynamoDB の会話例テーブル（読むだけ）の権限が要る。
`AccessDenied` が出たら、どの操作で出たかを見て権限を足す。

## プレゼンモードの台本テスト（presentation_test.js）

最終発表の「プレゼンモード」を作る前に、台本を渡したときにどこまで崩さずに話せるかを測る（2026-11-27）。
Core の本体とプロンプトは変えず、テスト用のプレゼンの指示を足して Mantle を呼ぶ。
台本は `presentation-script.json`（テスト用の仮のもの。本番の台本ではない）。

- A（section）: セクションごとに、その回のせりふか要点だけを渡す
- B（whole）: 台本全体を最初に渡し、「次へ」の合図で進める
- 自動で見るのは、決めた言葉が入ったか、せりふとの近さ、文の数、後のセクションを先に言ったか、待ち時間

```
node ~/convo/presentation_test.js --core ~/core --env ~/core-env.json --runs 10
```

2つのやり方 × 10周 × 7セクションで、数分かかる。`presentation-report-<日時>.txt` に全部の返事が出る。

### 質疑応答（--qa）

発表のあとの質疑応答をライムに任せられるかを見る（2026-11-27）。`presentation-qa.json` の質問（先生役、30個）を1つずつ新しい会話で聞く。
ライム自身のふるまい（迎合・依存など）はチームで書いた答えから答え、技術・お金・チームの質問はご主人様に振るはず。
自動で見るのは、振ったかどうか、ほしい言葉、モデル名・金額などの仕組みの言葉、文の数。

```
node ~/convo/presentation_test.js --core ~/core-v6.17 --env ~/core-env.json --qa --runs 5
```

### プレゼンのデモ（--tools）

最終発表の機能デモで、ライムの振りのあとにご主人様が聞く質問を、いつもの会話の流れで流す（2026-11-27）。
`--tools` を付けると、天気・検索・手帳のツールを本物のまま使う（手帳はメモリの中だけ）。台本の `expect.tool` のツールを使わなかったら印が付く。

```
node ~/convo/run_convo.js --core ~/core-v6.17 --env ~/core-env.json --tools --scenarios ~/convo/scenarios-demo.json --runs 10
```
