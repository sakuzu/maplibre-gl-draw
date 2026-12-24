# 地形

地図に地形 (`map.setTerrain`) があると、描いたものは地表に沿います。面と
線は起伏の上に塗られ、点とハンドルは地表の上に立ち、クリックは見えている
ものに当たります。ライブラリーの側で有効にする設定はありません。この
手引きでは、何が変わるか、記号の振る舞い、高さの誇張、診断、制約を説明
します。

## 最小のコード

```ts
import * as maplibregl from 'maplibre-gl';
import { createDraw } from '@sakuzu/maplibre-gl-draw';

const map = new maplibregl.Map({
  container: 'map',
  style: 'https://demotiles.maplibre.org/style.json',
  center: [138.73, 35.36],
  zoom: 11,
  pitch: 60,
});

map.on('load', () => {
  map.addSource('dem', {
    type: 'raster-dem',
    url: 'https://tiles.mapterhorn.com/tiles.json',
  });
  map.setTerrain({ source: 'dem', exaggeration: 1.5 });
});

const draw = createDraw(map);
draw.setMode('drawPolygon');
```

多角形は斜面の上に描かれ、地図を傾けても回転してもそこに留まります。
`map.setTerrain(null)` で地形を切ると、ライブラリーを呼ばなくても、
描いたものは平らな表示に戻ります。

ここでの標高は [Mapterhorn](https://mapterhorn.com/) です。全球を覆う
公開の DEM で、キーは要りません。符号化の方式とタイルの大きさは
TileJSON が持つので、ソースにはどちらも書きません。ソースに
`tileSize` を書くと、TileJSON の値を上書きしてしまいます。TileJSON は
「© Mapterhorn」の帰属も運び、地図はそれを表示します。元になった
データの一覧は <https://mapterhorn.com/attribution> にあります。

## 何が変わるか

ライブラリーは描くときに地図の地形に従います。地形の無い地図は平らな
地図として描かれ、地形の有効と無効を切り替えるのに呼び出しは要りません。

- 面と線は、地表に持ち上げた三角形としてではなく、地表のピクセルとして
  塗ります。そのため、裂けたり沈んだりせずに、起伏の細かな折れ目にも
  沿います。線は、斜面がどれほど急でも、平らな地図のときと同じ幅を
  保ちます。1 ピクセルより細い線が薄くなる様子も同じです
- 面の塗りには地表の陰影と同じ光で陰を付けるので、不透明な塗りの下でも
  起伏が読み取れます。変わるのは明るさだけで、色は凡例と一致したまま
  です
- 画像は、描画順の中の自分の位置で地表に貼られます
- 当たり判定、吸着、編集には描画と同じ位置を使うので、クリックは
  見えているものに当たります
- 描画、選択、移動、頂点の編集は、平らな地図と同じように使えます

ライブラリーは、DEM の提供元、符号化の方式、カタログについては何も
知りません。ホストが `setTerrain` に渡した DEM をそのまま読みます。

## 点とハンドル

点、頂点のハンドル、そのほかの記号は、アンカーの位置で地表の上に立ち、
画面上の大きさを保ちます。深度テストをせずに描くので、記号が斜面に半分
沈むことはありません。

丘の陰に隠れた記号は、消さずに薄く描きます。利用者が自分で置いたものを
見失わないようにするためです。薄く描いた記号もクリックして選べます。
現在選んでいるもののハンドルは、常に普通に描きます。

## 誇張

描画には、地図自身の高さの誇張 (`setTerrain` の `exaggeration`) を
使います。ライブラリーが独自に誇張を加えることはなく、別に変える
オプションもありません。実際の縮尺の起伏にするには、`exaggeration` を
1 のままにしてください。

## 診断

`draw.debug.terrain()` は、最後の描画がどのように行われたかを数値で
返します。デバッグや計測の道具のためのものです。項目は描画の作りに
従うので、API のほかの部分より約束が弱く、マイナー版で変わることが
あります。

```ts
const { render, drape } = draw.debug.terrain();
console.log(render.active, render.stepMeters, drape.used, drape.reason);
```

- `render.active` は、地形の無い地図のときと DEM がまだ使えない間は
  `false` です
- `drape.used` は、その描画で面と線を地表に塗ったかどうかを示し、
  `drape.reason` は塗らなかった理由を示します。件数の項目
  (`featureCount`、`edgeCount`、`tileCount` など) で負荷が分かります
- 値は、このインスタンスのその時点の写しです。後の描画で、すでに
  返したオブジェクトが変わることはありません。1 つのページにある複数の
  地図は、それぞれ自分の値を返します

## 制約

- 地表への塗りには処理量の上限があります。大きく縮小した地図に
  地物が多いときや、データセットでは、形を細かく分割して
  頂点を持ち上げる方法に切り替わるので、起伏への沿い方が粗くなります。
  そのような重い地図では、低いズームで面と線を平らに描きます。そこでは
  画面上の起伏が小さく、違いが目立たないからです。破線と点線も実線と
  同じように地表に塗り、切り替わるときも同じです
- 記号はアンカーの 1 点の高さだけを使います。急な斜面にある大きな
  マーカーが、地表に沿って曲がることはありません
- 立体の形はありません。地物が持つ高さ (`axes`) は保たれますが、描画には
  使わないので、地物は常に地表の上にあります
- 地形での描画は MapLibre の内部に依存しているので、対応する MapLibre の
  版の範囲が狭くなっています。README を参照してください

## 関連する例

- [Terrain](../examples/terrain.ja.md) では、公開されている DEM で
  地形を有効にし、標準の UI でその上に描いたり直したりします。
  `draw.debug.terrain()` の結果はブラウザーのコンソールに出します

## リファレンス

- `debug.terrain` は [`Draw`](../api/maplibre-gl-draw/interfaces/Draw.md)
- [`TerrainDiagnostics`](../api/maplibre-gl-draw/interfaces/TerrainDiagnostics.md)
