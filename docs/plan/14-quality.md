# 14　開発コマンドと品質管理

### ローカルと CI の共通入口

下記はルート package.json の scripts 案。pnpm build では各 workspace の build を実行するため、ルートを再帰対象に含めない。シェル固有の glob 展開、環境変数の代入、パス結合は Node スクリプト側で扱う。

```json
{
  "private": true,
  "scripts": {
    "fmt": "oxfmt --write .",
    "fmt:check": "oxfmt --check .",
    "lint": "oxlint --type-aware",
    "lint:fix": "oxlint --type-aware --fix",
    "typecheck": "tsrs --noEmit -p tsconfig.json",
    "typecheck:reference": "tsc --noEmit -p tsconfig.json",
    "check:fast": "oxlint --type-aware --type-check",
    "test": "vitest run",
    "test:watch": "vitest",
    "build": "pnpm -r --if-present run build",
    "check": "pnpm fmt:check && pnpm lint && pnpm typecheck && pnpm test"
  }
}
```

Oxlint が除外するファイルには統合型検査が届かない。check:fast は編集中に使い、PR では check を実行する。初期は CI に公式 TypeScript との比較を設け、診断が食い違う場合は対象ファイル・設定・ツール版を記録する。tsrs 固有の問題が再現する場合は公式コンパイラを一時的な基準とし、例外を個別に管理する。

### リポジトリ規約

- UTF-8、LF、2スペース、幅100、ダブルクォート、セミコロン省略を候補とする。.gitattributes でリポジトリ内の通常ソースを LF に固定し、CRLF・BOM・バイナリの試験 fixture は変換対象から外す。
- Lint は浮いた Promise、非同期誤用、不要な型アサーション、網羅性の欠落を重点にする。利用可能なルールを採用版で確認し、整形は Oxfmt に任せる。
- dist、coverage、生成物、改行の試験資料を自動整形しない。利用者のファイル編集時は第08章の改行保持を適用する。
- AGENTS.md には pnpm check、単体試験例、直接依存の制限、変更記録、手動公開禁止、Pi の公開 API 方針を短く書く。パッケージ個別の指示は差分だけにする。

### 開発例　pi-shell の停止競合を修正する

1. Windows で終了イベントと停止が競合する再現ケースを先に追加する。
2. `pnpm exec vitest run --project pi-shell` で該当テストを実行する。vitest.config.ts の projects に同名のプロジェクトを定義しておく。
3. `pnpm --filter @example/pi-shell... run build` で対象と依存をビルドし、`pnpm check` を通す。
4. `pnpm change` で pi-shell の patch を作る。変更が内部ライブラリに及ぶときは第15章に従う。
5. PR に修正前後の動作、影響パッケージ、実行環境、未検証事項を記す。バージョン更新は Release PR に集約する。

### テストの分担

| 層 | 対象 | 実行 |
|---|---|---|
| Unit | 判定関数、状態遷移、時刻、版、キャンセル | 全 PR |
| Contract | 対象 Pi の型、イベント列、入出力、拒否 | 全 PR |
| Integration | 第12章の組み合わせと Windows Git Bash | 全 PR の基本組、公開前の全組 |
| Package / E2E | tgz から独立インストールし実際の Pi を起動 | リリース候補ごと |
| Benchmark | 同一モデル・課題・環境での比較 | 明示的な手動起動のみ |

通常の CI は固定応答を使い個人サブスクを消費しない。実モデルの評価は利用枠と待ち時間を別に記録する。テスト追加はハーネスの品質管理であり、保留中の pi-verify を導入するものではない。
