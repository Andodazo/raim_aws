import fs from "node:fs/promises";
import { SpreadsheetFile, Workbook } from "@oai/artifact-tool";

const outputDir = "C:\\dev\\raim_aws\\outputs\\20261204-raim-inventory";
const fontFamily = "Helvetica Neue";
const primary = "#233B50";
const secondary = "#336B87";
const light = "#EAF1F5";
const border = "#D9E2E8";

const coreResources = [
  ["要約要求キュー", "SQSQueueRaimsummaryrequestdevfifo", "AWS::SQS::Queue", "raim-summary-request-dev.fifo", "会話要約・メモリ更新要求を渡すFIFOキュー", "API受付LambdaまたはCore処理", "Coreスキャン"],
  ["Core処理要求キュー", "SQSQueueRAiMCoreRequestdevfifo", "AWS::SQS::Queue", "RAiM-CoreRequest-dev.fifo", "APIからCore処理へ要求を渡すFIFOキュー", "API受付Lambda -> 会話生成Core Lambda", "Coreスキャン"],
  ["Coreリクエスト状態テーブル", "DynamoDBTableRAiMCoreRequestdev", "AWS::DynamoDB::Table", "RAiM-CoreRequest-dev", "非同期リクエストの状態、リース、TTLを保持", "API受付Lambda、会話生成Core Lambda", "Coreスキャン"],
  ["Core Lambdaへのキュー連携", "LambdaEventSourceMapping", "AWS::Lambda::EventSourceMapping", "物理ID要確認", "SQSイベントをCore Lambdaへ渡す", "Core処理要求キュー -> 会話生成Core Lambda", "Coreスキャン"],
  ["要約処理Lambda", "LambdaFunctionRAiMSummaryLambdadev", "AWS::Lambda::Function", "RAiM-Summary-Lambda-dev", "要約・メモリ更新処理", "要約要求キュー", "Coreスキャン"],
  ["API受付Lambda", "LambdaFunctionRAiMAPILambdadev", "AWS::Lambda::Function", "RAiM-API-Lambda-dev", "認証済み要求を受け付け、Core系へ振り分ける", "API Gateway、SQS、DynamoDB", "Coreスキャン"],
  ["ユーザーセッションテーブル", "DynamoDBTableRAiMUserSessiondev", "AWS::DynamoDB::Table", "RAiM-UserSession-dev", "ユーザー単位のセッション・状態を保持", "API受付Lambda、会話生成Core Lambda", "Coreスキャン"],
  ["API Lambda実行ロール", "IAMRoleRAiMApiLambdaRole", "AWS::IAM::Role", "RAiM-ApiLambdaRole", "API受付Lambdaに関連する実行ロール", "API受付Lambda", "Coreスキャン"],
  ["補助Lambda実行ロール", "IAMRoleRAiMStubLambdaRole", "AWS::IAM::Role", "RAiM-StubLambdaRole", "補助Lambdaに関連する実行ロール", "補助処理", "Coreスキャン"],
  ["音声合成Lambda（SBV2）", "論理ID要確認", "AWS::Lambda::Function", "RAiM-TTS-SBV2-dev", "Style-Bert-VITS2による音声合成", "会話生成Core Lambda", "追加確認スキャン・Coreコード"],
  ["API Lambda呼び出し許可", "LambdaPermissionFunctionRAiMAPILambdadev", "AWS::Lambda::Permission", "4d3ea4be-c3a3-5cdf-9797-82e861c87522", "API GatewayがAPI受付Lambdaを呼び出す許可", "API Gateway -> API受付Lambda", "既存リソース確認"],
  ["要約Lambdaへのキュー連携", "LambdaEventSourceMappingJe", "AWS::Lambda::EventSourceMapping", "物理ID要確認", "要約要求キューのイベントを要約処理Lambdaへ渡す", "要約要求キュー -> 要約処理Lambda", "Coreスキャン"],
  ["会話生成Core Lambda", "LambdaFunctionRAiMCoreLambdadev", "AWS::Lambda::Function", "RAiM-Core-Lambda-dev", "会話生成・ストリーミング処理を行う", "Core処理要求キュー、DynamoDB、Bedrock、音声合成Lambda", "Coreスキャン"],
  ["Few-shot・シーンデータテーブル", "DynamoDBTableRAiMFewShotdev", "AWS::DynamoDB::Table", "RAiM-FewShot-dev", "シーン選択・Few-shot用データを保持", "会話生成Core Lambda", "Coreスキャン"],
];

