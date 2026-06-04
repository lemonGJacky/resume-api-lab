const express = require('express')
const multer = require('multer')
const mammoth = require('mammoth')
const pdfParse = require('pdf-parse')
const path = require('path')
const fs = require('fs/promises')
const os = require('os')
const { execFile } = require('child_process')
const { promisify } = require('util')

const execFileAsync = promisify(execFile)

const app = express()
const evaluationJobs = new Map()
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 35 * 1024 * 1024,
    files: 40,
  },
})

app.use(express.json({ limit: '30mb' }))
app.use(express.static(path.join(__dirname, 'public')))

const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.bmp'])
const BUSINESS_POSITIONS = ['会计', '法务', '研发工程师', '算法工程师', '产品经理', 'infra', 'HR']
const BUSINESS_EDU_TAGS = ['C9', '985', '211', '双一流', '硕士', '博士', '本科', '专科', '海归']

function safeText(value, max = 40000) {
  return String(value || '')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim()
    .slice(0, max)
}

function normalizeFileName(file) {
  try {
    return Buffer.from(file.originalname, 'latin1').toString('utf8')
  } catch (_) {
    return file.originalname || 'upload'
  }
}

function splitLines(value) {
  return String(value || '')
    .split(/[\n,，;；]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function splitKeywords(value) {
  return splitLines(value).flatMap((item) => item.split(/\s+/)).filter(Boolean)
}

function imageMimeType(fileName, mimeType) {
  const ext = path.extname(fileName).toLowerCase()
  if (String(mimeType || '').startsWith('image/')) return mimeType
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg'
  if (ext === '.png') return 'image/png'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  if (ext === '.bmp') return 'image/bmp'
  return ''
}

async function extractFile(file) {
  const fileName = normalizeFileName(file)
  const ext = path.extname(fileName).toLowerCase()
  const base = { fileName, size: file.size, ext, mimeType: file.mimetype || '' }

  if (['.txt', '.md', '.json', '.csv'].includes(ext)) {
    return { ...base, text: safeText(file.buffer.toString('utf8')) }
  }

  if (ext === '.pdf') {
    const parsed = await pdfParse(file.buffer)
    return { ...base, text: safeText(parsed.text) }
  }

  if (ext === '.docx') {
    const parsed = await mammoth.extractRawText({ buffer: file.buffer })
    return { ...base, text: safeText(parsed.value) }
  }

  if (IMAGE_EXTS.has(ext)) {
    return { ...base, text: '', note: '图片文件：正式测试时请使用 OCR 通道。' }
  }

  return { ...base, text: '', error: '暂不支持该文件类型，请使用 txt/md/pdf/docx 或图片。' }
}

function buildTextPrompt(task, resumeText, expectedKeywords) {
  const keywordHint = expectedKeywords.length
    ? `\n额外关注关键词：${expectedKeywords.join('、')}。如果简历中出现，请尽量在对应字段或输出中保留。`
    : ''

  if (task === 'polish') {
    return `你是招聘系统的简历文本清洗助手。你的任务是把 PDF/DOCX 抽取出来的凌乱纯文本整理成人类可读的简历正文。
规则：
1. 只做清洗、断句、分段、去除明显 OCR/抽取噪声，不要新增原文没有的信息。
2. 不要总结，不要缩写，不要改写成评价语气，不要删除姓名、联系方式、学校、公司、岗位、项目、时间、技能、证书等事实。
3. 修复异常空格、重复标题、断裂的年月日、被拆散的邮箱/手机号、明显重复字符。
4. 某段无法判断含义时保留原文，不要编造。
5. 只输出 JSON：{"polishedText":"整理后的完整简历文本"}
${keywordHint}

请整理以下简历纯文本：

${resumeText}`
  }

  if (task === 'insight') {
    return `你是资深招聘面试官，既懂技术面，也关注候选人与岗位的整体匹配度。根据简历全文输出 JSON，不要 markdown。
字段说明：
1. specialSituation：最终会展示为“风险提醒”。请分析候选人的教育、实习、工作经历、项目描述和岗位匹配中可能影响后续面试推进的风险点。
重点留意：
- 年龄或职业阶段异常：如能从毕业时间/出生年份/工作年限推断候选人超过 40 岁，或职业阶段与应聘岗位明显不匹配，只提示“职业阶段/岗位匹配需确认”，不要做歧视性判断。
- 成绩或基础偏弱：如 GPA、绩点、排名、核心课程成绩明显偏低，或成绩描述过少但简历强依赖学历背书。
- 时间线风险：超过 3 个月空窗、明显 gap、休学/延期、学历时间线异常、应届未毕业、频繁跳槽。
- 项目真实性和深度：项目描述宏大但缺少个人职责、指标、落地结果；大量堆砌 buzzword；“负责/参与”很多但难看出实际贡献。
- 匹配风险：项目经历、专业背景、实习/工作内容与应聘岗位或公司岗位方向不对口，关键能力短板，经验深度不足。
用 1-3 句中文概括，要求客观、克制、像招聘团队内部备注；如果没有明显风险则填 "无"。
2. interviewQuestions：恰好 5 条面试追问，完整中文问句，字符串数组。
要求：
- 每条必须是完整问句，不是标题+问号。
- 技术/项目深化控制在 3-5 条，剩余 0-2 条可围绕简历里的非技术风险或匹配问题追问。
- 非技术问题也必须紧扣简历事实，不要问泛泛的“你的优缺点是什么”。
- 5 条之间禁止重复同一句式，尤其不要都以“这块你们具体是怎么做的”收尾。
- 每条只问一件事，不要长串反问。
只输出 JSON：{"specialSituation":"","interviewQuestions":["","","","",""]}
${keywordHint}

简历文本：
${resumeText}`
  }

  return `你是招聘简历结构化提取助手。根据简历纯文本，提取字段并输出 JSON，不要 markdown 代码块。
规则：
1. candidateName：候选人真实姓名，最重要。优先从简历首页/页首个人信息区提取，常见位置在顶部、联系方式旁、最大字号中文名。不要取公司名、项目名、学校名、岗位名。若有中英文并列，以中文名为准；仅英文时可输出英文名。无法判断则空字符串。
2. gender：男/女/空。
3. phone：中国大陆 11 位手机号，1 开头，仅输出数字；不要与邮箱合并；无则空。
4. email：标准邮箱，如 name@qq.com；域名必须是 qq.com 等正常写法，不要输出倒序域名；无则空。
5. tags：仅从下列项中选择简历明确体现或强烈暗示的院校/学历标签，不要臆造，不要输出岗位：${BUSINESS_EDU_TAGS.join('、')}。C9 仅当本科/硕士/博士就读院校属于九校联盟时使用；已是 C9 则不必再标 985；非 C9 的 985 院校标 985。
6. position：从下列公司统一岗位中选择最匹配的一项，无法判断则空：${BUSINESS_POSITIONS.join('、')}。
7. isIntern：是否实习生。输出“是”或“否”：简历标题/求职意向含“实习”、在读学生实习、经历以实习为主则“是”；仅全职社招则“否”；无法判断则空。
只输出 JSON：{"candidateName":"","gender":"","phone":"","email":"","tags":[],"position":"","isIntern":""}
${keywordHint}

简历文本：
${resumeText}`
}

function buildResumeTextPrompt(resumeText, expectedKeywords) {
  const keywordHint = expectedKeywords.length
    ? `\nImportant keywords to preserve/check: ${expectedKeywords.join(', ')}`
    : ''

  return `You are a Chinese resume text normalizer. Output only the cleaned resume text.
Rules:
1. Do not output JSON or Markdown.
2. Do not add facts that are not in the input.
3. Preserve names, contacts, schools, companies, projects, skills, dates and titles.
4. If the input is already clean, keep it concise and readable.
${keywordHint}

Resume text:
${resumeText}`
}

function buildOcrPrompt(task, fileName, expectedKeywords) {
  const keywordHint = expectedKeywords.length
    ? `\n额外关注关键词：${expectedKeywords.join('、')}。如果图片/PDF 中出现，请尽量在 OCR 文本和对应字段中保留。`
    : ''

  return `你是严格的中文简历 OCR 与结构化提取助手。请先读取图片/PDF 页面中的可见文字，再按照人才库真实业务字段输出 JSON，不要 markdown。
文件名：${fileName}
规则：
1. 只使用图片/PDF 中可见文字，不要编造。
2. 保留姓名、联系方式、学校、公司、项目、技能、时间线、岗位等关键信息。
3. 无法识别的字段使用空字符串或空数组。
4. candidateName：候选人真实姓名，不要取公司名、项目名、学校名、岗位名。
5. phone：中国大陆 11 位手机号，仅输出数字。
6. email：标准邮箱，域名必须是正常顺序。
7. tags：仅从 ${BUSINESS_EDU_TAGS.join('、')} 中选择院校/学历标签。
8. position：仅从 ${BUSINESS_POSITIONS.join('、')} 中选择最匹配的一项，无法判断则空。
9. isIntern：输出“是”或“否”，无法判断则空。
只输出 JSON：
{"candidateName":"","gender":"","phone":"","email":"","tags":[],"position":"","isIntern":"","rawOcrText":"从所有页面读取到的纯文本"}
${keywordHint}`
}

function buildOcrTextPrompt(fileName, expectedKeywords) {
  const keywordHint = expectedKeywords.length
    ? `\nImportant keywords to preserve/check: ${expectedKeywords.join(', ')}`
    : ''

  return `You are a strict OCR engine for Chinese resumes. Output only the readable resume text.
Rules:
1. Do not output JSON or Markdown.
2. Read all visible text from the image/PDF pages.
3. Preserve names, contacts, schools, companies, projects, skills, dates and titles.
4. Do not invent facts.
5. If something is unreadable, write [unreadable].

File: ${fileName}
${keywordHint}`
}

function extractJson(text) {
  const raw = String(text || '').trim()
  if (!raw) return null
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenced ? fenced[1].trim() : raw
  try {
    return JSON.parse(candidate)
  } catch (_) {
    const start = candidate.indexOf('{')
    const end = candidate.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1))
      } catch (_) {
        return null
      }
    }
    return null
  }
}

