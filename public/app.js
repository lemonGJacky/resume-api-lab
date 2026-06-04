const state = {
  extracted: [],
  results: [],
  probes: [],
  probeMeta: null,
  meta: null,
}

const $ = (id) => document.getElementById(id)

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function setStatus(message, kind = '') {
  $('status').textContent = message
  $('status').className = `status ${kind}`
}

function defaultRunners() {
  return [
    {
      name: '文本通道',
      mode: 'text',
      apiUrl: 'https://api.openai.com/v1/chat/completions',
      apiKey: '',
      models: ['qwen/qwen3.7-max', 'deepseek/deepseek-v3.2'],
    },
    {
      name: 'OCR通道',
      mode: 'ocr',
      apiUrl: 'https://api.openai.com/v1/chat/completions',
      apiKey: '',
      models: ['qwen-vl-plus'],
    },
  ]
}

function loadSaved() {
  const saved = JSON.parse(localStorage.getItem('resumeApiLabConfigV2') || '{}')
  const secrets = JSON.parse(sessionStorage.getItem('resumeApiLabSecretsV1') || '[]')
  for (const key of ['outputMode', 'concurrency', 'timeoutSec', 'ocrTimeoutSec', 'maxPdfPages', 'temperature', 'maxTextChars']) {
    if (saved[key] != null && $(key)) $(key).value = saved[key]
  }
  if (saved.pastedResume != null && $('pastedResume')) $('pastedResume').value = saved.pastedResume
  if (saved.useJsonMode != null) $('useJsonMode').checked = Boolean(saved.useJsonMode)
  const runners = Array.isArray(saved.runners) && saved.runners.length ? saved.runners : defaultRunners()
  runners.forEach((runner, index) => addRunner({ ...runner, apiKey: secrets[index] || '' }))
}

function saveConfig() {
  const runnerDrafts = getRunnerDrafts()
  const runners = runnerDrafts.map((runner) => ({ ...runner, apiKey: '' }))
  const data = {
    runners,
    outputMode: $('outputMode').value,
    concurrency: $('concurrency').value,
    timeoutSec: $('timeoutSec').value,
    ocrTimeoutSec: $('ocrTimeoutSec').value,
    maxPdfPages: $('maxPdfPages').value,
    temperature: $('temperature').value,
    maxTextChars: $('maxTextChars').value,
    pastedResume: $('pastedResume').value,
    useJsonMode: $('useJsonMode').checked,
  }
  localStorage.setItem('resumeApiLabConfigV2', JSON.stringify(data))
  sessionStorage.setItem('resumeApiLabSecretsV1', JSON.stringify(runnerDrafts.map((runner) => runner.apiKey || '')))
}

function addRunner(data = {}) {
  const template = $('runnerTemplate').content.cloneNode(true)
  const card = template.querySelector('.runner-card')
  card.querySelector('[data-field="name"]').value = data.name || ''
  card.querySelector('[data-field="mode"]').value = data.mode || 'text'
  card.querySelector('[data-field="apiUrl"]').value = data.apiUrl || ''
  card.querySelector('[data-field="apiKey"]').value = data.apiKey || ''
  card.querySelector('[data-field="models"]').value = Array.isArray(data.models) ? data.models.join('\n') : String(data.models || '')
  card.querySelector('[data-action="remove"]').addEventListener('click', () => {
    card.remove()
    saveConfig()
  })
  card.querySelectorAll('input, textarea, select').forEach((input) => {
    input.addEventListener('input', saveConfig)
    input.addEventListener('change', saveConfig)
  })
  $('runnerList').appendChild(card)
}

function getRunnerDrafts() {
  return Array.from(document.querySelectorAll('.runner-card')).map((card, index) => ({
    name: card.querySelector('[data-field="name"]').value.trim() || `通道-${index + 1}`,
    mode: card.querySelector('[data-field="mode"]').value,
    apiUrl: card.querySelector('[data-field="apiUrl"]').value.trim(),
    apiKey: card.querySelector('[data-field="apiKey"]').value.trim(),
    models: card.querySelector('[data-field="models"]').value.split('\n').map((item) => item.trim()).filter(Boolean),
  }))
}

