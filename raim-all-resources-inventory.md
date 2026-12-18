# RAiM システム構成ドキュメント

開発環境（`dev`）、東京リージョン（`ap-northeast-1`）

## 全体構成

RAiMは音声・画像を扱う会話アプリです。Edgeはチャット通信と認証・アカウント管理を担当し、CoreはSQSを経由して会話生成・音声合成・要約を処理します。

クライアントを左、AWS側を右に示します。チャットの要求と応答には同じWebSocket接続を使います。

```mermaid
%%{init: {"themeVariables":{"fontFamily":"\"Yu Gothic\", Meiryo, sans-serif","fontSize":"18px","lineColor":"#53667e"},"themeCSS":"g:has(.flowchart-link) .node .label foreignObject { transform: scale(1.30); transform-box: fill-box; transform-origin: center; overflow: visible; } .node rect { rx: 9px; ry: 9px; } .edgeLabel foreignObject { transform: translate(-82px,-4px); } .edgeLabel p { background-color: transparent !important; } .flowchart-link { stroke-width: 1.2px; vector-effect: non-scaling-stroke; } .node.queue .label foreignObject { overflow: visible; } .queue-face { position: relative; display: inline-flex; justify-content: center; align-items: center; gap: 9px; text-align: left; min-width: 220px; min-height: 60px; padding-left: 16px; box-sizing: border-box; isolation: isolate; } .queue-face::before { content: attr(data-empty); position: absolute; left: 50%; top: 50%; width: 438px; height: 165px; transform: translate(-50%,-50%); background: url(./docs/diagrams/queue-cylinder.svg) center / 100% 100% no-repeat; z-index: -1; }","block":{"padding":52}}}%%
block-beta
    columns 5
    block:Outside
        columns 1
        Client["<img src='./docs/diagrams/client.svg' width='35' height='40' alt='' /><br/><strong>クライアント</strong>"]
        space
    end
    block:AWS:4
        columns 3
        Edge["<strong>Edge · WebSocket通信</strong><br/><span style='display:inline-flex;align-items:flex-start;justify-content:center;gap:8px'><span style='display:inline-flex;flex-direction:column;align-items:center;gap:4px;font-size:14px'><img src='./docs/diagrams/aws-icons/cloudfront.svg' width='40' height='40' alt='' /><span>CloudFront</span></span><span style='display:inline-flex;flex-direction:column;align-items:center;gap:4px;font-size:14px'><img src='./docs/diagrams/aws-icons/api-gateway.svg' width='40' height='40' alt='' /><span>WebSocket<br/>API Gateway</span></span><span style='display:inline-flex;flex-direction:column;align-items:center;gap:4px;font-size:14px'><img src='./docs/diagrams/aws-icons/lambda.svg' width='40' height='40' alt='' /><span>Edge Lambda</span></span></span>"]
        Queues["<span class='queue-face'><img src='./docs/diagrams/aws-icons/sqs.svg' width='40' height='40' alt='' /><span><strong>Core処理要求キュー</strong><br/><strong>Core応答キュー</strong></span></span>"]
        Core["<span style='display:inline-flex;align-items:center;gap:8px;text-align:left'><img src='./docs/diagrams/aws-icons/lambda.svg' width='40' height='40' alt='' /><span><strong>会話生成Core Lambda</strong><br/>会話生成・音声合成</span></span>"]
        Account["<span style='display:inline-flex;align-items:center;gap:6px;text-align:left'><img src='./docs/diagrams/aws-icons/cognito.svg' width='40' height='40' alt='' /> <img src='./docs/diagrams/aws-icons/api-gateway.svg' width='40' height='40' alt='' /><span><strong>認証と設定</strong><br/>Cognitoユーザープール<br/>REST APIでパスワード変更</span></span>"]
        space:2
    end

    Client <--> Edge
    Client -- "HTTPS" --> Account
    Edge <--> Queues
    Queues <--> Core

    style Outside fill:none,stroke:none
    style AWS fill:#f7faff,stroke:#aebfd4
    classDef card fill:#ffffff,stroke:#b1c0d2,stroke-width:1.4px,color:#172338
    classDef queue fill:transparent,stroke:transparent,color:#412918
    class Client,Edge,Core,Account card
    class Queues queue
```

[全体構成図（SVG）](docs/diagrams/raim-overview.svg)

### クライアントの通信と処理