function containsAny(text, words) {
  const lower = String(text || '').toLowerCase()
  return words.some((word) => lower.includes(String(word).toLowerCase()))
}

function scoreResult({ task, parsed, raw, resumeText, latencyMs, expectedKeywords, mode, outputMode }) {
  let score = 0
  const reasons = []
  const output = parsed ? JSON.stringify(parsed) : String(raw || '')

  if (outputMode === 'resume-text') {
    if (output.length > 80) {
      score += 35
      reasons.push('已返回文本')
    } else {
      reasons.push('输出过短')
    }
    const badTextPhrases = ['```', '{', '"candidateName"', '"rawOcrText"', 'as an ai', 'cannot access']
    if (!containsAny(output, badTextPhrases)) score += 15
    else reasons.push('输出不是纯简历文本')
    if (expectedKeywords.length) {
      const hits = expectedKeywords.filter((word) => output.includes(word)).length
      score += Math.round((hits / expectedKeywords.length) * 30)
      reasons.push(`关键词命中 ${hits}/${expectedKeywords.length}`)
    }
    if (/\b1[3-9]\d{9}\b/.test(output) || /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(output)) score += 8
    if (latencyMs < 8000) score += 12
    else if (latencyMs < 20000) score += 6
    else reasons.push('响应较慢')
    return { score: Math.max(0, Math.min(100, Math.round(score))), reasons }
  }

  if (parsed) {
    score += 25
    reasons.push('JSON 可解析')
  } else {
    reasons.push('JSON 不可解析')
  }

  const badPhrases = ['as an ai', 'cannot access', 'please provide', 'unable to process']
  if (!containsAny(output, badPhrases)) score += 10
  else reasons.push('疑似模板化拒答')

  if (expectedKeywords.length) {
    const hits = expectedKeywords.filter((word) => output.includes(word)).length
    score += Math.round((hits / expectedKeywords.length) * 20)
    reasons.push(`关键词命中 ${hits}/${expectedKeywords.length}`)
  }

  if (task === 'parse' && parsed) {
    const fields = ['candidateName', 'gender', 'phone', 'email', 'position', 'isIntern']
    const filled = fields.filter((field) => String(parsed[field] || '').trim()).length
    score += filled * 5
    if (Array.isArray(parsed.tags) && parsed.tags.length) score += 7
    if (/\b1[3-9]\d{9}\b/.test(output) || /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(output)) score += 5
    if (mode === 'ocr' && String(parsed.rawOcrText || '').length > 80) score += 8
    reasons.push(`字段填充 ${filled}/${fields.length}`)
  }

  if (task === 'polish' && parsed) {
    const polished = String(parsed.polishedText || '')
    const ratio = resumeText ? polished.length / resumeText.length : 0
    if (polished.length > 80) score += 20
    if (ratio >= 0.35 && ratio <= 1.35) score += 15
    if (Array.isArray(parsed.addedFactsRisk) && parsed.addedFactsRisk.length === 0) score += 10
    reasons.push(`长度比例 ${ratio.toFixed(2)}`)
  }

  if (task === 'insight' && parsed) {
    if (String(parsed.specialSituation || '').trim()) score += 18
    if (Array.isArray(parsed.interviewQuestions)) {
      const questions = parsed.interviewQuestions.filter((item) => String(item || '').trim())
      score += Math.min(questions.length, 5) * 8
      if (questions.length === 5) score += 7
      reasons.push(`面试问题 ${questions.length}/5`)
    }
  }

  if (latencyMs < 8000) score += 8
  else if (latencyMs < 20000) score += 4
  else reasons.push('响应较慢')

  return { score: Math.max(0, Math.min(100, Math.round(score))), reasons }
}