function getRunners() {
  return getRunnerDrafts().filter((runner) => runner.apiUrl && runner.apiKey && runner.models.length)
}

function getTasks() {
  return Array.from(document.querySelectorAll('input[name="task"]:checked')).map((input) => input.value)
}

function getPastedResumes() {
  const text = $('pastedResume').value.trim()
  return text ? [{ fileName: '粘贴简历.txt', text }] : []
}

async function previewExtractedText() {
  const files = Array.from($('fileInput').files || [])
  state.extracted = []
  const pasted = getPastedResumes()
  if (pasted.length) state.extracted.push(...pasted)

  if (files.length) {
    setStatus(`正在预览提取 ${files.length} 个文件的文本...`, 'busy')
    const formData = new FormData()
    files.forEach((file) => formData.append('files', file))
    const response = await fetch('/api/extract', { method: 'POST', body: formData })
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || '文本提取失败')
    state.extracted.push(...(data.files || []))
  }

  renderFiles()
  setStatus(`预览完成：${state.extracted.length} 个条目。OCR 通道正式测试时仍会使用原始上传文件。`, 'ok')
}

function renderFiles() {
  const list = $('fileList')
  list.innerHTML = ''
  if (!state.extracted.length) {
    list.innerHTML = '<p class="muted">还没有预览内容。</p>'
    return
  }
  for (const item of state.extracted) {
    const detail = document.createElement('details')
    detail.className = item.error ? 'file-item error' : 'file-item'
    detail.innerHTML = `
      <summary>
        <strong>${escapeHtml(item.fileName)}</strong>
        <span>${Number(item.text?.length || 0)} chars</span>
        ${item.note ? `<em>${escapeHtml(item.note)}</em>` : ''}
        ${item.error ? `<em>${escapeHtml(item.error)}</em>` : ''}
      </summary>
      <textarea rows="7" readonly>${escapeHtml(item.text || '')}</textarea>
    `
    list.appendChild(detail)
  }
}

let previewTimer = null

function schedulePreviewExtractedText(delay = 250) {
  clearTimeout(previewTimer)
  previewTimer = setTimeout(() => {
    previewExtractedText().catch((error) => setStatus(error.message, 'error'))
  }, delay)
}

async function runBenchmark() {
  saveConfig()
  const runners = getRunners()
    if (!runners.length) throw new Error('请至少添加一个包含 API URL、API Key 和模型的测试通道。')
  const textRunnerCount = runners.filter((runner) => runner.mode === 'text').length
  const ocrRunnerCount = runners.filter((runner) => runner.mode === 'ocr').length
  const files = Array.from($('fileInput').files || [])
  const pastedResumes = getPastedResumes()
  if (!files.length && !pastedResumes.length) throw new Error('请先上传文件或粘贴一份简历。')
  if (textRunnerCount && !getTasks().length) throw new Error('请至少选择一个 text 通道任务。')
  if (ocrRunnerCount && !files.length) throw new Error('OCR 通道需要上传文件。')

  const formData = new FormData()
  files.forEach((file) => formData.append('files', file))
  formData.append('runners', JSON.stringify(runners))
  formData.append('tasks', getTasks().join('\n'))
  formData.append('resumes', JSON.stringify(pastedResumes))
  formData.append('concurrency', $('concurrency').value)
  formData.append('outputMode', $('outputMode').value)
  formData.append('timeoutSec', $('timeoutSec').value)
  formData.append('ocrTimeoutSec', $('ocrTimeoutSec').value)
  formData.append('maxPdfPages', $('maxPdfPages').value)
  formData.append('temperature', $('temperature').value)
  formData.append('maxTextChars', $('maxTextChars').value)
  formData.append('useJsonMode', $('useJsonMode').checked ? 'true' : 'false')

  const roughJobs = runners.reduce((sum, runner) => {
    if (runner.mode === 'ocr') return sum + runner.models.length * files.length
    const taskCount = $('outputMode').value === 'resume-text' ? 1 : Math.max(1, getTasks().length)
    return sum + runner.models.length * Math.max(1, files.length + pastedResumes.length) * taskCount
  }, 0)
  setStatus(`预计执行约 ${roughJobs} 个任务，并发数 ${$('concurrency').value}，正在测试...`, 'busy')
  $('runBtn').disabled = true
  showProgress({ totalJobs: roughJobs, completedJobs: 0, elapsedMs: 0, status: 'queued' })
  const response = await fetch('/api/evaluate/start', { method: 'POST', body: formData })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || '测试失败')
  const finalStatus = await waitForEvaluationJob(data.jobId)
  state.results = finalStatus.results || []
  state.meta = finalStatus.meta || {
    totalJobs: finalStatus.totalJobs,
    wallTimeMs: finalStatus.elapsedMs,
    concurrency: Number($('concurrency').value || 1),
  }
  renderResults()
  setStatus(`测试完成：${state.results.length} 条结果。`, 'ok')
}