| 項目 | クライアント側の処理 | AWSとの接続 |
| :--- | :--- | :--- |
| AWS一時認証情報 | User PoolのIDトークンを使い、Identity Poolの `GetId` と `GetCredentialsForIdentity` を呼び出します。 | クライアントは取得した一時認証情報でTranscribe StreamingとS3へのリクエストに署名します。 |
| 音声認識 | マイク音声を16kHz・16bit・モノラルPCMとして約100ms単位で送信し、Transcribe Streamingから部分結果・確定結果を受け取ります。1回の音声入力は最大20秒で、無音時の終了はクライアントが制御します。 | クライアント ↔ Transcribe Streaming |
| 画像送信 | 画像を`temporary/users/<sub>/<requestId>/image-<index>.<拡張子>`へ直接`PutObject`し、WebSocket要求には画像本体ではなくS3キーを`images`として含めます。送信上限は4枚です。 | RAiM画像バケットはクライアントとCore Lambdaの共有データストアです。Edge Lambdaは画像本体を中継しません。 |
| WebSocket要求 | クライアントはCloudFront配下の`/dev` WebSocketエンドポイントへBearerアクセストークン付きで接続し、`text`、`requestId`、必要に応じて`images`、`threadId`、`session_id`などをJSONで送信します。 | CloudFront → WebSocket API Gateway → Edge Lambda → Core処理要求キュー |
| WebSocket応答 | `metadata`、`text_chunk`、`audio_chunk`、`tool_call`、`client_action`、`chat_end`などを受信します。音声チャンクは再生キューで再生し、`client_action`はクライアントが実行します。 | Core応答キュー → Edge Lambda → WebSocket API Gateway → CloudFront → クライアント |
| REST API | クライアントは認証済みアクセストークンを付けて`/account/password`へパスワード変更を要求します。 | アカウント管理 |
| クライアント内処理 | Voskによるウェイクワード検出、マイク入力、音声再生、Unity連携、通知・駅アラームなどはクライアント側で処理します。 | — |

## Edge

[Edgeリソース台帳](outputs/20261204-raim-inventory/raim-edge-resources.xlsx)

### WebSocketの接続とチャットの往復

接続認証、チャットの受付、応答配信の順に読みます。アカウント設定はここで示すWebSocketとは別のHTTPS経路を使います。

```mermaid
%%{init: {"sequence":{"actorMargin":28,"width":108,"height":44,"messageMargin":28,"mirrorActors":false,"wrap":true},"theme":"base","themeVariables":{"fontFamily":"\"Yu Gothic\", Meiryo, sans-serif","fontSize":"18px","primaryColor":"#ffffff","primaryTextColor":"#172338","primaryBorderColor":"#b1c0d2","lineColor":"#53667e","actorBkg":"#ffffff","actorBorder":"#b1c0d2","actorTextColor":"#172338","actorLineColor":"#8190a3","signalColor":"#a5b5ca","signalTextColor":"#e1e8f2","labelBoxBkgColor":"#e8f0fa","labelBoxBorderColor":"#8190a3","labelTextColor":"#172338","loopTextColor":"#e1e8f2","noteBkgColor":"#e8f0fa","noteBorderColor":"#8190a3","noteTextColor":"#172338","activationBkgColor":"#e8f0fa","activationBorderColor":"#8190a3","sequenceNumberColor":"#ffffff","altBackground":"#f3f6fa"}}}%%
sequenceDiagram
    participant Client as クライアント
    participant CF as CloudFront
    participant WS as WebSocket<br/>API Gateway
    participant Auth as WebSocket<br/>認証Lambda
    participant Edge as Edge Lambda
    participant Queues as Core側 SQS

    Note over Client,Edge: 1. 接続認証
    Client->>CF: WebSocket接続
    Note over Client,CF: アクセストークン付き
    CF->>WS: 接続を転送
    WS->>Auth: $connect の認証
    Auth-->>WS: JWT検証結果
    WS->>Edge: 許可された接続
    Note over Edge: 接続IDを保存

    Note over Client,Queues: 2. チャットの受付
    Client->>CF: 会話要求を送信
    CF->>WS: メッセージを転送
    WS->>Edge: $default
    Edge->>Queues: Core処理要求を送信

    Note over Client,Queues: 3. 応答配信
    Queues-->>Edge: Core応答イベント
    Edge->>WS: PostToConnection
    WS-->>CF: 既存接続へ配信
    CF-->>Client: テキスト・音声を返す
```

### 公開・通信

