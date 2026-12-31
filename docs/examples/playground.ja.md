---
aside: false
---

# Playground

ライブラリーを試すための地図です。東京駅の東の、街の催しの計画を描いた
小さな絵から始まります。

```example
playground
```

## 試してみること

- 図形をクリックして、ドラッグで動かしてみてください。
- 紫の面などをクリックすると、枠とハンドルが付きます。丸いハンドルを
  ドラッグすると形が、枠の角では大きさが、枠の上の点では向きが変わります。
- 開いたパネルで、色、線、名前を変えられます。
- 下の道具で、点、線、面、円、フリーハンドの線、画像を描けます。
- 左上のボタンで、レイヤーの一覧が開きます。行をドラッグすると重なりの
  順が変わり、目の印で隠せます。
- 幅の広い画面では、右のボタンで地図が地球儀になります。引いて眺めて
  みてください。
- 手元の GeoJSON や画像のファイルを、地図の上に落としてみてください。

`?` を押すと、使えるキーの一覧が出ます。描いたものは保存されません。
ページを読み直すと、はじめの絵に戻ります。

## 自分の地図に載せる

[Get started](get-started.ja.md) は、同じエディターを数行のコードで
作る例です。ほかの例は、そこに 1 つずつ機能を足します。

- [200,000 features](200000-features.ja.md) は、街を 1 つ丸ごと、編集できる
  まま描きます
- [Terrain](terrain.ja.md) と [Globe](globe.ja.md) は、3D の地形と地球儀の
  上に描きます
- [Style rules and legend](style-rules-and-legend.ja.md) と
  [Datasets](datasets.ja.md) は、データの値で塗り分けます
- [Save and load](save-and-load.ja.md) は、描いたものを保存します
- [Read-only viewer](read-only-viewer.ja.md) は、編集させずに見せます
- [Plugins](plugins.ja.md) と
  [Custom feature types](custom-feature-types.ja.md) は、自分の道具を
  足します
- [Build your own UI](custom-ui.ja.md) は、標準の UI を使わずに作ります

このページのコードは、リポジトリーの `playground/` にあります
(`npm run dev:playground`、ポート 3300)。