async function probeModels() {
  saveConfig()
  const runners = getRunners()
  if (!runners.length) throw new Error('请至少添加一个包含 API URL、API Key 和模型的测试通道。')

  setStatus('正在测试模型可用性...', 'busy')
  $('probeBtn').disabled = true
  const response = await fetch('/api/probe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      runners,
      concurrency: $('concurrency').value,
      timeoutSec: Math.min(Number($('timeoutSec').value || 30), 60),
    }),
  })
  const data = await response.json()
  if (!response.ok) throw new Error(data.error || '模型可用性测试失败')
  state.probes = data.results || []
  state.probeMeta = data.meta || null
  renderProbeResults()
  const okCount = state.probes.filter((item) => item.status === 'ok').length
  setStatus(`模型可用性测试完成：${okCount}/${state.probes.length} 可用。`, okCount === state.probes.length ? 'ok' : 'error')
}

function renderProbeResults() {
  const panel = $('probePanel')
  const body = $('probeBody')
  if (!panel || !body) return
  panel.classList.remove('hidden')
  body.innerHTML = ''
  if (!state.probes.length) {
    body.innerHTML = '<tr><td colspan="6" class="muted">还没有可用性测试结果。</td></tr>'
    return
  }
  for (const item of state.probes) {
    const row = document.createElement('tr')
    const detail = item.status === 'ok' ? item.sample : item.error
    row.innerHTML = `
      <td>${escapeHtml(item.runner)}</td>
      <td>${escapeHtml(item.mode)}</td>
      <td>${escapeHtml(item.model)}</td>
      <td><span class="pill ${item.status}">${item.status === 'ok' ? '可用' : '不可用'}</span></td>
      <td>${formatMs(item.latencyMs)}</td>
      <td><div class="reasons">${escapeHtml(detail)}</div></td>
    `
    body.appendChild(row)
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function showProgress(progress) {
  const panel = $('progressPanel')
  const bar = $('progressBar')
  const label = $('progressLabel')
  const percentText = $('progressPercent')
  const meta = $('progressMeta')
  if (!panel || !bar || !label || !percentText || !meta) return

  const total = Math.max(0, Number(progress.totalJobs || 0))
  const completed = Math.max(0, Number(progress.completedJobs || 0))
  const percent = total ? Math.min(100, Math.round((completed / total) * 100)) : 0
  const elapsedMs = Number(progress.elapsedMs || 0)
  const etaMs = completed > 0 && total > completed
    ? Math.round((elapsedMs / completed) * (total - completed))
    : 0
  const statusText = progress.status === 'done'
    ? '测试完成'
    : progress.status === 'error'
      ? '测试异常'
      : '测试进行中'

  panel.classList.remove('hidden')
  bar.style.width = `${percent}%`
  label.textContent = statusText
  percentText.textContent = `${percent}%`
  meta.textContent = `已完成 ${completed}/${total}，已用时 ${formatMs(elapsedMs)}，预计剩余 ${etaMs ? formatMs(etaMs) : '计算中'}。`
}

async function waitForEvaluationJob(jobId) {
  if (!jobId) throw new Error('后端没有返回评估任务 ID。')
  while (true) {
    await sleep(1000)
    const response = await fetch(`/api/evaluate/status/${encodeURIComponent(jobId)}`)
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || '读取测试进度失败')
    showProgress(data)
    if (data.status === 'done') return data
    if (data.status === 'error') throw new Error(data.error || '测试任务异常结束')
  }
}

function renderMeta() {
  const box = $('meta')
  if (!state.meta) {
    box.innerHTML = ''
    return
  }
  box.innerHTML = `
    <span>任务数：${state.meta.totalJobs}</span>
    <span>整体耗时：${state.meta.wallTimeMs}ms</span>
    <span>并发数：${state.meta.concurrency}</span>
    <span>文本简历：${state.meta.textResumeCount}</span>
    <span>上传文件：${state.meta.uploadedFileCount}</span>
  `
}

function renderAggregate() {
  const box = $('aggregate')
  const groups = new Map()
  for (const result of state.results) {
    const key = `${result.runner || '-'} | ${result.mode || '-'} | ${result.model || '-'}`
    const current = groups.get(key) || { count: 0, ok: 0, score: 0, latency: 0 }
    current.count += 1
    current.ok += result.status === 'ok' ? 1 : 0
    current.score += Number(result.score || 0)
    current.latency += Number(result.latencyMs || 0)
    groups.set(key, current)
  }
  box.innerHTML = ''
  for (const [key, stats] of groups.entries()) {
    const card = document.createElement('div')
    card.className = 'metric'
    card.innerHTML = `
      <strong>${escapeHtml(key)}</strong>
      <span>平均分 ${Math.round(stats.score / stats.count)}</span>
      <span>成功率 ${Math.round((stats.ok / stats.count) * 100)}%</span>
      <span>平均耗时 ${Math.round(stats.latency / stats.count)}ms</span>
      <span>调用次数 ${stats.count}</span>
    `
    box.appendChild(card)
  }
}

function isDisconnectLike(result) {
  const text = [
    result.status,
    result.error,
    result.message,
    result.raw,
    ...(result.reasons || []),
  ].join(' ').toLowerCase()
  return /timeout|timed out|disconnect|network|fetch|abort|econn|reset|socket|etimedout|超时|断连|网络/.test(text)
}

function formatMs(ms) {
  const value = Number(ms || 0)
  if (!Number.isFinite(value) || value <= 0) return '-'
  if (value < 1000) return `${Math.round(value)}ms`
  return `${(value / 1000).toFixed(value < 10000 ? 1 : 0)}s`
}

function buildSummaryRows(results) {
  const groups = new Map()
  for (const result of results) {
    const key = [
      result.runner || '-',
      result.mode || '-',
      result.model || '-',
      taskName(result.task),
    ].join('\u0001')
    const current = groups.get(key) || {
      runner: result.runner || '-',
      mode: result.mode || '-',
      model: result.model || '-',
      task: taskName(result.task),
      count: 0,
      successCount: 0,
      failureCount: 0,
      disconnectCount: 0,
      totalScore: 0,
      latencies: [],
      totalLatencyMs: 0,
      price: '',
    }

    const latencyMs = Number(result.latencyMs || 0)
    const ok = result.status === 'ok'
    current.count += 1
    current.successCount += ok ? 1 : 0
    current.failureCount += ok ? 0 : 1
    current.disconnectCount += !ok && isDisconnectLike(result) ? 1 : 0
    current.totalScore += Number(result.score || 0)
    current.totalLatencyMs += Number.isFinite(latencyMs) ? latencyMs : 0
    if (ok && Number.isFinite(latencyMs) && latencyMs > 0) current.latencies.push(latencyMs)

    groups.set(key, current)
  }

  return Array.from(groups.values()).map((row) => {
    const successRate = row.count ? row.successCount / row.count : 0
    const avgScore = row.count ? row.totalScore / row.count : 0
    const avgLatencyMs = row.latencies.length
      ? row.latencies.reduce((sum, value) => sum + value, 0) / row.latencies.length
      : 0
    const minLatencyMs = row.latencies.length ? Math.min(...row.latencies) : 0
    const maxLatencyMs = row.latencies.length ? Math.max(...row.latencies) : 0
    const variance = row.latencies.length
      ? row.latencies.reduce((sum, value) => sum + Math.pow(value - avgLatencyMs, 2), 0) / row.latencies.length
      : 0
    const cv = avgLatencyMs > 0 ? Math.sqrt(variance) / avgLatencyMs : 0
    let stability = '样本不足'
    if (row.failureCount || row.disconnectCount) {
      stability = row.disconnectCount ? '不稳定/有断连' : '不稳定/有失败'
    } else if (row.latencies.length >= 2 && cv <= 0.2) {
      stability = '稳定'
    } else if (row.latencies.length >= 2 && cv <= 0.5) {
      stability = '一般'
    } else if (row.latencies.length >= 2) {
      stability = '波动大'
    } else if (row.latencies.length === 1 && successRate === 1) {
      stability = '单样本成功'
    }

    return {
      ...row,
      successRate,
      avgScore,
      avgLatencyMs,
      minLatencyMs,
      maxLatencyMs,
      cv,
      stability,
    }
  })
}

function renderSummary() {
  const body = $('summaryBody')
  if (!body) return
  const rows = buildSummaryRows(state.results)
  body.innerHTML = ''
  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="14" class="muted">还没有测试结果。</td></tr>'
    return
  }
  for (const row of rows) {
    const tr = document.createElement('tr')
    tr.innerHTML = `
      <td>${escapeHtml(row.runner)}</td>
      <td>${escapeHtml(row.mode)}</td>
      <td>${escapeHtml(row.model)}</td>
      <td>${escapeHtml(row.task)}</td>
      <td>${row.count}</td>
      <td>${Math.round(row.successRate * 100)}%</td>
      <td>${row.failureCount}/${row.disconnectCount}</td>
      <td>${Math.round(row.avgScore)}</td>
      <td>${formatMs(row.totalLatencyMs)}</td>
      <td>${formatMs(row.avgLatencyMs)}</td>
      <td>${formatMs(row.minLatencyMs)}</td>
      <td>${formatMs(row.maxLatencyMs)}</td>
      <td><span class="stability">${escapeHtml(row.stability)}</span></td>
      <td></td>
    `
    body.appendChild(tr)
  }
}

