<h1 align="center"><img src="public/quillmere.svg" alt="" width="40" height="40"> Quillmere</h1>

<p align="center"><strong>在自己的电脑上写 LaTeX 论文</strong><br>
A local LaTeX editor with visual editing, PDF preview and collaborative review.</p>

<p align="center"><strong><a href="https://github.com/wbx1220/Quillmere/releases/latest/download/Quillmere-Windows-x64.zip">下载 Windows x64 版（ZIP）</a></strong> · <a href="https://github.com/wbx1220/Quillmere/releases/latest">版本说明</a> · <a href="docs/guide.zh-CN.md">使用指南</a></p>

![Quillmere 的「莱茵档案」首页，编号 001 的卡匣从堆叠中抽起，右侧显示论文《有限采样下的信号重建》的主文档和最近编辑时间](docs/design-preview/rhine/library.png)

<p align="center">「莱茵档案」主题 · 悬停编号查看论文信息，单击卡匣继续写作</p>

Quillmere 把源码、可视化编辑和 PDF 放在同一个浏览器窗口里。可以从随附的中文论文开始，也可以把已有的 Overleaf 项目带回本机。论文以普通文件保存，排版交给你安装的 TeX 发行版。

在项目首页或编辑器点半明半暗的圆形图标，可选「纸上书房」「暗影书库」「莱茵档案」或「跟随系统」。浏览器会记住选择，PDF 始终显示论文原本的配色。[纸上书房实机图](docs/design-preview/atelier/visual.png) · [暗影书库实机图](docs/design-preview/shadow/visual.png) · [莱茵档案编辑器](docs/design-preview/rhine/editor.png)

## 快速开始

1. 下载上方的 **Windows x64 版**，在资源管理器中右击 ZIP，选择「全部解压」。
2. 打开解压后的 `Quillmere` 文件夹，双击 **`Quillmere.cmd`**。默认浏览器会打开「我的项目」。下载包已包含 Node.js 和应用依赖，首次启动也可离线。
3. 点开「研究笔记」开始写作。要编译 PDF，请先安装 **MiKTeX 或 TeX Live**，将所需引擎加入 PATH，再按 **`Ctrl+Enter`**。中文示例使用 XeLaTeX、`ctex` 和 Fandol 字体。[MiKTeX 下载](https://miktex.org/download) · [TeX Live](https://tug.org/texlive/)

Windows 发行版将论文保存在 `%LOCALAPPDATA%\Quillmere\data`，以后换用新版程序也可继续打开。[数据存储与备份](docs/guide.zh-CN.md#数据与代码)

**缺少宏包时**，先在编译日志中核对 TeX 发行版和宏包列表。如果显示「一键安装并重新编译」，点击即可调用本机的 TeX Live 或 MiKTeX，安装完成后自动保存并重编当前稿件。模板库项目、导入的 ZIP 和自己编写的论文都可以使用。若日志提示「需手动检查的文件」，请核对原始模板和引用路径。[查看宏包安装说明](docs/guide.zh-CN.md#在编译日志里补齐宏包)

## 从期刊或会议模板开始

在首页打开「模板库」，按期刊或会议名称、简称、出版社和年份搜索。点击「使用模板」，Quillmere 会从官方站点下载所选模板，创建项目并打开主文档。安装包只包含下载链接索引，论文文件保存在本地。[模板库使用指南](docs/guide.zh-CN.md#从模板创建项目)

## 从 Overleaf 继续写

从 Overleaf 下载论文的**源码 ZIP**。在 Quillmere 首页点「导入 Overleaf ZIP」，选好文件并确认项目名称。章节目录、图片、文献库和自定义样式都会按原路径导入。

第一次编译前，可在项目菜单的「主文档与编译器」里核对入口文件和引擎。Quillmere 支持 pdfLaTeX、XeLaTeX 与 LuaLaTeX，并按论文需要运行 BibTeX 或 Biber。要复现已有 PDF 的排版，本机也需要相应的字体、宏包和工具版本。

## 写作与审阅

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/design-preview/shadow/visual.png">
  <img src="docs/design-preview/atelier/visual.png" alt="在 Quillmere 中编辑《有限采样下的信号重建》，右侧同步查看编译后的 PDF 校样">
</picture>

- **正文和公式。** 在源码与可视化编辑之间切换，直接修改段落、公式和引用。复杂宏与环境可切回源码编辑，两种模式共用同一份 `.tex`。
- **主稿与附录。** 同一项目里可以放多份独立文稿。打开 `supplement.tex` 后按 `Ctrl+Enter`，就能单独编译附录。编辑章节时，Quillmere 会根据 `\input`、`\include` 或章节开头的 `% !TeX root` 找到对应入口。
- **连续阅读 PDF。** 在预览区滚动即可从第一页读到末页，手机上也可上下滑动。点源码与预览之间的箭头定位排版结果，双击任一页的正文可跳回对应源码。点击编译日志里的错误位置也能回到对应文件和行。
- **一起改稿。** 在受信任的局域网内邀请合作者，分别授予编辑、审阅或只读权限。编辑时可见对方的姓名和光标，也可以单独撤销自己的修改。
- **意见和修订。** 对选区发表评论、回复或解决讨论。审阅者提交的增删带有署名，作者可逐条接受或拒绝。[协作与邀请](docs/guide.zh-CN.md#邀请合作者) · [评论与审阅](docs/guide.zh-CN.md#选区评论和审阅)

## 管理论文

在编辑器的文件栏点「上传文件」，可将单个 `.tex`、`.bib`、`.sty` 或图片直接加到当前项目，也可以一次上传多个文件。右键点击文件或点文件名旁的「…」可下载原件，项目发起人也可在这里重命名或删除文件。章节改名后，记得更新正文里引用它的路径。

首页按最近修改时间排列项目。「莱茵档案」中，鼠标移到卡匣上即可查看论文名、主文档和最近编辑时间，点击卡匣就能继续写。项目资料旁的「…」可重命名、复制、归档或移入回收站。纸上书房和暗影书库把这些操作放在项目列表的行末。副本独立保存源码和编译设置。误删后，在「回收站」点「恢复」即可找回原稿和原来的链接。

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/design-preview/shadow/library.png">
  <img src="docs/design-preview/atelier/after-home.png" alt="Quillmere 的项目首页，可直接续写最近的文稿，也可从项目目录搜索、新建和导入论文">
</picture>

## 开发与测试

从源码运行需要含 npm 的 Node.js 22.13 或更新版本。克隆仓库后在根目录运行以下命令，再打开 `http://127.0.0.1:4317`。

```sh
npm ci --omit=optional
npm start
```

`npm run dev` 启动开发服务，`npm test` 运行 Node 测试。编译相关测试需要本机 TeX 工具链。

要重新构建 Windows 发行包，在 Windows 上的 Git 工作副本中运行 `python scripts/package-windows.py`（Python 3.9 或更高版本）。脚本校验官方 Node.js 运行时、安装锁定的生产依赖，并在 `dist/` 生成 ZIP 和 SHA-256 校验文件。

可从中文多文件样稿了解项目结构，或查看浏览器测试中的导入、协作和可视化编辑流程。[示例论文](examples/paper/) · [浏览器测试](test/browser/) · [数据存储与备份](docs/guide.zh-CN.md#数据与代码)
