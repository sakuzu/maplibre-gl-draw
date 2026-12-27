# 保存と読み込み

描いたものは 1 つの文書です。文書は地物、レイヤー、グループ、埋め込んだ
ファイル、メタデータでできています。この手引きでは、文書を GeoJSON か
ライブラリー独自の形式で書き出すこと、読み込み、読み込みで除かれる
もの、画像、変更のたびの保存、自前のストアでの保持、変更に入っている
ものを説明します。

## 最小のコード

```ts
// 保存: 文書全体をライブラリーの形式で
localStorage.setItem('drawing', JSON.stringify(draw.document.toJSON()));

// 復元: ライブラリーの文書は地図の上のものを置き換える
const saved = localStorage.getItem('drawing');
if (saved) await draw.document.load(saved);
```

## 2 つの形式

| 形式 | 書き出すメソッド | `load` の既定の動作 |
| --- | --- | --- |
| 独自の形式 | `document.toJSON()` | 文書を置き換えます |
| GeoJSON | `document.toGeoJSON()` | 地物を追加します |

独自の形式は文書の全体を持ちます。レイヤーとその順序、グループ、地物、
ファイル、メタデータです。GeoJSON は地物の `FeatureCollection` を 1 つ
持ちます。

描いたものを、レイヤー、グループ、並び、スタイル、画像ごとそのまま保存
して復元するには独自の形式を使います。ほかのツールと地物をやり取り
するには GeoJSON を使います。どちらの形式も
[データ形式のリファレンス](../reference/data-format.md) で定めています。

地物は GeoJSON を持っています。`geometry` は GeoJSON の形状で、
`properties` は GeoJSON のプロパティーです。ライブラリーが地物に持たせる
値 (基準のズーム、円の半径、画像の大きさ) は、`properties` の中の
`maplibre-gl-draw:` で始まるキーに入っています。それ以外のキーは
あなたの属性です。どちらの形式も `properties` をそのまま書き出します。

## 文書の書き出し

`toJSON()` は文書をオブジェクト (`DrawDocument`) で返し、
`toGeoJSON()` は GeoJSON の `FeatureCollection` を返します。
`JSON.stringify` でテキストにし、ファイル名はアプリケーションで
付けてください。

```ts
const geojson = draw.document.toGeoJSON();
const title = draw.metadata.get().title || 'drawing';
const blob = new Blob([JSON.stringify(geojson)], {
  type: 'application/geo+json',
});

const link = document.createElement('a');
link.href = URL.createObjectURL(blob);
link.download = `${title}.geojson`;
link.click();
URL.revokeObjectURL(link.href);
```

- 独自の形式の文書には、形式の版 `4.1.0` が入ります
- GeoJSON は RFC 7946 に従います。リングは右手の法則に従い、位置は
  小数 7 桁に丸め、`FeatureCollection` には `bbox` が付きます
