# 移行

この手引きでは、アプリケーションと拡張を次のメジャー版に移す方法を
説明します。2.x からは [2.x から 3.0 へ](#2x-から-30-へ) を読んで
ください。1.0 からは、3.0 へ直に移します。先に
[1.0 の節](#10-から変わったことと理由) を読んでください。そこに載せた
コードは 3.0 の物です。その後で、読み込み、削除、変更の振る舞いを 3.0 の
節で確かめます。

## 2.x から 3.0 へ

### 読み込み

`LoadResult.featureIds` は、`DocumentChange` の ID と同じく、配列では
なく `IdSet` になりました。`count()`、`has()`、`iterate()`、`toArray()`
で読みます。`toArray()` は 10,000 を超える ID で `tooManyItems` を
投げるので、大きな読み込みの ID は `iterate()` で読んでください。

<!-- docs-check: skip -->

```ts
// 2.x
console.log(result.featureIds.length);
```

<!-- docs-check:
declare const file: File;
-->

```ts
// 3.0
const result = await draw.document.load(file);
console.log(result?.featureIds.count());
for (const id of result?.featureIds.iterate() ?? []) console.log(id);
```

読み込みは、`features.translate` と同じく、まとめての編集になり
ました。同じ `operationId` を持つ部分に分け、部分と部分の間を空けて
書くので、大きな読み込みは何回かの `document.changed` になります。
`LoadResult` は編集の数 (`operationId`、`changedCount`、`stopped`
など) も持ちます。読み込みの 1 回の `document.changed` をその全部と
みなしていたコードは、`hasMoreParts` の無い変更を待つか、
`document.loaded` を受けてください。Promise は、後の task で書く部分を
書き終えてから決まります。フェイクタイマーを使う試験は、読み込みを待つ間に
時計を進めてください。`draw.transact` の中で呼んだ読み込みは、その
トランザクションには入りません。

置き換えは、最初の部分で文書の全部を空にするようになり、その部分は
`reset: true` を持ちます。

- GeoJSON と画像では、レイヤー、その重ね順、メタデータ、ファイルは
  今までどおり残りますが、リスナーには、同じ ID で削除されてから
  作られたものとして届きます。2.x は地物とグループの削除だけを送って
  いました
- ライブラリーの文書では、メタデータはファイルのとおりになります。
  ファイルに無い key は消えます。2.x は置き換える前の文書の key を
  残していました

部分と部分の間に起きうることは
[保存と読み込み](save-load.ja.md#読み込みが書く間) にあります。

### 保存したファイル

`document.toJSON()` は、独自の形式の `4.0.0` (3.1 からは `4.1.0`) を
書き出します。2.x は `3.0.0` を書いていました。3.0 は 2.x のファイルを
そのまま読めますが、2.x は 3.0 が書いたファイルをすべて断ります。同じ
ファイルを複数のアプリケーションや、版を確かめるサーバーが読むときは、
最初に保存する前に全部を更新してください。

### 一覧

`features.list`、`groups.list`、`selection.listFeatures` は、10,000 件を
超えると、新しいコード `tooManyItems` の `DrawError` を投げます。2.x には
上限がありませんでした。それより多いときは `features.iterate(filter)` と
`groups.iterate(filter)` で読むか、`count`、`features.getBBox`、
`features.summarize` で要る値だけを読んでください。

### 削除

次のメソッドは、編集の数 (`EditCounts`) の Promise を返すようになりました。
断られたときは `null` の Promise です。2.x は、`true` か `false` をその場で
返していました。

- `features.deleteMany`
- `layers.delete` と `layers.deleteMany`
- `selection.delete`

Promise はいつも真とみなされるので、2.x のときに書いた結果の判定では、
断られたことに気付けません。`await` してください。多くの地物は部分に
分けて削除するので、全部が消えたと言えるのは Promise が決まった後です。

<!-- docs-check: skip -->

```ts
// 2.x
if (draw.selection.delete()) save();
```

<!-- docs-check:
declare function save(): void;
-->

```ts
// 3.0
if (await draw.selection.delete()) save();
```

地物を 1 つ削除する `features.delete` は、今までどおり `true` か `false` を
返します。

`features.deleteMany` は、全部か無しかではなくなりました。ロックされた
地物は残して `lockedCount` に数え、ほかの地物を削除します。`null` は、
何も削除しなかったことを示します。無い ID は、`DrawError` を投げずに
`missingCount` に数えます。これは `layers.delete` と `layers.deleteMany` も
同じです。ロックされたレイヤーが 1 つでもあると呼び出しの全部を断るのは、
今までどおりです。

### ID の集まり

次の値も、配列ではなく `IdSet` になりました。読み方は、上の読み込みの
`featureIds` と同じです。

- `Selection.ids`。`draw.selection.get().ids` と、`selection.changed` の
  `selection` と `previous` です
- `draw.hidden.list()` と、`hidden.changed` の `ids`
- `drag.started` と `drag.ended` の `featureIds`
- `Plugin.interaction.filterSelection` が受け取る値と返す値。返す値は
  `createIdSet` で作ってください

`selection.set`、`add`、`remove` と、まとめての編集
(`features.translate`、`deleteMany` など) は、配列も `IdSet` も受け取り
ます。ID の配列を受け取るメソッド (`features.union`、`moveMany`、
`groups.create`、`hidden.addMany`) は `IdSet` を受け取らないので、
`ids.toArray()` を渡してください。

### 3.0 のレイヤーとグループ

`Layer.items` と `Group.featureIds` は無くなりました。レイヤーを読むだけで
中身の全部を並べずに済むようにするためです。要る物だけを読んでください。

| 2.x | 3.0 |
| --- | --- |
| `layer.items.length` | `layers.countItems(id)` |
| `layer.items` | `layers.listItemIds(id, { start, end })` |
| `layer.items.indexOf(featureId)` | `features.getPosition(featureId)` |
| `layer.items.indexOf(groupId)` | `groups.getPosition(groupId)` |
| `group.featureIds.length` | `groups.countFeatures(id)` |
| `group.featureIds` | `groups.listFeatureIds(id, { start, end })` |

`features.getPosition` と `groups.getPosition` は、項目の入れ物と、その中の
位置 `index` を返し、無い項目には `null` を返します。1 度に読める範囲は 10,000 件までです。
`document.toJSON()` が書き出す文書には、今までどおり `items` と
`featureIds` があります。型は `DocumentLayer` と `DocumentGroup` です。

### 変更とイベント

`document.changed` で届く `DocumentChange` は、地物そのものでなく、地物の
ID を持ちます。

| 2.x | 3.0 |
| --- | --- |
| 地物の配列の `features.created` | `IdSet` |
| `previous` の付いた `features.updated` | `IdSet` |
| 地物の配列の `features.deleted` | `IdSet` |
| 変更が無いと省かれた `features` | いつもあり、中が空になる |
| `layerReorder` と `groupReorder` | `features.moved` と `groups.moved` |
| `selection` | イベント `selection.changed` |
| `editing` | イベント `editingFeatures.changed` |
| `mode` | イベント `mode.changed` |

作った地物と変えた地物は `features.get` で読みます。`DocumentChange` は、
`JSON.stringify` や `postMessage` にそのまま渡せなくなりました。`IdSet` の
中身が失われるか、断られます。先に `IdSet` を読んでください
([自前のストア](save-load.ja.md#自前のストア) を参照)。

変更の前の状態に戻すには、`draw.document.subscribe` にオプション
`previousValues` を付けて購読し、
`features.restore([change.previousValues])` を呼びます。部分に分かれた
編集では、すべての変更の値を渡してください。`previousValues` は、地物を
書いた変更にだけあります。`restore` が戻すのは、地物と、一緒に削除された
グループです。レイヤーとメタデータは戻しません。レイヤーを削除した変更では、
先に `change.layers` からレイヤーを作り直してください。
`feature.updated` と `feature.deleted` は、今までどおり、地物ごとに前の
地物を届けます。

- `feature.updated` の `intermediate` は無くなりました。ドラッグは、離す
  まで何も書き込みません。途中の形は `drag.changed` で届きます
- `drag.ended` は、ドラッグの結果を書き込む前に届きます。2.x では書き
  込んだ後でした。結果を読むコードや保存するコードは、`drag.written` か、
  同じ `operationId` の `document.changed` を受けてください
- 選択を回すドラッグと大きさを変えるドラッグでは、ドラッグのイベントの
  `kind` が、`'handle'` でなく `'feature'` になりました
- 地物を作る、削除する、移すだけでは、`layer.updated` や `group.updated`
  は届かなくなりました。そこでレイヤーの項目を数えていたコードは、
  `feature.created`、`feature.deleted`、`feature.moved` か、
  `document.changed` を受けてください
- レイヤーやグループの中で位置だけを変えると、`layer.updated` や
  `group.updated` でなく、`feature.moved` か `group.moved` が届きます
- イベント `error` は `image.failed` になりました。届く値は同じです

### 3.0 のストア

`createDraw` に `store` を渡さず、`getStore()` も呼ばないアプリでは、
変えるところはありません。拡張は、同じストアを `ctx.store` で使います。

型 `Store` と `StoreView` は、入口 `@sakuzu/maplibre-gl-draw/store` に
移り、作り直しました。ストアは地物を列の形の行で持ち、地物の
オブジェクトは返しません。

- 地物の読み書きには `draw.features` を使ってください。ストアの
  `getFeature`、`listFeatures`、`listFeaturesInOrder`、`createFeature`、
  `updateFeature`、`deleteFeature`、`reorderInLayer`、`reorderInGroup` は
  無くなりました。行は `store.tables` で読み、
  `createRows` と `writeRows` で書きます
- この端末の状態は、ストアから外れました。`draw.selection`、
  `draw.vertexSelection`、`draw.editingFeatures`、`draw.hidden`、
  `getMode`、`isReadOnly` を使ってください
- `store.subscribe` は、行の番号を持つ `StoreChange` を届けます。
  `DocumentChange` を受けるには `draw.document.subscribe` を使います
- `store.transact` には `source` を必ず渡します。ストアに書くグループには
  `orderKey` が要ります
- 自前のストアは、全部のメソッドを書くのでなく、`createStore()` が返す
  ストアを包み、一部の書き込みだけを引き受けて作ります

<!-- docs-check: skip -->

```ts
// 2.x
import type { Store } from '@sakuzu/maplibre-gl-draw';
```

```ts
// 3.0
import { createDraw } from '@sakuzu/maplibre-gl-draw';
import { createStore, type Store } from '@sakuzu/maplibre-gl-draw/store';

const base = createStore();
const store: Store = {
  ...base,
  // 空の題名を断る
  setMetadata: (metadata) =>
    metadata.title === '' ? false : base.setMetadata(metadata),
};
const draw = createDraw(map, { store });
```

### 標準の UI

core 3.0 に合う `@sakuzu/maplibre-gl-draw-ui` の版は 2.0 です。2 つの
パッケージを一緒に更新してください。

```sh
npm install @sakuzu/maplibre-gl-draw@^3.0.0 @sakuzu/maplibre-gl-draw-ui@^2.0.0
```

### データセットの外で描く点

`DatasetOptions.externalPointRender` と `Dataset.setExternalPointRender`
は無くなりました。点の絵は `pointPictures` と `setPointPictures` で渡して
ください。行の順に描きます
([大きなデータ](large-data.ja.md#点を絵で描く) を参照)。

### 高さと m の値

2.x は、GeoJSON の位置の 3 つ目の値を落としていました。3.0 は、3 つ目を
高さ、4 つ目を m の値として残し、何の値かの名前を `Feature.axes` に
持ちます
([Heights and measures](../reference/data-format.md#heights-and-measures))。

- `Feature.geometry` の位置は、値を 3 つか 4 つ持つことがあります。その
  位置が持たない値は `NaN` です。形状をほかのライブラリーに渡すコードと、
  位置を 2 つの値の組とみなすコードは、初めの 2 つの値を読んでください
- `features.update` に `geometry` だけを渡すと、`axes` はそのまま残り
  ます。値の数が `axes` と合わない位置は受け付けません。高さを持つ地物に、
  経度と緯度だけの形状を書くときは、`axes: null` も渡してください
- `LoadResult` と `ParsedDocument` に、位置の値の一部を落とした地物の数
  `valuesLeftOutCount` が加わりました
- `featureToGeoJSON` と `featuresToGeoJSON` は、位置の値が 3 つ以上あるのに
  `axes` の無い地物に `invalidInput` を投げます
- 読み込む前にファイルの高さを探し、利用者に聞いていたアプリでは、その
  処理は要らなくなりました

### 形状の無い地物

2.x は、GeoJSON のファイルにある `geometry` が `null` の地物を読み込まず、
`skipped` で知らせていました。3.0 は読み込みます。属性は残り、描きは
しません。

- `draw.features` は、この地物を `{ type: 'Point', coordinates: [] }` の
  形状で返します。点の `coordinates[0]` を読むコードでは、`undefined` に
  なることがあります
- `toJSON()`、`toGeoJSON()`、`featureToGeoJSON`、`featuresToGeoJSON` が
  返す値では、`geometry` の型が `null` を含みます

### 名前

値を読むメソッドと、拡張が渡す関数は、動詞で始まる名前になりました。同じ物の
名前は 1 つにそろえ、決まった文字列の値は camelCase にしました。次の 2.x の
名前は、別名も残していません。

| 2.x | 3.0 |
| --- | --- |
| `draw_` と形の名前のモード | `drawPoint`、`drawLine` など |
| `DrawErrorCode` の、ハイフンのある値 | `notFound`、`invalidInput` など |
| `GeometryErrorCode` の、ハイフンのある値 | `invalidInput`、`engineFailure` |
| `DatasetOrder` の `below-store` | `belowLayers` |
| `DatasetOrder` の `above-store` | `aboveLayers` |
| `DatasetOrder` の `layer-order` | `layerOrder` |
| `RuntimeOptions` の `clickTolerance` | `clickTolerancePx` |
| `RuntimeOptions` の `dragThreshold` | `dragThresholdPx` |
| `draw.selection.features()` | `listFeatures()` |
| `draw.hidden.get(id)` | `has(id)` |
| イベント `error` | `image.failed` |
| `Dataset.getRowBounds(index)` | `getRowBBox(index)` |
| `PreparedTable.bounds` | `bbox` |
| `TableGeometry.coords` | `coordinates` |
| `ModeContext.writableLayer()` | `getWritableLayer()` |
| `ScreenContext.bounds(feature)` | `getBounds(feature)` |
| `ScreenContext.outline(feature)` | `getOutline(feature)` |
| `SnapContext.excludeIds` | `exceptIds` |
| `TerrainAnchors.elevation(lngLat)` | `getElevationMeters(lngLat)` |
| `TerrainAnchors.ghostOpacity(lngLat)` | `getOpacity(lngLat)` |
| `TerrainAnchors.generation()` | `getRevision()` |
| `FeatureTypeDefinition.bbox` | `getBBox` |
| `FeatureTypeDefinition.bounds` | `getBounds` |
| `FeatureTypeDefinition.outline` | `getOutline` |
| `FeatureTypeDefinition.handles` | `listHandles` |
| `FeatureTypeDefinition.snapCandidates` | `listSnapCandidates` |
| `SnapProvider.candidates` | `listCandidates` |
| `HandleProvider.handles` | `listHandles` |
| `HandleProvider.globalHandles` | `listGlobalHandles` |
| `Plugin.interaction.container` | `getContainer` |

`FeatureTypeDefinition`、`SnapProvider`、`HandleProvider`、
`Plugin.interaction` に 2.x の名前の関数を渡すと、新しい名前を知らせる
`DrawError` (`invalidInput`) で断ります。黙って無視すると、拡張が誤りも
出さずに働かなくなるためです。

### 値と定義

- パッケージは `@sakuzu/kasane` に依存するようになりました。import map で
  モジュールを指定しているページと、使ってよいパッケージの一覧を持つ
  プロジェクトでは、これを足してください
- ハンドルと目印の形の `'icon'` と、`iconId` は無くなりました。組み込みの
  レンダラーは円を描いていたので、`'circle'` を渡してください。どちらを
  渡しても `invalidInput` で断ります
- `TableGeometry.dimensions` は、`2` と `3` でなく `'xy'` と `'xyz'` に
  なりました。数は受け付けません。省いたときは、今までどおり `'xy'` と
  して読みます
- 組み込みの型を差し替える定義の `appliesTo` には、地物でなく
  `FeatureCandidate` を渡します。持つのは `type`、`style`、
  `getProperty(key)` だけです。`feature.properties.icon` は
  `feature.getProperty('icon')` と書いてください。`id` と `geometry` は
  ありません
- `CompanionProvider.has` にも、同じ `FeatureCandidate` を渡します。
  `feature.properties.highlight` は `feature.getProperty('highlight')`
  と書いてください。`id` の一覧や形状から答えていた提供者は、付き物が
  ある事を示す属性を地物に書いて、それを読んでください。`draw`、
  `hitTest`、`onClick` には、今までどおり地物を渡します
- 大量の地物を初めて描くときは、1 コマで全部を描かずに、重なりの順の
  下から、何コマかに分けて描きます。その間は `draw.hasPendingWork()` が
  true です。画面を画像にするときの待ち方は、
  [絵を取り出すための完全なフレーム](./performance.ja.md#絵を取り出すための完全なフレーム)
  にあります。
  `rendering: { timeSlicing: false }` では、今までどおり、Store が
  読み終えた行をそのコマで全部描きます
- 自動の名前 (`LineString 14`) の番号は、読み込みが文書を置き換えると、
  その文書の中の最大の番号の次から始まります。2.x は、前の文書の番号から
  続けていました。地物を削除しても、その番号を使い回さないのは今までと
  同じです
- `Store.getMaxNameNumber` と `Store.recordNameNumber` は無くなりました。
  呼ばれることもありません

## 1.0 から。変わったことと理由

ここからの節では、1.0 のアプリケーションと拡張を 3.0 へ移します。変更
履歴の 2.0.0 にある [移行の表](../../CHANGELOG.md#migration-table) が、
1.0 のすべての名前を 2.0 の名前に対応させています。その後でもう一度
変わったことは、[2.x から 3.0 へ](#2x-から-30-へ) にあります。

1.0 のインスタンスには 81 のメソッドが平らに並び、名前の付け方も
いくつかの流儀が混ざっていて、拡張は種類ごとに違う作法で登録して
いました。2.0 はメソッドを、それが扱うもの (地物、レイヤー、
グループ、選択、文書) の下にまとめ、どのコレクションにも同じ標準の
メソッドを持たせます。書き込みは書いたものを返し、引数の誤りは
`DrawError` を投げ、状態のために拒むときは `null` か `false` を
返します。地物は GeoJSON を持つので、渡したものがそのまま返り、
GeoJSON の書き出しにもそのまま出ます。1.0 の名前はすべて変わり、
別名は 1 つも残さないので、アプリケーションは一度に移行します。

## API の形

`createDraw(map, options)` が `Draw` を返します。メソッドは資源の
下にあります。

- コレクションは複数形です。`draw.features`、`draw.layers`、
  `draw.groups`、`draw.datasets`、`draw.hidden`、それに
  `draw.extensions` の中のコレクションです
- 記録するコレクション (地物、レイヤー、グループ) は、標準の 11 の
  メソッド `get`、`getMany`、`list`、`count`、`has`、`create`、
  `createMany`、`update`、`updateMany`、`delete`、`deleteMany` を
  持ちます。付け外しするコレクション (データセット、非表示、拡張)
  は `get`、`list`、`count`、`has`、`add`、`addMany`、`remove`、
  `removeMany` を持ちます。`draw.hidden` は ID だけを持つので、`get` は
  ありません
- 1 つしかない資源は単数形です。`draw.selection`、
  `draw.vertexSelection`、`draw.metadata`、`draw.options`、
  `draw.document` です
- 標準のメソッドで表せない操作は、コレクションの下の動詞です。
  `features.move`、`layers.reorder`、`features.union`、
  `features.split` などです。名前に `get` や `set` を含む動詞は、
  その資源の状態にだけ使います (`layers.getActive`、
  `layers.setActive`)
- 資源に属さないものは `draw` に残ります。`getMap`、`getMode`、
  `setMode`、`setReadOnly`、`transact`、`on`、`off`、`once`、
  `destroy` です

次の 4 つの規則は、どこでも同じです。

- `create` と `update` は、書いた資源を返します。`update(id,
  patch)` は渡した鍵だけを変えます。`properties` と `style` は鍵
  ごとに合わせ、`undefined` を渡した鍵は消えます
- `createMany`、`updateMany`、`moveMany` は 1 つの取引です。全部が
  変わるか、何も変わらないかのどちらかです。地物の `deleteMany` と
  ほかのまとめての編集は、部分に分けて書き、Promise を返します
- 引数の誤り (無い ID、形の合わない入力) は、`code` (`notFound`、
  `alreadyExists`、`invalidInput`、`unsupportedFormat`、
  `invalidState`、`tooManyItems`) を持つ `DrawError` を投げます。ただし、
  まとめての編集は無い ID を数えるだけです。状態のために拒む
  書き込み (読み取り専用、ロック) は `null` か `false` を返します。
  どちらのときも何も変わりません
- イベントの名前は `資源.過去分詞` の形です。`feature.created`、
  `layer.reordered`、`selection.changed` などです。アプリケーション
  もプラグインも、同じ一覧 `DrawEvents` を購読します。
  `document.changed` は取引ごとに 1 回、文書の変化の全部を届けます。
  地物、レイヤー、グループ、メタデータのイベントは、書き込みの
  出どころ `source` を運びます

地物は `{ id, type, geometry, layerId, groupId, properties, style,
visible, locked }` です。`geometry` は GeoJSON の geometry で、
`properties` は GeoJSON の properties です。ライブラリーは自分の値を
`maplibre-gl-draw:` で始まる鍵 (`maplibre-gl-draw:rotation` など)
に置き、それ以外の鍵はすべて利用者のものです。見分けるには
`isDrawProperty(key)` を使います。

## アプリケーションの移行

### インストール

パッケージを更新し、直す呼び出しを型検査に挙げさせます。

```sh
npm install @sakuzu/maplibre-gl-draw@^3.0.0
```

1.0 で保存したファイル (独自の形式の 2.x) は、そのまま読み込め
ます。読み込むときに 4.x の形式に上げます。

### インスタンスを作る

<!-- docs-check: skip -->

```ts
// 1.0
import { createMapLibreGLDraw } from '@sakuzu/maplibre-gl-draw';

const draw = createMapLibreGLDraw(map, { defaultMode: 'select' });
```

```ts
// 3.0
import { createDraw } from '@sakuzu/maplibre-gl-draw';

const draw = createDraw(map, { defaultMode: 'select' });
```

描画モードの名前は `drawPoint`、`drawLine`、`drawPolygon`、
`drawCircle`、`drawFreehand`、`drawImage` です。1.0 では `draw_` と形の
名前でした。`select` は変わりません。
知らないモードを `setMode` に渡すと `DrawError` を投げます。

### 地物

<!-- docs-check: skip -->

```ts
// 1.0
const id = draw.addFeature({
  type: 'Point',
  coordinates: [139.767, 35.681],
  properties: { name: 'Station' },
});
if (id) {
  const point = draw.getFeature(id);
  draw.updateFeature(id, {
    properties: { ...point?.properties, visited: true },
  });
  draw.deleteFeature(id);
}
```

```ts
// 3.0
const point = draw.features.create({
  type: 'Point',
  geometry: { type: 'Point', coordinates: [139.767, 35.681] },
  properties: { name: 'Station' },
});
if (point) {
  draw.features.update(point.id, { properties: { visited: true } });
  draw.features.delete(point.id);
}
```

`create` は `Feature` を返し、読み取り専用のときは `null` を返し
ます。`update` は差分を合わせるので、`name` は残ります。差分で
ID、型、レイヤーは変えられません。地物を動かすのは `features.move`
です。

一覧は、別々のメソッドの代わりに絞り込みを受け取ります。

```ts
const all = draw.features.list();
const visible = draw.features.list({ shown: true });
const inLayer = draw.features.count({ layerId });
```

`getVisibleFeatures()` は `list({ shown: true })` になります。地物、
そのグループ、そのレイヤーがすべて表示のものです。`{ visible: true }` は
地物自身の印だけを見ます。

`deleteAllFeatures()` は、すべてのレイヤーを渡す `deleteMany` になり
ます。

```ts
await draw.features.deleteMany({
  layerIds: draw.layers.list().map((layer) => layer.id),
});
```

無い ID は例外を投げます。1.0 では素の `Error` を投げるか、何も
しないかでした。

```ts
import { DrawError } from '@sakuzu/maplibre-gl-draw';

try {
  draw.features.update(featureId, { visible: false });
} catch (error) {
  if (error instanceof DrawError && error.code === 'notFound') {
    console.warn('the feature is gone');
  } else {
    throw error;
  }
}
```

### レイヤーとグループ

<!-- docs-check: skip -->

```ts
// 1.0
const roadsId = draw.addLayer('Roads');
if (roadsId) {
  draw.setActiveLayer(roadsId);
  draw.moveToLayer(featureId, roadsId);
  draw.setLayerOrder([...draw.getLayerOrder()].reverse());
}
const groupId = draw.addGroup([featureId], layerId, 'Block');
draw.removeFeatureFromGroup(featureId);
```

```ts
// 3.0
const roads = draw.layers.create({ name: 'Roads' });
if (roads) {
  draw.layers.setActive(roads.id);
  draw.features.move(featureId, { layerId: roads.id });
  draw.layers.reorder(draw.layers.list().map((l) => l.id).reverse());
}
const block = draw.groups.create({ featureIds: [featureId], name: 'Block' });
draw.features.move(featureId, { groupId: null });
```

`features.move` と `groups.move` は `MoveTarget` を受け取ります。
`{ layerId, index? }` か `{ groupId, index? }` で、`index` の 0 が
最も奥、省くと最も手前です。`{ groupId: null }` は地物をグループ
から出し、グループのすぐ手前に置きます。`Layer.order` は無くなり
ました。並びは `layers.listItemIds` で読み、`move` で変えます。
グループは自分のレイヤーの `layerId` を持ちます。`groups.delete`
は、`ungroupGroup` と同じく、地物を残してグループを解きます。
`layers.getActive()` は ID でなく `Layer` を返します。

### 選択と非表示

<!-- docs-check: skip -->

```ts
// 1.0
draw.select([featureId]);
const ids = draw.getSelectedIds();
draw.deselect();
draw.setLocallyHidden(layerId, true);
```

```ts
// 3.0
draw.selection.set('feature', [featureId]);
const ids = draw.selection.get().ids; // IdSet
draw.selection.clear();
draw.hidden.add(layerId);
```

`selection.set` は種類を先に受け取ります。`selection.group()` は
新しい `Group` を返します。`selection.delete()` は選んでいるものを
消し、Promise を返します。

### 読み込みと書き出し

<!-- docs-check: skip -->

```ts
// 1.0
await draw.load(file);
const native = draw.export('native').data; // a string
const geojson = JSON.parse(draw.export('geojson').data);
```

<!-- docs-check:
declare const file: File;
-->

```ts
// 3.0
const result = await draw.document.load(file); // null when read-only
const native = JSON.stringify(draw.document.toJSON());
const geojson = draw.document.toGeoJSON();
```

`toJSON()` は文書のオブジェクト (`DrawDocument`) を、`toGeoJSON()`
は FeatureCollection を返します。文字列にするのも、ファイルに名前を
付けるのも、アプリケーションの仕事です。`load` は `File`、文字列、
独自の形式の文書、GeoJSON (FeatureCollection、Feature、geometry)
を受け取ります。`options.mode` で、文書を置き換える (`replace`。
独自の形式の既定) か、足す (`merge`。GeoJSON の既定) かを選び
ます。

GeoJSON の書き出しは `properties` を持っているとおりに書くので、
ライブラリーの値は `maplibre-gl-draw:` の前置きの付いた鍵に出ます。
利用者の属性だけが欲しい読み手は、`isDrawProperty(key)` が true の
鍵を除いてください。

### イベント

<!-- docs-check: skip -->

```ts
// 1.0
draw.on('draw.feature.create', ({ feature }) => console.log(feature.id));
draw.on('draw.features.change', () => save());
```

<!-- docs-check:
declare function save(): void;
-->

```ts
// 3.0
draw.on('feature.created', ({ feature, source }) => {
  console.log(feature.id, source);
});
const stop = draw.on('document.changed', () => save());
```

`on` は購読を解く関数を返し、`once` は 1 回だけ購読します。
`document.changed` はレイヤー、グループ、メタデータの変化も運び
ます。いくつかの書き込みを 1 つの変化にするには、`transact` で
包みます。

```ts
draw.transact(
  () => {
    draw.features.update(featureId, { visible: false });
    draw.layers.update(layerId, { opacity: 0.5 });
  },
  { source: 'toolbar' },
);
```

`draw.geometry.applied` は無くなりました。`features.union` などの
操作は結果を返します。

### 設定

<!-- docs-check: skip -->

```ts
// 1.0
const draw = createMapLibreGLDraw(map, {
  snap: { enabled: true },
  trace: { enabled: false },
  pixelRatio: 2,
});
draw.snapping.setEnabled(false);
draw.setRenderScale(0.5);
```

```ts
// 3.0
const draw = createDraw(map, {
  snapping: { enabled: true },
  tracing: { enabled: false },
  rendering: { pixelRatio: 2 },
  style: { polygon: { fillColor: '#3b82f6', fillOpacity: 0.3 } },
});
draw.options.update({ snapping: { enabled: false } });
draw.options.update({ rendering: { renderScale: 0.5 } });
```

`defaultMode`、`store`、`initDefaultLayer`、`generateId`、`acceptsId`
以外の設定は、実行中に `draw.options` で変えられます。既定の見た目の鍵は `point`、
`line`、`polygon`、`circle`、`image` で、中身は `FeatureStyle` の鍵です。
色はすべて CSS の色の文字列です。描いている途中の形の見た目は
`previewStyle` (1.0 の `style.tentative`)、範囲選択の枠の見た目は
`selectionStyle.boxSelection` (1.0 の
`renderingStyle.boxSelectionStyle`) です。

### データセット

<!-- docs-check: skip -->

```ts
// 1.0
const places = draw.addDataset({ id: 'places', features });
places.on('click', ({ feature }) => console.log(feature.properties));
```

<!-- docs-check:
declare const rows: import('@sakuzu/maplibre-gl-draw').DatasetRow[];
-->

```ts
// 3.0
const places = draw.datasets.add({ id: 'places', rows });
places.on('clicked', ({ row }) => console.log(row.properties));
```

データセットは、`rows` に GeoJSON の Feature を、`table` に表を、
または `provider` を受け取ります。メンバーは行の語で呼びます。
`setRows`、`setTable`、`getRow`、`listRows`、`getSelectedRowIds`
などです。外すのは `draw.datasets.remove(id)` です。大きな表を
Worker で読むための入口 `@sakuzu/maplibre-gl-draw/columnar` は
`@sakuzu/maplibre-gl-draw/table` になりました。

<!-- docs-check:
declare const features: import('geojson').Feature[];
-->

```ts
import { prepareTable, tableFromFeatures } from '@sakuzu/maplibre-gl-draw/table';

const prepared = prepareTable(tableFromFeatures(features));
draw.datasets.add({ id: 'parcels', table: prepared });
```

### 図形の計算

`@sakuzu/maplibre-gl-draw/geometry` は GeoJSON を受け取って
GeoJSON を返し、Turf と同じ名前を使い、メートルで測ります。

<!-- docs-check: skip -->

```ts
// 1.0
import {
  haversineDistanceMeters,
  sphericalArea,
  unionAll,
} from '@sakuzu/maplibre-gl-draw/geometry';
```

```ts
// 3.0
import { area, distance, union } from '@sakuzu/maplibre-gl-draw/geometry';

const meters = distance([139.7, 35.6], [139.8, 35.7]);
const polygons = draw.document
  .toGeoJSON()
  .features.flatMap((f) => (f.geometry?.type === 'Polygon' ? [f.geometry] : []));
const merged = union(polygons);
if (merged) console.log(area(merged), 'm²');
```

1.0 で 2 引数の形と `All` の形があった関数は、今は配列を受け
取る 1 つの関数です (`union`、`intersection`、`difference`)。
`generateCirclePolygon` は `circle` になり、main の入口からは出し
ません。`EARTH_RADIUS_METERS` は 6371008.8 なので、長さと面積は
1.0 とわずかに違います。

文書を変える操作は `features` のメソッドです。
`features.union(ids)`、`features.difference(id, ids)`、
`features.intersection(ids)`、`features.split(id, lineId)`、
`features.buffer(ids, { distanceMeters })` です。ID を受け取り
(選択に対して行うときは `draw.selection.get().ids.toArray()` を
渡します)、
できた地物を返します。

## 拡張の移行

### プラグイン

<!-- docs-check: skip -->

```ts
// 1.0
const plugin: Plugin = {
  name: 'logger',
  onInstall(ctx) {
    ctx.on('feature.create', ({ feature }) => console.log(feature.id));
  },
  hooks: {
    'drag:end': ({ featureIds }) => console.log(featureIds),
  },
  onKeyDown(event) {
    return event.key === 'l';
  },
};
draw.addPlugin(plugin);
```

```ts
// 3.0
import type { Plugin } from '@sakuzu/maplibre-gl-draw';

const logger: Plugin = {
  name: 'logger',
  onAdd(ctx) {
    ctx.on('feature.created', ({ feature }) => console.log(feature.id));
    ctx.on('drag.ended', ({ featureIds }) => console.log(featureIds.toArray()));
  },
  input: {
    onKeyDown: (event) => event.key === 'l',
  },
};
const removeLogger = draw.extensions.plugins.add(logger);
```

- `onInstall` と `onUninstall` は `onAdd` と `onRemove` になり
  ます
- `hooks` はイベントになります。`ctx.on` は `DrawEvents` の名前を
  受け取り、購読はプラグインを外すと解けます。`drag:start` と
  `drag:end` は `drag.started` と `drag.ended` です
- 入力の受け手は `input` に移ります (`onKeyDown`、`onPointerMove`、
  `onDrag`、`onPointerLeave`)。true を返すと入力を食べます
- `filterSelection`、`onFeatureClick`、`onFeatureDoubleClick`、
  `onFeatureCreated` と、独占の操作 (`isInteracting`、
  `finishInteraction`、`cancelInteraction`、
  `getInteractionContainer`) は `interaction` に移り、
  `filterSelection`、`onFeatureClick`、`onFeatureDoubleClick`、
  `onDrawCommit`、`isBusy`、`finish`、`cancel`、`getContainer` になり
  ます。クリックの受け手は `Feature` とイベントを受け取ります
- `Plugin.modes` は無くなります。モードは
  `ctx.extensions.modes.add` で足します
- プラグインどうしは `api` で話し、`api` は
  `draw.extensions.plugins.getApi(name)` で得ます。`emit` は無く
  なります

### 窓口

拡張は、種類ごとに 1 つの窓口 (context) を受け取ります。共通の
部分が `ExtensionContext` です。

- `draw` は公開 API のすべてです。文書の読み書きはここで行います。
  `ctx.updateFeature` は `ctx.draw.features.update` に、
  `ctx.batch` と書き込みごとの `source` の引数は
  `ctx.draw.transact(fn, { source })` になります
- `store` は、読み取りと購読のための、インスタンスの `Store` です
- `on`、`off`、`once` の購読は、拡張を外すと解けます
- `terrain` は `project`、`getElevationMeters`、`getOpacity`、
  `getRevision` を持ちます (1.0 の `projectAnchor`、
  `anchorElevationMeters`、`getAnchorElevationGeneration`)
- `names` の `next(type)` が自動の名前を返します
- `screen` は `project`、`unproject`、`getBounds(feature)`、
  `getOutline(feature)`、`zoom`、`pixelRatio` を持ちます (`getBounds`
  が `computeBoundingBox` の代わりです)
- `invalidate({ type, ids })` で描き直させます
  (`invalidateFeatures` の代わりです)
- `drawing` は `draw.drawing` と同じもので、描いている途中の形の頂点の
  ための `undoVertex()`、`redoVertex()`、`isDrawing()` を持ちます
  (1.0 の `PluginContext` の `undoVertex` と `redoVertex` の代わり
  です)。`cancel()` はその形を取り消し、`addVertex`、`moveTo`、
  `finish`、`isActive` はその形をコードから動かします

`PluginContext` には、さらに `extensions` (`draw.extensions` と同じ
コレクション) があります。プラグインがここで足したものは、プラグイン
を外すと一緒に外れます。

### モード、地物の型、重ね描き、提供者

どの種類も `draw.extensions.<種類>.add` (プラグインの中では
`ctx.extensions`) で足し、返る関数で外します。

| 1.0 | 3.0 |
| --- | --- |
| `registerMode(name, factory)` | `extensions.modes.add(name, factory)` |
| `registerFeatureHandler` | `extensions.featureTypes.add` |
| `addOverlayRenderer` | `extensions.overlays.add` |
| `snapping.register` | `extensions.snapProviders.add` |
| `registerAuxiliaryHandleProvider` | `extensions.handleProviders.add` |
| `registerFeatureCompanionProvider` | `extensions.companionProviders.add` |

モードを作る関数は `ModeContext` を受け取り、ハンドラーは
`onStart` と `onStop` の代わりに `onEnter` と `onExit` を持ちます。
ポインターの入力は `DrawPointerEvent` (`point`、`lngLat`、
`snapped`、`modifiers`、`pointerType`、`original`) として
`onPointerDown`、`onPointerMove`、`onPointerUp`、`onClick`、
`onDoubleClick`、`onDragStart`、`onDrag`、`onDragEnd`、
`onDragCancel` に届き、キーは `DrawKeyEvent` として届きます。どの拡張の
窓口も、モードのものもプラグインのものも、当たり判定の部品の代わりに
`hitTest(point)` と `snap(point)` を渡します。モードの窓口は、さらに
`commitFeature(input)` を渡します。`commitFeature` は、新しい
地物の ID、レイヤー、自動の名前、基準のズームを、組み込みのモードと
同じ規則で決めます。描いている途中の形は `preview.set` で見せ、
カーソルは `cursor.set` で変え、なぞる対象のデータセットの行は
`listTraceRows(bbox)` で得ます (`getDatasetTraceFeatures` の代わり
です)。ハンドラーでは、`writesFeatures` が `writes` に、
`getSnapPreference` と `isSnapEnabledFor` が 1 つの
`snapPreference` に、`undoVertex` と `redoVertex` が
`onUndoVertex` と `onRedoVertex` になります。

<!-- docs-check: skip -->

```ts
// 1.0
draw.registerMode('draw_marker', () => ({
  modeName: 'draw_marker',
  onStart(context) {},
  onClick(event) {
    context.store.createFeature({ /* ... */ });
  },
}));
```

```ts
// 3.0
import type { ModeFactory } from '@sakuzu/maplibre-gl-draw';

const drawMarker: ModeFactory = (ctx) => ({
  onClick(event) {
    ctx.commitFeature({
      type: 'Point',
      geometry: { type: 'Point', coordinates: event.snapped.lngLat },
    });
    return true;
  },
});
draw.extensions.modes.add('draw_marker', drawMarker);
```

独自の地物の型は `FeatureTypeDefinition` です。`type`、持つ
geometry の種類 `geometry`、描き方 `renderer` と、任意の
`hitTest`、`boxSelect`、`getBounds`、`getOutline`、`getBBox`、
`listHandles`、`onHandleDrag`、`listSnapCandidates` を持ちます。自分の
型のハンドルやスナップの候補はここに書きます。`HandleProvider` や `SnapProvider` は、自分のもので
ない型に足すときに使います。`onHandleDrag` と
`HandleProvider.onDrag` は `FeaturePatch` を返します。
`candidateReachPx` は `hitPaddingPx` になり、`resizeStrategy` は
無くなりました。大きさの変え方は `listHandles` と `onHandleDrag` で
書きます。`HandleProvider` は、地物に付かないハンドルを
`listGlobalHandles` (`getGlobalHandles` の代わり) で出します。ドラッグの
始まりと終わりは `onDragStart` と `onDragEnd` で受けます
(`onHandleDragStart` と `onHandleDragEnd` の代わり)。定義にも同じ
ための `onHandleDragStart` と `onHandleDragEnd` があります。
`CompanionProvider` は `has` をそのまま持ち、クリックを `onClick`
(`onCompanionClick` の代わり) で受けます。

### RenderContext

描画器は、`CustomRendererDrawContext` の代わりに `RenderContext`
を 1 つ受け取ります。`onAdd` と `onRemove` は、MapLibre の
カスタムレイヤーと同じ順の `(map, gl)` を受け取ります。

| `CustomRendererDrawContext` | `RenderContext` |
| --- | --- |
| `shaderData` | `shader` |
| `mainMatrixArray` | `projection` |
| `centerLngLat` | `offset` (計算済み) |
| `sdfLineRenderer` | `line` |
| `fillShaderManager` | `fill` |
| `pointShapeRenderer` | `point` |
| `terrain`、`opacity`、`pixelRatio` | 同じ名前 |

重ね描きは `draw(ctx)` で描き (`ctx.projection` と `ctx.zoom` を
使います)、レイヤーの間には `drawForLayer(layerId, ctx)` で、
頂点の段には `drawVertices(ctx)` で描きます。重ね描きどうしの順は
`order` で決めます。`offset` は計算済みで届くので、`calculateOffsetUniforms` を
呼ぶ必要はありません。共有の描画器は `draw(geometry, style,
options)` で描きます。

### webgl の入口

独自のシェーダーを書くための部品は、main の入口から
`@sakuzu/maplibre-gl-draw/webgl` に移ります。`OFFSET_MODE_GLSL`、
`ProjectionUniformManager`、`createProgram`、
`applyDrawBlendState`、`QuadShader` などです。この入口は小さい版
でも変わることがあります。main の入口は semver に従います。
`getStrokeDashPattern` と `getTerrainTessellationStep` は、そこでは
`dashPattern` と `terrainTessellationStep` です。`RenderContext`
の欄の型である `ShaderData` と `OffsetUniforms` は main の入口に
残ります。地形の上に描く部品は、地形の状態 (`FrameDrawContext.terrain`)
の代わりに、描画の呼び出しの `RenderContext` (かその `terrain`) を
受け取ります。`setTerrain(ctx)`、`terrainTessellationStep(ctx)`、
`drawQuadSurfaceOnTerrain(ctx, ...)` と書き、
`ProjectionUniformManager` と `QuadShader` は地形を渡さずに作ります。
`TerrainContext` と `TerrainRenderState` は出さなくなりました。1.0 が出していた
純粋な計算 (向きのある矩形、ピクセルと度の換算、コントラストの色)
は出さなくなりました。必要なら手元に写してください。

### Store

Store を差し替えるときは、これまでどおり `options.store` に渡しますが、
約束は新しい物です。Store は地物を列の形の行で持ち、この端末の状態と
入力の状態は持ちません。[3.0 のストア](#30-のストア) のとおり、組み込みの
Store を包んで作ってください。

## すべての対応

変更履歴の [移行の表](../../CHANGELOG.md#migration-table) は、
1.0 のすべての名前を 2.0 に対応させています。インスタンスの
メソッド、イベント、設定、モデル、拡張、main の入口の記号、
`/geometry`、`/table` の表があります。

## 2.0 から 2.1 へ

変えるところはありません。2.1 ではイベント `options.changed` と
`Dataset.getStyleRule()` と標準の UI のパッケージ
`@sakuzu/maplibre-gl-draw-ui` が加わり、差分の `map.setStyle` の後の
レイヤーの順が直りました (描画は新しいスタイルの上に残ります。文書に
書いてあったとおりの振る舞いです)。回避のために `{ diff: false }` で
`setStyle` を呼んでいたアプリは、そのままでも外しても構いません。

## mapbox-gl-draw や terra-draw から

モード、地物の store、イベント、独自のモードといった考え方は、
そのまま引き継げます。組み込みのツールバーは無いので、自分の UI
から `setMode` を呼びます。イベントは draw のインスタンスで購読し、
API で行った書き込みでも発火します。

| mapbox-gl-draw | このライブラリー |
| --- | --- |
| `new MapboxDraw()`, `map.addControl(draw)` | `createDraw(map)` |
| `changeMode('simple_select')` | `setMode('select')` |
| `changeMode('direct_select', ...)` | `setMode('select')` |
| `changeMode('draw_line_string')` | `setMode('drawLine')` |
| `add(featureCollection)` | `document.load(featureCollection)` |
| `get(id)` | `features.get(id)` |
| `getAll()` | `document.toGeoJSON()` |
| `getSelectedIds()` | `selection.get().ids.toArray()` |
| `delete(ids)` | `features.deleteMany(ids)` |
| `trash()` | `selection.delete()` |
| `setFeatureProperty(id, key, value)` | `features.update(id, patch)` |
| `draw.create`, `draw.update` | `feature.created`, `feature.updated` |
| `draw.delete` | `feature.deleted` |
| `draw.selectionchange` | `selection.changed` |
| `draw.modechange` | `mode.changed` |

| terra-draw | このライブラリー |
| --- | --- |
| `new TerraDraw({ adapter, modes })` | `createDraw(map)` |
| `setMode('linestring')` | `setMode('drawLine')` |
| `getSnapshot()` | `document.toGeoJSON()` |
| `addFeatures(features)` | `document.load(featureCollection)` |
| `removeFeatures(ids)` | `features.deleteMany(ids)` |
| `clear()` | すべての ID で `features.deleteMany(ids)` |
| `selectFeature(id)` | `selection.set('feature', [id])` |
| `on('change', ...)` | `on('document.changed', ...)` |

選択モードは `simple_select` と `direct_select` の両方の役目を
果たします。選んだ地物の頂点は、選択モードのままドラッグできます。
地物に `mode` のプロパティーは要らず、地物の型が決めます。組み込みの
取り消しはありません。`draw.document.subscribe` が変更ごとに前の状態を
届け、`features.restore` がそれを書き戻します
([保存と読み込み](save-load.ja.md) を参照)。