async function callChatCompletion({ apiUrl, apiKey, model, temperature, timeoutSec, messages, useJsonMode }) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), Math.max(10, Number(timeoutSec || 120)) * 1000)
  const body = { model, messages, temperature: Number(temperature || 0.1) }
  if (useJsonMode) body.response_format = { type: 'json_object' }

  try {
    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    const text = await response.text()
    if (!response.ok) {
      const error = new Error(`HTTP ${response.status}: ${text.slice(0, 500)}`)
      error.body = text
      throw error
    }
    const data = JSON.parse(text)
    return data.choices?.[0]?.message?.content || data.choices?.[0]?.text || text
  } catch (error) {
    if (useJsonMode && /response_format|json_object/i.test(String(error.body || error.message))) {
      return callChatCompletion({ apiUrl, apiKey, model, temperature, timeoutSec, messages, useJsonMode: false })
    }
    throw error
  } finally {
    clearTimeout(timeout)
  }
}

async function pdfToPngDataUrls(file, maxPages) {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'resume-lab-'))
  const inputPath = path.join(tempDir, 'input.pdf')
  const outputPrefix = path.join(tempDir, 'page')
  try {
    await fs.writeFile(inputPath, file.buffer)
    await execFileAsync('pdftoppm', ['-png', '-r', '160', '-f', '1', '-l', String(maxPages), inputPath, outputPrefix], {
      timeout: 60000,
      maxBuffer: 1024 * 1024,
    })
    const entries = await fs.readdir(tempDir)
    const pages = entries
      .filter((name) => /^page-\d+\.png$/.test(name))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      .slice(0, maxPages)
    const dataUrls = []
    for (const page of pages) {
      const buffer = await fs.readFile(path.join(tempDir, page))
      dataUrls.push(`data:image/png;base64,${buffer.toString('base64')}`)
    }
    return dataUrls
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true })
  }
}

