# プラグイン

拡張は、draw のインスタンスに振る舞いを足すものです。プラグイン、
モード、地物の型、重ね描き、提供者があります。この手引きでは、
プラグインとモードを説明します。プラグインは、ほかの拡張を自分の状態と
一緒にまとめます。モードは、有効な間の入力を受け取ります。地物の型、重ね描き、提供者は
[独自の地物の型](custom-types.ja.md) で説明します。

## 最小のコード

作成、変更、削除された地物をすべてログに出すプラグインです。

```ts
import type { Plugin } from '@sakuzu/maplibre-gl-draw';

const logger: Plugin = {
  name: 'logger',
  onAdd(ctx) {
    ctx.on('feature.created', ({ feature, source }) => {
      console.log('created', feature.id, feature.type, source);
    });
    ctx.on('feature.updated', ({ feature }) => {
      console.log('changed', feature.id);
    });
    ctx.on('feature.deleted', ({ feature }) => {
      console.log('deleted', feature.id);
    });
  },
};

const removeLogger = draw.extensions.plugins.add(logger);
```

地物を描くと、コンソールに `created` と出ます。`removeLogger()` を
呼ぶとプラグインが外れ、ログが止まります。`ctx.on` で行った購読は、
プラグインと一緒に終わります。

## 拡張の種類

拡張の種類ごとに、`draw.extensions` の下にコレクションがあります。

| コレクション | 入れるもの |
| --- | --- |
| `plugins` | ほかの拡張と状態のまとまり |
| `modes` | 入力の受け方。`draw.setMode` で切り替えます |
| `featureTypes` | 自分の描き方と当たり判定を持つ地物の型 |
| `overlays` | 地物の上やレイヤーの間に描くもの |
| `snapProviders` | 独自の吸着の候補 |
| `handleProviders` | 選んだ地物に付ける独自のハンドル |
| `companionProviders` | 地物の 1 段下に描き、そこでクリックを受けるもの |
| `fileProviders` | 文書が名前だけを持ち、中身を持たない画像 |

どのコレクションも同じメソッドを持ちます。`add` と `addMany` で登録し、
`remove(name)` と `removeMany(names)` で外します。`get`、`list`、
`count`、`has` で名前から引けます。`add` は、足したものを外す関数を
返します。

使われている名前を渡すと、コード `alreadyExists` の `DrawError` が
投げられます。無い名前を `remove` に渡すと `notFound` です。
`addMany` と `removeMany` は、全部を行うか何も行わないかのどちらかです。

## Plugin オブジェクト

プラグインはふつうのオブジェクトです。`name` と `onAdd` が必須で、
名前はインスタンスの中で一意にします。

| メンバー | 用途 |
| --- | --- |
| `onAdd(ctx)` | 窓口を受け取ります。購読と拡張の追加はここで行います |
| `onRemove()` | 窓口の外で持っているものを解放します |
| `api` | `draw.extensions.plugins.getApi(name)` で読むもの |
| `input` | モードより先に呼ばれる入力の受け手 |
| `interaction` | 選択モードのフックと排他的な操作 |

### API を渡す

`api` を使うと、ページやほかのプラグインに関数を渡せます。`Plugin` の
型引数でその形を書きます。

```ts
import type { Plugin } from '@sakuzu/maplibre-gl-draw';

interface CounterApi {
  count(): number;
}

function createCounter(): Plugin<CounterApi> {
  let created = 0;
  return {
    name: 'counter',
    api: { count: () => created },
    onAdd(ctx) {
      ctx.on('feature.created', () => {
        created += 1;
      });
    },
  };
}

draw.extensions.plugins.add(createCounter());
const counter = draw.extensions.plugins.getApi<CounterApi>('counter');
console.log(counter?.count());
```

両方のプラグインを自分で作るなら、一方をもう一方の工場関数に渡す方が
簡単です。`getApi` は、名前しか知らないコードのためのものです。

## 窓口が渡すもの

`onAdd` は `PluginContext` を受け取ります。プラグインがインスタンスに
触れる道はこれだけです。

- `draw` は公開 API の全体です。プラグインは、アプリケーションと同じ
  ようにこれを通して文書を読み書きします
- `store` は、文書とこの端末の状態を読むための窓口です。`subscribe`
  で、すべての変化を購読できます
- `on`、`off`、`once` はイベントのためのものです。ここで行った購読は、
  プラグインを外すと終わります