| リソース | 主な役割 | 主なつながり |
| :--- | :--- | :--- |
| CloudFront | クライアントからのWebSocket接続をWebSocket API Gatewayへ転送します。 | クライアント → CloudFront → WebSocket API Gateway |
| WebSocket API Gateway | チャット通信を受け付けるAPI Gatewayです。接続認証とメッセージ処理を担います。 | CloudFront、WebSocket認証Lambda、Edge Lambda |
| WebSocket APIルート／統合 | `$connect`、`$default`、`$disconnect`などのルートと、Edge Lambdaへの統合を構成します。 | WebSocket API Gateway → Edge Lambda |
| Edge Lambda | WebSocketメッセージを受け付け、クライアントから届いた入力テキストと画像参照情報をCore処理要求キューへ中継します。Coreからの応答をWebSocket経由でクライアントへ返します。 | WebSocket API Gateway、Core処理要求キュー、Core応答キュー |
| Transcribe Streaming | クライアントアプリからCognito Identity Poolの一時認証情報で直接利用されるストリーミング音声認識サービスです。PCM音声をWebSocketで送り、途中経過と確定結果をクライアントへ返します。 | クライアント ↔ Transcribe Streaming。文字起こし結果はクライアントからWebSocket API Gatewayへ送信 |
| WebSocket接続管理テーブル | WebSocketの接続情報を保持します。 | Edge Lambda |
| RAiM画像バケット | ユーザー画像を保持するバケットです。クライアントアプリがCognito Identity Poolの一時認証情報で`PutObject`し、Core Lambdaが`IMAGE_BUCKET_NAME`で指定されたバケットから`HeadObject`／`GetObject`により画像を取得してAI入力用のdata URLへ変換します。 | クライアント → S3 → Core Lambda |

#### CloudFront

CloudFrontにはデフォルトの動作1件（優先順位`0`、パスパターン`*`）があります。ビューワープロトコルはHTTPをHTTPSにリダイレクトし、キャッシュポリシーは`Managed-CachingDisabled`です。レスポンスヘッダーポリシーは未設定です。

オリジンリクエストポリシーは`Managed-AllViewerExceptHostHeader`です。ビューワーの`Host`を除くヘッダー、Cookie、クエリ文字列を転送します。CloudFrontはオリジンのドメイン名を`Host`に設定します。

オリジンはWebSocket API Gateway（`v6jpbwooad.execute-api.ap-northeast-1.amazonaws.com`）で、オリジンパスは空欄です。クライアントは`/dev`を含むWebSocket URLを使用します。CloudFrontはオリジンへのリクエストにカスタムヘッダー `x-api-key` を付けます。

オリジンへの接続試行は3回です。接続タイムアウトは10秒、レスポンスタイムアウトは30秒、キープアライブタイムアウトは5秒です。Origin Shieldと相互TLSは無効で、オリジン接続にはIPv4とHTTP/1.1を使用します。

#### WebSocket API Gateway

APIは`raim-websocket-api-dev`（API ID `v6jpbwooad`）で、ステージは`dev`です。認証設定は`RAiM-WebSocketAuthorizer-dev`（Authorizer ID `k3uxw2`）で、`Authorization`ヘッダーを入力として`RAiM-Authorizer-Lambda-dev`を呼び出します。`$connect`・`$default`・`$disconnect`の3ルートはすべてLambdaプロキシ統合で`RAiM-Edge-Lambda-dev`を呼び出し、統合タイムアウトは29,000ミリ秒です。

### 認証・アカウント管理

| リソース | 主な役割 | 主なつながり |
| :--- | :--- | :--- |
| REST API | アカウント管理用のAPIを提供します。`/account/password`では認証済みアクセストークンを使ってパスワード変更を受け付けます。 | Cognito認証機能、パスワード変更Lambda |
| API利用制限プラン／APIキー利用プラン紐付け／開発用APIステージ | REST APIに対するAPIキー利用制限と開発用ステージを管理します。 | REST API、APIキー、開発用APIステージ |
| WebSocket API認証設定 | WebSocket APIの`$connect`接続にカスタム認証を適用します。 | WebSocket API Gateway、WebSocket認証Lambda、Cognitoユーザープール |
| Cognito認証機能 | Cognitoユーザープールを使って、WebSocket接続とアカウント設定関連APIの認証を行います。クライアントはアクセストークンをWebSocket接続とパスワード変更APIに使用します。 | WebSocket API Gateway、REST API、WebSocket認証Lambda、Cognitoユーザープール |
| Cognitoユーザープール | ユーザー登録・ログインの基盤です。 | Cognitoアプリクライアント、Cognitoログインドメイン、Google認証プロバイダー、認証Lambda群 |
| Cognitoアプリクライアント／ログインドメイン／Google認証プロバイダー | OAuthログイン画面、アプリケーション連携、Google認証を構成します。 | Cognitoユーザープール、Google |
| Cognitoアイデンティティプール／グループ | User PoolのIDトークンをIdentity Poolへ渡し、認証済みロールの一時AWS認証情報を発行します。クライアントはこの認証情報でTranscribe Streamingと画像S3バケットを直接利用します。 | Cognitoユーザープール、Transcribe Streaming、RAiM画像バケット |
| Cognito登録ガードLambda | Cognito登録時の条件確認や登録可否の判定を行います。 | Cognitoユーザープールの登録フロー |
| Google連携Lambda | Google認証・フェデレーションに伴う連携処理を行います。 | Cognitoユーザープール、Google認証 |
| Cognitoアカウント統合Lambda | 既存アカウントと外部認証アカウントの統合処理を行います。 | Cognitoユーザープール、外部認証アカウント |
| パスワード変更Lambda | 認証済みユーザー本人からの`POST /account/password`を処理し、Cognitoの`ChangePassword`を実行します。 | REST API、Cognitoユーザープール |
| WebSocket認証Lambda | WebSocket接続時などの認証処理を担います。 | WebSocket API Gateway、Cognitoユーザープール |