async function fileToVisionDataUrls(file, maxPdfPages) {
  const fileName = normalizeFileName(file)
  const ext = path.extname(fileName).toLowerCase()
  const mimeType = imageMimeType(fileName, file.mimetype)
  if (mimeType) return [`data:${mimeType};base64,${file.buffer.toString('base64')}`]
  if (ext === '.pdf') return pdfToPngDataUrls(file, Math.max(1, Math.min(8, Number(maxPdfPages || 3))))
  throw new Error('OCR 通道只支持图片和 PDF 文件。')
}

function createLimiter(limit) {
  const max = Math.max(1, Math.min(12, Number(limit || 3)))
  let active = 0
  const queue = []

  function next() {
    if (active >= max || !queue.length) return
    active += 1
    const { fn, resolve, reject } = queue.shift()
    Promise.resolve()
      .then(fn)
      .then(resolve, reject)
      .finally(() => {
        active -= 1
        next()
      })
  }

  return (fn) => new Promise((resolve, reject) => {
    queue.push({ fn, resolve, reject })
    next()
  })
}

function parseRunners(rawRunners) {
  const runners = Array.isArray(rawRunners) ? rawRunners : []
  return runners
    .map((runner, index) => ({
      name: String(runner.name || `runner-${index + 1}`).trim(),
      apiUrl: String(runner.apiUrl || '').trim(),
      apiKey: String(runner.apiKey || '').trim(),
      models: Array.isArray(runner.models) ? runner.models.map((item) => String(item).trim()).filter(Boolean) : [],
      mode: runner.mode === 'ocr' ? 'ocr' : 'text',
    }))
    .filter((runner) => runner.apiUrl && runner.apiKey && runner.models.length)
}