const coreConnections = [
  ["API受付Lambda", "Coreリクエスト状態テーブル", "DynamoDB", "リクエスト状態を登録・更新"],
  ["API受付Lambda", "Core処理要求キュー", "SQS送信", "Core処理要求をFIFOキューへ送信"],
  ["Core処理要求キュー", "会話生成Core Lambda", "Lambdaイベントソースマッピング", "キューからCore Lambdaを起動"],
  ["会話生成Core Lambda", "ユーザーセッションテーブル", "DynamoDB", "ユーザーセッションを参照・更新"],
  ["会話生成Core Lambda", "Few-shot・シーンデータテーブル", "DynamoDB", "シーン・Few-shot情報を参照"],
  ["会話生成Core Lambda", "音声合成Lambda（SBV2）", "Lambda呼び出し", "生成テキストをRAiM-TTS-SBV2-devで音声化"],
  ["Core LambdaまたはEdge Lambda", "要約要求キュー", "SQS送信", "Core Lambdaは一定ターン・会話切り替え時、Edge Lambdaはスレッド削除時のmemory.refreshを送信"],
  ["要約要求キュー", "要約処理Lambda", "Lambdaイベントソースマッピング", "SQSイベントで要約処理を起動"],
  ["API Gateway", "API受付Lambda", "Lambda呼び出し許可", "API GatewayからAPI Lambdaを呼び出す"],
];

const coreChecks = [
  ["Event Source Mapping", "同じ論理IDで異なるキュー定義が検出されている", "物理IDとLambdaコンソールのトリガーを確認"],
  ["要約要求キューの送信元", "API受付Lambdaまたは別処理からの送信元が未確定", "Lambda環境変数・コード・CloudWatchログを確認"],
  ["API Lambda呼び出し許可", "既存物理IDを確認済み", "4d3ea4be-c3a3-5cdf-9797-82e861c87522"],
];

