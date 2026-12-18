from pathlib import Path
from openpyxl import Workbook, load_workbook
from openpyxl.styles import Font, PatternFill, Border, Side, Alignment
from openpyxl.worksheet.dimensions import ColumnDimension
from openpyxl.worksheet.page import PageMargins

OUT = Path(r"C:\dev\raim_aws\outputs\20261204-raim-inventory")
OUT.mkdir(parents=True, exist_ok=True)

PRIMARY = "233B50"
SECONDARY = "336B87"
LIGHT = "EAF1F5"
GRID = "D9E2E8"
FONT = "Helvetica Neue"

core_resources = [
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
]

core_connections = [
    ["API受付Lambda", "Coreリクエスト状態テーブル", "DynamoDB", "リクエスト状態を登録・更新"],
    ["API受付Lambda", "Core処理要求キュー", "SQS送信", "Core処理要求をFIFOキューへ送信"],
    ["Core処理要求キュー", "会話生成Core Lambda", "Lambdaイベントソースマッピング", "キューからCore Lambdaを起動"],
    ["会話生成Core Lambda", "ユーザーセッションテーブル", "DynamoDB", "ユーザーセッションを参照・更新"],
    ["会話生成Core Lambda", "Few-shot・シーンデータテーブル", "DynamoDB", "シーン・Few-shot情報を参照"],
    ["会話生成Core Lambda", "音声合成Lambda（SBV2）", "Lambda呼び出し", "生成テキストをRAiM-TTS-SBV2-devで音声化"],
    ["Core LambdaまたはEdge Lambda", "要約要求キュー", "SQS送信", "Core Lambdaは一定ターン・会話切り替え時、Edge Lambdaはスレッド削除時のmemory.refreshを送信"],
    ["要約要求キュー", "要約処理Lambda", "Lambdaイベントソースマッピング", "SQSイベントで要約処理を起動"],
    ["API Gateway", "API受付Lambda", "Lambda呼び出し許可", "API GatewayからAPI Lambdaを呼び出す"],
]

core_checks = [
    ["Event Source Mapping", "同じ論理IDで異なるキュー定義が検出されている", "物理IDとLambdaコンソールのトリガーを確認"],
    ["要約要求キューの送信元", "API受付Lambdaまたは別処理からの送信元が未確定", "Lambda環境変数・コード・CloudWatchログを確認"],
    ["API Lambda呼び出し許可", "既存物理IDを確認済み", "4d3ea4be-c3a3-5cdf-9797-82e861c87522"],
]

edge_resources = [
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
    ["RAiM画像バケット", "非掲載（画像バケット）", "AWS::S3::Bucket", "非掲載（画像バケット）", "画像・静的データを保管する", "Lambdaまたはアプリ", "Edgeスキャン・共有"],
    ["CloudFrontオリジンAPIキー", "EdgeOriginApiKey", "AWS::ApiGateway::ApiKey", "imb4h2ilu3", "CloudFrontからAPI Gatewayへ渡すAPIキー", "CloudFront、APIキー利用プラン紐付け", "Edgeスキャン・テンプレート"],
]

edge_connections = [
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
]

edge_checks = [
    ["WebSocket API本体", "WebSocket API Gateway本体、ルート、統合が今回のEdge一覧に明確に含まれていない", "別スキャンまたは既存リソース一覧で確認"],
    ["認証Lambdaのトリガー", "CognitoトリガーやAPI統合の実設定がスキャン一覧だけでは確定しない", "CognitoとAPI Gatewayの設定画面で確認"],
    ["画像バケットの所属", "Edgeと未管理・共有スキャンの両方に存在する", "共有データリソースとして重複登録しない"],
]