- `extensions` は `draw.extensions` と同じコレクションです。ここで
  足したものは、プラグインと一緒に外れます
- `names` はインスタンスの自動の名前です。`names.next('Layer')` は、
  オプション `autoName` のとおりに次の名前を返します
  ([自動の名前](drawing.ja.md#自動の名前))
- `screen` は、地図の位置と画面の点の変換、ズーム、ピクセル比と、
  どの地物についても画面の上の広がり (`getBounds`) と、形に合わせて
  回した選択の枠の 4 つの角 (`getOutline`。枠を描くときの余白は含みません)
  です
- `terrain` は、このインスタンスの地形の上の位置と高さです
  ([地形](terrain.ja.md))
- `invalidate` は、文書の外の何かが見た目を変えたときに、地物を描き
  直させます
- `drawing` は `draw.drawing` と同じものです。地図からの入力と同じように
  頂点を置き、プレビューを動かし、形を描き終えます (`addVertex`、
  `moveTo`、`finish`)。最後の頂点を取り除き、また戻します
  (`undoVertex`、`redoVertex`)。Escape と同じようにその形を取り消し、
  モードは離れません (`cancel`)。描画モードが描いているかを答えます
  (`isActive`、`isDrawing`)
  ([描画と編集](drawing.ja.md#描画モードをコードから動かす))
- `hitTest(point)` は画面の点にある一番手前の地物かデータセットの行を
  返し、`snap(point)` はその点が吸着する先を返します。どちらも、ドラッグや
  sketch で動いて描かれている地物を、描かれている所で読みます
  ([後述](#書かずに動かした地物を見せる))。`snap` は、ポインターと
  同じく、この利用者がドラッグしているものを外します。選択のドラッグが
  動かす地物と、頂点のドラッグが掴んでいる頂点です (その地物のほかの
  頂点は候補に残ります)。`hitTest` のオプションの
  `exceptIds` は地物をその付き物ごと外し、その下にあるものを当てます。
  `datasets: false` はデータセットの行を外します。`snap` は尋ねるだけで、
  地図の吸着の記号も `snap.changed` も変えません。プラグインを外した後は、
  `hitTest` は `null` を返し、`snap` はその点そのものの位置を返します

### 文書に書く

プラグインは、アプリケーションと同じメソッドで書き込みます。いくつかの
書き込みを 1 つの変化にするには `transact` で包みます。`source` を
渡すと、受け手は変化の出どころを見分けられます。

<!-- docs-check:
declare const ctx: import('@sakuzu/maplibre-gl-draw').PluginContext;
-->

```ts
ctx.draw.transact(
  () => {
    const layer = ctx.draw.layers.create({ name: ctx.names.next('Layer') });
    if (layer) {
      ctx.draw.features.create({
        type: 'Point',
        geometry: { type: 'Point', coordinates: [139.767, 35.681] },
        layerId: layer.id,
      });
    }
  },
  { source: 'my-plugin' },
);
```

決まりはインスタンスと同じです。もう無い ID のような誤った引数は
`DrawError` を投げます。読み取り専用やロックのために拒まれた書き込みは
`null` か `false` を返します。どちらの場合も何も変わりません。変化の
後に反応するプラグインは、対象がもう無いかもしれないので、先に `has`
で確かめます。

取り消しのように、自分の記録から変化を当て直すプラグインは、変化の後に
ロックされた地物にも書き込む必要があります。そのときは `transact` に
`ignoreLocks: true` を渡します。その中の書き込みは、地物、グループ、
レイヤーのロックを無視します。読み取り専用は無視しません。また、
利用者がロックされた地物を動かせないことは変わりません。

<!-- docs-check:
declare const ctx: import('@sakuzu/maplibre-gl-draw').PluginContext;
declare const id: string;
-->

```ts
ctx.draw.transact(
  () => ctx.draw.features.update(id, { properties: { name: 'Before' } }),
  { source: 'my-plugin', ignoreLocks: true },
);
```

### イベント

プラグインは、`draw.on` と同じ名前のイベントで変化に反応します
([イベント](../reference/events.md))。イベントは変化の後に届き、何が
書き込んだかを問いません。API、描画モード、ドラッグ、Delete キー、
読み込み、ほかのプラグイン、差し替えた Store のどれでも届きます。

- `document.changed` は、文書を変えた取引ごとに 1 回、その取引で
  変わったものの全部と `source` を持って届きます
- ドラッグは途中で何も書き込みません。`feature.updated` は、離したときに
  1 回届きます
- `drag.started`、`drag.changed`、`drag.ended` は、選択モードのどのドラッグ
  (移動、拡縮、回転、頂点やハンドルのドラッグ) にも届きます。書き込みは
  `drag.ended` の後に届き、書き込みが終わったことは `drag.written` が
  知らせます
- 受け手は変化を止めることも書き換えることもできません。変化を起こさ
  せたくないときは、地物かレイヤーをロックするか、描画を読み取り専用に
  します ([読み取り専用](read-only.ja.md))

すべてのデータセットを扱うプラグインは、`dataset.added` と
`dataset.removed` で追いかけます。プラグインを足した時点でデータ
セットがすでにあることもあるので、`onAdd` で `draw.datasets.list()`
も読みます。

<!-- docs-check:
declare const ctx: import('@sakuzu/maplibre-gl-draw').PluginContext;
declare function follow(datasetId: string): void;
declare function forget(datasetId: string): void;
-->

```ts
for (const dataset of ctx.draw.datasets.list()) follow(dataset.id);
ctx.on('dataset.added', ({ dataset }) => follow(dataset.id));
ctx.on('dataset.removed', ({ datasetId }) => forget(datasetId));
```

### 地物の組に色の枠を描く

プラグインは、地物に独自の色の枠を描けます。選択とは別の何かが指して
いる地物、たとえば検査で見つかった地物や、案内の手順の地物を示すときに
使います。組のそれぞれの地物に、組の色の枠が、選択の枠の外側に描かれ
ます。`ctx.draw.highlights.set` は組を描くか、同じ ID の組を置き換え
ます。`remove` は組を描くのをやめます。

<!-- docs-check:
declare const ctx: import('@sakuzu/maplibre-gl-draw').PluginContext;
declare const found: string[];
-->

```ts
ctx.draw.highlights.set({
  id: 'my-plugin:found',
  target: found,
  color: '#ff8800',
});
// Later, when the features no longer need the frames
ctx.draw.highlights.remove('my-plugin:found');
```

枠は選択の枠と同じ幅の実線で、選択の枠の 2 ピクセル外側に描かれます。
地形と地球儀の上でも同じです。いくつかの組に入っている地物は、最後に
置いた組の色になります。その組を消すと、残る組のうち最後に置いた組の
色になります。対象は組を置いたときに一度だけ読みます。`{ layerIds }`
の対象のレイヤーに後で足した地物には枠が付きません。まだ地物の無い ID
は、その地物が描かれたときに枠が付きます。消した地物と隠した地物は、
また描かれるまで枠が付きません。

描かれている地物が 2 件以上の組は、その地物を囲む組の色の点線の箱でも
描かれます。箱の線は選択の枠と同じ幅で、組の枠の 2 ピクセル外側に
描かれます。枠と箱は、ドラッグの間も、地物が描かれている所について
行きます。`frames: false` の組は箱だけを描き、描かれている地物が 1 件
でも箱を描きます。その組の地物は、ほかの組の枠を保ちます。`getBBox` は、
組の今の箱を、度の `[west, south, east, north]` で返します。箱を描か
ない組でも返し、組の地物が 1 件も描かれていない時は null を返します。

<!-- docs-check:
declare const ctx: import('@sakuzu/maplibre-gl-draw').PluginContext;
declare const found: string[];
-->

```ts
ctx.draw.highlights.set({
  id: 'my-plugin:area',
  target: found,
  color: '#0088ff',
  frames: false,
});
const box = ctx.draw.highlights.getBBox('my-plugin:area');
```

注意することがあります。

- 一度に描ける組は `capacity` までです。それを超える新しい組は、
  コード `tooManyItems` の `DrawError` を投げます。先に組を消すか、
  その地物を別の方法で示します
- 1 件ずつ描く地物 (画像、独自の種類、付き物を持つ地物) は、全部の組を
  合わせてインスタンスが持つ数までしか枠が付きません。点、線、面は、
  レイヤーを行から描く時 (既定。`rendering.cacheGeometry` が有効で、
  Store が行を渡す時) は数によらず枠が付きます。そうでない時は、
  全部の地物がその数に数えられます
- 組は文書も選択も変えず、イベントを出さず、保存されません。消すか、
  インスタンスを壊すまで続きます
- `{ selection: true }` は組の対象になりません。代わりに選択の ID を
  渡します

型はリファレンスにあります。
[HighlightsCollection](../api/maplibre-gl-draw/interfaces/HighlightsCollection.md)
と [Highlight](../api/maplibre-gl-draw/interfaces/Highlight.md) です。

### 書かずに動かした地物を見せる

ドラッグは、続いている間は何も書き込みません。地物は動いた形で描かれ、
ポインターを離したときに 1 回だけ書き込まれます。プラグインも、同じように
地物を描けます。たとえば、ほかのプログラムが動かしている地物を見せる
ときに使います。`ctx.draw.sketches.add` は sketch を足します。sketch は
文書の地物を名指し、その描き方を決めます。地物そのものが、重なりの順の
自分の位置でそのように描かれます。写しは作らず、何も書き込みません。
`remove` で sketch を外します。

<!-- docs-check:
declare const ctx: import('@sakuzu/maplibre-gl-draw').PluginContext;
declare const from: import('@sakuzu/maplibre-gl-draw').Position;
declare const to: import('@sakuzu/maplibre-gl-draw').Position;
-->

```ts
ctx.draw.sketches.add({
  id: 'my-plugin:move',
  edit: {
    kind: 'transform',
    target: [featureId],
    operation: { kind: 'translate', from, to },
  },
  style: { strokeColor: '#e11d48', lineStyle: 'dashed' },
});
// Later, when the move has ended
ctx.draw.sketches.remove('my-plugin:move');
```

sketch の `edit` には 3 つの種類があります。

- `transform` は、`target` の地物を、`features.translate`、`rotate`、
  `scale` が書くとおりに動かし、回し、拡大して描きます。`target` は ID、
  `IdSet`、一部を除いたレイヤーの丸ごとを表す `{ layerIds, exceptIds }`
  のどれかです
- `placeVertices` は、頂点を別の位置に置くか、頂点を足して描きます。
  頂点は、地物と形の中の位置で名指します
- `update` は、1 件の地物に、`features.update` が書くとおりに patch を
  重ねて描きます

表示している sketch と同じ ID で足すと、置き換わります。動きが続く間、
たとえばフレームごとに足し直して、sketch を動きについて行かせます。
`style` は、その地物の見た目の上に重ねて描かれます。位置は文書の座標です。
同じ地物を違う種類の sketch が名指す時は、足した順によらず、決まった順に
重ねます。patch、置いた頂点、動きの順です。このため、あるプログラムが
動かしている地物の頂点を別のプログラムが動かしている時、その地物は
動いた所に描かれ、頂点も一緒について行きます。

同じ地物を同じ種類の sketch が名指す時は、後に足したものを当てます。
同じ ID で足し直しても、その順の位置は変わりません。このため、
プラグインが、この利用者のドラッグの sketch より後に同じ種類の sketch
を足すと、ドラッグが動くたびに自分の sketch を替えても、プラグインの
sketch が勝ちます。
頂点を置く sketch は例外で、違う頂点を置くものはどれも当て、同じ頂点は
後に足したものを当てます。

動かす sketch (`transform`) も例外です。書き込み中の印を持つ前の動かす
sketch が、まだ書き込んでいない地物を名指す時、後から足した動かす sketch は
その上に重なります。その地物を、前の sketch が描いている所から動かし、
後の操作を前の操作の上に重ねます。前の書き込みが届くと、文書の地物は
そこにあり、後の sketch はそこから動かすので、地物は飛びません。選択
モードの sketch でも、プラグインの sketch でも同じです。重なるかどうかは、
最初に足した時に決まります。同じ ID で足し直しても変わらないので、前の
sketch に印が付く前に足した動かす sketch を重ねるには、外してから足し
直します。

ほかに知っておくことがあります。

- 当たり判定、範囲選択、吸着は、地物を描かれている所で見つけます。
  動いて描かれている地物をクリックすると、その所で選ばれ、元の所を
  クリックしても選ばれません
- ロックした地物は、文書のとおりに描かれます。消した地物と隠した地物は
  描かれません。sketch は、描画が読み取り専用の間も表示されます
- 選択モードのドラッグも sketch です。`draw.sketches.list()` に、
  `maplibre-gl-draw:` で始まる ID で並びます。拡張はこの ID を使えません
- sketch が見せている動きを書き込み始めたら、その sketch を同じ ID と
  `isBeingWritten: true` で足し直します。その後に形が書き込まれた地物は、
  その sketch を当てずに描かれるので、書き込みが届く間に 2 度動くことは
  ありません
- sketch は、外すまで残ります。足したプラグインを外した後も残るので、
  プラグインの sketch は、遅くとも `onRemove` で外します
- この利用者がドラッグしている地物をほかのプログラムが引き取る時は、
  `ctx.draw.drag.remove([id])` でその地物をドラッグから外します。
  ドラッグは、その地物を動かして描くことも書き込むこともやめ、ほかの
  地物で続きます
- `ctx.draw.drag.remove([id], { write: true })` は、外す前に、その地物を
  ドラッグが見せている所に、別の操作として書き込みます。それまでに
  動かした分が残ります。書き込みが届くまでは、書き込み中の印を持つ
  選択モードの sketch がそこに描き、後から足した動かす sketch はそこから
  動かします。外した頂点を後から置く sketch は、置き換えます。その地物が
  ドラッグの全部の時は、離した時と同じく終わります。ドラッグの操作で
  書き込み、`drag.ended` は取り消しにならず、その後に `drag.written` が
  来ます
- ドラッグの event の聞き手の中から呼ぶと、その書き込みと `drag.ended` は、
  その event がすべての聞き手に届いた後に始まります。同じ聞き手の中で
  呼んだ `draw.waitForWrites()` は、その書き込みを待ちません。その操作の
  変更か、`drag.written` を待ちます

ライブラリーが知らない見た目の key は、そのまま地物の型の描画器に渡され
ます。`FeatureRenderer.draw` が受け取る地物の `style` に入っています。
sketch の値は、ほかのプログラムから来ることがあります。描画器は、その値を
自分の描画の値としてだけ使い、HTML や CSS としては使いません。
`innerHTML` にも、`style` の属性にも、URL にも入れません。

### 描かれている形を読む

`draw.features` は、文書が持っているとおりの地物を返します。書き込む
処理が読むのはこちらです。地物と一緒に描くもの、たとえば地物の脇の札や
地物の上の HTML の箱は、代わりに `draw.rendered` を読みます。sketch を
当てた、描かれているとおりの地物なので、ドラッグの間も、書き込まれる前
から地物について行きます。`get(id)` は 1 件を、`getMany(ids)` は何件かを
返します。無い地物と描かれていない地物は `undefined` です。

<!-- docs-check:
declare const ctx: import('@sakuzu/maplibre-gl-draw').PluginContext;
declare const label: HTMLElement;
-->

```ts
const place = () => {
  const drawn = ctx.draw.rendered.get(featureId);
  if (drawn?.geometry.type !== 'Point') return;
  const [x, y] = ctx.screen.project(drawn.geometry.coordinates);
  label.style.transform = `translate(${x}px, ${y}px)`;
};
// On every frame of the map, and at each move of a drag of this user
ctx.draw.getMap().on('render', place);
ctx.on('drag.changed', place);
```

この利用者のドラッグの sketch は、それぞれの `drag.changed` の前に替わる
ので、そのイベントの中で読む形は、その動きの形です。ポインターを離して
書き込みが届くと、地物は文書のとおりに描かれ、`draw.rendered` もその形を
返すので、札は跳びません。このような要素の文字は、マークアップでなく
テキスト (`textContent`) として入れます。

## 入力

`input` は、どのモードのときでも、モードより先にポインターとキーを
受け取ります。受け手はモードと同じもの (`onPointerDown`、
`onPointerMove`、`onClick`、`onDragStart`、`onKeyDown` など) で、true
を返すとイベントを消費します。後から足したプラグインとモードには
届きません。

キーでモードを切り替えるプラグインです。

```ts
import type { Plugin, PluginContext } from '@sakuzu/maplibre-gl-draw';

function createShortcuts(): Plugin {
  let ctx: PluginContext | null = null;
  return {
    name: 'shortcuts',
    onAdd(context) {
      ctx = context;
    },
    onRemove() {
      ctx = null;
    },
    input: {
      onKeyDown(event) {
        if (!ctx || event.modifiers.ctrl || event.modifiers.meta) return false;
        if (event.key === 'p') return ctx.draw.setMode('drawPoint');
        if (event.key === 'l') return ctx.draw.setMode('drawLine');
        return false;
      },
    },
  };
}

draw.extensions.plugins.add(createShortcuts());
```

- プラグインは、足した順に入力を受け取ります
- 消費した押し下げは地図に届かないので、地図はパンしません。消費した
  ダブルクリックで地図がズームすることもありません。`writes: true` の
  モードがいまのモードのあいだは、どのダブルクリックでもズームしません
- 消費したキーは地図に届きます。地図にも使わせたくないとき (矢印、
  `+`、`-`) は、`event.original.preventDefault()` を呼びます
- `onPointerLeave` は、ポインターが地図の外に出たときに届きます
- `select` で吸着するのはドラッグだけです。そこでのクリックと移動の
  `snapped.lngLat` は `lngLat` と同じです

## 選択モードのフック

`interaction` を使うと、プラグインが選択モードの動きに加われます。

- `filterSelection(candidateIds)` は、クリックや矩形で選ぶ前に
  呼ばれ、選んでよい ID を返します
- `onFeatureClick(feature, event)` は、選ばれている地物がもう一度
  クリックされたときに呼ばれます。true を返すと、プラグインがその
  クリックを処理したことになります
- `onFeatureDoubleClick(feature, event)` は、地物がダブルクリック
  されたときに、その地物を選んだ後で呼ばれます
- `onDrawCommit(feature)` は、描画モードが地物を作ったときに呼ばれ
  ます。`ctx.commitFeature` の確定 (組み込みの描画モードもこれを使い
  ます) と、`image.requested` の後の読み込みが置いた画像です

一部の地物を選択から外す絞り込みです。

```ts
import { createIdSet, type Plugin, type PluginContext } from '@sakuzu/maplibre-gl-draw';

function createBackgroundFilter(): Plugin {
  let ctx: PluginContext | null = null;
  return {
    name: 'background',
    onAdd(context) {
      ctx = context;
    },
    interaction: {
      filterSelection(candidateIds) {
        return createIdSet(
          [...candidateIds.iterate()].filter(
            (id) => ctx?.draw.features.get(id)?.properties.background !== true,
          ),
        );
      },
    },
  };
}
```

### 排他的な操作

プラグインは、地図の上に出す入力欄のような、地物に対する自分の操作を
持てます。`isBusy()` が true を返す間、選択モードは動きません。
ドラッグも選択もせず、Escape 以外のキーを無視します。

- `getContainer()` が返す要素の中の押し下げはプラグインに任され、地図は
  パンしません
- その要素の外をクリックすると `finish()` が呼ばれ、続けて通常の
  クリックとして扱われます。地物の上なら、その地物を選択し、何もない
  地図の上なら選択を解きます。選択中の地物を押しても `onFeatureClick`
  は呼ばれないので、操作を終えたクリックが次の操作を始めることは
  ありません
- Escape で `cancel()` が呼ばれます
- 選択モードを出ると `finish()` が呼ばれます

## モード

モードは、有効な間の入力を受け取ります。
`draw.extensions.modes.add(name, factory)` で足すか、プラグインと一緒
に外れるように `ctx.extensions.modes.add` で足し、`draw.setMode(name)`
で切り替えます。

工場関数は `ModeContext` を受け取り、`ModeHandler` を返します。工場
関数はモードに入るたびに呼ばれるので、クロージャーに持つ状態は毎回
新しく始まります。モードが窓口を通して行った購読は、モードを出ると
終わります。

2 回のクリックで長方形を描くモードです。

```ts
import type { FeatureInput, ModeFactory, Position } from '@sakuzu/maplibre-gl-draw';

function rectangle(a: Position, b: Position): FeatureInput {
  return {
    type: 'Polygon',
    geometry: {
      type: 'Polygon',
      coordinates: [[a, [b[0], a[1]], b, [a[0], b[1]], a]],
    },
  };
}

const drawRectangle: ModeFactory = (ctx) => {
  let first: Position | null = null;
  const reset = () => {
    first = null;
    ctx.preview.clear();
  };

  return {
    writes: true,
    onEnter: () => ctx.cursor.set('crosshair'),
    onExit() {
      ctx.cursor.reset();
      reset();
    },
    onCancel: reset,
    onPointerMove(event) {
      if (first) ctx.preview.set(rectangle(first, event.snapped.lngLat));
    },
    onClick(event) {
      if (!first) {
        first = event.snapped.lngLat;
        return true;
      }
      const feature = ctx.commitFeature(rectangle(first, event.snapped.lngLat));
      reset();
      if (feature) ctx.draw.selection.set('feature', [feature.id]);
      return true;
    },
    // 素早い 2 回のクリックは 2 つの角で、地図はズームしない
    onDoubleClick: () => true,
    onKeyDown(event) {
      if (event.key !== 'Escape') return false;
      if (first) reset();
      else ctx.setMode('select');
      return true;
    },
  };
};

draw.extensions.modes.add('draw_rectangle', drawRectangle);
draw.setMode('draw_rectangle');
```

1 回目のクリックで角を置き、ポインターに合わせて長方形が見え、2 回目の
クリックで作ります。Escape で描いている長方形を捨て、もう一度 Escape を
押すと `select` に戻ります。

### ハンドラー

`ModeHandler` のメンバーはすべて省けます。

| メンバー | 用途 |
| --- | --- |
| `onEnter`、`onExit` | モードに入るときと出るとき |
| `onCancel` | 描いているものを捨ててモードに留まる |
| 入力の受け手 | `input` と同じです。true でイベントを消費します |
| `writes` | 新しい地物を受けるレイヤーがあるときだけ入れます |
| `snapPreference` | どの入力を吸着させ、何を優先するか |
| `onUndoVertex`、`onRedoVertex` | 最後の頂点を取り除き、また戻す |

`onCancel` は、プラグインもモードも消費しなかった Escape と、Store が
文書の全部を置き換えたとき (`reset: true` の通知) に呼ばれます。
モードは描いていたものを捨て、今のモードのまま留まります。

### 窓口が足すもの

`ModeContext` は、プラグインの窓口のうち `extensions` 以外をすべて
持ち、モードに要るものを足します。

- `commitFeature(input)` は、組み込みのモードと同じように地物を作り
  ます。受けられるレイヤーに入れ、新しい ID、自動の名前、基準の
  ズームを付けます。書き込みが拒まれると `null` を返します
- `preview.set(feature, options)` は描いている途中の形を見せ、
  `preview.clear()` は隠します。`confirmedVertices` は、その頂点まで
  の線を実線に、残りを破線にします。`highlightVertex` は、面を閉じる
  最初の頂点のような頂点を目立たせます
- `cursor.set(cursor)` と `cursor.reset()` は地図のカーソルを変えます。
  `reset` はモードが `onEnter` で決めたカーソルに戻し、モードが決めた
  カーソルはモードを出るときに外れます
- `getWritableLayer()` は新しい地物が入るレイヤーを返します。受けられる
  レイヤーが無ければ `null` です
- `listTraceRows(bbox)` は、形がなぞれるデータセットの行を返します
- `setMode(mode)` はモードを変え、`selectionStyle` は選択の見た目を
  返します

`hitTest` と `snap` は、どの拡張の窓口にもあります
([前述](#窓口が渡すもの))。モードのものは、そのモードが今のモードの間だけ
答えます。モードを出た後は、`hitTest` は `null` を返し、`snap` はその点
そのものの位置を返します。

モードが有効な間に、レイヤーが地物を受けられなくなることがあります。
削除、ロック、非表示のときです。そのとき `commitFeature` は描いている
途中の形を捨てて `select` に戻り、`null` を返します。

### 吸着

ポインターのイベントは 2 つの位置を持ちます。`lngLat` はポインターの
ある位置で、`snapped.lngLat` は吸着した先です。頂点になる位置には `snapped` を使います。
`snapPreference` で吸着を絞れます。

- `unsnapped` には、位置を吸着させない受け手の名前を並べます。ドラッグ
  で引く線は `onDrag` を外します。こうすると内側の点はポインターに
  付いていき、両端は吸着します
- `prefer` には、同じ距離に候補があるときに優先する地物を書きます。
  なぞり始めた境界などです

描いている途中で好みが変わるモードは、`snapPreference` をゲッターで
書きます。入力のたびに読まれます。

吸着はモードの入力のものです。モードを抜けたとき、`onCancel` を
受けたとき、`unsnapped` で外した入力のときは、エンジンが吸着を
取り返します。地図に記号は残らず、`snap.changed` が `null` で
発火します。

### ドラッグ

ドラッグで描くモードは、ポインターが下りたときに地図のパンを止め、
ドラッグが終わったら戻します。

- `onPointerDown` で `ctx.draw.getMap().dragPan.disable()` を呼び、
  `onDragStart`、`onDrag`、`onDragEnd` で描きます
- `onDragCancel` は、離さずに押し下げが終わったとき (2 本目の指、
  取り消されたタッチ) に届きます。何も作らず、押し下げで始めたものを
  捨てます
- パンは `onDragEnd`、`onDragCancel`、`onExit` で戻します

## 文書の外に置く画像

ライブラリーは、読み込んだ画像を文書に埋め込みます。自分のストレージに
置くときは、ファイルの ID と画素の大きさを持つ Image の地物を作り、中身を
返すファイルのプロバイダーを足します。

<!-- docs-check:
declare const storage: { download(id: string): Promise<Blob | undefined> };
-->

```ts
draw.extensions.fileProviders.add({
  name: 'storage',
  getFile: (id) => storage.download(id),
});

draw.features.create({
  type: 'Image',
  geometry: { type: 'Point', coordinates: [139.767, 35.681] },
  properties: {
    'maplibre-gl-draw:imageFileId': 'photo-1',
    'maplibre-gl-draw:imageWidth': 1200,
    'maplibre-gl-draw:imageHeight': 800,
  },
});
```

- 画面にある画像だけを求めます。ファイルが届くまでは、その場所に灰色の
  四角を描きます
- 受け付けるのは PNG、JPEG、WebP、GIF の画像です。それ以外のものや
  `undefined` が返ったときと、Promise が拒否されたときは、次の
  プロバイダーに求めます
- 届いた中身は文書に書きません。`document.changed` は届かず、
  `draw.document.toJSON()` にも入りません。画像を入れてファイルに書くには、
  `draw.document.stringify` の `getFile` を使います
- どのプロバイダーにもファイルが無いときは、そのファイルを使う地物ごとに、
  コード `notFound` の `image.failed` が届きます。通信が戻ったときなどは、
  プラグインの `ctx.invalidate({ type: 'Image' })` でもう一度求めます
- ライブラリーが持つのは 256 個、128 MB までです。同じファイルを後でまた
  求めることがあるので、取得に時間がかかるときは、自分の側でも
  キャッシュしてください

## 拡張を外す

`add` が返す関数は足したものを外します。2 回目以降に呼んでも何も
起きません。`remove(name)` は同じことを名前で行います。

- プラグインを外すと、まず `onRemove` が呼ばれ、次に
  `ctx.extensions` で足したものが外れ、購読が終わります
- 有効なモードを外すと、先に `select` に入ります
- 組み込みのモードと地物の型の名前は使われているので、`add` はそれら
  に `alreadyExists` を投げます
- 拡張は、足したインスタンスに属します。ページにあるほかの draw の
  インスタンスからは見えません
- `draw.destroy()` は、先にプラグインを外し、それからほかの拡張を
  すべて外します

## 関連する例

- [Plugins](../examples/plugins.ja.md) では、独自のモード、受け取る
  イベント、API を持つプラグインを足し、そのための道具と節を標準の UI に
  足します。キーで、それらをまとめて取り除き、また足します
- [Labels that follow a drag](../examples/follow-drag.ja.md) では、
  描かれている形から HTML の札を置き、地物を動かして見せる sketch を
  足します。クリックは、その地物を描かれている所で選びます

## リファレンス

- [Plugin](../api/maplibre-gl-draw/interfaces/Plugin.md) と
  [PluginContext](../api/maplibre-gl-draw/interfaces/PluginContext.md)
- [ExtensionContext](../api/maplibre-gl-draw/interfaces/ExtensionContext.md)
- [ExtensionsCollections](../api/maplibre-gl-draw/interfaces/ExtensionsCollections.md)
  と [PluginsCollection](../api/maplibre-gl-draw/interfaces/PluginsCollection.md)
- [ModeFactory](../api/maplibre-gl-draw/type-aliases/ModeFactory.md)、
  [ModeHandler](../api/maplibre-gl-draw/interfaces/ModeHandler.md)、
  [ModeContext](../api/maplibre-gl-draw/interfaces/ModeContext.md)
- [InputHandlers](../api/maplibre-gl-draw/interfaces/InputHandlers.md)、
  [DrawPointerEvent](../api/maplibre-gl-draw/interfaces/DrawPointerEvent.md)、
  [DrawKeyEvent](../api/maplibre-gl-draw/interfaces/DrawKeyEvent.md)
- [SnapPreference](../api/maplibre-gl-draw/interfaces/SnapPreference.md)
- [SketchesCollection](../api/maplibre-gl-draw/interfaces/SketchesCollection.md)、
  [RenderedResource](../api/maplibre-gl-draw/interfaces/RenderedResource.md)、
  [DragResource](../api/maplibre-gl-draw/interfaces/DragResource.md)
- イベントの名前は [DrawEvents](../api/maplibre-gl-draw/interfaces/DrawEvents.md)