const edgeResources = [
  ["開発用APIステージ", "DevStage", "AWS::ApiGateway::Stage", "nqa57ts4di | dev", "API Gatewayのdevステージ", "RAiM REST API、API現行デプロイ、API利用制限プラン", "Edgeスキャン・テンプレート"],
  ["チャットPOSTメソッド", "ChatPostMethod", "AWS::ApiGateway::Method", "POST /chat", "チャットAPIのPOSTメソッド", "チャットAPIリソース、Cognito認証機能", "Edgeテンプレート"],
  ["Cognitoアプリクライアント", "CognitoUserPoolClient", "AWS::Cognito::UserPoolClient", "物理ID要確認", "クライアント向けOAuth設定", "Cognitoユーザープール、Google認証", "Edgeテンプレート"],
  ["APIキー利用プラン紐付け", "UsagePlanKey", "AWS::ApiGateway::UsagePlanKey", "物理ID要確認", "APIキーと利用制限プランを関連付ける", "CloudFrontオリジンAPIキー、API利用制限プラン", "Edgeテンプレート"],
  ["Google連携Lambda", "LambdaFunctionRAiMCognitoFederationLambdadev", "AWS::Lambda::Function", "RAiM_CognitoFederation_Lambda_dev", "Googleユーザーと標準Cognitoユーザーを連携する", "Cognitoユーザープール", "Edgeスキャン・設計資料"],
  ["初期パスワードLambda実行ロール", "IAMRoleRAiMCognitoInitialPasswordLambdadevrole", "AWS::IAM::Role", "物理名要確認", "パスワード変更Lambdaに関連する実行ロール", "パスワード変更Lambda", "Edgeスキャン"],
  ["Google連携Lambda実行ロール", "IAMRoleRAiMCognitoFederationLambdadevrole", "AWS::IAM::Role", "物理名要確認", "Google連携Lambdaに関連する実行ロール", "Google連携Lambda", "Edgeスキャン"],
  ["Cognito Google認証プロバイダー", "CognitoGoogleIdentityProvider", "AWS::Cognito::UserPoolIdentityProvider", "Google", "GoogleログインをCognitoへ接続する", "Cognitoユーザープール、Google OAuth", "Edgeテンプレート"],
  ["API現行デプロイ", "CurrentDeployment", "AWS::ApiGateway::Deployment", "物理ID要確認", "API Gatewayのデプロイ単位", "RAiM REST API、開発用APIステージ", "Edgeテンプレート"],
  ["Cognitoアカウント統合Lambda", "LambdaFunctionRAiMCognitoAccountLinkLambdadev", "AWS::Lambda::Function", "RAiM_CognitoAccountLink_Lambda_dev", "Google先行ユーザーのアカウント統合API", "API Gateway、Cognitoユーザープール", "Edgeスキャン・設計資料"],
  ["Cognito認証機能", "CognitoAuthorizer", "AWS::ApiGateway::Authorizer", "物理ID要確認", "REST APIのCognito認証", "RAiM REST API、Cognitoユーザープール", "Edgeテンプレート"],
  ["RAiM REST API", "RaimRestApi", "AWS::ApiGateway::RestApi", "nqa57ts4di", "RAiMのAPI Gateway REST API", "チャットAPIリソース、認証、ステージ", "Edgeスキャン・テンプレート"],
  ["Cognitoログインドメイン", "CognitoUserPoolDomain", "AWS::Cognito::UserPoolDomain", "ap-northeast-1omfv9fgsg", "Cognito Managed Login/OAuthのドメイン", "Cognitoユーザープール", "Edgeテンプレート"],
  ["API利用制限プラン", "UsagePlan", "AWS::ApiGateway::UsagePlan", "7g2e39", "API利用量・レート制限", "RAiM REST APIのdevステージ", "Edgeスキャン・テンプレート"],
  ["アカウント統合Lambda実行ロール", "IAMRoleRAiMCognitoAccountLinkLambdadevrole", "AWS::IAM::Role", "物理名要確認", "アカウント統合Lambdaに関連する実行ロール", "Cognitoアカウント統合Lambda", "Edgeスキャン"],
  ["外部公開CloudFront", "CloudFrontDistribution", "AWS::CloudFront::Distribution", "E3VJFY6HI1GPWD", "外部公開、HTTPS、API配信", "RAiM REST API、CloudFrontオリジンキーSecret", "Edgeスキャン・テンプレート"],
  ["Cognitoユーザープール", "CognitoUserPool", "AWS::Cognito::UserPool", "ap-northeast-1_OMFV9fgsG", "ユーザー、認証属性、パスワードポリシーを管理", "アプリクライアント、ドメイン、Google認証、認証Lambda群", "Edgeスキャン・テンプレート"],
  ["WebSocket接続管理テーブル", "DynamoDBTableRAiMWebSocketConnectiondev", "AWS::DynamoDB::Table", "RAiM-WebSocketConnection-dev", "WebSocket接続IDとユーザーを管理する", "WebSocket認証Lambda、Edge Lambda", "Edgeスキャン・設計資料"],
  ["チャットAPIリソース", "ChatResource", "AWS::ApiGateway::Resource", "/chat", "チャットAPIのパスリソース", "RAiM REST API、チャットPOSTメソッド", "Edgeテンプレート"],
  ["初期パスワードLambda呼び出し許可", "LambdaPermissionFunctionRAiMCognitoInitialPasswordLambdadev", "AWS::Lambda::Permission", "物理ID要確認", "パスワード変更Lambdaの呼び出し許可", "API GatewayまたはCognito、パスワード変更Lambda", "Edgeスキャン"],
  ["WebSocket認証Lambda", "LambdaFunctionRAiMAuthorizerLambdadev", "AWS::Lambda::Function", "RAiM-Authorizer-Lambda-dev", "WebSocket接続時のJWTを検証する", "WebSocket API Gatewayのconnect処理", "Edgeスキャン・設計資料"],
  ["CloudFrontオリジンキーSecret", "SecretsManagerSecret", "AWS::SecretsManager::Secret", "raim/dev/cloudfront-origin", "CloudFrontからAPI Gatewayへ渡すキーを保管する", "CloudFrontオリジン、Cognito Google認証設定", "Edgeテンプレート"],
  ["Edge Lambda実行ロール", "IAMRoleRAiMEdgeLambdaRole", "AWS::IAM::Role", "物理名要確認", "Edge Lambdaに関連する実行ロール", "Edge Lambda", "Edgeスキャン"],
  ["Cognito登録ガードLambda", "LambdaFunctionRAiMCognitoGuardLambdadev", "AWS::Lambda::Function", "RAiM_CognitoGuard_Lambda_dev", "Cognito登録時の可否を判定する", "CognitoユーザープールのPre Sign-up", "Edgeスキャン・設計資料"],
  ["パスワード変更Lambda", "LambdaFunctionRAiMCognitoInitialPasswordLambdadev", "AWS::Lambda::Function", "RAiM_CognitoInitialPassword_Lambda_dev", "認証済みユーザーのパスワードを変更する", "API Gateway、Cognitoユーザープール", "Edgeスキャン・設計資料"],
  ["Authorizer Lambda呼び出し許可", "LambdaPermissionFunctionRAiMAuthorizerLambdadev", "AWS::Lambda::Permission", "物理ID要確認", "API GatewayがWebSocket認証Lambdaを呼び出す許可", "WebSocket API Gateway -> WebSocket認証Lambda", "Edgeスキャン"],
  ["Google連携Lambda呼び出し許可", "LambdaPermissionFunctionRAiMCognitoFederationLambdadev", "AWS::Lambda::Permission", "物理ID要確認", "CognitoがGoogle連携Lambdaを呼び出す許可", "Cognitoユーザープール -> Google連携Lambda", "Edgeスキャン"],
  ["RAiM画像バケット", "S3BucketRaimimagesdev123456789012", "AWS::S3::Bucket", "raim-images-dev-123456789012", "画像・静的データを保管する", "Lambdaまたはアプリ", "Edgeスキャン・共有"],
  ["CloudFrontオリジンAPIキー", "EdgeOriginApiKey", "AWS::ApiGateway::ApiKey", "imb4h2ilu3", "CloudFrontからAPI Gatewayへ渡すAPIキー", "CloudFront、APIキー利用プラン紐付け", "Edgeスキャン・テンプレート"],
];