アカウント管理用のREST APIはリージョナルAPI `raim-api-dev` です。`dev`ステージに `POST /account/password` がデプロイされており、クライアントの開発環境向け既定設定ではAPI GatewayのHTTPSエンドポイントへ直接送信します。

#### パスワード変更の経路

```mermaid
%%{init: {"themeVariables":{"fontFamily":"\"Yu Gothic\", Meiryo, sans-serif","fontSize":"18px","lineColor":"#53667e"},"themeCSS":".node rect { rx: 9px; ry: 9px; } .edgeLabel foreignObject { transform: translateY(-20px); } .edgeLabel p { background-color: transparent !important; } .flowchart-link { stroke-width: 1.2px; vector-effect: non-scaling-stroke; }","block":{"padding":7}}}%%
block-beta
    columns 27
    Client["<img src='./docs/diagrams/client.svg' width='35' height='40' alt='' /><br/><strong>クライアント</strong>"]:3
    space:2
    RestAPI["<span style='display:inline-flex;align-items:center;gap:8px;text-align:left'><img src='./docs/diagrams/aws-icons/api-gateway.svg' width='40' height='40' alt='' /><span><strong>REST API</strong><br/><span style='font-size:15px'>POST /account/password</span></span></span>"]:6
    space
    PasswordLambda["<span style='display:inline-flex;align-items:center;gap:8px;text-align:left'><img src='./docs/diagrams/aws-icons/lambda.svg' width='40' height='40' alt='' /><span><strong>パスワード変更Lambda</strong></span></span>"]:7
    space
    UserPool["<span style='display:inline-flex;align-items:center;gap:8px;text-align:left'><img src='./docs/diagrams/aws-icons/cognito.svg' width='40' height='40' alt='' /><span><strong>Cognitoユーザープール</strong><br/><span style='font-size:15px'>ChangePassword</span></span></span>"]:7

    Client --> RestAPI
    RestAPI --> PasswordLambda
    PasswordLambda --> UserPool

    classDef card fill:#ffffff,stroke:#b1c0d2,stroke-width:1.4px,color:#172338
    class Client,RestAPI,PasswordLambda,UserPool card
```

[パスワード変更経路図（SVG）](docs/diagrams/raim-password-change.svg)

#### 画像・音声入力の認証経路

```mermaid
%%{init: {"sequence":{"actorMargin":28,"width":108,"height":44,"messageMargin":28,"mirrorActors":false,"wrap":true},"theme":"base","themeVariables":{"fontFamily":"\"Yu Gothic\", Meiryo, sans-serif","fontSize":"18px","primaryColor":"#ffffff","primaryTextColor":"#172338","primaryBorderColor":"#b1c0d2","lineColor":"#53667e","actorBkg":"#ffffff","actorBorder":"#b1c0d2","actorTextColor":"#172338","actorLineColor":"#8190a3","signalColor":"#a5b5ca","signalTextColor":"#e1e8f2","labelBoxBkgColor":"#e8f0fa","labelBoxBorderColor":"#8190a3","labelTextColor":"#172338","loopTextColor":"#e1e8f2","noteBkgColor":"#e8f0fa","noteBorderColor":"#8190a3","noteTextColor":"#172338","activationBkgColor":"#e8f0fa","activationBorderColor":"#8190a3","sequenceNumberColor":"#ffffff","altBackground":"#f3f6fa"}}}%%
sequenceDiagram
    participant Client as クライアント
    participant UserPool as Cognito User Pool
    participant IdentityPool as Cognito<br/>Identity Pool
    participant Transcribe as Transcribe<br/>Streaming
    participant S3 as RAiM画像<br/>バケット

    Note over Client,IdentityPool: 1. 短期のAWS認証情報を取得
    Client->>UserPool: ログイン
    UserPool-->>Client: IDトークン
    opt 保存済みの認証情報を再利用できないとき
        Client->>IdentityPool: GetId（IDトークン）
        IdentityPool-->>Client: Identity ID
        Client->>IdentityPool: GetCredentialsForIdentity
        IdentityPool-->>Client: AWS一時認証情報
    end

    Note over Client,S3: 2. 入力に応じてAWSサービスを利用
    opt 音声入力があるとき
        Client->>Transcribe: 署名済みWebSocket接続で音声を送信
        Transcribe-->>Client: 文字起こし結果
    end
    opt 画像添付があるとき
        Client->>S3: 署名済みPutObjectで画像をアップロード
    end
```

