# Quillmere 使用指南

Quillmere 是一个在本机运行的中文 LaTeX 编辑器。名字取自 *quill*（羽笔）与 *mere*（湖），意为在静水边用一支笔写下所思。打开编辑器即可在文件树、源码和 PDF 之间切换，文稿以普通 UTF-8 文件保存。[Overleaf 的编辑与编译流程](https://docs.overleaf.com/getting-started/recompiling-your-project)

## 启动

下载 [Windows x64 发行包](https://github.com/wbx1220/Quillmere/releases/latest/download/Quillmere-Windows-x64.zip)，在资源管理器中选择「全部解压」，把文件放到自己的可写目录。打开其中的 `Quillmere` 文件夹，双击 **`Quillmere.cmd`**。程序自带 Node.js 和应用依赖，会在默认浏览器中打开「我的项目」。可为启动文件创建桌面快捷方式。服务运行时也可以直接打开[本地项目首页](http://127.0.0.1:4317/)。

从源码开发时，请安装含 npm 的 Node.js 22.13 或更新版本。在项目目录运行以下命令，按 `Ctrl+C` 可结束前台服务。

```powershell
npm.cmd ci --omit=optional
npm.cmd start
```

编译 PDF 时，两种启动方式均使用本机的 MiKTeX 或 TeX Live。请将稿件需要的引擎和文献工具加入 PATH。中文示例使用 XeLaTeX、`ctex`、Fandol 字体、`geometry`、`amsmath`、`xcolor`。传统文献使用 BibTeX，采用 Biber 的稿件需要版本匹配的 `biblatex`、`biber` 和相关宏包。

## 写作

在项目首页或编辑器的半明半暗圆形图标处，可以选择「纸上书房」「暗影书库」或「跟随系统」。主题偏好保存在当前浏览器，同一工作区的其他标签页也会同步切换。暗影书库使用深色源码和可视化编辑区，PDF 校样显示论文的原始配色。

1. 首页按最近修改时间列出论文。点项目名即可继续上次的文件，也可以点「新建项目」，为新论文命名。写作时点左上角 Quillmere 可返回首页，项目菜单里也有「返回项目首页」。收藏编辑器地址可直达某篇论文。[Overleaf 项目首页与新建流程](https://docs.overleaf.com/getting-started/your-first-project)
2. 编辑 `main.tex` 或 `sections/reconstruction.tex`。新增文件时可直接填写 `sections/results.tex` 这样的路径，用 `\input{sections/results}` 在主文档中引用。
3. 编辑会自动保存。按 `Ctrl+S` 立即保存。点「编译」或按 `Ctrl+Enter` 会先保存，再编译当前文件对应的文档。例如，同一项目里有可以独立编译的 `main.tex` 和 `supplement.tex`，打开哪一份就编译哪一份。
4. 在右侧 PDF 预览中，用滚轮、触控板或手指上下滑动即可连续阅读。工具栏显示当前页和总页数，左右翻页按钮可逐页跳转，「适宽」可让页面适应预览栏宽度。编译报错时，点击日志中带文件名和行号的错误即可回到对应源码。
5. 通过「导出源码」下载 ZIP，其中保留了 `.tex` 等源文件和目录结构，可以继续在本地或 Overleaf 中编辑。

桌面上可以从「视图」选择并排、仅源码或仅 PDF。拖动中间的分隔条可调整两栏宽度，双击可恢复均分。点左侧文件图标可收起或展开文件与大纲。浏览器会记住这些设置。手机上用「文件」「编辑」「预览」三个标签切换。

在文件栏中点文件名旁的「…」，或右键点击文件，可以下载该文件的原件。项目发起人还可以在这里重命名或删除文件，删除前会出现确认框。若其他源码通过 `\input`、`\includegraphics` 等命令引用了改名的文件，记得同步更新这些路径。

打开章节时，Quillmere 会根据 `\input{…}` 和 `\include{…}` 中的文件路径寻找包含它的入口。若主文档也使用这一章，会优先选主文档。如果想指定另一份稿件，或项目通过自定义宏加载章节，可在章节开头写 `% !TeX root = ../supplement.tex`，路径从章节所在目录算起。找不到引用关系时会使用项目主文档。切换入口也会切换 PDF 预览，并保留项目菜单中的默认主文档设置。

源码默认按当前栏宽自动换行，左侧行号对应文件中的实际行。桌面「编辑」菜单和手机左上角的「…」都可以切换「源码自动换行」。[桌面工作区](editor-desktop.png) · [手机源码视图](editor-mobile.png)

在源码中选中文字后，点工具栏的粗体、斜体或公式按钮，会给选区加上对应的 LaTeX 标记。没有选区时，光标停在新插入的标记之间。工具栏上的撤销和重做与个人编辑历史共用。

### 可视化编辑

打开主文档或章节子文件，在编辑区左上角点「可视化」。可以直接编辑正文和简单标题，点击已排版的公式可修改表达式并预览。在正文中放置光标，用「∑」「文献引用」或「交叉引用」插入新对象。引用候选来自项目中的 BibTeX 条目、`\bibitem` 和 `\label`。窄栏上的「引用」菜单包含两种引用。

点「应用」或切回「源码」即可看到对应位置的 LaTeX，按 `Ctrl+Enter` 编译。两个模式共用同一份源码及个人撤销记录。切换本身不改文件。表格、绘图、复杂宏等内容显示为可点击的源码块，原有缩进、注释和定界符会保留。审阅建议与选区评论在源码界面处理，编译后的 PDF 给出论文的最终排版。

公式预览在本地使用随项目分发的 KaTeX 0.19.1，TeX 编译仍使用项目所选引擎。[KaTeX 发布版本](https://github.com/KaTeX/KaTeX/releases/tag/v0.19.1) · [同稿编译回归](../test/browser/visual_workflow.py)

## 在首页整理项目

在论文所在行点「更多操作」，可以重命名、复制、归档或移入回收站。重命名后，原书签和邀请链接继续指向同一篇论文。

- **复制**时可为副本命名。副本使用自己的项目地址，保留目录、源码、插图、参考文献、主文档和编译器设置。分享权限、评论与修订记录留在原稿中。[Overleaf 的项目复制规则](https://docs.overleaf.com/managing-projects-and-files/copying-a-project)
- 整理已结题的论文可选**归档**。需要重新放回常用列表时，切换到「已归档」，找到论文并恢复。
- 误把论文移入**回收站**后，在「回收站」中找到它并恢复即可。归档与移入回收站只调整项目在发起人首页的位置，受邀合作者仍能通过原链接继续工作。[Overleaf 的归档与恢复](https://docs.overleaf.com/managing-projects-and-files/archiving-deleting-and-leaving-projects) · [回收站与协作者](https://docs.overleaf.com/managing-projects-and-files/archiving-deleting-and-leaving-projects/deleting-a-project)

## 打开已有论文

1. 从 Overleaf 下载项目的源码 ZIP。在 Quillmere 首页点「导入 Overleaf ZIP」，选好文件，确认项目名称后导入并打开。在编辑器中也可以从项目菜单导入。每次导入都会创建独立项目。
2. Quillmere 保留 ZIP 中的相对路径、最外层文件夹、空目录和二进制资源。它优先识别根目录的 `main.tex`，也会识别其他含 `\documentclass` 的入口。可在项目菜单的「主文档与编译器」中切换入口或指定原项目使用的引擎。
3. 按 `Ctrl+Enter` 编译。编译工作目录是本次入口文件所在目录，项目根目录也加入 TeX 搜索路径。例如 `投稿/paper.tex` 可继续用 `\input{sections/results}` 引用 `投稿/sections/results.tex`。

新导入的 ZIP 默认自动识别编译器，优先读取主文件开头的 `% !TeX program = …`，其次参考导言区的宏包与文档类，普通稿件默认使用 pdfLaTeX。也可以手动指定 pdfLaTeX、XeLaTeX 或 LuaLaTeX，设置按项目保存。旧项目与中文模板沿用 XeLaTeX。普通 Overleaf 源码 ZIP 只携带项目文件，排版仍受本机 TeX 版本、字体及宏包影响。

Quillmere 根据本轮生成的控制文件运行 BibTeX 或 Biber，再重编译以更新文献编号和交叉引用。编译日志记录实际引擎、版本、文献工具及条目数。若投稿包只提供预编译的 `.bbl`，修改引用时需要补上相应的 `.bib`。本地编译使用当前系统用户的权限；LuaLaTeX 只应用于可信稿件。项目中的自定义 `latexmkrc` 会在日志中提示。

使用 T1 编码的 pdfLaTeX 期刊模板时，Overleaf 可能嵌入 CM-Super 轮廓字体。本机使用 EC/TC 位图回退时，书目页码的连接号可能无法正确复制。若编译日志出现相应提示，可在 MiKTeX 当前用户环境执行以下命令，再用原项目重编。TeX Live 环境可通过其包管理器安装 `cm-super` 并更新字体映射。[字体包说明](https://ctan.org/pkg/cm-super)

```powershell
miktex packages install cm-super
miktex fontmaps configure
```

当前接受标准 ZIP，压缩包上限 64 MiB，解压后总量上限 256 MiB。[ZIP 导入与编译回归](../test/import-workflow.test.mjs)

## 上传和引用插图

在文件树中选择目标目录，然后点击「上传图片」。可多选 PNG、JPEG 或 PDF 插图，也可选择整个图片文件夹。上传前可以修改目标目录，列表会显示每个文件最终写入的项目路径。选择文件夹时会连同文件夹名及子目录一起保留。单个文件上限 32 MiB，同名文件会显示冲突，可更换目标目录后重试。

点选已上传的 PNG 或 JPEG 可预览图片。插图面板提供相对于主文档的 `\includegraphics{...}` 命令，将它复制到已加载 `graphicx` 宏包的文稿中即可。导出源码 ZIP 时也会包含这些插图。

## 邀请合作者

1. 打开论文，点右上角「分享」。填好「我的显示姓名」，再为每位合作者输入姓名，选择「可编辑」「可审阅」或「只读」，点「创建邀请」。分别把每个人的专属链接发给本人。Quillmere 按链接识别成员，转发链接会把同一姓名和权限一起转交。
2. 打开底栏「在线成员」可以看到谁在线。两人打开同一份文本时，源码区用带姓名的彩色光标显示对方的位置。只读成员可以阅读源码、移动光标、看 PDF。发起人编译成功后，各人的 PDF 预览会更新。
3. 在源码区按 `Ctrl+Z` 或 `⌘Z` 撤销自己在这个窗口对当前文件做的修改。用 `Ctrl+Shift+Z` 或 `⌘Shift+Z` 重做。别人同时插入的文字会保留。临时断网时保留当前标签页，恢复连接后会补同步。遇到无法自动合并的版本，可先下载本地草稿。
4. 发起人可以在「分享」里更改某一位成员的权限，或点击其姓名旁的「撤销」。已经打开的访客窗口会更新。若对方在切为只读时还有未同步的修改，可在原窗口下载草稿。旧版本生成的共享链接会显示为「旧版共享链接」，可单独改权或撤销。

个人撤销记录只存在于当前编辑窗口。关闭或刷新页面，或因操作记录缺失而重新载入文件快照后，该文件的撤销记录会清空。

发起人的工作台地址是 `http://127.0.0.1:4317`。创建邀请时，Quillmere 在本机局域网地址另开访客端口，默认为 `4318`。重启时会恢复已有邀请。多网卡设备可在启动前用 `MOYE_SHARE_HOST` 指定本机的局域网 IPv4 地址，用 `MOYE_SHARE_PORT` 指定访客端口。若链接显示 `127.0.0.1`，只能在同一台电脑上打开。局域网共享使用 HTTP，适用于受信任的网络。

## 选区评论和审阅

选中一段正式源码，点「评论」→「发表评论」。合作者可以回复，发起人和编辑者可以解决或重新打开讨论。审阅者也可以处理自己发起的讨论。点击评论中的原文摘录可回到对应位置。即使同一句出现多次，锚点也跟随最初选中的那一处；如果整段原文被删除，讨论会保留并提示原文已删除。

给合作者「可审阅」权限后，对方可以在修订草稿中直接增删文字。点击「提交修订」后，发起人或编辑者打开当前文件的「修订」，可查看作者和增删标记，逐条「接受」或「拒绝」。正式源码和下一次编译只包含已接受的改动。相同位置的原文已被别人改写时，界面提示冲突，可拒绝该条并重新提出。发起人或编辑者也可以手动「进入修订模式」。

## 源码与 PDF 双向定位

编译论文后，把光标放在主文件或子文件的一行，点分隔条的向右箭头，或在源码区按 `Ctrl+Alt+J`（macOS 用 `⌘+Alt+J`）。内置预览会翻到对应页面并高亮排版位置。双击 PDF 正文可以跳回对应文件和行。向左箭头可从当前预览区域回到源码。定位依赖本机 TeX 发行版的 `synctex` 程序与这次成功编译的映射。目标源文件有变动时需要重新编译，宏和浮动图表可能对应附近的源码行。

讨论、建议和定位映射保存在项目数据目录，导出源码 ZIP 时只打包正式稿和素材。备份整个 `data/` 可连同这些数据一起保留。

## 异地协作

**几位固定合作者跨网络使用。** 可以沿用 Quillmere 现有的邀请流程。发起人和合作者安装 Tailscale，加入同一个私有网络，并允许合作者访问发起人设备的 TCP 4318。保存当前论文，停止正在运行的 Quillmere 实例，在发起人电脑的项目目录从 PowerShell 启动：

```powershell
$env:MOYE_SHARE_HOST = (tailscale ip -4).Trim()
$env:MOYE_SHARE_PORT = '4318'
.\Quillmere.cmd
```

发起人仍用 `http://127.0.0.1:4317` 打开工作台，在「分享」中复制成员各自的链接。新复制的链接会使用发起人的 Tailscale IPv4。让一位合作者用另一处 Wi-Fi 或手机热点打开，验证能看到对方的修改和编译结果。主机要保持开机、联网。若连接不到，检查 Tailscale 访问规则和主机对这张虚拟网卡的 4318 入站规则。此方式适合双方都能安装客户端的团队。[Tailscale 入门](https://tailscale.com/docs/how-to/quickstart) · [查询设备的 IPv4](https://tailscale.com/docs/reference/tailscale-cli#ip)

**只需浏览器就能加入。** Quillmere 要有一台持续在线的服务器、固定域名和 HTTPS 入口。当前邀请生成及 Host/Origin 检查都使用实际监听的 HTTP 地址；部署版需支持显式配置可信的 HTTPS 公共地址，并用它生成邀请、验证浏览器请求。反向代理应即时转发 SSE 事件，让批注、权限和正文及时更新。保持发起人管理入口私有，或为远程项目所有者补上登录、会话和项目授权。编辑服务持久化项目文件与评论、修订数据并备份。公开接收其他人的稿件时，把 TeX 编译放入受 CPU、内存、时长和文件访问限制的独立工作环境。第一版可以继续使用单个编辑服务，已有的提交确认、并发合并和重连逻辑均可复用。[Caddy 反向代理与流式响应](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) · [Overleaf 关于编译隔离的说明](https://docs.overleaf.com/on-premises)

## 数据与代码

下表中的 `data/` 指论文数据目录。Windows 发行版默认使用 `%LOCALAPPDATA%\Quillmere\data`，可直接粘贴到资源管理器地址栏。源码版默认使用仓库里的 `data`。

| 位置 | 用途 |
| --- | --- |
| `data/projects/<id>/source/` | 每份文稿的源文件、图片与原始目录结构 |
| `data/projects/<id>/output/` | 已编译入口的 PDF 与 SyncTeX 定位数据 |
| `examples/paper/` | 新建项目使用的中文、多文件论文模板 |
| `public/` | 浏览器端的编辑器、文件树和 PDF.js 预览 |
| `server.mjs` | 项目存储、自动保存和本机 HTTP 接口 |
| `collaboration.mjs`、`public/collab-client.js` | 文本操作合并、版本确认、断线补同步 |
| `sharing.mjs` | 项目邀请、访客监听、在线状态和项目事件 |
| `compiler.mjs` | 编译器识别、多遍排版、BibTeX/Biber、错误行解析和 PDF 发布 |
| `archive.mjs` | 源文件 ZIP 导出 |
| `import-zip.mjs` | ZIP 完整性与路径检查、解压和入口识别 |

备份整个 `data/` 可保留所有项目及其最近的 PDF。环境变量 `LATEX_STUDIO_DATA` 可指定其他数据目录，`PORT` 可更换端口。开发时可运行 `npm run dev`，服务端代码改动后会自动重启。

修改代码后可运行 `npm test`。测试覆盖 ZIP 导入、上传图片、嵌套入口编译、错误定位、保留上一版 PDF、源码 ZIP 往返、并发编辑、修改重试和访客访问权限。

在 Windows 上运行 `python -B test/windows/launch.py`，可用临时项目检查双击入口、并发启动、复用服务和端口冲突。

## 开发方向

协作的后续工作包括账号登录与邮箱邀请，以及可回看的项目版本历史。[现有协作流程测试](../test/browser/collaboration.py)
