# 原生字面资源

三套字体的静态 TTF 实例。源是可变字体 `design/app-v3/fonts/*.woff2`，只给网页 CSS 用；
Android 的 `Typeface.createFromAsset` 不认 woff2，所以这里烤成静态实例。

字重锁 400 / 600，对应 `DESIGN_SPEC.md §3` 的 400 / 500 / 600 三档里的常规与半粗。
Inter 的 `opsz` 锁 14（正文档）；Noto Serif 与 JetBrains Mono 只有 `wght` 一根轴。

转换方式（需 `fonttools` + `brotli`）：

```python
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

f = TTFont("design/app-v3/fonts/InterVariable.woff2")
instantiateVariableFont(f, {"opsz": 14.0, "wght": 400}, inplace=True, optimize=True)
f.save("app/src-tauri/android/fonts/inter-regular.ttf")
```

`tools/patch-android-gradle.mjs` 每次 `npm run android` 把整个目录拷进 gen 的
`src/main/assets/fonts/`。改字体请改这里，别改 gen 的副本。