## Core

[Coreリソース台帳](outputs/20261204-raim-inventory/raim-core-resources.xlsx)

### 受付・キュー連携

| リソース | 主な役割 | 主なつながり |
| :--- | :--- | :--- |
| Core処理要求キュー | Edge LambdaなどからCore Lambdaへ要求を順序立てて受け渡すFIFOキューです。要求には入力テキストや`images`（画像参照情報）が含まれます。 | Edge Lambdaなど → 会話生成Core Lambda |
| Core応答キュー | 会話生成Core Lambdaの処理結果をEdge Lambdaへ返すキューです。 | 会話生成Core Lambda → Edge Lambda |
| 要約要求キュー | 会話の要約やユーザー記憶の更新依頼を受け渡すFIFOキューです。 | 会話生成Core Lambda／Edge Lambda → 要約要求キュー → 要約処理Lambda |
| 要約要求デッドレターキュー | 要約要求キューで繰り返し処理に失敗したメッセージを退避します。要約要求キューの最大受信回数は3回、可視性タイムアウトは900秒です。 | 要約要求キュー → `raim-summary-request-dlq-dev.fifo` |

#### イベントソースマッピング

| 接続 | キュー | 起動先Lambda | UUID | 状態 |
| :--- | :--- | :--- | :--- | :--- |
| Core処理要求 | `RAiM-CoreRequest-dev.fifo` | `RAiM-Core-Lambda-dev` | `044a75a8-28cd-4e43-9b56-5139d8953809` | 有効 |
| 要約要求 | `raim-summary-request-dev.fifo` | `RAiM-Summary-Lambda-dev` | `60684548-ea5b-42ce-8b8c-5a9a3e3d1bf6` | 有効 |
| Core応答 | `RAiM-CoreResponse-dev.fifo` | `RAiM-Edge-Lambda-dev` | `16a691d6-23d4-45cb-945e-889e0bbb6875` | 有効 |

3件とも、バッチサイズは10件、バッチウィンドウは0秒です。イベントソースマッピング単位の最大同時実行数は未設定で、部分バッチ失敗の報告（`ReportBatchItemFailures`）は無効です。

### データストア

| リソース | 主な役割 | 主なつながり |
| :--- | :--- | :--- |
| Coreリクエスト状態テーブル | 受付済みリクエストの状態や処理結果を保持します。 | Edge Lambda、会話生成Core Lambda |
| ユーザーセッションテーブル | ユーザーごとの会話セッションや継続処理に必要な状態を保持します。 | Edge Lambda、会話生成Core Lambda |
| Few-shot・シーンデータテーブル | 会話生成で参照するFew-shot例やシーン情報を保持します。 | 会話生成Core Lambda |
| 会話スレッドテーブル | 会話スレッド単位の履歴や状態を保持します。 | Edge Lambda、会話生成Core Lambda、要約処理Lambda |
| Plannerテーブル | ユーザー単位の計画情報を保持します。 | Edge Lambda、会話生成Core Lambda |

### 生成・音声・要約処理