const edgeConnections = [
  ["外部公開CloudFront", "RAiM REST API", "HTTPSオリジン", "API Gatewayのdevステージへ接続し、x-api-keyを付与"],
  ["CloudFrontオリジンキーSecret", "外部公開CloudFront", "Secrets Manager Dynamic Reference", "CloudFrontオリジン用APIキーを解決"],
  ["CloudFrontオリジンAPIキー", "APIキー利用プラン紐付け", "API Gateway API Key", "APIキーをUsage Planへ関連付け"],
  ["APIキー利用プラン紐付け", "API利用制限プラン", "Usage Plan Key", "APIキーと利用制限プランを関連付け"],
  ["API利用制限プラン", "開発用APIステージ", "API Stage", "devステージにレート・利用量制限を適用"],
  ["RAiM REST API", "チャットAPIリソース", "API Gateway Resource", "/chatパスを提供"],
  ["チャットAPIリソース", "チャットPOSTメソッド", "API Gateway Method", "POST /chatを提供"],
  ["チャットPOSTメソッド", "Cognito認証機能", "Cognito Authorizer", "Authorizationヘッダーを検証"],
  ["Cognito認証機能", "Cognitoユーザープール", "Cognito参照", "認証対象のユーザープールを参照"],
  ["Cognitoユーザープール", "Cognitoアプリクライアント", "Cognito設定", "OAuthクライアントを提供"],
  ["Cognitoユーザープール", "Cognitoログインドメイン", "Cognito設定", "Managed Login/OAuthのドメインを提供"],
  ["Cognitoユーザープール", "Cognito Google認証プロバイダー", "Cognito設定", "Googleログインを連携"],
  ["Cognitoユーザープール", "Cognito登録ガードLambda", "Cognitoトリガー", "Pre Sign-up処理を呼び出す想定"],
  ["Cognitoユーザープール", "Google連携Lambda", "Cognitoトリガー", "Inbound Federation処理を呼び出す想定"],
  ["Cognitoユーザープール", "WebSocket接続管理テーブル", "DynamoDB", "認証済み接続情報を管理する想定"],
  ["WebSocket認証Lambda", "WebSocket接続管理テーブル", "Lambda処理", "接続時のユーザー情報を保存する想定"],
  ["RAiM画像バケット", "Lambdaまたはアプリ", "S3", "画像・静的データを参照する想定"],
];

