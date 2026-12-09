---
aside: false
---

# Labels that follow a drag

地図の上の HTML の札が、ドラッグの間も、書き込まれる前から地物について
行きます。札は描かれている形から位置を読みます。

```example
follow-drag
```

どの地物にも、名前の札があります。広場を選んでドラッグすると、ポインターを
押している間は札も一緒に動き、離してもその場所に留まります。歩く道を選び、
札のある最初の頂点をドラッグすると、札は頂点について行きます。ドラッグは終わるまで何も
書き込まないので、その間、文書は前の形のままです。札は、文書ではなく、
描かれている形を読みます。

このページには自分の操作が 1 つあります。地図の左下の操作のカードにある
スイッチです。そのキーは `?` の一覧に出ます。パネルの欄に入力している
間は、キーは働きません。

| 操作 | キー | すること |
| --- | --- | --- |
| ほかのプログラムのドラッグ | `M` | sketch で広場を動かして見せます。また外します |

スイッチを入れると、広場が約 145 m 東に、赤い破線の輪郭で描かれます。
ほかのプログラムがドラッグしている地物を拡張が見せる時と同じです。札も
一緒に動きます。何も書き込まれないので、`draw.features.get` は元の所の
広場を返します。今描かれている所で広場をクリックすると、広場が選ばれます。
元の所をクリックしても、何も選ばれません。スイッチを切ると、広場は文書の
とおりの所にまた描かれます。

## コード

プラグイン (`labels.ts`) は、渡された地物ごとに、地図のキャンバスの上の
要素に札を置きます (3)。地物は `draw.rendered.getMany` で読みます。これは
sketch を当てた、描かれているとおりの地物です。それぞれの最初の位置を
`ctx.screen.project` で画面の点にします。札は地図の描画のたびと
`drag.changed` のたびに置き直し、`onRemove` で取り除きます。名前は
テキストとして入れるので、マークアップとして読まれることはありません。

スイッチ (4) は、`draw.sketches.add` で sketch を足します。広場を動かす
`transform` で、見た目の上に重ねる `style` を持ちます。ページは、拡張が
自分の足した sketch を外すのと同じように、`draw.sketches.remove` で外し
ます。sketch がある間は、当たり判定、範囲選択、吸着が、広場を描かれて
いる所で見つけます。

::: code-group
<<< @/../examples/follow-drag/main.ts
<<< @/../examples/follow-drag/labels.ts
<<< @/../examples/follow-drag/data.ts
<<< @/../examples/follow-drag/style.css
<<< @/../examples/follow-drag/index.html
:::

## 関連

- プラグインの案内の
  [書かずに動かした地物を見せる](../guides/plugins.ja.md#書かずに動かした地物を見せる)と
  [描かれている形を読む](../guides/plugins.ja.md#描かれている形を読む)
- [`SketchesCollection`](../api/maplibre-gl-draw/interfaces/SketchesCollection.md)
  と
  [`RenderedResource`](../api/maplibre-gl-draw/interfaces/RenderedResource.md)
- [イベント](../reference/events.md)。`drag.changed` もここにあります