- GeoJSON に置き場所のある高さは、WGS 84 の楕円体からの高さ (`axes.z` が
  `OGC:CRS84h`) だけです。ほかの高さ、m の値、軸の名前は、接頭辞の付いた
  プロパティーとして書き出します。そのファイルを読み戻すと元に戻りますが、
  ほかのソフトは読みません。ほかのソフトに渡すファイルなら、利用者に
  知らせてください
  ([Heights and measures in GeoJSON](../reference/data-format.md#heights-and-measures-in-geojson))
- 非表示の地物も、プロパティーに `visible: false` を残して
  書き出します。そのため、書き出して読み戻しても非表示のままです
- GeoJSON に置き場所の無い地物の項目 (レイヤー、グループ、スタイル、
  ロック、`Circle` のような型) は、接頭辞 `maplibre-gl-draw:` を付けた
  プロパティーとして書き出します。そのファイルを読み戻すと元に戻ります
- 画像はデータ URL として埋め込むので、ファイル単体で完結します
- 題名と説明は `draw.metadata.update({ title })` で設定します

自分の属性だけが欲しい読み手は、ライブラリーのキーを除きます。

```ts
import { isDrawProperty } from '@sakuzu/maplibre-gl-draw';

const rows = draw.document.toGeoJSON().features.map((f) =>
  Object.fromEntries(
    Object.entries(f.properties ?? {}).filter(([key]) => !isDrawProperty(key)),
  ),
);
```

描画に無い地物や、一部の地物だけを書き出すときは、それらを
`featuresToGeoJSON(features, { getFile })` に渡します。渡した順に、
`toGeoJSON()` と同じ規則で書き出します。地物 1 つなら
`featureToGeoJSON` を使います。`getFile` は ID から画像のファイルを
引く関数で、たとえば `(id) => store.getFile(id)` です。渡さないと、
画像は画素を持たずに書き出されます。

### 大きな文書

`toJSON()` と `toGeoJSON()` は文書全体を一度に作ります。地物が 10 万
あると、それらとテキストを作る間、ページが止まります。
`draw.document.stringify(format)` は、同じテキストを部分ごとに書き、
部分と部分の間でページが描画と入力を受けられるように間を空けます。
部分をつないだものは、`JSON.stringify(draw.document.toJSON())`
(`native`) か `JSON.stringify(draw.document.toGeoJSON())` (`geojson`)
のテキストです。

```ts
const parts: string[] = [];
for await (const part of draw.document.stringify('geojson')) {
  parts.push(part);
}
const blob = new Blob(parts, { type: 'application/geo+json' });
```

- 1 つの部分には `featuresPerPart` 個の地物が入ります。省くと 1,000
  です (`stringify('native', { featuresPerPart: 500 })`)。部分の大きさは
  時間ではなく地物の数で決まるので、頂点の多い地物や画像が多いときは、
  小さな数を渡してください
- 形式が `native` と `geojson` のどちらでもないときと、
  `featuresPerPart` が 1 以上の整数でないときは、`stringify` を呼んだ
  時にコード `invalidInput` の `DrawError` を投げます
- 途中で止めるときは、イテレーターの `return()` を呼びます (`for await` から
  `break` で抜けると呼ばれます)
- 部分の間の空け方は、まとめての編集と同じです。そのため、表に出て
  いないタブでは、ブラウザーがタイマーを遅らせるので、書き出しに時間が
  かかります

書き出す間に、文書が変わることがあります。`stringify` が始まるのは、
呼んだ時ではなく、最初の部分を求めた時です。その間に変えたものは
テキストに入ります。`stringify` は、始めた時にある地物を、その時の順に、
その地物の部分を書く時の値で書きます。それより前に消された地物は
書かず、後から作られた地物も書きません。`native` では、レイヤーと
重ね順とグループは、始めた時の値で書きます。始めた後に作られた
レイヤーかグループに移った地物と、グループが別のレイヤーに移った地物は、
書くと読み込みがファイル全体を断るので、`stringify` はそこで止まります。
イテレーターはコード `invalidState` の `DrawError` で失敗します。それまでに
書いた部分は使わないでください。`geojson` の `bbox` は、地物を最初に
読んだ時の値です。

ファイルが文書の 1 つの時点を持つ必要があるときは、書き込みの途中の
ものを待ち、書き出す間は文書を読み取り専用にします。

<!-- docs-check:
declare function save(parts: string[]): void;
-->

```ts
await draw.waitForWrites();
draw.setReadOnly(true);
try {
  const parts: string[] = [];
  for await (const part of draw.document.stringify('native')) {
    parts.push(part);
  }
  save(parts);
} finally {
  draw.setReadOnly(false);
}
```

## 読み込み

`draw.document.load(source, options?)` は、`File` か `Blob`、JSON の
文字列、ライブラリーの文書、GeoJSON (`FeatureCollection`、`Feature`、
形状) を受け取ります。返すのは `LoadResult` の Promise で、文書が
読み取り専用のときは `null` の Promise です。

```ts
const input = document.querySelector<HTMLInputElement>('#file');
input?.addEventListener('change', async () => {
  const file = input.files?.[0];
  if (!file) return;
  try {
    const result = await draw.document.load(file);
    if (!result) return; // 読み取り専用
    console.log(result.format, result.featureIds.count(), result.replaced);
    for (const { index, reason } of result.skipped ?? []) {
      console.warn(`feature ${index} left out: ${reason}`);
    }
  } catch (error) {
    console.error('not loaded', error); // 文書は変わらない
  }
});
```

- 形式は中身から判断します。ライブラリーの文書、GeoJSON、画像ファイル
  (後述) のどれでもなければ、コード `unsupportedFormat` の
  `DrawError` で失敗します
- `mode` で、文書を置き換える (`replace`。ライブラリーの文書の既定) か
  追加する (`merge`。GeoJSON の既定) かを選びます。ライブラリーの文書は
  置き換えしかできません。`replace` を指定した GeoJSON は、地物と
  グループを置き換え、レイヤーとその重ね順、メタデータ、ファイルは
  残します ([置き換え](#置き換え))
- データは文書を変える前に全体を読んで検証するので、失敗した読み込み
  では、描いたものはそのまま残ります
- 検証を終えた読み込みは、形式にかかわらず、出どころ `load` の 1 つの
  まとめての編集として書きます。1 つの操作で、地物が多ければ部分に
  分けて書くので、ページは応答を続けます
  ([読み込みが書く間](#読み込みが書く間))
- ライブラリーの文書は、どこかの形が不正なとき、存在しないものを参照
  しているとき、ライブラリーが読めない major の版のときは、全体を
  受け付けず、コード `invalidInput` で失敗します。前の major の版の
  文書は、読み込むときに新しい版に直します
- 形状が使えない GeoJSON の地物 (形状が無い、対応していない、
  有限でない数を含む、位置が 1 つだけの線、閉じていないリングなど) は
  除かれ、その番号と理由が `skipped` に載ります。残りは読み込みます
- 型や形の合わないスタイルの値 (CSS の色ではない色、0 から 1 の範囲外の
  不透明度) は捨て、地物は残します。レイヤーの規則は、使える部分を
  残します
- 埋め込まれた画像が、宣言した型の PNG、JPEG、WebP、GIF のデータ URL
  でないとき、または画素をデコードできないときは、読み込み全体を
  `invalidInput` で受け付けません。縮小が必要な画像を、ブラウザーが
  それらの型で書き出せないときは、画像ファイルと同じく
  `unsupportedFormat` で受け付けません
- ID がすでに使われている GeoJSON の地物には新しい ID を振り
  ます。そのため、`toGeoJSON()` で書き出したファイルを同じ描画に
  読み戻せます
- GeoJSON の地物は、`options.layerId` を指定すればそのレイヤーに、
  無ければ `maplibre-gl-draw:layerId` のレイヤーがあればそのレイヤーに、
  それも無ければアクティブなレイヤーに入ります
- `options.layer` (`LayerInput`) を指定すると、読み込みの最初の部分で
  レイヤーを作り、すべての地物をそこに入れます。その ID は
  `LoadResult.layerId` に載ります。`layerId` と一緒には指定できません
  (`invalidInput`)
- `options.group` (`featureIds` の無い `GroupInput`) を指定すると、
  読んだ地物をすべて 1 つの新しいグループに入れます。グループは
  読み込みの最初の部分で空のまま作り、地物はその中に書きます。このとき地物はすべて
  1 つのレイヤー (`layer` か `layerId` のレイヤー、無ければアクティブな
  レイヤー) に入り、GeoJSON の地物が指すグループには入りません。その ID
  は `LoadResult.groupId` に載ります。何も読まなければグループは作り
  ません。ライブラリーの文書は自分のレイヤーとグループを持つので、
  `layer` も `group` も受け付けません
- Multi の形状は Multi の地物のまま保ちます。`flattenMulti: true`
  を指定すると単一の地物に分けます。`GeometryCollection` は、
  形状の型ごとに多くても 1 つの Multi の地物にまとめます
- 高さと m の値は残します。GeoJSON の 3 つ目の値は高さ、4 つ目の値は m と
  して読みます。何の値かはファイルに書かれていないので、地物の `axes` での
  名前は `unknown` になります。このライブラリーが書いた GeoJSON なら、
  元の名前に戻ります
- `valuesLeftOutCount` は、5 つ目の値など、位置の値の一部を落とした地物の
  数です。0 でなければ利用者に知らせてください

何かを読んだ読み込みは、追加した地物ごとに、その地物を書いた部分で
`feature.created` を出し、最後の部分を書いた後に、同じ結果を載せて
`document.loaded` を出します。読み込み 1 回ごとに反応するには、
`document.loaded` を受けてください ([イベント](../reference/events.md))。

### 読み込みが書く間

地物の多い読み込みは、部分に分けて書き、部分と部分の間でページが描画と
入力を受けられるように間を空けます。どの部分も、読み込みの
`operationId` を持つ `document.changed` になり、最後の部分だけが
`hasMoreParts` を持ちません。部分は次の順に書きます。

1. 最初の部分。`mode: 'replace'` なら、文書を空にし、置き換えで残す
   ものを書き直します。続いて、ライブラリーの文書のレイヤーと重ね順と
   メタデータ、`options.layer` のレイヤー、`options.group` のグループを
   書きます
2. ソースごとに、ソースの順に、ファイル、グループ、地物を書きます

読み込みと、インスタンスのほかのまとめての編集は、呼んだ順に 1 つずつ
書きます。読み込みは、ソースを読んで検証する間もこの列で待ち、後から
呼んだまとめての編集は、読み込みを書き終えるまで待ちます。
`draw.waitForWrites()` は、検証の途中の読み込みも待ちます。
`draw.transact` の中で呼んだ読み込みは、そのトランザクションには
入りません。先にソースを読むので、別の操作として書きます。

読み込みは、渡されたオブジェクト (ライブラリーの文書や GeoJSON) を、
間を空けながら検証の間に読みます。Promise が決まるまで、そのオブジェクトを
変えないでください。それより前に変えた値は、読まれるかどうか決まりません。

部分と部分の間には、ほかの書き込みが入ることがあります。利用者の編集、
拡張の書き込み、インスタンスの外から Store に書いた変更などです。
読み込みは、部分ごとに、その時の文書に対して書きます。

- 地物の部分を書く前にその地物のレイヤーが消されていたら、その地物は
  書きません。理由 `layer deleted before write` を付けて `skipped` に
  載せ、読み込みは続けます
- ほかの操作が文書を丸ごと替えたとき (置き換えの読み込みや、ほかから
  文書を受け取った Store)、書き始めた読み込みはそこで終わります。書いて
  いない地物は、理由 `document replaced before write` を付けて `skipped`
  に載せます
- 文書が読み取り専用になって止まった読み込みは、書いた部分を残し、
  `stopped: true` を返します

これらの場合でも Promise は失敗しません。すべての地物が届く必要がある
ときは、読み込みの後に `skipped` を見てください。`skipped` には、形状の
ために除いた地物も、別の理由で載ります。

結果の `featureIds` は `IdSet` です。`count()`、`has()`、`iterate()`、
`toArray()` で読みます。`toArray()` は 10,000 を超える ID で
`tooManyItems` を投げるので、大きな読み込みの ID は `iterate()` で
読んでください。

<!-- docs-check:
declare const file: File;
-->

```ts
const result = await draw.document.load(file);
for (const id of result?.featureIds.iterate() ?? []) {
  console.log(id);
}
```

### 置き換え

置き換えは、最初の部分で文書を空にします。その変更は `reset: true` を
持ちます。置き換えで残すものは、同じ部分で、同じ ID と値で書き直す
ので、リスナーには、更新ではなく、削除されてから作られたものとして
届きます。

- ライブラリーの文書では、文書はファイルのとおりになります。
  メタデータもファイルのとおりで、ファイルに無いメタデータの key は
  読み込みの後に残りません。`default-layer` は、ファイルに無ければ
  残します。ファイルの地物は残した `default-layer` を名指せます。
  そのレイヤーの位置の値が 3 つ以上のときは、それを名指す位置を持つ
  地物があると、読み込みを `invalidInput` で受け付けません
- GeoJSON と画像は、地物とグループを置き換えます。レイヤー、その
  重ね順、メタデータ、ファイルは残し、同じ ID で削除されてから作られた
  ものとして届きます

置き換えの部分を書く間、まだ書き直されていない選んだ地物は、選ばれた
ままです。`draw.selection.get().ids` はその ID を数え、`has` で持つと
答えますが、その ID の `draw.features.get` は `undefined` を返し、
その ID を `selection.set` や `add` に渡すと `notFound` を投げます。
置き換えが終わると、選択は書き直された地物を残し、それ以外を外します。
編集中の地物と非表示の地物も同じです。

### 複数のソースをまとめて読む

`draw.document.loadMany(items)` は、すべてのソースを先に読み、それから
全部を 1 つのまとめての編集で書きます。そのため、複数のファイルの
取り込みが、1 つの `operationId` を持つ 1 つの操作になります。部分に
分かれても、取り消すのも送るのも 1 つの操作として扱えます。項目は
順に、`load` と同じように書きます。

```ts
declare const files: File[];

const results = await draw.document.loadMany(
  files.map((file) => ({ source: file, options: { mode: 'merge' as const } })),
);
console.log(results?.length); // 読み取り専用のあいだは null
```

読めないソースが 1 つでもあれば、その `DrawError` で失敗し、何も書き
ません。`document.loaded` は項目ごとに届きます。

項目のオプションに `layer` と `group` を指定すれば、ファイルごとに
レイヤーを 1 つ、フォルダーにグループを 1 つ作る取り込みも 1 つの
操作のままです。どの項目の新しいレイヤーとグループも最初の部分で届き、
地物はその後に届きます。

```ts
declare const folder: { name: string; files: File[] };

const results = await draw.document.loadMany(
  folder.files.map((file) => ({
    source: file,
    options: { layer: { name: file.name }, group: { name: folder.name } },
  })),
);
for (const result of results ?? []) console.log(result.layerId, result.groupId);
```

項目の `layerId` には、前の項目が `layer` で作るレイヤーも指定できます。
1 回の取り込みの複数のファイルで新しいレイヤーを 1 つ共有し、ある
ファイルの地物をそのレイヤーのグループにまとめることも、同じ
操作のままできます。

```ts
declare const files: File[];

await draw.document.loadMany([
  { source: files[0], options: { layer: { id: 'survey', name: 'Survey' } } },
  {
    source: files[1],
    options: { layerId: 'survey', group: { name: 'second file' } },
  },
]);
```

### 書き込まずに読む

`parseGeoJSON(input, options?)` と `parseNative(input, options?)` は、
読み込みと同じようにソースを読み、何も書き込みません。描画は要らず、
`ParsedDocument` (地物、グループ、ファイル、レイヤー、除いた地物) を
返します。アプリケーションは、それを好きな場所に書き込めます。分けて
書く、別のストアに書く、置き場所を決めてから書く、といった使い方です。
`featuresToGeoJSON` と対になる関数です。

```ts
import { parseGeoJSON } from '@sakuzu/maplibre-gl-draw';
import type { Store } from '@sakuzu/maplibre-gl-draw/store';

declare const geojson: GeoJSON.FeatureCollection;
declare const store: Store; // createDraw に渡した Store。ファイルはここに置く

const target = draw.layers.getActive()?.id;
const parsed = await parseGeoJSON(geojson, { layerId: target });
for (const { index, reason, detail } of parsed.skipped) {
  console.warn(`feature ${index} left out (${reason}): ${detail}`);
}
draw.transact(() => {
  for (const file of parsed.files) store.createFile(file);
  // 先に地物を作り、それを入れるグループを後に作る。地物の API は位置の無い地物
  // (geometry が null) を作らないので、ここでは除く
  draw.features.createMany(
    parsed.features.flatMap(({ groupId: _, geometry, ...rest }) =>
      geometry ? [{ ...rest, geometry }] : [],
    ),
  );
  draw.groups.createMany(parsed.groups);
});
```

- 地物、グループ、レイヤー、ファイルには、すべて新しい ID を振ります。
  入力の ID は残しません。それらの間の参照 (地物のグループ、グループの
  メンバー、Image のファイル) は新しい ID を指します
- ライブラリーが知らない参照は、そのまま残します。アプリケーションや
  拡張が `properties` に持つ、ほかの地物の ID などです。`idMap` は、
  入力の ID ごとの新しい ID を、種類 (`features`、`groups`、`files`、
  `layers`) ごとに持ちます。これで参照を付け替えます。読まなかった ID
  は載りません
- `layerId` を指定すると、すべての地物をそのレイヤーに入れます。指定
  しなければ、GeoJSON の地物の `layerId` は空になり、ライブラリーの
  文書の地物は `layers` にある自分のレイヤーの ID を持ちます。`layers`
  は文書のレイヤーを奥から並べたもので、アプリケーションが作ります
- 同じ `maplibre-gl-draw:groupId` を指す GeoJSON の地物は、1 つの新しい
  グループになります。`flattenMulti` は、読み込みと同じく Multi の形状を
  分けます
- 地物に名前は付けません。地物は入力の順に並びます
- `geometry` が `null` の GeoJSON の地物と、位置の無いライブラリーの
  文書の地物は、`geometry` を `null` にして読みます (`DocumentFeature`)。
  読み込みは、これを位置の無い行として書きます。`features.create` は
  受け付けないので、アプリケーションは Store (`/store` の `createRows`)
  で書くか、除きます
- 読み込みなら除く地物と、埋め込まれた画像を取り込めない地物は除き、
  その番号、コード (`invalidInput`。ブラウザーが書き出せない画像は
  `unsupportedFormat`)、理由を `skipped` に載せます。promise が失敗
  するのは、入力がその形式でないとき (`unsupportedFormat`) と、
  読み込みなら受け付けないライブラリーの文書のとき (`invalidInput`)
  だけです

アプリケーションは、地物を書き込む前に、自分の参照を `idMap` で
付け替えられます。次の例では、地物が `properties.target` にほかの地物の
ID を持っています。

```ts
import type { ParsedDocument } from '@sakuzu/maplibre-gl-draw';

declare const parsed: ParsedDocument;

for (const feature of parsed.features) {
  const target = feature.properties.target;
  if (typeof target === 'string') {
    feature.properties.target = parsed.idMap.features[target];
  }
}
```

### アプリケーションの ID

ライブラリーは、作るものすべてに既定で ULID を振ります。`createDraw`
のオプション `generateId` は、これを置き換えます。ID を指定せずに
描いたり作ったりした地物、グループ、レイヤー、画像のファイル、形状の
操作の結果は、ここから ID を受け取ります。ID の無い GeoJSON の地物と、
ID がすでに使われている GeoJSON の地物にも、読み込みはここから ID を
振ります。インスタンスを作るときにしか指定できません。

```ts
import { createDraw, parseGeoJSON } from '@sakuzu/maplibre-gl-draw';

declare const geojson: GeoJSON.FeatureCollection;

const generateId = () => crypto.randomUUID();
const app = createDraw(map, { generateId });
const parsed = await parseGeoJSON(geojson, { generateId });
console.log(app.features.count(), parsed.features.length);
```

この関数は、空でない文字列を返します。その文字列は文書が続く間
一意で、名付けたものを消した後も使い回してはいけません。
`features.create` の `id` のように、コードが渡した ID は、`acceptsId`
が受けるならそのまま使います。`parseGeoJSON` と `parseNative` にも
同じ関数を渡すと、文書の ID がすべて 1 か所から来ます。

オプション `acceptsId` は、その対になるものです。ライブラリーが作って
いない ID を残してよいかを決めます。何かを書く前に問われるのは、
`features.create`、`layers.create`、`groups.create` とそれぞれの
`createMany` に渡した `id`、モードが確定する形の ID、読み込みの
`layer.id` と `group.id`、読み込みが持ってくる ID (ライブラリーの形の
文書の地物、グループ、レイヤー、ファイルのすべてと、GeoJSON の地物の
すべて) です。`true` を返したときだけ受けます。受けない ID を渡した
作成は、`DrawError` (コード `invalidInput`) を投げ、何も書きません。
読み込みは、その地物、グループ、レイヤー、ファイルに `generateId` で
新しい ID を振り、それを指す参照 (地物のレイヤーとグループ、グループの
レイヤー、レイヤーの並び、グループの中の地物、重ね順、画像のファイル)
も新しい ID に替えます。プロパティーの値に書かれた ID はそのままです。
この関数が投げたときは、作成はその誤りを投げ、読み込みは
`invalidState` で断ります (投げた誤りを cause に持ちます)。どちらも
何も書きません。

```ts
import { createDraw } from '@sakuzu/maplibre-gl-draw';

/** このアプリケーションが作った ID。独自のデータベースが持つ物の代わり */
const mine = new Set<string>();
const generateId = () => {
  const id = crypto.randomUUID();
  mine.add(id);
  return id;
};
const owned = createDraw(map, { generateId, acceptsId: (id) => mine.has(id) });
console.log(owned.features.count());
```

アプリケーションがこの文書のために作った ID だけを受ける関数を渡して
ください。ほかの文書の ID のように、よそから来た ID も、自分の ID と
同じ形をしていることがあります。また、自分の `generateId` が後で
作りうる ID を今受けてはいけません。受けると、`generateId` が文書にすでにある ID を返すことが
あり、一意である約束が崩れます。`default-layer` の ID、重ね順の
レイヤーでない項目、ライブラリーが作る ID、`features.restore`、Store に
直に書いた変更は問いません。`acceptsId` が何を返しても、ライブラリーの
形の文書で置き換えるときは、今の文書の、位置の値が 3 つ以上のレイヤーと
同じ ID を持つファイルのレイヤーに新しい ID を振ります。`default-layer`
も同じで、ファイルのレイヤーが今の `default-layer` に代わります。
`layers.create` は、このインスタンスが持っていて変更が消したレイヤーの
ID を、問わずに受けます。そのレイヤーを作り直してから、
`features.restore` でその地物を戻せるようにするためです。このオプション
は、インスタンスを作るときにしか指定できません。

## 地図にドロップされたファイル

ライブラリーは、地図にドロップされたファイルを受け取りません。どの
ファイルを受け付けるか、どこに置くか、独自の形式のファイルで描いた
ものを置き換えてよいかは、アプリケーションが決めることだからです。
ドロップされたファイルを読み込むには、地図の要素 (コンテナー) で
ドロップを受け、位置を `map.unproject` で座標に直し、ファイルを 1 つずつ
`draw.document.load` に渡します。

```ts
const container = map.getContainer();

// これが無いと、ブラウザーはドロップせずにファイルを開く
container.addEventListener('dragover', (event) => event.preventDefault());

container.addEventListener('drop', async (event) => {
  event.preventDefault();
  const rect = container.getBoundingClientRect();
  const { lng, lat } = map.unproject([
    event.clientX - rect.left,
    event.clientY - rect.top,
  ]);
  for (const file of event.dataTransfer?.files ?? []) {
    try {
      // 位置は画像が使う。データのファイルは自分の位置を持っている
      await draw.document.load(file, {
        coordinate: [lng, lat],
        zoom: map.getZoom(),
        layerId: draw.layers.getActive()?.id,
      });
    } catch (error) {
      console.error(`${file.name} を読み込めませんでした`, error);
    }
  }
});
```

ほかのことは、アプリケーションがこのリスナーの中で決めます。
`draw.isReadOnly()` や `draw.isInteractionLocked()` が true の間は
ドロップを断る、独自の形式のファイルで描いたものを置き換える前に
確かめる、ファイルを自分で読んで地物をデータセットに渡す
([大量のデータを表示する](large-data.ja.md)) といったことができます。

## 画像

画像ファイルには、置く場所の指定が必要です。

<!-- docs-check:
declare const imageFile: File;
-->

```ts
await draw.document.load(imageFile, {
  coordinate: [139.767, 35.681],
  zoom: map.getZoom(),
  layerId: draw.layers.getActive()?.id,
});
```

画像は WebP に変換します。ブラウザーが WebP を作れないときは、透明な
画素が無ければ JPEG に変換し、あればブラウザーが返した形式 (PNG など)
のままにします。一辺が 4096 px を
超えると縮小して、文書のファイルとして 1 度だけ保存します。新しい `Image` の地物は、
プロパティー `maplibre-gl-draw:imageFileId` でそれを参照します。
読み込むファイルに埋め込まれた画像は、宣言した型と一致する
`data:image/(png|jpeg|webp|gif);base64,` のデータ URL だけを受け付け
ます。`drawImage` モードは `image.requested` でアプリケーションに
ファイルを求めます。このモードについては [描画と編集](drawing.ja.md) を
参照してください。

`normalizeImage` は、同じ変換だけを行い、文書には何も加えません。画像を
自分のサーバーに保存するアプリケーションのための関数で、Worker の中でも
呼べます。

<!-- docs-check:
import { normalizeImage } from '@sakuzu/maplibre-gl-draw';
declare const imageFile: File;
declare function upload(image: Blob): Promise<void>;
-->

```ts
const { blob, width, height } = await normalizeImage(imageFile);
await upload(blob);
```

`width` と `height` は、変換した画像の大きさ (ピクセル) です。読み取れない
画像を渡すと、コードが `unsupportedFormat` の `DrawError` を投げます。

## 変更のたびに保存する

`document.changed` は、文書を変えたトランザクション 1 つごとに、その中で
変わったものをすべて載せて 1 度だけ届きます。編集のたびに保存するなら、
このイベントを使います。選択やモードだけの変更では届きません。

```ts
let timer: ReturnType<typeof setTimeout> | undefined;

draw.on('document.changed', () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    localStorage.setItem('drawing', JSON.stringify(draw.document.toJSON()));
  }, 500);
});
```

ドラッグは、ポインターが動く間は何も書き込まず、離したときに 1 回だけ
書き込みます。続けて書く書き込み (分けて書くまとめての編集など) は
いくつもの変更として届くので、上のように保存を間引いてください。

自分の複数の書き込みを 1 つの変更にするには、`draw.transact` で包みます。
それらは、名付けた出どころを持つ 1 つの `document.changed` として
届きます。

```ts
draw.transact(
  () => {
    draw.features.update(featureId, { visible: false });
    draw.layers.update(layerId, { opacity: 0.5 });
  },
  { source: 'toolbar' },
);
```

`draw.isTransacting()` は、`draw.transact` に渡した関数が動いている間だけ
true を返します。その中で動けず、終わるのを待ちたい処理に使います。

## 自前のストア

描いたものをデータベースやサーバーに保つだけなら、インスタンスの
変更を受け取れば足りることがほとんどです。

<!-- docs-check:
declare function sendToServer(change: unknown): void;
-->

```ts
draw.on('document.changed', ({ features, ...rest }) => {
  // 地物は ID の集まりで届き、そのままでは JSON にならないので、中身を読む
  const { created, updated, moved, deleted } = features;
  const ids = new Set([created, updated, moved].flatMap((set) => [...set.iterate()]));
  sendToServer({
    ...rest, // reset, layers, groups, metadata, files, source ...
    deleted: [...deleted.iterate()],
    written: [...ids].map((id) => ({
      feature: draw.features.get(id),
      position: draw.features.getPosition(id),
    })),
  });
});
```

受け取るサーバーは、`reset` が true なら先に自分の複製を空にし、削除を
書き込みより先に当てはめてください。文書を置き換える読み込みでは、同じ ID が
両方に入ることがあります。`files` が持つ `Blob` も JSON にはならないので、
別に送ってください。

`draw.document.subscribe(listener)` も同じ `DocumentChange` を届けます。
オプション `previousValues` を付けると、地物の変更前の値も届きます。

文書そのものを別の場所に置く必要があるときは、作るときにオプション
`store` でインスタンスにストアを渡します。

```ts
import { createDraw } from '@sakuzu/maplibre-gl-draw';
import { createStore, type Store } from '@sakuzu/maplibre-gl-draw/store';

// 組み込みのストアを包み、書き込みの 1 つを引き受ける
const base = createStore();
const store: Store = {
  ...base,
  setMetadata: (metadata) =>
    metadata.title === '' ? false : base.setMetadata(metadata),
};
const draw = createDraw(map, { store });
```

ストアが持つのは文書です。地物を列の形の行で持ち、ほかにレイヤーと
その重なりの順、グループ、ファイル、メタデータを持ちます。インスタンスは、
文書を `Store` のメソッドだけで書き、変更を購読し、書き込みを `transact`
でまとめます。この端末の状態 (選択、モード、読み取り専用、隠している
項目)、描いている途中の形、ドラッグは、インスタンスが持ちます。

自前のストアは、全部のメソッドを書くのでなく、上のように `createStore()`
が返すストアを包んで作ってください。ID を重ねないこと、いちばん外側の
トランザクションごとに 1 回通知すること、書き込みが当てはまったかどうかを
返すことなどの約束を、組み込みのストアが守ります。約束のすべては
[`Store`](../api/maplibre-gl-draw/store/interfaces/Store.md) と
[`StoreView`](../api/maplibre-gl-draw/store/interfaces/StoreView.md) に
書いてあります。

自動の名前 ("Point 3"、"Layer 2") の番号は、ストアが返す名前から数え、
文書を開いている間は同じ番号を 2 度使いません。文書を別の物に
置き換えると (`mode: 'replace'` の `load` か、`store.clear()` とその後の
書き込み)、新しい文書の名前にある最大の番号の次から数え直します。

ストアが持つ文書は、`document.toJSON()` が書き出すものと同じです。形は
[データ形式のリファレンス](../reference/data-format.md) にあります。

## 変更に入っているもの

core は変更の履歴を持ちません。リスナーが文書を追いかけたり、前の状態に
戻したりするのに必要なものは、`DocumentChange` と一緒に届きます。

- `features` は、作成、更新、削除、移動した地物を ID で示します。
  レイヤーとグループの更新には変更前の `previous` のオブジェクトが付き、
  削除には削除したオブジェクトが付きます
- `draw.document.subscribe` で `previousValues` を頼むと、削除した物も
  含めて、地物の変更前の値が届きます。
  `features.restore([change.previousValues])` で元に戻ります
- 1 つのトランザクションが 1 つの変更になるので、幾何演算とグループ化は
  1 つの手順として届きます。読み込み、ドラッグ、ほかのまとめての編集は
  1 つの操作で、地物が多いと部分に分かれて届きます。部分は同じ
  `operationId` を持ちます
- `reset: true` の変更は、文書の全部を取り去った変更です。取り去った
  ものは削除として、その中で書き直したものは作成として届きます
- `source` は変更の出どころを示します。編集と API の呼び出しなら
  `'local'`、どの形式の読み込みでも `'load'`、自前のストアなら
  `'remote'` で、`transact` に渡した任意の値も入ります
- ドラッグは、離したときに、`drag.started` が示す操作として書き込みます。
  ドラッグの途中は何も書き込みません

レイヤー、グループ、削除した地物のグループも、地物と同じ変更で
届きます。リスナーが自分で適用する変更には、自分の出どころを付け
られるので、リスナーはその出どころで自分の変更を除けます。

## 関連する例

- [Save and load](../examples/save-and-load.ja.md) では、GeoJSON の
  ファイルを読み込んで `skipped` を知らせ、独自の形式を `localStorage` に
  保存して読み戻します。2 つの形式をファイルとしてダウンロードし、
  ディスクのファイルを開き、地図にドロップされたファイルを読み込みます

## リファレンス

- [`DocumentResource`](../api/maplibre-gl-draw/interfaces/DocumentResource.md)
  と [`DrawDocument`](../api/maplibre-gl-draw/interfaces/DrawDocument.md)
- [`LoadOptions`](../api/maplibre-gl-draw/interfaces/LoadOptions.md)、
  [`LoadResult`](../api/maplibre-gl-draw/interfaces/LoadResult.md)、
  [`SkippedFeature`](../api/maplibre-gl-draw/interfaces/SkippedFeature.md)
- [`isDrawProperty`](../api/maplibre-gl-draw/functions/isDrawProperty.md)
  と
  [`DrawProperties`](../api/maplibre-gl-draw/type-aliases/DrawProperties.md)
- [`Store`](../api/maplibre-gl-draw/store/interfaces/Store.md)、
  [`StoreView`](../api/maplibre-gl-draw/store/interfaces/StoreView.md)、
  [`DocumentChange`](../api/maplibre-gl-draw/interfaces/DocumentChange.md)
- [データ形式](../reference/data-format.md) と
  [イベント](../reference/events.md)