async function probeModel({ runner, model, timeoutSec }) {
  const startedAt = Date.now()
  try {
    const tinyPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='
    const userContent = runner.mode === 'ocr'
      ? [
        { type: 'text', text: '请读取图片。如果模型可用，只回复 OK。' },
        { type: 'image_url', image_url: { url: tinyPng } },
      ]
      : '请只回复 OK，用于测试模型是否可用。'

    const content = await callChatCompletion({
      apiUrl: runner.apiUrl,
      apiKey: runner.apiKey,
      model,
      temperature: 0,
      timeoutSec,
      useJsonMode: false,
      messages: [
        { role: 'system', content: 'You are a minimal availability probe. Reply briefly.' },
        { role: 'user', content: userContent },
      ],
    })

    return {
      runner: runner.name,
      mode: runner.mode,
      model,
      status: 'ok',
      latencyMs: Date.now() - startedAt,
      sample: String(content || '').slice(0, 200),
      error: '',
    }
  } catch (error) {
    return {
      runner: runner.name,
      mode: runner.mode,
      model,
      status: 'error',
      latencyMs: Date.now() - startedAt,
      sample: '',
      error: error.message,
    }
  }
}

async function evaluateTextJob({ runner, model, task, resume, options, expectedKeywords }) {
  const startedAt = Date.now()
  try {
    const resumeText = safeText(resume.text, Number(options.maxTextChars || 16000))
    if (!resumeText) throw new Error('没有提取到文本。扫描件或图片简历请使用 OCR 通道。')
    const content = await callChatCompletion({
      apiUrl: runner.apiUrl,
      apiKey: runner.apiKey,
      model,
      temperature: options.temperature,
      timeoutSec: options.timeoutSec,
      useJsonMode: options.outputMode === 'resume-text' ? false : options.useJsonMode,
      messages: [
        { role: 'system', content: 'You are a strict Chinese recruiting evaluation assistant. Return only requested content.' },
        {
          role: 'user',
          content: options.outputMode === 'resume-text'
            ? buildResumeTextPrompt(resumeText, expectedKeywords)
            : buildTextPrompt(task, resumeText, expectedKeywords),
        },
      ],
    })
    const latencyMs = Date.now() - startedAt
    const parsed = options.outputMode === 'resume-text' ? null : extractJson(content)
    return {
      runner: runner.name,
      mode: runner.mode,
      fileName: resume.fileName,
      model,
      task: options.outputMode === 'resume-text' ? 'resume-text' : task,
      status: 'ok',
      latencyMs,
      parsed,
      raw: content,
      ...scoreResult({ task, parsed, raw: content, resumeText, latencyMs, expectedKeywords, mode: runner.mode, outputMode: options.outputMode }),
    }
  } catch (error) {
    return {
      runner: runner.name,
      mode: runner.mode,
      fileName: resume.fileName,
      model,
      task,
      status: 'error',
      score: 0,
      latencyMs: Date.now() - startedAt,
      reasons: [error.message],
      raw: '',
    }
  }
}

