# 13　モノレポ構成と開発ツール

**pnpm 12 の単一 workspace で開発し、9つの Pi 拡張をそれぞれ独立した npm パッケージとして配布する。** 開発者の環境と配布先の環境を分け、利用者に pnpm や Rust のインストールを要求しない。

### 採用判断

| 役割 | 初期選定 | 運用ルール |
|---|---|---|
| 開発ランタイム | Node.js 26 LTS | CI は 24 も互換候補。Pi の必要条件と試験結果から各 engines を確定 |
| 依存管理 | pnpm 12、Workspace、Catalog | ルートの packageManager に採用パッチ版を固定。lockfile は1つ。CI は frozen-lockfile |
| 型検査 | tsrs、公式 TypeScript | 通常は tsrs。RC 期間は公式コンパイラも公開前に必須。実験的構文は両者の対応まで見送る |
| Lint、整形 | Oxlint、Oxfmt | 設定はルート共通。型付き Lint は tsrs 連携対応版を選ぶ |
| ビルド | tsdown | Node 向け ESM。プラグインごとに dist を生成する |
| テスト | Vitest Projects | パッケージ名で個別実行できるようにする |
| 公開前検査 | publint、独自の tarball 検査、Pi 起動試験 | 配布物と実際のロード結果を確認する |
| バージョン管理 | pnpm change、pnpm version -r | パッケージ別 SemVer。Changesets CLI との二重管理を避ける |
| 公開 | GitHub Actions、npm CLI、OIDC | リリース専用ジョブで検証済み tgz を送る |
| 更新 | Renovate | 互換性が近いものだけグループ化。初期は自動マージしない |

初期は pnpm のスクリプトで十分と見込む。Turborepo はビルド時間と再実行率を測ってから判断する。Vite+ は個々の更新タイミングを独立に制御したいので保留。Lefthook は任意のローカル高速チェックに限り、CI と別の規約を作らない。

### ルートの管理単位

| 領域 | 公開 | 責務 |
|---|---|---|
| ルート、tooling/* | private | 開発用依存、共通コマンド、パック検査、リリース計画の生成 |
| libs/contracts、config、fs、testing | private | 必要な内部コードを共有。testing はテスト専用 |
| packages/pi-* | 個別 | 第03〜11章の9つ。個別の版、説明、変更履歴、ライセンスを保持 |
| tests、eval | 対象外 | 連携試験、Pi 互換試験、固定入力、任意の実モデル比較 |
| .changeset、.github/workflows、docs/decisions | 対象外 | 変更記録、CI、選定理由と変更経緯 |

### ワークスペース設定案

```yaml
packages:
  - "packages/*"
  - "libs/*"
  - "tooling/*"
versioning:
  changelog:
    storage: repository
```

Catalog は複数パッケージが同じ範囲で参照する依存だけに使う。例えば複数のテストで Vitest を直接 import する場合はルートの catalog に採用版を記し、各 devDependencies の値を `catalog:` にする。ルートからしか呼ばない CLI を全パッケージに追加しない。Pi 提供の peerDependencies は第01章の規約を優先する。

### 依存関係の検査

1. 公開プラグイン間の直接 import は禁止。連携は第02章のバージョン付きイベントを通す。片方が旧版・未導入でも単独機能は維持する。
2. 内部パッケージを利用側の devDependencies に `workspace:*` で明記する。tsdown の deps.alwaysBundle で内部コードを取り込み、実行時に内部名が残っていないことを確認する。テスト専用コードは配布しない。
3. Pi が提供する SDK、agent-core、TUI、typebox のうち参照するものだけを peerDependencies に置く。ビルド時は deps.neverBundle で外部化し、サブパスの参照も検査する。
4. その他の実行時依存は利用するパッケージの dependencies に宣言する。ルートの偶然の依存解決、他パッケージの src への相対参照、非公開ライブラリの外部参照を CI で拒否する。
5. 共有ライブラリにプロセス全体で一つであることを期待する状態を置かない。配布後は各プラグインに個別のコピーが存在する。

### TypeScript とビルド

tsconfig.base.json に strict、noUncheckedIndexedAccess、exactOptionalPropertyTypes、verbatimModuleSyntax を置く。NodeNext で ESM の相対 import と拡張子を検査する。最初はルート tsconfig.json に packages、libs、tooling、tests のソースを含め、一括の noEmit 検査で漏れを防ぐ。個別設定に分けた場合は対象ファイル一覧を比較する。

配布先は dist/index.js。Pi 用の拡張だけなら型宣言の公開は不要。外部向け API を提供する場合に限り宣言ファイルと exports を追加する。ソースマップは CI の診断用に保存し、配布する場合は埋め込みソースとパスを検査する。Windows のプロセス管理ヘルパーは別途採否を判断し、採用時は OS・CPU 別の検証を追加する。
