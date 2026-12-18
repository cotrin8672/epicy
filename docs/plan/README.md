# Pi カスタムハーネス　プラグイン設計・モノレポ運用計画書 v4

2026年12月18日　｜　Windows + Git Bash 優先　｜　TypeScript、pnpm 12、npm 個別配布

**9つの拡張を1つのリポジトリで開発し、必要なものだけを個別にインストール・更新できるようにする。** 共通コードはビルド時に取り込み、公開プラグイン同士の実行時依存を増やさない。

v3 の機能設計を維持し、第12章の機能 PR と第16章の運用 PR を接続した。リポジトリを立ち上げるときは第01・13・14章、個別実装では第02章と対象プラグイン、公開時には第15・16章を参照する。

本文のコマンドと設定は設計例。パッケージ名は仮名で、インストール、動作測定、npm への登録・公開は行っていない。サブスク中心の運用、モデルごとの選択、304 と pi-verify の保留は継続する。

## 目次

- [01　全体設計とプラグインの境界](01-architecture.md)
- [02　設定、イベント、起動と停止の契約](02-contracts.md)
- [03　pi-telemetry　利用状況の計測](03-pi-telemetry.md)
- [04　pi-meter　リソース表示](04-pi-meter.md)
- [05　pi-guard　操作の許可と制限](05-pi-guard.md)
- [06　pi-shell　シェルとプロセス管理](06-pi-shell.md)
- [07　pi-search　ローカル検索](07-pi-search.md)
- [08　pi-adaptive-edit　モデル別編集と競合対策](08-pi-adaptive-edit.md)
- [09　pi-context　履歴削減と圧縮の連携](09-pi-context.md)
- [10　pi-web　Web 検索とページ取得](10-pi-web.md)
- [11　pi-subagents　委譲とコンテキスト分離](11-pi-subagents.md)
- [12　組み合わせ試験と実装ロードマップ](12-integration.md)
- [13　モノレポ構成と開発ツール](13-workspace.md)
- [14　開発コマンドと品質管理](14-quality.md)
- [15　個別バージョン管理と npm 公開](15-release.md)
- [16　CI、依存更新、運用導入計画](16-ci.md)

## 設定サンプル

- [config-examples/](config-examples/)（プラグインごとの設定ファイル例。`~/.pi/agent/epicy/<plugin>.json` に置く）
- [pnpm-workspace.example.yaml](pnpm-workspace.example.yaml)
- [root-package.example.json](root-package.example.json)

設定例は抜粋。依存版とツール設定は R1 で確定する。プラグイン本体や実行可能な CI は含まない。