const edgeChecks = [
  ["WebSocket API本体", "WebSocket API Gateway本体、ルート、統合が今回のEdge一覧に明確に含まれていない", "別スキャンまたは既存リソース一覧で確認"],
  ["認証Lambdaのトリガー", "CognitoトリガーやAPI統合の実設定がスキャン一覧だけでは確定しない", "CognitoとAPI Gatewayの設定画面で確認"],
  ["画像バケットの所属", "Edgeと未管理・共有スキャンの両方に存在する", "共有データリソースとして重複登録しない"],
];

function writeWorkbook(name, resources, connections, checks, title) {
  const workbook = Workbook.create();
  const resourcesSheet = workbook.worksheets.add("リソース一覧");
  const connectionsSheet = workbook.worksheets.add("接続関係");
  const checksSheet = workbook.worksheets.add("確認事項");
  for (const sheet of [resourcesSheet, connectionsSheet, checksSheet]) {
    sheet.showGridLines = false;
    sheet.getRange("A1:A200").format.columnWidth = 2.83203125;
    sheet.getRange("B2:K2").format.borders = { bottom: { style: "thin", color: primary } };
    sheet.getRange("B2:K2").format.font = { name: fontFamily, size: 14, bold: true, color: primary };
    sheet.getRange("B3").format.font = { name: fontFamily, size: 10, italic: true, color: "#666666" };
    sheet.getRange("B5:K200").format.font = { name: fontFamily, size: 10, color: "#222222" };
    sheet.getRange("B5:K200").format.verticalAlignment = "center";
  }

  resourcesSheet.getRange("B2").values = [[title + " リソース一覧"]];
  resourcesSheet.getRange("B3").values = [["リソースの役割と接続先を整理した現状台帳"]];
  resourcesSheet.getRange("B5:G5").values = [["日本語リソース名", "CloudFormation論理ID", "リソースタイプ", "AWS上の物理名・識別子", "主な役割", "主な接続先"]];
  resourcesSheet.getRange("H5").values = [["出典"]];
  resourcesSheet.getRange("B6:H" + (resources.length + 5)).values = resources;
  resourcesSheet.getRange("B5:H5").format = { fill: primary, font: { name: fontFamily, size: 10, bold: true, color: "#FFFFFF" }, horizontalAlignment: "center", verticalAlignment: "center", wrapText: true };
  resourcesSheet.getRange("B6:H" + (resources.length + 5)).format.wrapText = true;
  resourcesSheet.getRange("B5:H" + (resources.length + 5)).format.borders = { insideHorizontal: { style: "thin", color: border }, bottom: { style: "thin", color: border } };
  const resourceTable = resourcesSheet.tables.add("B5:H" + (resources.length + 5), true, name + "Resources");
  resourceTable.showFilterButton = true;
  resourcesSheet.freezePanes.freezeRows(5);
  resourcesSheet.freezePanes.freezeColumns(2);
  resourcesSheet.getRange("B6:B" + (resources.length + 5)).format.columnWidth = 25;
  resourcesSheet.getRange("C6:C" + (resources.length + 5)).format.columnWidth = 34;
  resourcesSheet.getRange("D6:D" + (resources.length + 5)).format.columnWidth = 28;
  resourcesSheet.getRange("E6:E" + (resources.length + 5)).format.columnWidth = 31;
  resourcesSheet.getRange("F6:F" + (resources.length + 5)).format.columnWidth = 42;
  resourcesSheet.getRange("G6:G" + (resources.length + 5)).format.columnWidth = 42;
  resourcesSheet.getRange("H6:H" + (resources.length + 5)).format.columnWidth = 20;
  resourcesSheet.getRange("B5:H" + (resources.length + 5)).format.rowHeight = 30;
  resourcesSheet.getRange("B5:H5").format.rowHeight = 34;

  connectionsSheet.getRange("B2").values = [[title + " 接続関係"]];
  connectionsSheet.getRange("B3").values = [["処理の流れとリソース間の依存関係"]];
  connectionsSheet.getRange("B5:E5").values = [["接続元", "接続先", "接続方式", "説明"]];
  connectionsSheet.getRange("B6:E" + (connections.length + 5)).values = connections;
  connectionsSheet.getRange("B5:E5").format = { fill: secondary, font: { name: fontFamily, size: 10, bold: true, color: "#FFFFFF" }, horizontalAlignment: "center", verticalAlignment: "center", wrapText: true };
  connectionsSheet.getRange("B6:E" + (connections.length + 5)).format.wrapText = true;
  connectionsSheet.getRange("B5:E" + (connections.length + 5)).format.borders = { insideHorizontal: { style: "thin", color: border }, bottom: { style: "thin", color: border } };
  const connectionTable = connectionsSheet.tables.add("B5:E" + (connections.length + 5), true, name + "Connections");
  connectionTable.showFilterButton = true;
  connectionsSheet.freezePanes.freezeRows(5);
  connectionsSheet.freezePanes.freezeColumns(2);
  connectionsSheet.getRange("B6:B" + (connections.length + 5)).format.columnWidth = 30;
  connectionsSheet.getRange("C6:C" + (connections.length + 5)).format.columnWidth = 34;
  connectionsSheet.getRange("D6:D" + (connections.length + 5)).format.columnWidth = 28;
  connectionsSheet.getRange("E6:E" + (connections.length + 5)).format.columnWidth = 54;
  connectionsSheet.getRange("B5:E" + (connections.length + 5)).format.rowHeight = 30;
  connectionsSheet.getRange("B5:E5").format.rowHeight = 34;

  checksSheet.getRange("B2").values = [[title + " 確認事項"]];
  checksSheet.getRange("B3").values = [["未確定の物理IDや構成を確認するためのメモ"]];
  checksSheet.getRange("B5:D5").values = [["項目", "内容", "次の確認"]];
  checksSheet.getRange("B6:D" + (checks.length + 5)).values = checks;
  checksSheet.getRange("B5:D5").format = { fill: primary, font: { name: fontFamily, size: 10, bold: true, color: "#FFFFFF" }, horizontalAlignment: "center", verticalAlignment: "center", wrapText: true };
  checksSheet.getRange("B6:D" + (checks.length + 5)).format.wrapText = true;
  checksSheet.getRange("B5:D" + (checks.length + 5)).format.borders = { insideHorizontal: { style: "thin", color: border }, bottom: { style: "thin", color: border } };
  const checkTable = checksSheet.tables.add("B5:D" + (checks.length + 5), true, name + "Checks");
  checkTable.showFilterButton = true;
  checksSheet.freezePanes.freezeRows(5);
  checksSheet.freezePanes.freezeColumns(2);
  checksSheet.getRange("B6:B" + (checks.length + 5)).format.columnWidth = 26;
  checksSheet.getRange("C6:C" + (checks.length + 5)).format.columnWidth = 65;
  checksSheet.getRange("D6:D" + (checks.length + 5)).format.columnWidth = 50;
  checksSheet.getRange("B5:D" + (checks.length + 5)).format.rowHeight = 32;
  checksSheet.getRange("B5:D5").format.rowHeight = 34;

  return workbook;
}

