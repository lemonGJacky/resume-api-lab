# 简历 API 测试台

这是一个临时、独立的小工具，用来批量测试不同 API/模型在中文简历上的效果，不依赖 TalentHub 主应用。

## 启动

```bash
cd try
docker compose up --build
```

打开：

```text
http://localhost:3099
```

如果 Docker Desktop 拉不到 Docker Hub 的 `node:20-alpine`，当前配置已经默认使用华为云 DDN 代理镜像：

```text
swr.cn-north-4.myhuaweicloud.com/ddn-k8s/docker.io/library/node:20-alpine
```

如果你的 Docker Hub 网络恢复了，也可以切回官方镜像：

```powershell
$env:NODE_BASE_IMAGE="node:20-alpine"
docker compose up --build
```

## 使用方式

1. 添加一个或多个 runner。每个 runner 代表一个中转站/API 网关。
2. `mode=text` 用于普通文本解析，支持 `txt/md/pdf/docx` 文本提取。
3. `mode=ocr` 用于视觉/OCR 解析，支持图片，并会把 PDF 页面渲染成 PNG 后发给 OCR 模型。
4. 每个 runner 可以填多个模型，每行一个。
5. 设置并发数、超时、PDF OCR 最大页数。
6. 如果只是排查耗时，建议 `Output mode` 使用默认的 `resume-text`，模型只输出整理后的简历正文。
7. 如果要评估真实 TalentHub 业务效果，请切到 `structured-json`；该模式已对齐主系统的字段解析、风险/面试问题、整理文本三类业务提示词和 JSON 结构。
8. 上传简历后点击 `Run benchmark`，查看每个中转站/模型的平均耗时、成功率、分数和原始输出。

评分是启发式评分，适合第一轮筛模型：

- JSON 是否可解析。
- 关键字段是否填充。
- 关注关键词是否保留。
- 输出是否有明显拒答/模板化内容。
- 正文整理长度是否合理。
- 请求耗时和失败率。

API Key 不会写入文件；前端只会在点击测试时把它提交给本地测试服务。

## 多中转站对比

推荐至少建两类 runner：

- `text` runner：测试普通解析模型，比较结构化 JSON 输出和耗时。
- `ocr` runner：测试视觉/OCR 模型，比较图片简历或扫描版 PDF 的 OCR+解析效果。

OCR 的 PDF 转图片依赖容器内的 `pdftoppm`，Dockerfile 会安装 `poppler-utils`。
