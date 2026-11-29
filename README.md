<h1 align="center"><img src="public/quillmere.svg" alt="" width="40" height="40"> Quillmere</h1>

<p align="center"><strong>在自己的电脑上写 LaTeX 论文</strong><br>
A local LaTeX editor with visual editing, PDF preview and collaborative review.</p>

<p align="center"><a href="#快速开始">快速开始</a> · <a href="#从-overleaf-继续写">导入已有论文</a> · <a href="docs/guide.zh-CN.md">使用指南</a></p>

![Quillmere 编辑器，左侧可视化编辑论文，右侧显示同一篇论文编译后的 PDF](docs/assets/quillmere-workspace.png)

Quillmere 把源码、可视化编辑和 PDF 放在同一个浏览器窗口里。可以从随附的中文论文开始，也可以把已有的 Overleaf 项目带回本机。论文以普通文件保存，排版交给你安装的 TeX 发行版。

## 快速开始

1. 安装含 npm 的 **Node.js 22.13 或更高版本**，以及 **MiKTeX 或 TeX Live**。确保终端能运行所需的 TeX 引擎。随附的中文样稿使用 XeLaTeX、`ctex` 和 Fandol 字体。[Node.js 下载](https://nodejs.org/en/download) · [MiKTeX](https://miktex.org/download) · [TeX Live](https://tug.org/texlive/)
2. 克隆本仓库，或通过 GitHub 的 **Code → Download ZIP** 下载并解压。在 Windows 上，双击文件夹里的 **`Quillmere.cmd`**。首次启动会联网安装应用依赖，随后在默认浏览器打开「我的项目」。
3. 点开「研究笔记」，修改正文，按 **`Ctrl+Enter`** 编译。右侧会显示新的 PDF，双击 PDF 正文可回到对应的源码行。

需要在终端查看日志时，在仓库根目录运行以下命令。服务默认监听 `http://127.0.0.1:4317`。

```sh
npm ci --omit=optional
npm start
```

## 从 Overleaf 继续写

从 Overleaf 下载论文的**源码 ZIP**。在 Quillmere 首页点「导入 Overleaf ZIP」，选好文件并确认项目名称。章节目录、图片、文献库和自定义样式都会按原路径导入。

第一次编译前，可在项目菜单的「主文档与编译器」里核对入口文件和引擎。Quillmere 支持 pdfLaTeX、XeLaTeX 与 LuaLaTeX，并按论文需要运行 BibTeX 或 Biber。要复现已有 PDF 的排版，本机也需要相应的字体、宏包和工具版本。

## 写作与审阅

- **正文和公式。** 在源码与可视化编辑之间切换，直接修改段落、公式和引用。复杂宏与环境可切回源码编辑，两种模式共用同一份 `.tex`。
- **源码和 PDF。** 点源码与预览之间的箭头可定位排版结果。点击编译日志里的错误位置，能回到对应文件和行。
- **一起改稿。** 在受信任的局域网内邀请合作者，分别授予编辑、审阅或只读权限。编辑时可见对方的姓名和光标，也可以单独撤销自己的修改。
- **意见和修订。** 对选区发表评论、回复或解决讨论。审阅者提交的增删带有署名，作者可逐条接受或拒绝。[协作与邀请](docs/guide.zh-CN.md#邀请合作者) · [评论与审阅](docs/guide.zh-CN.md#选区评论和审阅)

## 管理论文

首页按最近修改时间排列项目。点论文名称继续写，点行末的「…」可重命名、复制、归档或移入回收站。副本独立保存源码和编译设置。误删后，在「回收站」点「恢复」即可找回原稿和原来的链接。

![Quillmere 项目首页，提供进行中、已归档和回收站视图，以及每篇论文的管理操作](docs/assets/quillmere-projects.png)

## 开发与测试

应用由 Node.js 本地服务和浏览器端 JavaScript 构成。`npm run dev` 启动开发服务，`npm test` 运行 Node 测试。编译相关测试需要本机 TeX 工具链。

可从中文多文件样稿了解项目结构，或查看浏览器测试中的导入、协作和可视化编辑流程。[示例论文](examples/paper/) · [浏览器测试](test/browser/) · [数据存储与备份](docs/guide.zh-CN.md#数据与代码)
