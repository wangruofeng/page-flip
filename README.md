# PageFlip · 可复用的翻页动效

> 🌐 在线体验：<https://blog.wangruofeng007.com/page-flip/>

从 [sketchbook](https://github.com/MengTo/sketchbook) 项目里抽取出来的「翻页」效果，封装成一个**无依赖、无构建**的原生 JS 类。

翻动的叶子不是铰链上的一块平板，而是一串嵌套的细条（strip）——它们的切线扫过一段弧，
于是纸面沿宽度方向真正弯起来，像纸那样弯，而不是像门那样转。每条 strip 带正反两面
（`backface-visibility` 负责翻面），外加随叶子角度变化的 shading 渐变与一道 specular 高光；
书下方还有三层 contact shadow，叶子腾空时一起减弱。

- 两个文件：`page-flip.css` + `page-flip.js`
- 视觉与手感与原项目**完全一致**（几何、弹簧物理、光影、投影均为忠实移植）
- 放大镜 / 指针视差 / 开场翻页 为**可选增强**，默认关闭

## 安装

无构建步骤。引入两个文件即可：

```html
<link rel="stylesheet" href="page-flip.css">
<script src="page-flip.js"></script>
```

`page-flip.js` 会把 `PageFlip` 类挂到全局 `window` 上。如需 ES 模块方式，自行包一层 `export default PageFlip` 即可。

## 基本用法

```js
const book = new PageFlip(document.getElementById('host'), {
  pages: ['a.png', 'b.png', 'c.png'],   // 必填，每项 = 一整张跨页图
});

book.next();        // 下一页
book.prev();        // 上一页
book.goTo(2);       // 跳到第 3 张（相邻则动画，否则瞬切）
book.destroy();     // 销毁、移除监听
```

`#host` 是任意块级容器，组件会往里面塞一个 `.pf-wrap` 并管理其内部全部 DOM 与样式。
尺寸由容器宽度决定，最大宽度可用 CSS 变量 `--pf-maxw`（默认 `900px`）控制：

```css
#host{ --pf-maxw: 720px; }
```

## 选项

| 选项 | 类型 | 默认 | 说明 |
|---|---|---|---|
| `pages` | `string[] \| {src}[]` | — | **必填**。每项是一整张跨页图（spread）。 |
| `aspectRatio` | `number` | `1760/1240` | 跨页 宽/高。 |
| `strips` | `number` | `18` | 弯页细条数量，越大越平滑、越耗性能。 |
| `span` | `number` | `0.449` | 书脊到外缘的弯页跨度占比。 |
| `beta` | `number` | `0.60` | 弧的峰值弯曲量（弧度）。 |
| `padding` | `number` | `0.218` | shading / 高光的上下内边距占比。 |
| `startPage` | `number` | `0` | 初始页索引。 |
| `loop` | `boolean` | `true` | 是否首尾循环；`false` 时到头禁用对应箭头。 |
| `draggable` | `boolean` | `true` | 是否允许拖拽 / 点击翻页。 |
| `keyboard` | `boolean` | `false` | 方向键翻页（需先聚焦书本，舞台会加 `tabindex`）。 |
| `arrows` | `boolean` | `true` | 是否渲染左右箭头按钮。 |
| `reducedMotion` | `'auto' \| bool` | `'auto'` | 减少动效；`'auto'` 跟随系统偏好，为真时翻页瞬切、不开场。 |
| `parallax` | `boolean` | `false` | **可选增强**：指针倾斜 + 经 API 缩放。 |
| `loupe` | `boolean` | `false` | **可选增强**：放大镜。 |
| `intro` | `boolean` | `false` | **可选增强**：开场连续翻页。 |
| `introLand` | `number` | `min(6, N-1)` | 开场翻页最终落地的页索引。 |
| `captions` | `true \| string[]` | `null` | 渲染标题并在翻页中途交叉淡入；`true` 时取 `page.title`。 |
| `hint` | `string` | `null` | 底部操作提示，首次交互后淡出。 |
| `onChange` | `(i, page) => {}` | — | 翻完落定到新页时触发。 |
| `onTurn` | `(t, from, to, dir) => {}` | — | 翻动过程中持续触发（`t∈[0,1]`）。 |

## 方法

| 方法 | 说明 |
|---|---|
| `next()` / `prev()` | 翻一页（弹簧动画）。 |
| `goTo(i)` | 跳到指定页；相邻则动画，否则瞬切。 |
| `getIndex()` / `getPage()` | 当前页索引 / 对象。 |
| `enableLoupe(bool)` | 运行时开关放大镜。 |
| `enableParallax(bool)` | 运行时开关视差倾斜。 |
| `setZoom(z)` / `zoomIn()` / `zoomOut()` / `getZoom()` | 缩放（视差开启时才有意义）。 |
| `playIntro()` | 手动触发一次开场翻页。 |
| `destroy()` | 取消 RAF、断开监听、移除 DOM。SPA 切换路由时调用。 |
| `ready` | `Promise<PageFlip>`，图片预加载完成后 resolve。 |

## 可选增强

### 视差倾斜 `parallax`

书会朝光标方向轻微倾斜（默认 ±4.5°/±7°），双击书本回到 100% 缩放。
**注意**：与原项目不同，这里的 `pointermove` 监听挂在**容器内**（不会抢占整页光标）。

```js
new PageFlip(host, { pages, parallax: true });
book.zoomIn();   // 1.16×
```

### 放大镜 `loupe`

一支真正放在书上的放大镜：拖动它穿过书页，它会留在你放下的地方；翻动的叶子扫过时还会把它推开。
它依赖内部缩放 `view.z`，而视差关闭时 `view.z` 恒为 1，**因此放大镜可独立于视差使用**。
触屏设备（`pointer: coarse`）自动隐藏，书退化为点击翻页。

```js
new PageFlip(host, { pages, loupe: true });
```

### 开场翻页 `intro`

加载后以固定节拍连续翻过整本，带方向运动模糊，最终落在 `introLand`。
小屏 / 触屏 / 减少动效模式下自动跳过、直接落地。

```js
new PageFlip(host, { pages, intro: true, introLand: 6 });
```

## 回调：用 `onTurn` 自己做标题交叉淡入

如果不想用内置 `captions`，可以监听 `onTurn` 自己驱动任何 UI：

```js
new PageFlip(host, {
  pages,
  onTurn: (t, from, to, dir) => {
    // t ∈ [0,1]：0 = 完全在 from 页，1 = 完全在 to 页
    label.style.opacity = t < 0.4 ? 1 - t / 0.4 : (t - 0.6) / 0.4;
  },
});
```

## 数据模型

每张图是**一整页跨页 spread**（一本书打开后的左右两页合一）。
翻页时，弯页的正面贴 `from` 页的对应半边、背面贴 `to` 页的对应半边，由 `background-position`
算出，因此**只需提供整张跨页图**即可。若需要「左右两页分别成图」的模型，可后续扩展。

## 与原项目的差异（为「可复用」而做）

- 去掉全局监听：交互 / 拖拽改挂在容器内，尺寸用 `ResizeObserver`，键盘作用于聚焦态。
- 全量命名空间化：类名 `pf-*`、自定义属性 `--pf-*`，与他处样式互不干扰。
- 增强 option 化：视差 / 放大镜 / 开场默认关闭，核心更轻。
- 提供 `destroy()` 便于在 SPA 中清理。
- 不含站点专属内容（顶栏、About、Plates 索引、Contact、特定字体与背景）。

## 本地预览

```sh
# 在仓库根目录
python3 -m http.server 4173
# 打开 http://localhost:4173/page-flip/index.html
```

`index.html` 自带了示例图（`images/`，9 张跨页，无需引用外部资源），并提供放大镜 / 视差 / 开场三个开关。
也支持 query 预置：`?loupe=1&parallax=1&intro=1`、`?reduced=1`、`?nointro=1`。

## 来源与声明

本项目存在如下溯源链：

- **更早的源头**：[matthewyuart/personalportfolio](https://github.com/matthewyuart/personalportfolio) —— sketchbook 即基于该项目改造而来。[在线体验 →](https://matthewyu-dev.vercel.app/)
- **直接上游**：[MengTo/sketchbook](https://github.com/MengTo/sketchbook) —— 本项目基于它抽取、封装而来。
- 上述各作品的翻页效果设计与视觉，版权均归各自原作者所有。
- 本项目仅供**学习交流**使用，不得用于商业用途。若原作者认为存在侵权之处，请联系删除。

## 许可证

[MIT](./LICENSE) © wangruofeng