| リソース | 主な役割 | 主なつながり |
| :--- | :--- | :--- |
| 会話生成Core Lambda | Core処理要求キューから受け取った入力テキストと`images`の画像参照情報を正規化します。画像キーは`temporary/users/<sub>/<requestId>/`配下に制限し、S3の`HeadObject`でサイズ・形式などを確認した後、`GetObject`で画像本体を取得してdata URL化し、Bedrock（Mantle）の入力へ渡します。 | Core処理要求キュー、RAiM画像バケット、DynamoDB、Bedrock、音声合成Lambda（SBV2）、要約要求キュー |
| Bedrock | 会話生成と要約生成にはMantleを使い、埋め込み生成にはTitanを使います。 | 会話生成Core Lambda、要約処理Lambda |
| 音声合成Lambda（SBV2） | Style-Bert-VITS2を使用する音声合成Lambdaです。Core Lambdaの`TTS_FUNCTION_NAME`が`RAiM-TTS-SBV2-dev`を指しており、現在の音声合成経路はSBV2です。 | 会話生成Core Lambda → `RAiM-TTS-SBV2-dev`、TTSモデルバケット、TTSウォームアップスケジュール |
| TTSモデルバケット／バケットポリシー | `RAiM-TTS-SBV2-dev`が使用する音声モデルを保管します。バケットポリシーではTTS実行ロールによるモデル読み取りを許可します。 | 音声合成Lambda（SBV2） |
| TTS SBV2非同期呼び出し設定 | 最大再試行回数は0です。成功・失敗時の送信先は未設定です。 | 音声合成Lambda（SBV2） |
| 要約処理Lambda | 要約要求キューから依頼を受け取り、Bedrock（Mantle）で会話を要約して保存し、ユーザー記憶を更新します。 | 要約要求キュー、Bedrock、会話スレッドテーブル、ユーザーセッションテーブル |

### 定期処理・補助処理

| リソース | 主な役割 | 主なつながり |
| :--- | :--- | :--- |
| 週次要約スケジュール | `raim-summary-weekly-dev` は有効で、毎週月曜日の03:00（日本時間）に要約処理Lambdaを起動します。 | EventBridge Scheduler → 要約処理Lambda |
| TTSウォームアップスケジュール | 音声合成Lambda（SBV2）を定期的に起動し、コールドスタートの影響を抑えます。 | EventBridge Scheduler → 音声合成Lambda（SBV2） |
| デモクリーンアップスケジュール | デモ用データの定期クリーンアップを起動します。 | EventBridge Scheduler → デモクリーンアップLambda |
| デモクリーンアップLambda | デモ用データの削除・整理を行います。 | デモクリーンアップスケジュール |

### 会話生成と応答の経路

会話要求は左側のEdge LambdaからCoreへ進みます。生成中のテキストと、合成できた音声は、Core応答キューを経由して順次Edge Lambdaへ戻ります。

```mermaid
%%{init: {"sequence":{"actorMargin":18,"width":111,"height":60,"messageMargin":24,"mirrorActors":false,"wrap":true},"theme":"base","themeVariables":{"fontFamily":"\"Yu Gothic\", Meiryo, sans-serif","fontSize":"18px","primaryColor":"#ffffff","primaryTextColor":"#172338","primaryBorderColor":"#b1c0d2","lineColor":"#53667e","actorBkg":"#ffffff","actorBorder":"#b1c0d2","actorTextColor":"#172338","actorLineColor":"#8190a3","signalColor":"#a5b5ca","signalTextColor":"#e1e8f2","labelBoxBkgColor":"#e8f0fa","labelBoxBorderColor":"#8190a3","labelTextColor":"#172338","loopTextColor":"#e1e8f2","noteBkgColor":"#e8f0fa","noteBorderColor":"#8190a3","noteTextColor":"#172338","activationBkgColor":"#e8f0fa","activationBorderColor":"#8190a3","sequenceNumberColor":"#ffffff","altBackground":"#f3f6fa"}}}%%
sequenceDiagram
    participant Edge as Edge Lambda
    participant RequestQueue as Core処理要求<br/>キュー
    participant ResponseQueue as Core応答<br/>キュー
    participant Generate as 会話生成Core<br/>Lambda
    participant ContextData as S3<br/>DynamoDB
    participant Model as Bedrock<br/>（Mantle）
    participant Voice as 音声合成<br/>Lambda<br/>（SBV2）

    Edge->>RequestQueue: 入力テキスト<br/>画像参照
    RequestQueue->>Generate: SQSトリガー
    Generate->>ContextData: 会話データ・画像
    Generate->>Model: 会話生成を要求
    par テキストの配信
        Model-->>Generate: テキストの差分
        Generate->>ResponseQueue: テキストチャンク
        ResponseQueue->>Edge: SQSトリガー
    and 音声の合成・配信
        Generate->>Voice: 生成済みのテキストを合成
        Voice-->>Generate: 音声チャンク
        Generate->>ResponseQueue: 音声チャンク
        ResponseQueue->>Edge: SQSトリガー
    end
    Generate->>ResponseQueue: 応答完了イベント
    ResponseQueue->>Edge: SQSトリガー
```

