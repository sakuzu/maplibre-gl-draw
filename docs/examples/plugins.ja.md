---
aside: false
---

# Plugins

プラグインで描画に独自のモードを足し、ページはそのモードの道具を道具の
バーに、その地物のための節を右のパネルに足します。

```example
plugins
```

道具のバーの最後にある星か、`S` キーでプラグインのモードに入ります。
地図をクリックするたびに、その場所に星が置かれます。`Escape` か別の道具で
抜けます。星を選ぶと、スタイルの下のスタンプの節に、予定か済みかが出ます。
そこで変えると、星の色も変わります。星を置くたびと道具を変えるたびに、
プラグインが数えた星の数がコンソールに出ます。

このページには自分の操作が 1 つあります。地図の左下の操作のカードにある
スイッチです。そのキーは `?` の一覧に出ます。パネルの欄に入力している
間は、キーは働きません。

| 操作 | キー | すること |
| --- | --- | --- |
| スタンプのプラグイン | `U` | プラグインをその道具と節とともに取り除きます。また足します |

スイッチを切ると、星が道具のバーから消え、スタンプの節がパネルから
消えます。モード `stamp` の登録もなくなるので、`draw.setMode('stamp')`
は `notFound` を投げます。星は、状態と色を持った描画の地物として残り
ます。もう一度入れると、プラグイン、その道具、その節が戻ります。
プラグインは 0 から数え直します。

## コード

プラグイン (`stamp.ts`) は、コンテキストを通してモード `stamp` を登録し、
`feature.created` を聞いて星を数え、その数を `api` として渡します (2)。
プラグインがコンテキストを通して足したものは、`plugins.remove` で
プラグインを取り除くとまとめて消えます (5)。

標準の UI には、拡張のための口が 2 つあります (3、4)。`ui.tools.add` は、
登録したモードのボタンを道具のバーに置きます。名前、アイコン
(`currentColor` で描く SVG のマークアップ)、キーを渡します。
`ui.inspector.sections.add` は、`appliesTo` が受け入れた地物のために、
インスペクターに節を足します。節が受け取るのは、地物ではなく、選んだ
地物の ID と要約です。`stampStates` は、`features.getProperty` で地物ごとに
属性を読み、スタンプでない地物があればそこで止めます。UI は `fields` が
並べた欄を描き、変更を `onchange` に渡します。`onchange` はそれを
`features.updateAll` で、選んだ地物の全部に書き込みます。UI は、道具や
節がどのプラグインのものかを知りません。そこでページは、プラグインを
取り除くときに `ui.tools.remove` と
`ui.inspector.sections.remove` で道具と節も取り除きます (5)。ページは
`plugins.getApi` で、名前を指定してプラグインに数を尋ねます (7)。
スイッチ (8) は 3 つ目の口の `ui.actions.add` で足します。操作のカードの
行にキーと一緒に置かれ、その状態は `checked` です。カードは押すたびに
`checked` を読み直します。

::: code-group
<<< @/../examples/plugins/main.ts
<<< @/../examples/plugins/stamp.ts
<<< @/../examples/plugins/data.ts
<<< @/../examples/plugins/index.html
:::

## 関連

- [プラグイン](../guides/plugins.ja.md)。プラグインのコンテキスト、
  イベント、api、プラグインが足すモードを説明します
- [`Plugin`](../api/maplibre-gl-draw/interfaces/Plugin.md) と
  [`ModeContext`](../api/maplibre-gl-draw/interfaces/ModeContext.md)。
  `commitFeature` もここにあります
- 標準の UI の 2 つの口 (英語)。
  [独自のモードの道具](../../ui/README.md#use)と
  [インスペクターの節](../../ui/README.md#inspector)です