function renderResults() {
  renderMeta()
  renderAggregate()
  renderSummary()
  const body = $('resultBody')
  body.innerHTML = ''
  for (const result of state.results) {
    const output = result.parsed ? JSON.stringify(result.parsed, null, 2) : result.raw || ''
    const row = document.createElement('tr')
    row.innerHTML = `
      <td>${escapeHtml(result.fileName)}</td>
      <td>${escapeHtml(result.runner)}</td>
      <td>${escapeHtml(result.mode)}</td>
      <td>${escapeHtml(result.model)}</td>
      <td>${escapeHtml(taskName(result.task))}${result.pagesSent ? `<br><small>${result.pagesSent} 页图片</small>` : ''}</td>
      <td><span class="score">${Number(result.score || 0)}</span></td>
      <td>${Number(result.latencyMs || 0)}ms</td>
      <td><span class="pill ${result.status}">${escapeHtml(result.status)}</span></td>
      <td>
        <div class="reasons">${escapeHtml((result.reasons || []).join('; '))}</div>
        <details><summary>查看输出</summary><pre>${escapeHtml(output)}</pre></details>
      </td>
    `
    body.appendChild(row)
  }
}

function taskName(task) {
  return {
    parse: '字段解析',
    polish: '正文整理',
    insight: '风险/面试问题',
    'resume-text': '简历正文',
    'ocr-text': 'OCR正文',
    'ocr-parse': 'OCR解析',
  }[task] || task
}