### Coreの処理フロー

1. Edge Lambdaは、文字入力や文字起こし結果のテキストと、添付がある場合は画像参照情報をCore処理要求キューに送ります。
2. 会話生成Core Lambdaは画像参照がある場合、`temporary/users/<sub>/<requestId>/`配下の画像を`HeadObject`／`GetObject`で確認・取得し、生成処理へ渡します。会話生成にはBedrockを使い、音声は音声合成Lambda（SBV2）で生成します。
3. 会話生成Core Lambdaは生成途中のテキストや音声をCore応答キューに送ります。Edge Lambdaがクライアント向けのJSONに変換し、`PostToConnection`で既存のWebSocket接続へ返します。

## S3バケット

| バケット | 用途 | バケットポリシー | イベント通知・EventBridge |
| :--- | :--- | :--- | :--- |
| RAiM画像バケット | クライアントがアップロードした画像を保持し、会話生成Core Lambdaが取得します。 | 未設定 | 未設定 |
| CloudFormationアーティファクトバケット | Lambdaのデプロイ用ZIPを保管します。 | 未設定 | 未設定 |
| TTSモデルバケット | 音声合成Lambda（SBV2）が読み込む音声モデルを保管します。 | 音声合成Lambda（SBV2）のモデル読み取りを許可 | 未設定 |

## CloudWatch Logs

| Lambdaのロググループ（`/aws/lambda/` 配下） | 保持期間 |
| :--- | :--- |
| `RAiM-Edge-Lambda-dev`、`RAiM-Authorizer-Lambda-dev`、`RAiM-Core-Lambda-dev`、`RAiM-Summary-Lambda-dev` | 30日 |
| `RAiM-TTS-SBV2-dev` | 14日 |
| `RAiM-DemoCleanup-Lambda-dev`、Cognito関連Lambda（登録ガード・Google連携・アカウント統合・パスワード変更） | 無期限 |

## 要約処理の詳細