async function evaluateOcrJob({ runner, model, file, options, expectedKeywords }) {
  const fileName = normalizeFileName(file)
  const startedAt = Date.now()
  try {
    const dataUrls = await fileToVisionDataUrls(file, options.maxPdfPages)
    const contentParts = [{
      type: 'text',
      text: options.outputMode === 'resume-text'
        ? buildOcrTextPrompt(fileName, expectedKeywords)
        : buildOcrPrompt('parse', fileName, expectedKeywords),
    }]
    for (const url of dataUrls) contentParts.push({ type: 'image_url', image_url: { url } })

    const content = await callChatCompletion({
      apiUrl: runner.apiUrl,
      apiKey: runner.apiKey,
      model,
      temperature: 0,
      timeoutSec: options.ocrTimeoutSec || options.timeoutSec,
      useJsonMode: options.outputMode === 'resume-text' ? false : options.useJsonMode,
      messages: [
        { role: 'system', content: 'You are a strict OCR and Chinese resume parser. Return JSON only.' },
        { role: 'user', content: contentParts },
      ],
    })
    const latencyMs = Date.now() - startedAt
    const parsed = options.outputMode === 'resume-text' ? null : extractJson(content)
    const resumeText = parsed?.rawOcrText || content
    return {
      runner: runner.name,
      mode: runner.mode,
      fileName,
      model,
      task: options.outputMode === 'resume-text' ? 'ocr-text' : 'ocr-parse',
      pagesSent: dataUrls.length,
      status: 'ok',
      latencyMs,
      parsed,
      raw: content,
      ...scoreResult({
        task: 'parse',
        parsed,
        raw: content,
        resumeText,
        latencyMs,
        expectedKeywords,
        mode: runner.mode,
        outputMode: options.outputMode,
      }),
    }
  } catch (error) {
    return {
      runner: runner.name,
      mode: runner.mode,
      fileName,
      model,
      task: 'ocr-parse',
      status: 'error',
      score: 0,
      latencyMs: Date.now() - startedAt,
      reasons: [error.message],
      raw: '',
    }
  }
}

async function buildEvaluationJobs({ body, files }) {
  const runners = parseRunners(JSON.parse(body.runners || '[]'))
  const tasks = splitLines(body.tasks || 'parse')
  const pastedResumes = JSON.parse(body.resumes || '[]')
  const options = {
    temperature: Number(body.temperature || 0.1),
    timeoutSec: Number(body.timeoutSec || 120),
    ocrTimeoutSec: Number(body.ocrTimeoutSec || body.timeoutSec || 180),
    maxPdfPages: Number(body.maxPdfPages || 3),
    maxTextChars: Number(body.maxTextChars || 16000),
    useJsonMode: String(body.useJsonMode || 'true') === 'true',
    concurrency: Number(body.concurrency || 3),
    outputMode: body.outputMode === 'structured-json' ? 'structured-json' : 'resume-text',
  }
  const expectedKeywords = splitKeywords(body.expectedKeywords || '')

  if (!runners.length) {
    const error = new Error('请至少添加一个有效测试通道。')
    error.statusCode = 400
    throw error
  }

  const extractedFiles = []
  for (const file of files) extractedFiles.push(await extractFile(file))
  const textResumes = [
    ...pastedResumes.map((item, index) => ({ fileName: item.fileName || `pasted-${index + 1}.txt`, text: item.text || '' })),
    ...extractedFiles.filter((item) => String(item.text || '').trim()),
  ]

  const jobs = []
  for (const runner of runners) {
    for (const model of runner.models) {
      if (runner.mode === 'ocr') {
        for (const file of files) jobs.push(() => evaluateOcrJob({ runner, model, file, options, expectedKeywords }))
      } else {
        for (const resume of textResumes) {
          const selectedTasks = options.outputMode === 'resume-text' ? ['resume-text'] : tasks
          for (const task of selectedTasks) jobs.push(() => evaluateTextJob({ runner, model, task, resume, options, expectedKeywords }))
        }
      }
    }
  }

  if (!jobs.length) {
    const error = new Error('没有可执行任务。text 通道需要可提取文本，OCR 通道需要上传文件。')
    error.statusCode = 400
    throw error
  }

  return {
    jobs,
    options,
    metaBase: {
      totalJobs: jobs.length,
      concurrency: options.concurrency,
      textResumeCount: textResumes.length,
      uploadedFileCount: files.length,
    },
  }
}

