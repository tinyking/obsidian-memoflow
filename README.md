# MemoFlow 随想流

> 本地优先（Local-first）的 Obsidian 随想记录与回顾插件。随手记录灵感、每日回顾、随机漫步、统计热力图，所有内容以纯文本 Markdown 列表保存到你自己的笔记里。
>
> 作者：**语霖** ·「执笔为语，心落成霖」 · [GitHub](https://github.com/tinyking/obsidian-memoflow)

MemoFlow 直接读写知识库中的 Markdown 列表项与 Canvas 画布节点，**不锁定专有数据格式**，并兼容 `- HH:mm 内容` 格式的日记条目。

## 安装

### 方式一：从 GitHub Release 手动安装（推荐）

1. 打开 [Releases 页面](https://github.com/tinyking/obsidian-memoflow/releases)，下载最新的 `memoflow-x.y.z.zip`（或分别下载 `main.js`、`manifest.json`、`styles.css`）。
2. 在你的知识库下创建目录 `.obsidian/plugins/memoflow/`，把插件文件放进去（最终结构为 `.obsidian/plugins/memoflow/main.js` 等）。
3. 重启 Obsidian（或按 `Ctrl/Cmd + R` 重新加载），进入 **设置 → 第三方插件**，关闭「安全模式」，找到 **MemoFlow** 并开启。
4. 点击左侧功能区的羽毛图标，或按 `Ctrl/Cmd + Shift + M` 快速记录第一条随想。

### 方式二：使用 BRAT 自动更新

1. 在 Obsidian 社区插件市场安装并启用 **BRAT**。
2. 在 BRAT 中添加仓库 `https://github.com/tinyking/obsidian-memoflow`，BRAT 会自动拉取 Release 并跟进后续更新。

### 兼容性

- 支持桌面端与移动端（`isDesktopOnly: false`）；本地 HTTP API 等 Node 网络能力仅在桌面端生效。
- 最低 Obsidian 版本：`1.5.0`。

## 核心功能

### 1. 五种保存位置自由切换
- **DAILY（每日笔记）**：默认写入 `10 Journal/YYYY-MM-DD.md`（目录可在设置中修改），格式 `- HH:mm 内容`。支持指定章节标题插入（例如填 `想法` 则插入到 `## 想法` 下），或插入顶部/底部。
- **JOURNAL（周期笔记）**：支持每日 / 每周 / 每月 / 每年笔记汇总。
- **FILE（单文件汇集）**：统一写入 `MemoFlow/inbox.md`（可自定义路径）。
- **MULTI（每条独立文件）**：每条随想单独生成一个 `.md` 文件，自动防重名。
- **CANVAS（Obsidian 画布）**：直接写入 `.canvas` 文件的文本节点，自动按网格排布。

### 2. 四种视图模式
- **列表视图**（卡片流）、**对话视图**（左右气泡聊天感）、**网格视图**、**瀑布流视图**（多列自适应）。

### 3. 筛选与搜索
- 搜索框语法：`#标签`、`-#排除标签`、`"精确短语"`、`path:目录`、`is:todo`、`is:done`、`is:pin`。
- 快捷筛选栏：全部时间 / 今天 / 昨天 / 近 7 天 / 近 30 天 / 近 90 天 / 近一年 / 自定义日期区间、待办状态、仅置顶、排序方式（最新 / 最早 / 标签最多）。
- 标签云一键筛选、多标签叠加筛选。

### 4. 回顾与统计
- **每日回顾**：任意日期切换、查看当日全部随想与标签汇总，一键生成复盘笔记到 `MemoFlow/Reviews/`。
- **随机漫步**：随机抽取过往灵感，支持限定数量与标签过滤，一键「换一批」。
- **统计热力**：累计记录数、活跃天数、当前连续 / 最长连续天数、今日目标进度条、全年热力图（点击日期直达当日回顾）、近 30 天趋势柱状图、高频标签 TOP 20、存储来源分布。

### 5. 图片粘贴与预览
- 在主界面输入框或快速捕获弹窗中按 **`Ctrl/Cmd + V`** 粘贴截图或剪贴板图片。
- 也可点击工具栏 **「图片」** 按钮选择本地图片，或直接把图片文件拖进输入框。
- 图片自动按 Obsidian「文件与链接 → 附件默认存放位置」规则保存入库并插入链接；缩略图右上角 `×` 只移除文本中的链接，不删除附件文件。

### 6. 卡片级操作
- **转待办 / 勾选完成**：一键同步写回源 Markdown 的 `- [ ]` / `- [x]`。
- **置顶**：添加 `#pin` 标记并自动排在列表前部。
- **归档**：移入 `MemoFlow/归档-YYYY.md` 并带 `#archived` 标记，默认视图自动隐藏。
- **回收站（软删除）**：删除的随想进入 `MemoFlow/.trash/deleted.md` 并记录来源，在「回收站」页可一键恢复原位置。
- **编辑与源码跳转**：编辑弹窗默认预览渲染效果（图片直接显示），点击「编辑原文」修改内容；点击来源文件名跳到源文件对应行。
- **分享金句卡片**：一键生成 4 种风格的高清 PNG 卡片（落款可在设置中自定义）。

### 7. 批量整理与知识流转
- 点击右上角 **「批选/整理」**，可勾选多条随想批量生成 **Canvas 画板**（按标签自动分组）或 **汇总到今日日记**。
- 支持一键流转到 Inbox、模型孵化区或选题草稿（目录结构可配合自己的笔记体系使用）。

### 8. URL 协议捕获与本地 HTTP API（桌面端）
- **URL 协议捕获**：在浏览器、快捷指令、Alfred/Raycast 中打开：

  ```
  obsidian://memoflow?content=你的想法%20%23标签&location=DAILY
  ```

  支持的参数：`content`（必填）、`location`（`DAILY` / `FILE` / `MULTI` / `JOURNAL` / `CANVAS`）、`target`（可选自定义路径）。

- **本地 HTTP API**：在设置页开启后（默认 `127.0.0.1:43998`）：

  ```bash
  # 健康检查（无需鉴权）
  curl http://127.0.0.1:43998/health

  # 写入一条随想
  curl -X POST http://127.0.0.1:43998/api/memos \
    -H "Content-Type: application/json" \
    -d '{"content":"来自 curl 的想法 #api","location":"DAILY"}'

  # 查询随想（支持 q / tag / limit 参数）
  curl "http://127.0.0.1:43998/api/memos?q=AI&limit=10"
  ```

  若在设置里填了 **访问令牌 Token**，请求需带 `-H "Authorization: Bearer 你的Token"`。服务默认仅监听 `127.0.0.1`，不会对外暴露。

## 快捷键与命令

- 快速捕获弹窗：默认 `Ctrl/Cmd + Shift + M`（可在 Obsidian 设置 → 快捷键中自定义）。
- 输入框内保存：`Ctrl/Cmd + Enter`。
- 内置命令（命令面板搜索 `MemoFlow`）：打开主界面、在右侧边栏打开、快速捕获、每日回顾、随机漫步、统计热力图、回收站、将编辑器选中文本捕获为随想。

## 本地开发

```bash
# 安装依赖
npm install

# 类型检查 + 生产构建（产物输出到 dist/）
npm run build

# 运行测试（核心单元测试 + Mock Vault 集成测试 + 生产包 DOM 冒烟测试，使用虚构 fixtures，不读取你的笔记）
npm test
```

将 `dist/` 下的 `main.js`、`manifest.json`、`styles.css` 复制到测试库的 `.obsidian/plugins/memoflow/` 即可调试。推送 `v*` 标签时，GitHub Actions 会自动构建、测试并发布 Release。

## License

[MIT](./LICENSE)
