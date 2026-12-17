# 02　設定、イベント、起動と停止の契約

### 設定ファイル

独自設定案はユーザー共通の `~/.pi/agent/harness.json` と信頼済みプロジェクトの `.pi/harness.json`。Pi 本体の settings.json とは分ける。プラグインごとに自分のセクションだけを検査し、他拡張の設定を削除しない。

1. 標準値、ユーザー共通、信頼済みプロジェクト、適用モデル、明示的な一時指定の順で上書きする。モデル指定はプロバイダ込みの完全一致を優先し、曖昧なワイルドカードの競合は警告する。
2. 設定のマージはオブジェクト再帰、配列置換。権限は各層の許可集合の積集合、予算は最も小さい上限を採用する。プロジェクト側から外部送信先、実行権限、課金先を増やせない。
3. 未認識のキーは該当セクションで診断する。通常の調整値が不正ならその機能を無効にし、権限設定の不備は制限付き実行を開始しない。資格情報は設定例・ログに入れない。
4. `enabled` は起動時に登録するかを決める。無効化が標準ツールへの復帰を伴う場合は安全な停止後に再読込または再起動する。強制停止時の復帰は試験するまで保証しない。

### 実効設定の例

以下は個人用の試験構成。未導入のプラグインを自動取得しない。Web 接続先が決まるまで外部検索は無効にしている。

```json
{
  "schemaVersion": 1,
  "plugins": {
    "telemetry": {
      "enabled": true,
      "retentionDays": 14
    },
    "meter": {
      "enabled": true,
      "delivery": "model",
      "showJobs": true
    },
    "guard": {
      "enabled": true,
      "mode": "trusted",
      "nonInteractive": "denyOnAsk"
    },
    "shell": {
      "enabled": true,
      "waitSeconds": 120,
      "earlyServerReturn": false,
      "maxLogMiB": 32
    },
    "search": {
      "enabled": true,
      "expose": "off",
      "limit": 50,
      "perFile": 5
    },
    "adaptive-edit": {
      "enabled": true,
      "format": "native",
      "fuzzy": false
    },
    "context": {
      "enabled": true,
      "mode": "shadow",
      "lookback": 8,
      "leadTurns": 3,
      "minSavedTurns": 2,
      "maxBatchesPerEpoch": 1
    },
    "web": {
      "enabled": false,
      "backend": "existing",
      "maxResults": 5
    },
    "subagents": {
      "enabled": true,
      "parallel": 2,
      "inheritAgents": true,
      "personas": [
        "explorer",
        "reviewer"
      ]
    }
  },
  "profiles": {
    "example-provider/example-model": {
      "adaptive-edit": {
        "format": "replace"
      },
      "search": {
        "expose": "direct"
      }
    }
  }
}
```

### プラグイン間の通信

Pi 標準の pi.events を任意の連携に使う。以下はこの計画で追加する型の案。必須の権限判断、排他制御、ジョブ停止の可否はイベント配送に依存させない。

```ts
type Scope = {
  v: 1
  session: string
  branch: string
  epoch: number
  eventId: string
}
type Events = {
  "harness.v1.jobs": Scope & { seq: number, running: number }
  "harness.v1.jobs.query": Scope & { requestId: string }
  "harness.v1.edit": Scope & { format: string, result: "ok" | "stale" | "ambiguous" | "error" }
  "harness.v1.mask": Scope & { mode: "shadow" | "apply", before: number, saved: number, reason: string }
  "harness.v1.child": Scope & { role: string, requests: number, elapsedMs: number, outcome: string }
}
```

session と branch はローカルで生成する不透明な識別子。epoch は圧縮成功世代。eventId は再送時も同一。ジョブの所有権はセッションに残し、現在の枝に見せる件数だけを再集計する。異なる版・セッション・枝のイベントは無視する。jobs は絶対数で送り、古い seq を捨てる。meter は起動時と復元時に query を発行し、応答未着なら jobs 欄を省く。サンプル値やゼロを捏造しない。

### フックと順序

| 時点 | 所有者 | 競合時の契約 |
|---|---|---|
| 拡張ロード | 各拡張 | 重複した同名ツールを検出したら所有者を選ぶまで置換を見送る。検出不能な組合せは併用対象外 |
| セッション開始・切替 | 各拡張 | 旧セッションの参照を解放し、登録世代を更新。復元不能なら最小機能で開始 |
| tool_call | guard、実行ツール | ネストも検査。拒否を観測したら副作用を開始しない |
| tool_result | 結果の所有者、telemetry | 表示用整形は一度だけ。計測側は結果を変更しない |
| turn_end | context、shell、meter | 既存の entries を保持し、自分の項目だけ追加。continue を上書きしない |
| 圧縮成功・失敗 | context、meter | 成功時のみ世代を進める。失敗時は既存状態を保つ |
| 終了・再読込 | 各拡張 | 購読解除、出力の確定、子の中断、ジョブの回収を担当ごとに実施 |

ターン境界の推奨登録順は context → shell → meter。単独配布では順序を保証できない。Meter は Pi が保存したトップレベル結果の直後を統一した観測点にし、同じ境界の追加通知・削減は次回に反映する。各自が追加するメッセージの順序が逆でも意味が変わらないようにする。常に物理的な最終エントリになる保証が必要な構成だけロード順を固定する。1ターン当たりの Meter は1件まで。

### 復旧と互換性

- 起動時に対象版の型定義と公開 API を確認する。未対応の turn_end では TUI、履歴編集未対応なら shadow、ネスト識別不能なら制限付きの内部呼出しを停止する。
- 同一プロセスの複数セッション、/reload、分岐、モデル切替、子の同時起動で購読やロックを二重化しない。Pi が解除を管理するフックと拡張が作るタイマーを区別する。
- インストール済みパッケージは同じ OS 権限で実行し得る。悪意ある拡張から他拡張を守る設計には含めない。信頼できないパッケージはロードしない。