```mermaid
%%{init: {"themeVariables":{"fontFamily":"\"Yu Gothic\", Meiryo, sans-serif","fontSize":"18px","lineColor":"#53667e"},"themeCSS":"g:has(.flowchart-link) .node .label foreignObject { transform: scale(1.0); transform-box: fill-box; transform-origin: center; overflow: visible; } .node rect { rx: 9px; ry: 9px; } .node.card rect { transform: scaleY(.68); transform-box: fill-box; transform-origin: center; } .flowchart-link[id$=Schedule-Summary], .flowchart-link[id$=Queue-Dlq], .flowchart-link[id$=Summary-Model] { stroke: #8190a3; stroke-width: 1.05px; } .node.queue .label foreignObject, .node.data .label foreignObject { overflow: visible; } .queue-face { position: relative; display: inline-flex; justify-content: center; align-items: center; gap: 8px; text-align: left; min-width: 218px; min-height: 68px; font-size: 19px; padding-left: 18px; box-sizing: border-box; isolation: isolate; } .queue-face::before { content: attr(data-empty); position: absolute; left: 50%; top: 50%; width: 272px; height: 108px; transform: translate(-50%,-50%); background: url(./docs/diagrams/queue-cylinder.svg) center / 100% 100% no-repeat; z-index: -1; } .table-face { width: 354px; height: 136px; min-width: 0; min-height: 0; padding: 12px 12px 0 18px; gap: 10px; } .table-face .table-label { display: block; font-size: 21px; line-height: 1.25; white-space: nowrap; } .table-face .table-title { font-size: 24px; font-weight: 700; } .table-face::before { width: 384px; height: 148px; background-image: url(./docs/diagrams/table-cylinder.svg); } .flowchart-link[id*=Schedule][id*=Summary] { d: path(\"M1124.938,-104 L1124.938,-57\"); } .flowchart-link[id*=Summary][id*=Model] { d: path(\"M1124.938,57 L1124.938,104\"); } .flowchart-link[id*=Queue][id*=Dlq] { d: path(\"M630.152,56 L630.152,112\"); }","block":{"padding":12}}}%%
block-beta
    columns 14
    Edge["<span style='display:inline-flex;align-items:center;gap:6px;text-align:left'><img src='./docs/diagrams/aws-icons/lambda.svg' width='40' height='40' alt='' /><span><strong style='font-size:17px'>Edge Lambda</strong><br/><span style='font-size:16px'>スレッド削除後の<br/>記憶更新</span></span></span>"]:2
    space:5
    Schedule["<span style='display:inline-flex;align-items:center;gap:6px;text-align:left'><img src='./docs/diagrams/aws-icons/eventbridge-scheduler.svg' width='40' height='40' alt='' /><span><strong style='font-size:17px'>EventBridge<br/>Scheduler</strong><br/><span style='font-size:16px'>毎週月曜 03:00 JST</span></span></span>"]:2
    space:5

    space:3
    Queue["<span class='queue-face'><img src='./docs/diagrams/aws-icons/sqs.svg' width='46' height='46' alt='' /><strong>要約要求キュー</strong></span>"]:3
    space
    Summary["<span style='display:inline-flex;align-items:center;gap:6px;text-align:left'><img src='./docs/diagrams/aws-icons/lambda.svg' width='40' height='40' alt='' /><span><strong style='font-size:17px'>要約処理Lambda</strong></span></span>"]:2
    space
    Tables["<span class='queue-face table-face'><img src='./docs/diagrams/aws-icons/dynamodb.svg' width='46' height='46' alt='' /><span class='table-label'><strong class='table-title'>DynamoDB</strong><br/>会話スレッドテーブル<br/>ユーザーセッションテーブル</span></span>"]:4


    Core["<span style='display:inline-flex;align-items:center;gap:6px;text-align:left'><img src='./docs/diagrams/aws-icons/lambda.svg' width='40' height='40' alt='' /><span><strong style='font-size:16px'>会話生成Core<br/>Lambda</strong><br/><span style='font-size:16px'>要約依頼</span></span></span>"]:2
    space
    Dlq["<span class='queue-face'><img src='./docs/diagrams/aws-icons/sqs.svg' width='46' height='46' alt='' /><span><strong>要約要求DLQ</strong><br/><span style='font-size:17px'>受信上限超過時に退避</span></span></span>"]:3
    space
    Model["<span style='display:inline-flex;align-items:center;gap:6px;text-align:left'><img src='./docs/diagrams/aws-icons/bedrock.svg' width='34' height='34' alt='' /><span><strong>Bedrock（Mantle）</strong><br/><span style='font-size:16px'>要約・記憶の生成</span></span></span>"]:2
    space:5

    Edge --> Queue
    Core --> Queue
    Queue --> Summary
    Summary --> Tables
    Schedule --> Summary
    Queue -.-> Dlq
    Summary --> Model

    classDef card fill:#ffffff,stroke:#b1c0d2,stroke-width:1.4px,color:#172338
    classDef queue fill:transparent,stroke:transparent,color:#412918
    classDef data fill:transparent,stroke:transparent,color:#17334f
    class Edge,Core,Schedule,Summary,Model card
    class Queue,Dlq queue
    class Tables data
```

[要約処理図（SVG）](docs/diagrams/raim-summary.svg)

1. Core Lambdaは、`SUMMARIZE_ENABLED=true`かつ、スレッドの`turnCount`が`SUMMARIZE_EVERY_TURNS`（未設定時10）以上になったとき、`summarize.request`を要約要求キューへ送ります。判定は[summary-trigger.js](raim_core_lambda/lib/summary-trigger.js)で行い、送信は[summary-dispatcher.js](raim_core_lambda/lib/summary-dispatcher.js)で行います。
2. Core Lambdaは会話切り替え時にも、前スレッドに未要約のユーザー発言があれば`reason: thread_switch`で同じキューへ送ります。[core-chat-service.js](raim_core_lambda/lib/core-chat-service.js)で確認できます。
3. スレッド削除時には、Edge Lambdaが同じキューに`memory.refresh`を送ります。要約処理Lambdaはこの依頼を受け、残りのスレッドからユーザー記憶を再生成します。
4. 要約処理Lambdaは`summarize.request`を受けて対象スレッドを読み込み、要約を会話スレッドテーブルに保存し、`turnCount`を`0`に戻します。
5. 要約が正常に保存された場合、スレッドをまたいだユーザー記憶を更新します。

週次スケジュールから起動された要約処理Lambdaは、一定期間更新されていないスレッドを検索して要約し、ユーザー記憶を更新します。[定期イベント用ハンドラー](raim_summary_lambda/index.js)

要約処理Lambdaは`SUMMARIZE_ENABLED=true`の場合に処理します。SQSイベントの処理中に例外が起きると、該当メッセージのIDを`batchItemFailures`で返します。イベントソースマッピングでは`ReportBatchItemFailures`が無効のため、Lambdaが正常終了した場合、この一覧は個別メッセージの再試行判定に使われません。[AWSのSQSイベントのエラー処理](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-errorhandling.html)