def style_sheet(sheet, title, tab_name):
    sheet.sheet_view.showGridLines = False
    sheet.freeze_panes = "B6"
    sheet.column_dimensions["A"].width = 2.83
    sheet["B2"] = title
    sheet["B3"] = tab_name
    sheet["B2"].font = Font(name=FONT, size=14, bold=True, color=PRIMARY)
    sheet["B3"].font = Font(name=FONT, size=10, italic=True, color="666666")
    for cell in sheet[2]:
        cell.border = Border(bottom=Side(style="thin", color=PRIMARY))
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.fitToWidth = 1
    sheet.page_margins = PageMargins(left=0.25, right=0.25, top=0.25, bottom=0.25)

def write_table_sheet(sheet, title, tab_name, headers, rows, table_name, header_color, widths):
    style_sheet(sheet, title, tab_name)
    start_row = 5
    start_col = 2
    for offset, value in enumerate(headers):
        sheet.cell(start_row, start_col + offset, value)
    for row_index, row in enumerate(rows, start=start_row + 1):
        for col_index, value in enumerate(row, start=start_col):
            sheet.cell(row_index, col_index, value)
    end_row = start_row + len(rows)
    end_col = start_col + len(headers) - 1
    end_letter = chr(64 + end_col)
    ref = f"B{start_row}:{end_letter}{end_row}"
    for cell in sheet[start_row][start_col - 1:end_col]:
        cell.font = Font(name=FONT, size=10, bold=True, color="FFFFFF")
        cell.fill = PatternFill("solid", fgColor=header_color)
        cell.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    for row in sheet.iter_rows(min_row=start_row + 1, max_row=end_row, min_col=start_col, max_col=end_col):
        for cell in row:
            cell.font = Font(name=FONT, size=10, color="222222")
            cell.alignment = Alignment(vertical="center", wrap_text=True)
    for col_letter, width in widths.items():
        sheet.column_dimensions[col_letter].width = width
    sheet.row_dimensions[start_row].height = 34
    for row_num in range(start_row + 1, end_row + 1):
        sheet.row_dimensions[row_num].height = 32
    sheet.auto_filter.ref = ref

def build_book(prefix, resources, connections, checks, title):
    wb = Workbook()
    wb.calculation.calcMode = "autoNoTable"
    wb.calculation.fullCalcOnLoad = True
    wb.calculation.forceFullCalc = True
    wb.calculation.iterate = True
    wb.calculation.iterateCount = 100
    wb.calculation.iterateDelta = 0.001
    ws = wb.active
    ws.title = "リソース一覧"
    conn = wb.create_sheet("接続関係")
    chk = wb.create_sheet("確認事項")
    write_table_sheet(ws, title + " リソース一覧", "リソース一覧", ["日本語リソース名", "CloudFormation論理ID", "リソースタイプ", "AWS上の物理名・識別子", "主な役割", "主な接続先", "出典"], resources, prefix + "Resources", PRIMARY, {"B": 25, "C": 36, "D": 32, "E": 30, "F": 44, "G": 44, "H": 22})
    write_table_sheet(conn, title + " 接続関係", "接続関係", ["接続元", "接続先", "接続方式", "説明"], connections, prefix + "Connections", SECONDARY, {"B": 30, "C": 34, "D": 30, "E": 56})
    write_table_sheet(chk, title + " 確認事項", "確認事項", ["項目", "内容", "次の確認"], checks, prefix + "Checks", PRIMARY, {"B": 28, "C": 68, "D": 52})
    return wb

core = build_book("Core", core_resources, core_connections, core_checks, "Core")
edge = build_book("Edge", edge_resources, edge_connections, edge_checks, "Edge")
core_path = OUT / "raim-core-resources.xlsx"
edge_path = OUT / "raim-edge-resources.xlsx"
core.save(core_path)
edge.save(edge_path)

for path in [core_path, edge_path]:
    wb = load_workbook(path)
    assert wb.sheetnames == ["リソース一覧", "接続関係", "確認事項"]
    assert wb["リソース一覧"].max_row >= 6
    assert wb["リソース一覧"].auto_filter.ref is not None
    assert wb["接続関係"].auto_filter.ref is not None
    wb.close()

print(f"created {core_path} ({len(core_resources)} resources)")
print(f"created {edge_path} ({len(edge_resources)} resources)")
