# 单位映射 · Native Chat v2

设计稿是 **dp 规格书**，不是像素画。设计稿里的 1 px 等于 Android 的 1 dp。

## 映射表

| 设计稿 | Web CSS | Android Kotlin |
| --- | --- | --- |
| 画布 390 × 844 | 390 × 844 px | 390 × 844 dp |
| 正文 16 | `font-size: 16px` | `fontSize = 16.sp` |
| 行高 1.6 | `line-height: 1.6` | `lineHeight = 25.6.dp` |
| 标题 20 | `font-size: 20px` | `fontSize = 20.sp` |
| 间距 16 | `16px` | `16.dp` |
| 圆角 12 | `12px` | `12.dp` |
| 描边 1 | `1px` | `1.dp` |

## 硬约定

- 字号只用 12 / 14 / 16 / 20 / 24。别写 10.5、11.5、13.5、15、17。
- 间距只用 4 的倍数：4 / 8 / 12 / 16 / 20 / 24 / 32。别写 6、10、18。
- 字重只用 400 / 500 / 600。
- Android 系统字体缩放锁在 1.0，sp 才等于 dp。
- 行高写死倍数，不写 `normal`。Android 默认行距和浏览器不同。
- 所有颜色、字号、间距、圆角只从 `tokens.css` 取。
- 真机校准：MuMu 固定分辨率，量 5 个关键元素的坐标和尺寸，对表写进 `docs/`。

## 配色来源

Claude Code Style 插件默认卡（`dsh-claude-style/docs/STYLE.md` 第 92 行与 generated:tokens 表）：
浅色画布 #ffffff、文字 #161616；深色画布 #191919、文字 #fdfdfd；强调色 #d97757 两端不变。