async function runEvaluationJob(jobId, payload) {
  const job = evaluationJobs.get(jobId)
  if (!job) return
  const limit = createLimiter(payload.options.concurrency)
  const startedAt = Date.now()
  job.status = 'running'
  job.startedAt = startedAt

  try {
    await Promise.all(payload.jobs.map((task) => limit(async () => {
      const result = await task()
      job.results.push(result)
      job.completedJobs += 1
      job.updatedAt = Date.now()
    })))
    job.status = 'done'
    job.meta = {
      ...payload.metaBase,
      wallTimeMs: Date.now() - startedAt,
    }
  } catch (error) {
    job.status = 'error'
    job.error = error.message
    job.meta = {
      ...payload.metaBase,
      wallTimeMs: Date.now() - startedAt,
    }
  } finally {
    job.updatedAt = Date.now()
  }
}

app.post('/api/extract', upload.array('files'), async (req, res) => {
  try {
    const extracted = []
    for (const file of req.files || []) {
      try {
        extracted.push(await extractFile(file))
      } catch (error) {
        extracted.push({ fileName: normalizeFileName(file), size: file.size, text: '', error: error.message })
      }
    }
    res.json({ files: extracted })
  } catch (error) {
    res.status(500).json({ error: error.message })
  }
})

app.post('/api/probe', async (req, res) => {
  try {
    const runners = parseRunners(req.body.runners || [])
    const concurrency = Number(req.body.concurrency || 3)
    const timeoutSec = Number(req.body.timeoutSec || 30)
    if (!runners.length) return res.status(400).json({ error: '请至少添加一个包含 API URL、API Key 和模型的测试通道。' })

    const jobs = []
    for (const runner of runners) {
      for (const model of runner.models) jobs.push(() => probeModel({ runner, model, timeoutSec }))
    }

    const limit = createLimiter(concurrency)
    const startedAt = Date.now()
    const results = await Promise.all(jobs.map((job) => limit(job)))
    res.json({
      results,
      meta: {
        totalJobs: jobs.length,
        wallTimeMs: Date.now() - startedAt,
        concurrency,
      },
    })
  } catch (error) {
    res.status(500).json({ error: error.message })
  }
})

app.post('/api/evaluate', upload.array('files'), async (req, res) => {
  try {
    const payload = await buildEvaluationJobs({ body: req.body, files: req.files || [] })
    const limit = createLimiter(payload.options.concurrency)
    const startedAt = Date.now()
    const results = await Promise.all(payload.jobs.map((job) => limit(job)))
    res.json({
      results,
      meta: {
        ...payload.metaBase,
        wallTimeMs: Date.now() - startedAt,
      },
    })
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message })
  }
})

app.post('/api/evaluate/start', upload.array('files'), async (req, res) => {
  try {
    const payload = await buildEvaluationJobs({ body: req.body, files: req.files || [] })
    const jobId = `${Date.now()}-${Math.random().toString(36).slice(2)}`
    evaluationJobs.set(jobId, {
      id: jobId,
      status: 'queued',
      totalJobs: payload.jobs.length,
      completedJobs: 0,
      results: [],
      meta: null,
      error: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    })
    setTimeout(() => evaluationJobs.delete(jobId), 30 * 60 * 1000)
    runEvaluationJob(jobId, payload)
    res.json({ jobId, totalJobs: payload.jobs.length, concurrency: payload.options.concurrency })
  } catch (error) {
    res.status(error.statusCode || 500).json({ error: error.message })
  }
})

app.get('/api/evaluate/status/:jobId', (req, res) => {
  const job = evaluationJobs.get(req.params.jobId)
  if (!job) return res.status(404).json({ error: '评估任务不存在或已过期。' })
  const elapsedMs = Date.now() - (job.startedAt || job.createdAt)
  res.json({
    id: job.id,
    status: job.status,
    totalJobs: job.totalJobs,
    completedJobs: job.completedJobs,
    elapsedMs,
    error: job.error,
    results: job.status === 'done' || job.status === 'error' ? job.results : [],
    meta: job.meta,
  })
})

const port = Number(process.env.PORT || 3099)
app.listen(port, () => {
  console.log(`resume-api-lab listening on http://0.0.0.0:${port}`)
})