function download(name, content, type) {
  const blob = new Blob([content], { type })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  URL.revokeObjectURL(url)
}

function toCsv(results) {
  const headers = ['fileName', 'runner', 'mode', 'model', 'task', 'score', 'latencyMs', 'status', 'reasons']
  const lines = [headers.join(',')]
  for (const result of results) {
    lines.push(headers.map((key) => {
      const value = key === 'reasons' ? (result[key] || []).join(';') : result[key]
      return `"${String(value || '').replace(/"/g, '""')}"`
    }).join(','))
  }
  return lines.join('\n')
}

function csvValue(value) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`
}

function toSummaryCsv(rows) {
  const headers = [
    'runner',
    'mode',
    'model',
    'task',
    'count',
    'successRate',
    'failureCount',
    'disconnectCount',
    'avgScore',
    'totalLatencyMs',
    'avgLatencyMs',
    'minLatencyMs',
    'maxLatencyMs',
    'stability',
    'price',
  ]
  const lines = [headers.join(',')]
  for (const row of rows) {
    const values = {
      ...row,
      successRate: `${Math.round(row.successRate * 100)}%`,
      avgScore: Math.round(row.avgScore),
      totalLatencyMs: Math.round(row.totalLatencyMs),
      avgLatencyMs: Math.round(row.avgLatencyMs),
      minLatencyMs: Math.round(row.minLatencyMs),
      maxLatencyMs: Math.round(row.maxLatencyMs),
      price: '',
    }
    lines.push(headers.map((key) => csvValue(values[key])).join(','))
  }
  return lines.join('\n')
}

function toCombinedCsv(results) {
  return [
    'Summary',
    toSummaryCsv(buildSummaryRows(results)),
    '',
    'Details',
    toCsv(results),
  ].join('\n')
}

$('addRunnerBtn').addEventListener('click', () => addRunner())
$('probeBtn').addEventListener('click', () => {
  probeModels()
    .catch((error) => setStatus(error.message, 'error'))
    .finally(() => { $('probeBtn').disabled = false })
})
$('runBtn').addEventListener('click', () => {
  runBenchmark()
    .catch((error) => setStatus(error.message, 'error'))
    .finally(() => { $('runBtn').disabled = false })
})
$('downloadJsonBtn').addEventListener('click', () => download('resume-api-lab-results.json', JSON.stringify({ meta: state.meta, probeMeta: state.probeMeta, probes: state.probes, summary: buildSummaryRows(state.results), results: state.results }, null, 2), 'application/json'))
$('downloadCsvBtn').addEventListener('click', () => download('resume-api-lab-results.csv', toCombinedCsv(state.results), 'text/csv;charset=utf-8'))

const dropZone = $('dropZone')
dropZone.addEventListener('dragover', (event) => {
  event.preventDefault()
  dropZone.classList.add('dragging')
})
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('dragging'))
dropZone.addEventListener('drop', (event) => {
  event.preventDefault()
  dropZone.classList.remove('dragging')
  $('fileInput').files = event.dataTransfer.files
  schedulePreviewExtractedText(0)
})
$('fileInput').addEventListener('change', () => schedulePreviewExtractedText(0))
$('pastedResume').addEventListener('input', () => schedulePreviewExtractedText(600))

document.querySelectorAll('#configForm input, #configForm textarea, #configForm select').forEach((input) => {
  input.addEventListener('input', saveConfig)
  input.addEventListener('change', saveConfig)
})
loadSaved()
renderFiles()