await fs.mkdir(outputDir, { recursive: true });
const coreWorkbook = writeWorkbook("Core", coreResources, coreConnections, coreChecks, "Core");
const edgeWorkbook = writeWorkbook("Edge", edgeResources, edgeConnections, edgeChecks, "Edge");
coreWorkbook.recalculate();
edgeWorkbook.recalculate();
const corePreview = await coreWorkbook.render({ sheetName: "リソース一覧", range: "B2:H19", scale: 1, format: "png" });
const edgePreview = await edgeWorkbook.render({ sheetName: "リソース一覧", range: "B2:H34", scale: 1, format: "png" });
await fs.writeFile(outputDir + "\\core-preview.png", new Uint8Array(await corePreview.arrayBuffer()));
await fs.writeFile(outputDir + "\\edge-preview.png", new Uint8Array(await edgePreview.arrayBuffer()));
const coreXlsx = await SpreadsheetFile.exportXlsx(coreWorkbook);
const edgeXlsx = await SpreadsheetFile.exportXlsx(edgeWorkbook);
await coreXlsx.save(outputDir + "\\raim-core-resources.xlsx");
await edgeXlsx.save(outputDir + "\\raim-edge-resources.xlsx");
console.log(JSON.stringify({ outputDir, coreRows: coreResources.length, edgeRows: edgeResources.length }));
