# 12　組み合わせ試験と実装ロードマップ

### 公開と利用を分ける

全モデルで選択肢として提供する。利用可能なモデルの範囲、セッションのツール設定、個々の処理でモデルが何を呼ぶかを分離する。既存の有効・無効設定を尊重し、通常ツールの直接呼び出しを残す。Pi の codemode.mode=on は有効時の公開方法を指す。only を標準化しない。

| 場面 | 選択例 | 理由 |
|---|---|---|
| 1ファイルを読んで直す | 直接 read → edit | 本文と診断をそのまま参照できる |
| 多数の設定ファイルの特定キーを比較 | Code Mode 内で複数 read → 集約 | 親には比較結果だけを渡せる |
| リポジトリ内を文字列検索 | bash の rg または search | 1回で済む |
| 複数の MCP 結果を突き合わせる | Code Mode | 中間データを抑えられる |

Pi 標準の tools.read を使用できる。原案 §5 ではファイル操作への共通ゲートを規定していたが、read 個別の公開範囲は未列挙だった。今回の案では親が読み取りを許可された対象に限って許可する。独自の read API を増やさない。スクリプト内での読み取り成功と、親モデルに本文が届いたことは区別する。

- ネストした呼び出しは parentToolCallId で判別し、親の権限を超えない。再帰的な codemode、spawn_subagent は拒否する。
- スクリプトが読んだファイル版はその呼び出しの内部だけで参照できる。外側の未読ファイルの全上書き許可に転用しない。
- 並列呼び出し時も書き込みは共通の排他経路を通す。複数ファイルの一部だけが変更された場合は対象別の成否を返す。
- MCP の direct、deferred、codemode を区別する。頻出の少数ツールは direct、大量の連携先は codemode、検索後に直接宣言したいものは deferred を候補にする。tool_search で宣言が増える経路とスクリプト内の searchTools を混同しない。
- 利用する Pi 版でツールごとの公開制御やネスト拒否を実現できない場合、制限付きペルソナでは Code Mode を公開しない。

### 機能開発の実装順

機能 PR 01〜13 と並行して第16章の運用 PR R1〜R5 を進める。最初の個別公開は R4 完了後に行い、全機能の完成を待たない。

各 PR は独立に無効化・削除できる形でマージする。未実装の連携は型と固定入力で試し、接続先がなくても基本機能が動くことを確認する。

| PR | 成果物 | マージ前の判定 |
|---|---|---|
| 01 | workspace、対象版固定、共通設定、テスト用ホスト | 空の環境に個別パッケージを読み込める |
| 02 | telemetry、評価用シナリオ | 本文とツール宣言を変えず要求数を計測 |
| 03 | meter | 並列呼出し、終了、再開で追加推論ゼロ |
| 04 | guard、起動検査、Code Mode のネスト試験 | 制限された操作がどの経路でも通らない |
| 05 | shell の前景実行、ストリーム、ログ | 文字化け、ログ超過、起動失敗を試験 |
| 06 | ジョブ、完了通知、Windows 回収 | 実機で親先行終了と停止競合を再現し結果を記録 |
| 07 | search、モデル別の公開設定 | 未導入と rg 不在を含めて試験 |
| 08 | adaptive-edit の replace、版照合 | 外部変更と同時編集で上書きしない |
| 09 | patch、hashline、手動切替 | 旧形式の誤適用を防ぎ、標準に戻せる |
| 10 | context の shadow、判定ログ | ペイロード不変、判定例が一致 |
| 11 | subagents の explorer、reviewer | 子の指示、権限、終了、枠の解放を確認 |
| 12 | web、web_searcher の組合せ | 親の直接利用と子への委譲を両方確認 |
| 13 | context の apply 限定試験 | 長いセッションの記録と復元試験を満たした場合だけ実施 |

### 組み合わせで壊れやすい箇所

| 構成 | 操作 | 合格条件 |
|---|---|---|
| 各単体 × 9 | インストール、無効化、再読込 | 必須の他プラグインがなく、標準動作に戻る |
| shell + context + meter | 同時に削減候補とジョブ完了を発生。登録順6通り | 通知、メーター、置換の重複と消失がない |
| guard + adaptive-edit + Code Mode | 同じファイルへ並列編集 | 競合側が失敗し、結果は対象ごとに返る |
| search + subagents | 親の検索を無効化し子に限定検索を許可 | 子に許可したルート以外は見えない |
| web + subagents | 子の検索中に親を中断 | 送信中の処理を可能な範囲で停止し再試行しない |
| 全機能 | 分岐、/model、/reload、圧縮失敗を順に実行 | 古い枝や世代の権限、件数、アンカーを流用しない |

### 具体的な利用例

