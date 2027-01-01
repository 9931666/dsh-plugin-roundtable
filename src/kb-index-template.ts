/**
 * 知识库索引约定（rc.21 M6，v2 §2.9）。
 *
 * 纯数据模块：文件名约定与整理模板同时被服务端（索引检测/草稿生成）与
 * 浏览器端（知识库面板的「复制整理模板」）使用，避免两处漂移。
 * 文档 `docs/KB-INDEX-TEMPLATE.md` 与本文件模板逐字一致（有测试断言）。
 *
 * @module dsh-plugin-roundtable/kb-index-template
 */

/** 可识别为「知识库已有索引」的文件名（按优先顺序）。 */
export const KB_INDEX_FILE_NAMES: readonly string[] = ['AI-INDEX.md', 'INDEX.md', 'index.json']

/** 索引草稿固定写入的文件名。 */
export const KB_INDEX_DRAFT_FILE = 'AI-INDEX.md'

/** 可复制的 Markdown 整理模板。 */
export const KB_INDEX_TEMPLATE = `# 知识库索引整理模板（AI-INDEX.md）

> 用途：让进入这个知识库的人/AI 先用几行看懂有什么、先读什么。
> 建议存为 \`AI-INDEX.md\`（首选）、\`INDEX.md\` 或 \`index.json\`。未整理也能照常使用，不阻断会议。

## 1. 知识库概况
- 主题：
- 维护人：
- 最后更新：
- 信任说明（哪些目录可放心直接引用 / 哪些需要核对原文）：

## 2. 文件清单
| 相对路径 | 用途 | 标签 | 建议读取顺序 | 最后更新时间 | 信任说明 |
|---|---|---|---|---|---|
| docs/example.md | 例：方案总览 | 方案, 总览 | 1 | YYYY-MM-DD | 已评审，可信 |
| docs/notes/raw.md | 例：原始调研笔记 | 调研, 原始 | 2 | YYYY-MM-DD | 未整理，引用前核对 |

## 3. 建议读取顺序
1. 先读……（说明为什么）
2. 需要……时再读……

## 4. 整理提示
- 每个文件至少写清用途与标签；原始/未核对资料请在「信任说明」里标明。
- 新增或删除文件后顺手更新本表；可用圆桌会议知识库面板的「生成索引草稿」先扫出路径/大小/行数/首个标题。
- JSON 清单可选格式：\`{ "files": [{ "path": "…", "purpose": "…", "tags": [...], "readOrder": 1, "updatedAt": "…", "trust": "…" }] }\`。
`
