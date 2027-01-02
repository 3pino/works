# テーマの作り方

最終更新: v0.29.9

CSS ファイル 1 つで、アプリの色、フォント、文字の大きさ、余白、角の丸みなどを変えます。JS は使いません。対応するのは、Disnans・Fixplor・Hastrok・Kakiume・Offsave・Pinohub・Widfull です。Kakiume は、設定ツールの画面と入力中の候補ウィンドウです（候補ウィンドウには一部の値を使います。[Kakiume の説明](https://github.com/3pino/kakiume/blob/master/docs/tool.md#候補ウィンドウのテーマ)）。Widfull はロック画面を除きます。

## 使い方

- 「設定」の「テーマ」でスイッチを入れます。「全アプリ」は全部のアプリに反映します。「このアプリ」は、「全アプリと同じ」を切ると、そのアプリのみの組み合わせになります。
- 複数を選択できます。一覧の順に適用し、重なる指定は下のテーマになります。順番は、左端のつまみをドラッグして変えます。
- 「新しいテーマ」は、ひな型を作成して開きます。鉛筆のボタンは、そのテーマのファイルを開きます。保存すると、すぐ反映します。
- テーマは `~/.3pino-works/shared/themes/<名前>.css` です。名前の変更と削除は、このファイルで行います。名前を変えた場合は、選択し直します。
- 自分のデバイスの間でそろえるには、デバイスごとに Pinohub Sync の「アプリの設定」を開始します。
- Android では、選択と並べ替えのみできます。Android 11 以降で、Pinohub に「すべてのファイルへのアクセス」が必要です。
- 見た目が壊れた場合は、そのテーマのスイッチを切ります。設定の画面が見えない場合は、ファイルを修正するか削除します。

## AI に作らせる

PC で、AI に「`3pino-works theme guide` を読んで」と伝えます。作る・オンにする・誤りを調べる・画面を撮る手順があります。Pinohub が必要です。Kakiume の候補窓は `3pino-works kakiume guide` です。

## 書き方

アプリの色と大きさは、[`@3pino/design-system`](https://github.com/3pino/design-system/blob/master/src/tokens.css) の CSS 変数で決まります。テーマでは、この変数を上書きします。

`:root[data-app]` に書くと、ライトとダークの両方に反映します。色は `light-dark(ライト, ダーク)` で分けます。

```css
:root[data-app] {
  --accent: light-dark(oklch(0.49 0.15 355), oklch(0.8 0.1 355));
  --radius-sm: 2px;
}
```

アプリごとに変える場合は、`:root[data-app='disnans']` のように、アプリの名前を付けます。

画面の一部だけを変える場合は、`[data-part='名前']` を続けます。指定できるのは、Kakiume の候補ウィンドウです。

```css
:root[data-app='kakiume'] [data-part='candidate-window'] {
  --accent: light-dark(#555555, #bbbbbb);
}
```

フォント・余白・角の丸みのみのテーマも作れます。

```css
:root[data-app] {
  --font: 'Yu Mincho', 'Noto Serif CJK JP', serif;
  --space-5: 14px;
  --radius-sm: 0;
}
```

`:root[data-app]` の指定は、一覧の順に関係なく、`:root` のみの指定より優先されます。

`:root`・`@media (prefers-color-scheme: dark)`・`:root[data-theme='dark']` に分ける書き方も使えます。`:root` のみの指定は、ダークのときは反映されません。

色味のみを変える場合は、色相を指定します。

```css
:root[data-app] {
  --hue: 150;
}
```

### 色

値の色相は、`--hue`（アプリごと）と意味の色相で決まります。

| 変数 | 用途 |
| --- | --- |
| `--bg` | いちばん下の背景 |
| `--surface` | 一段浮いた面（サイドバー、カード、メニュー） |
| `--surface-2` | 二段浮いた面（ボタン、入力欄） |
| `--border` | 線 |
| `--text` | 文字 |
| `--text-muted` | 控えめな文字 |
| `--accent` | リンク、主なボタン、選択状態 |
| `--mention` | 自分宛ての強調 |
| `--danger`・`--success`・`--warning` | エラー・成功・警告 |
| `--shadow` | 浮いたもの（メニュー、ダイアログ）の影 |
| `--hue`・`--chroma` | 背景と文字の色相と彩度 |
| `--hue-accent`・`--hue-mention`・`--hue-danger`・`--hue-success`・`--hue-warning` | 意味の色の色相 |

`--on-accent`（アクセント色の上の文字）、`--accent-soft`・`--mention-soft`・`--danger-soft`（薄い背景）、`--hover` は、上の色から決まります。個別に上書きもできます。

`--bg` などを個別に変える場合は、`--hue` と `--chroma` もそろえます。そろえないと、指定していない面や線、フォーカスの枠に、元の色相が残ります。

文字と背景の明暗の比は、`--text` と `--bg` が 7 : 1 以上、`--text-muted` と `--bg` が 4.5 : 1 以上が目安です。

### 形・大きさ・フォント

| 変数 | 用途 | 標準 |
| --- | --- | --- |
| `--radius` | 角の丸み（カード、ダイアログ、メニュー） | `10px` |
| `--radius-sm` | 角の丸み（ボタン、入力欄、タグ） | `6px` |
| `--radius-xs`・`--radius-lg`・`--radius-xl`・`--radius-pill` | さらに小さい・大きい・吹き出し・丸 | `4px`・`14px`・`16px`・`999px` |
| `--fs-xs` … `--fs-2xl` | 文字の大きさ | `10px` … `24px` |
| `--fw-medium`・`--fw-semibold`・`--fw-bold` | 文字の太さ | `500`・`600`・`700` |
| `--lh-tight`・`--lh-body` | 行の高さ | `1.4`・`1.55` |
| `--space-1` … `--space-8` | 余白 | `2px` … `24px` |
| `--font`・`--mono` | 本文と等幅のフォント | |

Disnans には、チャットの画像の大きさの `--chat-image-max-height`（`30vh`）・`--chat-image-row-height`（`200px`）・`--chat-image-single-max`（`320px`）もあります。

### 変数より細かく変える

`body` や `.btn` などのセレクターも書き換えられます。ただし、アプリのクラス名と構造は、予告なく変わります。

画像とフォントは `url(data:…)` で埋め込みます。`@import` は使えません。