laztty の依存関係の調査では、親が explorer に対象クレート名と調査範囲だけを渡す。子が返した根拠を親が読み、編集後に cargo build を実行する。待機期限を超えたら shell がジョブを管理し、meter は台帳の件数だけを表示する。ビルドが終了したら shell が次の通常ターンに結果を1回追加する。context は削減候補を記録するだけで、最新のビルド失敗を消さない。各処理の順序は利用例であり、モデルへの必須手順として毎回注入しない。

### 重点回帰シナリオ

- laztty のクレート分離を想定し、依存元探索、複数ファイル編集、長い cargo build、差分レビューを通す。別途、通常の1ファイル修正で余分な委譲がないか確認する。
- Julia の長時間計算で無出力のまま待機時間を超えるケースと、大量の進捗出力でログ上限に達するケースを分ける。
- Code Mode で read して真偽値だけ返した後に親が同じファイルを読む。本文を得られ、Meter は外側のターンにつき1回となることを確認する。
- 128 Ki トークンの仮想履歴で増加速度、保護範囲、回収量を独立に変え、閾値ちょうど、1トークン前後、圧縮失敗を試す。
- Web 調査では古い仕様、相反する版、本文内の外部命令、URL 取得失敗を含む固定資料で再現し、公開情報だけが検索されるか確認する。

### 採用判定と切り戻し

最初に各シナリオを少数回実行して機能不良を除く。次に同一課題で設定を1個ずつ変え、実行順を交互にして複数回比較する。Phase B は発動候補のある長いセッションに絞り、削減なし、旧75%案、今回の動的案を比較する。判定のみの記録から削減後のモデル行動を推測して採用しない。

品質の重大な退行、権限逸脱、ファイル破損を確認したら該当機能を停止する。結果が不明確なら標準動作を維持する。機能別に無効化できるようにし、途中で編集形式を戻す場合は保留中の変更を完了または破棄してから新しい宣言を適用する。pi-verify の設計判断はこの工程に含めない。

### 未決事項

- npm スコープ、公開名、対応する Pi の最小バージョン。公開前に実パッケージと CI で確定する。
- Web 接続先と契約上利用できる範囲。未設定のまま有料サービスに接続しない。
- Windows Job Objects ヘルパーの採否、実際に回収可能なプロセス範囲。
- バッチ短縮の値、編集形式、並列上限は利用実績を見て調整する。未決事項は該当する PR の採用判断にのみ関係する。

### 参考資料

公式仕様は2026年12月17日に確認した latest 版。実装開始時に対象のパッケージ版と型定義を固定する。以下の研究値は設計候補を選ぶ材料であり、本構成での性能保証には使わない。

| 資料 | 参照した点 |
|---|---|
| [Pi Extensions](https://docs.pi.dev/latest/extensions) | turn_end、custom_message、context_edit、parentToolCallId |
| [Pi Codemode](https://docs.pi.dev/latest/codemode)・[MCP](https://docs.pi.dev/latest/mcp) | tools.read、スクリプト出力とネスト、ツール公開方式 |
| [Pi Compaction](https://docs.pi.dev/latest/compaction)・[Settings](https://docs.pi.dev/latest/settings) | 実効閾値、保持量、モデル別設定 |
| [Pi Security](https://docs.pi.dev/latest/security)・[Windows](https://docs.pi.dev/latest/windows) | 信頼境界、シェルの選択 |
| [Node.js Child process](https://nodejs.org/api/child_process.html)・[Windows Job Objects](https://learn.microsoft.com/windows/win32/procthread/job-objects) | 出力確定、終了処理、プロセス群の回収 |
| [Freehand v2](https://arxiv.org/abs/2612.02442v2)・[HarnessTax](https://arxiv.org/abs/2612.05657) | 最小構成、リソース表示、標準 Pi との比較。Meter 単独の効果は未確定 |
| [Context Has a Price](https://arxiv.org/abs/2611.22238)・[Compact-Bench](https://arxiv.org/abs/2610.31710) | キャッシュ再構築、再取得、要約の情報欠落。今回の数値閾値は独自案 |
| [The Devil Is in the Interface](https://arxiv.org/abs/2608.11386)・[Typed Code Mode の実験](https://www.dhruvvakharwala.dev/blogs/code-mode-mcp-benchmark-typed-tool-outputs) | ツール構成と連結処理。別環境での削減率を Pi に外挿しない |
| [When Are Parallel Subagents Effective for Coding?](https://arxiv.org/abs/2611.33893) | 委譲の適用範囲。Web 専用ペルソナの効果は別途比較する |
| [Pi Packages](https://docs.pi.dev/latest/packages) | pi.extensions、依存関係、ホスト提供パッケージとモジュール解決 |
