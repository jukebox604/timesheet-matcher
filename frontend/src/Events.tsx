import { classifyReceipt, readDraft, writeDraft, type DraftRow, type RowStatus } from './stagedTimesheet'
import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { fetchEvents, fetchProjects, fetchTasks, fetchTimesheetTotals, submitMatchedEntries, planTimesheetFiller, createTimesheetFiller, fetchDeskTickets, type EventItem, type TeamworkProject, type TeamworkTask, type DeskTicket, type EventSource, type FillerPlanResponse, type FillerPlanItem } from './timesheet'
import { descriptionWithAttendees } from './attendeeDetails'
import { matchProjectPrefix } from './projectPrefixMatch.js'
import { roundToQuarterHour } from './timeRounding.js'

interface MatchEntry {
  eventId: string
  projectId: number | null
  taskId: number | null
}

interface SuggestedMatch {
  projectId: number
  projectName: string
  taskId: number
  taskName: string
  reason: string
  confidence: number
}

const WORK_WEEK_TARGET_MINUTES = 40 * 60

type DayFilter = 'all' | 'mon' | 'tue' | 'wed' | 'thu' | 'fri'

const DAY_FILTERS: Array<{ value: DayFilter; label: string; longLabel: string }> = [
  { value: 'all', label: 'All', longLabel: 'All weekdays' },
  { value: 'mon', label: 'Mon', longLabel: 'Monday' },
  { value: 'tue', label: 'Tue', longLabel: 'Tuesday' },
  { value: 'wed', label: 'Wed', longLabel: 'Wednesday' },
  { value: 'thu', label: 'Thu', longLabel: 'Thursday' },
  { value: 'fri', label: 'Fri', longLabel: 'Friday' },
]

const DAY_INDEX_TO_FILTER: Record<number, DayFilter | null> = {
  0: null,
  1: 'mon',
  2: 'tue',
  3: 'wed',
  4: 'thu',
  5: 'fri',
  6: null,
}

interface MatchRule extends SuggestedMatch {
  titleKeywords?: string[]
  detailKeywords?: string[]
  taskKeywords?: string[]
  priority?: number
}

const KNOWN_TASKS: Record<number, SuggestedMatch> = {
  29936460: { projectId: 417162, projectName: 'DG | Internal Activities', taskId: 29936460, taskName: 'General Administrative Tasks', reason: 'Known Teamwork task mapping', confidence: 100 },
  32008552: { projectId: 861705, projectName: 'AHERN | Application Managed Services', taskId: 32008552, taskName: 'IDM', reason: 'Known Teamwork task mapping', confidence: 100 },
  31545410: { projectId: 861705, projectName: 'AHERN | Application Managed Services', taskId: 31545410, taskName: 'Meetings', reason: 'Known Teamwork task mapping', confidence: 100 },
  32043629: { projectId: 956015, projectName: 'ASR | Application Managed Services', taskId: 32043629, taskName: 'Daily/Weekly/Ad-hoc Meetings', reason: 'Known Teamwork task mapping', confidence: 100 },
  32676546: { projectId: 966753, projectName: 'ASR | Dispatch Advice & Invoicing at Suffix Level', taskId: 32676546, taskName: 'Enhanced 901 for vendor dropships', reason: 'Known Teamwork task mapping', confidence: 100 },
  32199685: { projectId: 390351, projectName: 'BKC | Application Managed Services', taskId: 32199685, taskName: 'IDM', reason: 'Known Teamwork task mapping', confidence: 100 },
  33020261: { projectId: 390351, projectName: 'BKC | Application Managed Services', taskId: 33020261, taskName: 'QMS601 Endotoxin Supplement Page', reason: 'Known Teamwork task mapping', confidence: 100 },
  32200244: { projectId: 502827, projectName: 'BROWN | Application Managed Services', taskId: 32200244, taskName: 'IDM', reason: 'Known Teamwork task mapping', confidence: 100 },
  32768933: { projectId: 861413, projectName: 'DG | Education and Learning', taskId: 32768933, taskName: 'Infor U training', reason: 'Known Teamwork task mapping', confidence: 100 },
  32835935: { projectId: 951450, projectName: 'HJ | ERP Transformation Project', taskId: 32835935, taskName: 'HJ Output documents', reason: 'Known Teamwork task mapping', confidence: 100 },
  32165881: { projectId: 463320, projectName: 'IPC | Application Managed Services', taskId: 32165881, taskName: 'IDM', reason: 'Known Teamwork task mapping', confidence: 100 },
}

const MATCH_RULES: MatchRule[] = [
  {
    titleKeywords: ['asr api'],
    detailKeywords: ['mass changes', 'kitting'],
    projectId: 962004,
    projectName: 'ASR | API Mass Changes & Kitting Updates',
    taskId: 0,
    taskName: 'Select task after loading project tasks',
    reason: 'ASR API / mass changes / kitting found in event details',
    confidence: 0,
    priority: 12,
  },
  {
    titleKeywords: ['shipment advice', 'dispatch advice', 'vendor dropship', 'suffix level', 'enhanced 901'],
    detailKeywords: ['shipment advice', 'dispatch advice', 'vendor dropship', 'suffix level', 'enhanced 901', '901'],
    taskKeywords: ['enhanced 901', 'vendor dropship'],
    projectId: 966753,
    projectName: 'ASR | Dispatch Advice & Invoicing at Suffix Level',
    taskId: 32676546,
    taskName: 'Enhanced 901 for vendor dropships',
    reason: 'ASR dispatch / 901 details found',
    confidence: 0,
    priority: 11,
  },
  {
    titleKeywords: ['asraymond', 'as raymond', 'asr weekly connect', 'asr scrum', 'asr connect'],
    detailKeywords: ['asraymond', 'as raymond', 'asr', 'weekly connect', 'scrum'],
    taskKeywords: ['weekly connect', 'scrum', 'meeting'],
    projectId: 956015,
    projectName: 'ASR | Application Managed Services',
    taskId: 32043629,
    taskName: 'Daily/Weekly/Ad-hoc Meetings',
    reason: 'ASR meeting details found',
    confidence: 0,
    priority: 7,
  },
  {
    titleKeywords: ['qms601', 'endotoxin supplement'],
    detailKeywords: ['qms601', 'endotoxin supplement', 'template modifications', 'output testing'],
    taskKeywords: ['qms601', 'endotoxin supplement'],
    projectId: 390351,
    projectName: 'BKC | Application Managed Services',
    taskId: 33020261,
    taskName: 'QMS601 Endotoxin Supplement Page',
    reason: 'QMS601 / endotoxin details found',
    confidence: 0,
    priority: 12,
  },
  {
    titleKeywords: ['berkshire corp', 'bkc'],
    detailKeywords: ['berkshire corp', 'bkc', 'qms', 'endotoxin', 'idm'],
    projectId: 390351,
    projectName: 'BKC | Application Managed Services',
    taskId: 32199685,
    taskName: 'IDM',
    reason: 'BKC / Berkshire details found',
    confidence: 0,
    priority: 8,
  },
  {
    titleKeywords: ['brownells', 'brown'],
    detailKeywords: ['brownells', 'brown', 'flxpoint', 'infor document management', 'idm', 'invoice', 'sow'],
    projectId: 502827,
    projectName: 'BROWN | Application Managed Services',
    taskId: 32200244,
    taskName: 'IDM',
    reason: 'Brownells details found',
    confidence: 0,
    priority: 8,
  },
  {
    titleKeywords: ['jpmc', 'phase ii'],
    detailKeywords: ['jpmc', 'phase ii', 'phase 2'],
    projectId: 959894,
    projectName: 'IP Corp | JPMC Phase II SOW',
    taskId: 0,
    taskName: 'Select task after loading project tasks',
    reason: 'JPMC / Phase II details found',
    confidence: 0,
    priority: 12,
  },
  {
    titleKeywords: ['ipcorp', 'ip corp', 'factory track', 'ftk'],
    detailKeywords: ['ipcorp', 'ip corp', 'factory track', 'ftk', 'pms241pf', 'mp printer', 'shoptraveler', 'label', 'labels'],
    taskKeywords: ['factory track', 'label', 'mp printer', 'shoptraveler'],
    projectId: 463320,
    projectName: 'IPC | Application Managed Services',
    taskId: 32165881,
    taskName: 'IDM',
    reason: 'IPC / Factory Track details found',
    confidence: 0,
    priority: 8,
  },
  {
    titleKeywords: ['herff jones', 'hj ', 'hj-', 'hj:', 'erp transformation'],
    detailKeywords: ['herff jones', 'erp transformation', 'output documents', 'idm output', 'finance', 'cx idm'],
    taskKeywords: ['output documents', 'idm output'],
    projectId: 951450,
    projectName: 'HJ | ERP Transformation Project',
    taskId: 32835935,
    taskName: 'HJ Output documents',
    reason: 'Herff Jones / output document details found',
    confidence: 0,
    priority: 8,
  },
  {
    titleKeywords: ['ahern'],
    detailKeywords: ['ahern', 'qps601pf'],
    projectId: 861705,
    projectName: 'AHERN | Application Managed Services',
    taskId: 32008552,
    taskName: 'IDM',
    reason: 'Ahern details found',
    confidence: 0,
    priority: 7,
  },
  {
    titleKeywords: ['berkshire blanket', 'bkb'],
    detailKeywords: ['berkshire blanket', 'bkb'],
    projectId: 388354,
    projectName: 'BKB | Application Managed Services',
    taskId: 0,
    taskName: 'Select task after loading project tasks',
    reason: 'BKB details found',
    confidence: 0,
    priority: 6,
  },
  {
    titleKeywords: ['champion', 'cpf'],
    detailKeywords: ['champion', 'cpf'],
    projectId: 390355,
    projectName: 'CPF | Application Managed Services',
    taskId: 0,
    taskName: 'Select task after loading project tasks',
    reason: 'Champion / CPF details found',
    confidence: 0,
    priority: 6,
  },
  {
    titleKeywords: ['custom truck', 'ctos'],
    detailKeywords: ['custom truck', 'ctos'],
    projectId: 923416,
    projectName: 'CTOS | Application Managed Services',
    taskId: 0,
    taskName: 'Select task after loading project tasks',
    reason: 'Custom Truck / CTOS details found',
    confidence: 0,
    priority: 6,
  },
  {
    titleKeywords: ['grosfillex', 'gfx'],
    detailKeywords: ['grosfillex', 'gfx'],
    projectId: 422590,
    projectName: 'GFX | Application Managed Services',
    taskId: 0,
    taskName: 'Select task after loading project tasks',
    reason: 'Grosfillex / GFX details found',
    confidence: 0,
    priority: 6,
  },
  {
    titleKeywords: ['mac papers', 'mpp'],
    detailKeywords: ['mac papers', 'mac papers and packaging', 'mpp'],
    projectId: 898506,
    projectName: 'MPP | Application Managed Services',
    taskId: 0,
    taskName: 'Select task after loading project tasks',
    reason: 'Mac Papers / MPP details found',
    confidence: 0,
    priority: 6,
  },
  {
    titleKeywords: ['macarthur', 'macar'],
    detailKeywords: ['macarthur', 'macar'],
    projectId: 862689,
    projectName: 'MACAR | Application Managed Services',
    taskId: 0,
    taskName: 'Select task after loading project tasks',
    reason: 'MacArthur details found',
    confidence: 0,
    priority: 6,
  },
  {
    titleKeywords: ['sani marc'],
    detailKeywords: ['sani marc'],
    projectId: 882196,
    projectName: 'Sani Marc | Cloud Migration',
    taskId: 0,
    taskName: 'Select task after loading project tasks',
    reason: 'Sani Marc details found',
    confidence: 0,
    priority: 6,
  },
  {
    titleKeywords: ['stratas', 'stratasfoods'],
    detailKeywords: ['stratas', 'stratasfoods', 'sfcu', 'stratas foods'],
    projectId: 928509,
    projectName: 'STRATAS | Application Managed Services',
    taskId: 0,
    taskName: 'Select task after loading project tasks',
    reason: 'STRATAS details found',
    confidence: 0,
    priority: 6,
  },
  {
    titleKeywords: ['wencor'],
    detailKeywords: ['wencor', 'sublot'],
    projectId: 914508,
    projectName: 'WENCOR | Application Managed Services',
    taskId: 0,
    taskName: 'Select task after loading project tasks',
    reason: 'WENCOR details found',
    confidence: 0,
    priority: 6,
  },
  {
    titleKeywords: ['mes training', 'infor u'],
    detailKeywords: ['mes training', 'infor u', 'training', 'manufacturing training'],
    projectId: 861413,
    projectName: 'DG | Education and Learning',
    taskId: 32768933,
    taskName: 'Infor U training',
    reason: 'Training details found',
    confidence: 0,
    priority: 5,
  },
  {
    titleKeywords: ['teamwork', 'teamdesk', 'slack', 'jira'],
    detailKeywords: ['teamwork', 'teamdesk', 'slack', 'jira', 'admin'],
    projectId: 417162,
    projectName: 'DG | Internal Activities',
    taskId: 29936460,
    taskName: 'General Administrative Tasks',
    reason: 'Doppio admin details found',
    confidence: 0,
    priority: 3,
  },
]

function toDateInputValue(date: Date) {
  const copy = new Date(date)
  copy.setMinutes(copy.getMinutes() - copy.getTimezoneOffset())
  return copy.toISOString().slice(0, 10)
}

function currentWorkWeek() {
  const today = new Date()
  const day = today.getDay() || 7
  const monday = new Date(today)
  monday.setDate(today.getDate() - day + 1)
  const friday = new Date(monday)
  friday.setDate(monday.getDate() + 4)
  return { start: toDateInputValue(monday), end: toDateInputValue(friday) }
}

function workWeekFromDateInput(value: string) {
  const selected = value ? new Date(`${value}T12:00:00`) : new Date()
  if (Number.isNaN(selected.getTime())) return currentWorkWeek()
  const day = selected.getDay() || 7
  const monday = new Date(selected)
  monday.setDate(selected.getDate() - day + 1)
  const friday = new Date(monday)
  friday.setDate(monday.getDate() + 4)
  return { start: toDateInputValue(monday), end: toDateInputValue(friday) }
}

function eventStartValue(ev: EventItem) {
  return ev.start || (ev as EventItem & { start_at?: string }).start_at || ''
}

function dateFromEventStart(startValue?: string) {
  if (!startValue) return null
  const value = String(startValue)
  const date = value.includes('T') ? new Date(value) : new Date(`${value.slice(0, 10)}T12:00:00`)
  return Number.isNaN(date.getTime()) ? null : date
}

function eventDayFilter(ev: EventItem): DayFilter | null {
  const date = dateFromEventStart(eventStartValue(ev))
  return date ? DAY_INDEX_TO_FILTER[date.getDay()] : null
}

function dayFilterLabel(dayFilter: DayFilter) {
  return DAY_FILTERS.find(day => day.value === dayFilter)?.longLabel || 'selected day'
}

function normalizeText(value?: string) {
  return (value || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function eventTitleText(ev: EventItem) {
  return normalizeText([ev.title, ev.type].filter(Boolean).join(' '))
}

function eventDetailText(ev: EventItem) {
  return normalizeText([ev.description, ev._calendar_name].filter(Boolean).join(' '))
}

function attendeeText(ev: EventItem) {
  const attendees = Array.isArray(ev.attendees) ? ev.attendees : []
  return normalizeText(JSON.stringify(attendees))
}

function eventText(ev: EventItem) {
  return normalizeText([ev.title, ev.description, ev.type, ev._calendar_name, attendeeText(ev)].filter(Boolean).join(' '))
}

function cleanDescription(description?: string) {
  if (!description) return 'No description provided.'
  return description
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*\/\s*(p|div|li|tr|h[1-6])\s*>/gi, '\n')
    .replace(/<\s*li\b[^>]*>/gi, '\n• ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/This event was created by Reclaim\./gi, ' ')
    .replace(/Only you can see this Task's event details\. It will show as busy to others and automatically reschedule if booked over\./gi, ' ')
    .replace(/[ \t\r\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim() || 'No description provided.'
}

function keywordHits(text: string, keywords: string[] = []) {
  return keywords.filter(keyword => text.includes(keyword.toLowerCase()))
}

function suggestedFromKnownMappedTask(ev: EventItem): SuggestedMatch | null {
  const maybe = ev as EventItem & { mappedTaskIds?: unknown }
  if (!Array.isArray(maybe.mappedTaskIds)) return null
  for (const rawId of maybe.mappedTaskIds) {
    const taskId = Number(rawId)
    if (KNOWN_TASKS[taskId]) {
      return {
        ...KNOWN_TASKS[taskId],
        reason: `Already linked in Teamwork calendar to ${KNOWN_TASKS[taskId].taskName}`,
        confidence: 100,
      }
    }
  }
  return null
}

function scoreRule(rule: MatchRule, ev: EventItem) {
  const title = eventTitleText(ev)
  const details = eventDetailText(ev)
  const combined = eventText(ev)
  const titleHits = keywordHits(title, rule.titleKeywords)
  const detailHits = keywordHits(details, rule.detailKeywords)
  const taskHits = keywordHits(combined, rule.taskKeywords)
  let score = rule.priority || 0
  score += titleHits.length * 60
  score += detailHits.length * 50
  score += taskHits.length * 40

  // Prefer rules that can pick a concrete task over project-only suggestions.
  if (rule.taskId) score += 15

  return {
    score,
    hits: [...titleHits.map(h => `title: ${h}`), ...detailHits.map(h => `description: ${h}`), ...taskHits.map(h => `task clue: ${h}`)],
  }
}

function suggestForEvent(ev: EventItem, availableProjects: TeamworkProject[] = []): SuggestedMatch | null {
  const mapped = suggestedFromKnownMappedTask(ev)
  if (mapped) return mapped

  const prefix = matchProjectPrefix(ev.title, availableProjects)
  if (prefix?.ambiguous) return null // Never guess which project a shared code means.
  if (prefix) return {
    projectId: prefix.projectId,
    projectName: prefix.projectName,
    taskId: 0,
    taskName: 'Select task after loading project tasks',
    reason: `Client prefix “${prefix.label}” matches the active Teamwork project; review the task`,
    confidence: 95,
  }

  const ranked = MATCH_RULES
    .map(rule => ({ rule, ...scoreRule(rule, ev) }))
    .filter(result => result.score >= 55)
    .sort((a, b) => b.score - a.score)

  const top = ranked[0]
  if (!top) return null
  const { rule, score, hits } = top
  const confidence = Math.min(Math.round(score), 99)
  const reason = hits.length
    ? `${rule.reason}: ${hits.slice(0, 3).join(', ')}`
    : rule.reason

  return {
    projectId: rule.projectId,
    projectName: rule.projectName,
    taskId: rule.taskId,
    taskName: rule.taskName,
    reason: `${reason} · ${confidence}% confidence`,
    confidence,
  }
}

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'ticket', 'submission',
  'medium', 'high', 'low', 'update', 'review', 'meeting', 'does', 'not', 'include',
])

function taskDisplayName(task: TeamworkTask) {
  return task.name || task.content || ''
}

function normalizeCode(code: string) {
  return code.toUpperCase().replace(/[^A-Z0-9]/g, '')
}

function extractCodes(text: string) {
  const matches = text.match(/\b[A-Z]{2,}[\s_-]*\d+[A-Z]?\b/gi) || []
  return Array.from(new Set(matches.map(normalizeCode)))
}

function meaningfulWords(text: string) {
  return normalizeText(text)
    .split(/[^a-z0-9]+/)
    .filter(word => word.length >= 3 && !STOP_WORDS.has(word))
}

function scoreTaskAgainstEvent(task: TeamworkTask, ev: EventItem) {
  const taskName = taskDisplayName(task)
  const taskText = normalizeText(taskName)
  const combined = eventText(ev)
  const eventCodes = extractCodes([ev.title, ev.description].filter(Boolean).join(' '))
  const taskCodes = extractCodes(taskName)
  const hits: string[] = []
  let score = 0

  for (const code of eventCodes) {
    if (taskCodes.includes(code) || normalizeCode(taskName).includes(code)) {
      score += 150
      hits.push(`code ${code}`)
    }
  }

  if (taskText && combined.includes(taskText)) {
    score += 120
    hits.push('full task title in event details')
  }

  const words = meaningfulWords(taskName)
  if (words.length) {
    const matchedWords = words.filter(word => combined.includes(word))
    const coverage = matchedWords.length / words.length
    if (coverage >= 0.75) {
      score += 90
      hits.push(`strong phrase overlap: ${matchedWords.slice(0, 4).join(', ')}`)
    } else if (coverage >= 0.45) {
      score += 55
      hits.push(`partial phrase overlap: ${matchedWords.slice(0, 4).join(', ')}`)
    }
  }

  return { score, hits }
}

function bestTaskSuggestion(ev: EventItem, projectTasks: TeamworkTask[]) {
  const ranked = projectTasks
    .map(task => ({ task, ...scoreTaskAgainstEvent(task, ev) }))
    .filter(result => result.score >= 80)
    .sort((a, b) => b.score - a.score)
  return ranked[0] || null
}

function isMeetingLikeText(text: string) {
  return ['meeting', 'discussion', 'call', 'touchpoint', 'review', 'troubleshooting'].some(term => text.includes(term))
}

function preferredMeetingTask(projectTasks: TeamworkTask[]) {
  return projectTasks.find(task => normalizeText(taskDisplayName(task)).includes('daily weekly ad hoc meetings'))
    || projectTasks.find(task => normalizeText(taskDisplayName(task)).includes('customer meetings'))
    || projectTasks.find(task => normalizeText(taskDisplayName(task)).includes('meetings'))
}

function scoreTaskAgainstText(task: TeamworkTask, text: string) {
  const taskText = normalizeText(taskDisplayName(task))
  const words = meaningfulWords(taskText)
  if (!words.length) return 0
  const matchedWords = words.filter(word => text.includes(word))
  const coverage = matchedWords.length / words.length
  return matchedWords.length * 25 + coverage * 100
}

function bestTaskForDeskTicket(ticket: DeskTicket, projectTasks: TeamworkTask[]) {
  const ticketText = deskTicketText(ticket)
  const ranked = projectTasks
    .map(task => ({ task, score: scoreTaskAgainstText(task, ticketText) }))
    .filter(result => result.score >= 80)
    .sort((a, b) => b.score - a.score)
  if (ranked[0]?.task.id) return ranked[0].task.id
  if (isMeetingLikeText(ticketText)) return preferredMeetingTask(projectTasks)?.id || null
  return null
}

function refineSuggestionWithTasks(ev: EventItem, suggestion: SuggestedMatch | null, projectTasks: TeamworkTask[] = []): SuggestedMatch | null {
  if (!suggestion) return null
  if (suggestion.taskId) return suggestion
  const best = bestTaskSuggestion(ev, projectTasks)
  if (!best) return suggestion
  const taskName = taskDisplayName(best.task)
  const taskReason = best.hits.length ? best.hits.slice(0, 2).join(', ') : 'best task title match'
  const confidence = Math.min(Math.max(suggestion.confidence, 80) + Math.min(best.score, 150) / 10, 99)
  return {
    ...suggestion,
    taskId: best.task.id,
    taskName,
    reason: `${suggestion.reason}; task matched from ${taskReason} · ${Math.round(confidence)}% confidence`,
    confidence: Math.round(confidence),
  }
}

const TEMP_TIME_PROJECT_ID = 860264

const skipKey = (source: string, ev: EventItem) => JSON.stringify([source, ev.calendarId, ev.id, eventStartValue(ev)])

function hasMappedTask(ev: EventItem) {
  const maybe = ev as EventItem & { mappedTaskIds?: unknown; liveLoggedTaskIds?: unknown }
  const mappedIds = Array.isArray(maybe.mappedTaskIds) ? maybe.mappedTaskIds : []
  const liveLoggedIds = Array.isArray(maybe.liveLoggedTaskIds) ? maybe.liveLoggedTaskIds : []
  return mappedIds.length > 0 || liveLoggedIds.length > 0
}

function deskTicketText(ticket: DeskTicket) {
  return normalizeText([
    ticket.id,
    ticket.subject,
    ticket.preview,
    ticket.companyName,
    ticket.customerName,
    ticket.customerEmail,
    ticket.status,
    ticket.type,
  ].filter(Boolean).join(' '))
}

function deskTicketScore(ev: EventItem, ticket: DeskTicket) {
  const evText = eventText(ev)
  const titleText = eventTitleText(ev)
  const ticketText = deskTicketText(ticket)
  const subjectWords = meaningfulWords(ticket.subject || '')
  const matchedSubjectWords = subjectWords.filter(word => evText.includes(word))
  let score = matchedSubjectWords.length * 25
  if (ticket.companyName && evText.includes(normalizeText(ticket.companyName))) score += 55
  const emailDomain = normalizeText((ticket.customerEmail || '').split('@')[1] || '')
  if (emailDomain && evText.includes(emailDomain)) score += 60
  if (ticketText && titleText && ticketText.includes(titleText)) score += 80
  if (normalizeText(ticket.subject).includes(titleText) && titleText.length > 5) score += 80
  if ((ticket.status || '').toLowerCase().includes('progress')) score += 10
  return score
}

function relatedDeskTickets(ev: EventItem, tickets: DeskTicket[]) {
  return tickets
    .map(ticket => ({ ticket, score: deskTicketScore(ev, ticket) }))
    .filter(result => result.score >= 50)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
}

function deskTicketLabel(ticket: DeskTicket) {
  return `#${ticket.id} — ${ticket.subject}`
}

export default function Events({ account }: { account: string }) {
  const accountDraft = `timesheet.draft.v1:${JSON.stringify(account)}`
  const weekKey = `${accountDraft}:active-week`
  const defaults = useMemo(() => {
    try {
      const remembered = localStorage.getItem(weekKey)
      if (remembered && /^\d{4}-\d{2}-\d{2}$/.test(remembered)) return workWeekFromDateInput(remembered)
    } catch { /* fall back to the current week */ }
    return currentWorkWeek()
  }, [weekKey])
  const [start, setStart] = useState(defaults.start)
  const [end, setEnd] = useState(defaults.end)
  const [events, setEvents] = useState<EventItem[]>([])
  const [weeklyActualLoggedMinutes, setWeeklyActualLoggedMinutes] = useState(0)
  const [weeklyLoggedMinutes, setWeeklyLoggedMinutes] = useState(0)
  const [weeklyUnavailableMinutes, setWeeklyUnavailableMinutes] = useState(0)
  const [weeklyPersonalCommitmentMinutes, setWeeklyPersonalCommitmentMinutes] = useState(0)
  const [loading, setLoading] = useState(false)
  const [filter, setFilter] = useState<'all' | 'matched' | 'unmatched' | 'skipped'>('all')
  const [selectedDay, setSelectedDay] = useState<DayFilter>('all')
  const [matches, setMatches] = useState<Record<string, MatchEntry>>({})
  const [confirmedMatches, setConfirmedMatches] = useState<Record<string, MatchEntry>>({})
  const [taskSearches, setTaskSearches] = useState<Record<string, string>>({})
  const [deskTicketSearches, setDeskTicketSearches] = useState<Record<string, string>>({})
  const [projects, setProjects] = useState<TeamworkProject[]>([])
  const [tasks, setTasks] = useState<Record<number, TeamworkTask[]>>({})
  const [deskTickets, setDeskTickets] = useState<DeskTicket[]>([])
  const [selectedDeskTickets, setSelectedDeskTickets] = useState<Record<string, DeskTicket>>({})
  const [loadingTasks, setLoadingTasks] = useState<Record<number, boolean>>({})
  const [loadingDeskTickets, setLoadingDeskTickets] = useState<Record<number, boolean>>({})
  const [error, setError] = useState('')
  const [actionStatus, setActionStatus] = useState('')
  const [submissionIssues, setSubmissionIssues] = useState<Array<{ title: string; message: string; notSent: boolean }>>([])
  const [submitting, setSubmitting] = useState(false)
  const [review, setReview] = useState<Set<string> | null>(null)
  const [rowStatuses, setRowStatuses] = useState<Record<string, RowStatus>>({})
  const [draftWarning, setDraftWarning] = useState('')
  const [editing, setEditing] = useState(false)
  const submitInFlight = useRef(false)
  const continuation = useRef(false)
  const [runningFiller, setRunningFiller] = useState(false)
  const [fillerPlan, setFillerPlan] = useState<FillerPlanResponse | null>(null)
  const [eventSource, setEventSource] = useState<EventSource>('teamwork')
  const [loadedEventSource, setLoadedEventSource] = useState('teamwork')
  const [billingByEvent, setBillingByEvent] = useState<Record<string, boolean>>({})
  const [skippedOccurrences, setSkippedOccurrences] = useState<ReadonlySet<string>>(() => new Set())
  const isSkipped = (ev: EventItem) => !hasMappedTask(ev) && skippedOccurrences.has(skipKey(loadedEventSource, ev))
  const [loadedSelection, setLoadedSelection] = useState<string | null>(null)
  const selection = `${start}:${end}:${eventSource}`
  const selectionReady = loadedSelection === selection
  const canAct = selectionReady && !loading && !submitting && !runningFiller && !editing
  const draftKey = `${accountDraft}:range:${selection}`
  const statusKey = useCallback((ev: EventItem, source: string) =>
    `${accountDraft}:delivery:${JSON.stringify([ev.source || source, ev.id])}`, [accountDraft])
  const identity = (source: string, ev: EventItem) => JSON.stringify([skipKey(source, ev), ev.duration_minutes])

  useEffect(() => {
    if (!selectionReady) return
    try {
      const rows = readDraft(localStorage, draftKey)
      for (const ev of events) {
        const match = matches[ev.id]
        const ticket = selectedDeskTickets[ev.id]
        const billing = billingByEvent[ev.id]
        const skip = skippedOccurrences.has(skipKey(loadedEventSource, ev))
        const key = identity(loadedEventSource, ev)
        if (hasMappedTask(ev) || rowStatuses[ev.id] === 'confirmed' || (!match && !ticket && billing === undefined && !skip)) {
          rows.delete(key)
        } else {
          rows.set(key, { projectId: match?.projectId ?? null, taskId: match?.taskId ?? null,
            matched: Boolean(confirmedMatches[ev.id]), skip, billable: billing,
            ticket: ticket && { id: ticket.id, subject: ticket.subject } })
        }
      }
      writeDraft(localStorage, draftKey, rows)
      localStorage.setItem(weekKey, start)
      setDraftWarning('')
    } catch {
      setDraftWarning('Draft changes could not be saved in this browser.')
    }
  }, [selectionReady, draftKey, events, matches, confirmedMatches, selectedDeskTickets, billingByEvent, skippedOccurrences, loadedEventSource, rowStatuses, start, weekKey])
  const runningFillerRef = useRef(false)
  const autoLoadedRef = useRef(false)
  const selectedWeekMonday = start

  const loadTasksForProject = useCallback(async (projectId: number): Promise<TeamworkTask[]> => {
    if (tasks[projectId]) return tasks[projectId]
    if (loadingTasks[projectId]) return []
    setLoadingTasks(prev => ({ ...prev, [projectId]: true }))
    try {
      const taskList = await fetchTasks(projectId)
      setTasks(prev => ({ ...prev, [projectId]: taskList }))
      return taskList
    } catch {
      setTasks(prev => ({ ...prev, [projectId]: [] }))
      return []
    } finally {
      setLoadingTasks(prev => ({ ...prev, [projectId]: false }))
    }
  }, [loadingTasks, tasks])

  const mergeDeskTickets = useCallback((ticketList: DeskTicket[]) => {
    if (!ticketList.length) return
    setDeskTickets(prev => {
      const byId = new Map(prev.map(ticket => [ticket.id, ticket]))
      for (const ticket of ticketList) {
        const existing = byId.get(ticket.id)
        byId.set(ticket.id, {
          ...existing,
          ...ticket,
          projectIds: Array.from(new Set([...(existing?.projectIds || []), ...(ticket.projectIds || [])])),
        })
      }
      return Array.from(byId.values())
    })
  }, [])

  const loadDeskTicketsForProject = useCallback(async (projectId: number, query = ''): Promise<DeskTicket[]> => {
    setLoadingDeskTickets(prev => ({ ...prev, [projectId]: true }))
    try {
      const trimmed = query.trim()
      const ticketList = /^\d{4,}$/.test(trimmed)
        ? await fetchDeskTickets({ ticketId: Number(trimmed), limit: 1 })
        : await fetchDeskTickets({ projectId, query: trimmed, limit: 30 })
      const projectTickets = ticketList.map(ticket => ({
        ...ticket,
        projectIds: Array.from(new Set([...(ticket.projectIds || []), projectId])),
      }))
      mergeDeskTickets(projectTickets)
      return projectTickets
    } catch {
      return []
    } finally {
      setLoadingDeskTickets(prev => ({ ...prev, [projectId]: false }))
    }
  }, [mergeDeskTickets])

  const handleLoad = useCallback(async () => {
    setLoading(true)
    setLoadedSelection(null)
    setReview(null)
    setError('')
    try {
      const [data, dailyTotals, availableProjects] = await Promise.all([
        fetchEvents(start, end, eventSource),
        fetchTimesheetTotals(start, end),
        fetchProjects().catch(() => projects),
      ])
      const loadedEvents = data.events || []
      const loadedLoggedMinutes = Object.values(dailyTotals.dailyTotals).reduce((total, minutes) => total + Number(minutes || 0), 0)
      const loadedUnavailableMinutes = Object.values(dailyTotals.unavailableDailyTotals).reduce((total, minutes) => total + Number(minutes || 0), 0)
      const loadedCreditedMinutes = Object.values(dailyTotals.creditedDailyTotals).reduce((total, minutes) => total + Number(minutes || 0), 0)
      const loadedPersonalCommitmentMinutes = Object.values(dailyTotals.personalCommitmentUnloggedDailyTotals).reduce((total, minutes) => total + Number(minutes || 0), 0)
      const source = data.query?.source || eventSource
      let saved = new Map<string, DraftRow>()
      const statuses: Record<string, RowStatus> = {}
      try {
        saved = readDraft(localStorage, draftKey)
        for (const ev of loadedEvents) {
          const delivery = localStorage.getItem(statusKey(ev, source))
          if (delivery !== null) statuses[ev.id] = delivery === 'confirmed' ? 'confirmed' : 'held'
        }
      } catch { setDraftWarning('Saved drafts could not be read in this browser.') }
      const initialMatches: Record<string, MatchEntry> = {}
      const restoredMatches: Record<string, MatchEntry> = {}
      const restoredBilling: Record<string, boolean> = {}
      const restoredTickets: Record<string, DeskTicket> = {}
      const restoredSkips = new Set<string>()
      const suggestedProjectIds = new Set<number>()
      const baseSuggestions: Record<string, SuggestedMatch> = {}

      for (const ev of loadedEvents) {
        const draft = saved.get(identity(source, ev))
        if (draft?.projectId && !hasMappedTask(ev) && statuses[ev.id] !== 'confirmed') suggestedProjectIds.add(draft.projectId)
        const suggestion = suggestForEvent(ev, availableProjects)
        if (suggestion) {
          baseSuggestions[ev.id] = suggestion
          suggestedProjectIds.add(suggestion.projectId)
        }
      }

      const loadedTaskEntries = await Promise.all(
        Array.from(suggestedProjectIds).map(async projectId => [projectId, await loadTasksForProject(projectId)] as const)
      )
      const loadedTaskMap = Object.fromEntries(loadedTaskEntries) as Record<number, TeamworkTask[]>
      const loadedDeskTicketEntries = await Promise.all(
        Array.from(suggestedProjectIds).map(async projectId => await loadDeskTicketsForProject(projectId))
      )
      const loadedDeskTickets = loadedDeskTicketEntries.flat()

      for (const ev of loadedEvents) {
        const draft = saved.get(identity(source, ev))
        if (draft && !hasMappedTask(ev) && statuses[ev.id] !== 'confirmed') {
          const match = { eventId: ev.id, projectId: draft.projectId, taskId: draft.taskId }
          initialMatches[ev.id] = match
          if (draft.matched && draft.projectId && draft.taskId) restoredMatches[ev.id] = match
          if (draft.billable !== undefined) restoredBilling[ev.id] = draft.billable
          if (draft.ticket) restoredTickets[ev.id] = draft.ticket
          if (draft.skip) restoredSkips.add(skipKey(source, ev))
          continue
        }
        const baseSuggestion = baseSuggestions[ev.id]
        const refinedSuggestion = refineSuggestionWithTasks(
          ev,
          baseSuggestion || null,
          baseSuggestion ? loadedTaskMap[baseSuggestion.projectId] || tasks[baseSuggestion.projectId] || [] : []
        )
        if (refinedSuggestion) {
          initialMatches[ev.id] = {
            eventId: ev.id,
            projectId: refinedSuggestion.projectId,
            taskId: refinedSuggestion.taskId || null,
          }
        }
      }

      setEvents(loadedEvents)
      setProjects(availableProjects)
      setLoadedEventSource(data.query?.source || eventSource)
      setWeeklyActualLoggedMinutes(loadedLoggedMinutes)
      setWeeklyLoggedMinutes(loadedCreditedMinutes)
      setWeeklyUnavailableMinutes(loadedUnavailableMinutes)
      setWeeklyPersonalCommitmentMinutes(loadedPersonalCommitmentMinutes)
      setDeskTickets(loadedDeskTickets)
      setMatches(initialMatches)
      setConfirmedMatches(restoredMatches)
      setSelectedDeskTickets(restoredTickets)
      setBillingByEvent(restoredBilling)
      setSkippedOccurrences(restoredSkips)
      setRowStatuses(statuses)
      setTaskSearches({})
      setDeskTicketSearches({})
      setFillerPlan(null)
      setLoadedSelection(selection)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }, [end, eventSource, loadDeskTicketsForProject, loadTasksForProject, projects, selection, start, draftKey, statusKey])

  useEffect(() => {
    if (autoLoadedRef.current) return
    autoLoadedRef.current = true
    void handleLoad()
  }, [handleLoad])

  const handleWeekChange = (value: string) => {
    const range = workWeekFromDateInput(value)
    if (range.start === start && range.end === end) return
    setLoadedSelection(null)
    setError('')
    setActionStatus('')
    setSubmissionIssues([])
    setReview(null)
    continuation.current = false
    try { localStorage.setItem(weekKey, range.start) } catch { /* ignore unavailable storage */ }
    setStart(range.start)
    setEnd(range.end)
    setFillerPlan(null)
  }

  const suggestedTaskForProject = (eventId: string, projectId: number, projectTasks: TeamworkTask[]) => {
    const ev = events.find(item => item.id === eventId)
    if (!ev) return null
    const suggestion = refineSuggestionWithTasks(ev, suggestForEvent(ev, projects), projectTasks)
    if (suggestion?.projectId === projectId && suggestion.taskId) return suggestion.taskId

    const text = eventText(ev)
    const eventLooksLikeMeeting = isMeetingLikeText(text)
    if (eventLooksLikeMeeting) {
      const meetingTask = preferredMeetingTask(projectTasks)
      if (meetingTask?.id) return meetingTask.id
    }

    const directTask = bestTaskSuggestion(ev, projectTasks)
    if (directTask?.task?.id) return directTask.task.id

    return null
  }

  const handleSelectProject = async (eventId: string, projectId: number | null) => {
    setConfirmedMatches(prev => {
      const next = { ...prev }
      delete next[eventId]
      return next
    })
    setSelectedDeskTickets(prev => {
      const next = { ...prev }
      delete next[eventId]
      return next
    })
    setTaskSearches(prev => ({ ...prev, [eventId]: '' }))
    setDeskTicketSearches(prev => ({ ...prev, [eventId]: '' }))
    if (!projectId) {
      setMatches(prev => ({
        ...prev,
        [eventId]: { eventId, projectId: null, taskId: null },
      }))
      return
    }

    setEditing(true)
    const [projectTasks] = await Promise.all([
      loadTasksForProject(projectId),
      loadDeskTicketsForProject(projectId),
    ])
    const suggestedTaskId = suggestedTaskForProject(eventId, projectId, projectTasks)
    setMatches(prev => ({
      ...prev,
      [eventId]: { eventId, projectId, taskId: suggestedTaskId },
    }))
    setEditing(false)
  }

  const handleSelectTask = (eventId: string, taskId: number | null) => {
    setMatches(prev => {
      const existing = prev[eventId] || { eventId, projectId: null, taskId: null }
      return { ...prev, [eventId]: { ...existing, taskId } }
    })
    setConfirmedMatches(prev => {
      const next = { ...prev }
      delete next[eventId]
      return next
    })
  }

  const handleMatch = (eventId: string) => {
    const match = matches[eventId]
    if (!match?.projectId || !match?.taskId) return
    setConfirmedMatches(prev => ({ ...prev, [eventId]: match }))
  }

  const handleClear = (eventId: string) => {
    setMatches(prev => {
      const next = { ...prev }
      delete next[eventId]
      return next
    })
    setConfirmedMatches(prev => {
      const next = { ...prev }
      delete next[eventId]
      return next
    })
    setTaskSearches(prev => {
      const next = { ...prev }
      delete next[eventId]
      return next
    })
    setSelectedDeskTickets(prev => {
      const next = { ...prev }
      delete next[eventId]
      return next
    })
  }

  const handleSelectDeskTicket = async (eventId: string, ticket: DeskTicket | null) => {
    setConfirmedMatches(prev => {
      const next = { ...prev }
      delete next[eventId]
      return next
    })
    if (!ticket) {
      setSelectedDeskTickets(prev => {
        const next = { ...prev }
        delete next[eventId]
        return next
      })
      return
    }
    setSelectedDeskTickets(prev => ({ ...prev, [eventId]: ticket }))
    const validProjectIds = new Set(projects.map(project => project.id))
    const existingMatch = matches[eventId]
    const event = events.find(item => item.id === eventId)
    const suggestedProjectId = event ? suggestForEvent(event, projects)?.projectId : null
    const linkedProjectId = ticket.projectIds?.find(projectId => validProjectIds.has(projectId))
      || (existingMatch?.projectId && validProjectIds.has(existingMatch.projectId) ? existingMatch.projectId : null)
      || (suggestedProjectId && validProjectIds.has(suggestedProjectId) ? suggestedProjectId : null)
    if (linkedProjectId) {
      setEditing(true)
      const [projectTasks] = await Promise.all([
        loadTasksForProject(linkedProjectId),
        loadDeskTicketsForProject(linkedProjectId),
      ])
      const suggestedTaskId = bestTaskForDeskTicket(ticket, projectTasks) || suggestedTaskForProject(eventId, linkedProjectId, projectTasks)
      setMatches(prev => {
        const existing = prev[eventId] || { eventId, projectId: null, taskId: null }
        return {
          ...prev,
          [eventId]: {
            ...existing,
            projectId: linkedProjectId,
            // A Desk ticket is not itself a Teamwork Projects task. When the user
            // chooses a Desk ticket, prefer a task inferred from that ticket (or a
            // meeting fallback) instead of keeping an unrelated auto-suggested task
            // such as EDI from the original event text.
            taskId: suggestedTaskId || (existing.projectId === linkedProjectId ? existing.taskId : null),
          },
        }
      })
      setEditing(false)
    }
  }

  const handleDeskTicketSearch = async (eventId: string, projectId: number | null | undefined, value: string) => {
    setDeskTicketSearches(prev => ({ ...prev, [eventId]: value }))
    if (!projectId) return
    await loadDeskTicketsForProject(projectId, value)
  }

  const stagedEntries = events
      .map(ev => ({ ev, match: confirmedMatches[ev.id] }))
      .filter(({ ev, match }) => match?.projectId && match?.taskId && !hasMappedTask(ev) && !isSkipped(ev) && !rowStatuses[ev.id] && roundToQuarterHour(ev.duration_minutes) > 0)
      .map(({ ev, match }) => {
        const deskTicket = selectedDeskTickets[ev.id]
        return {
          eventId: ev.id,
          calendarId: ev.calendarId || 1306,
          title: ev.title,
          description: descriptionWithAttendees(ev, deskTicket),
          start: ev.start,
          duration_minutes: roundToQuarterHour(ev.duration_minutes),
          projectId: Number(match!.projectId),
          taskId: Number(match!.taskId),
          mappedTaskIds: ev.mappedTaskIds,
          source: ev.source,
          deskTicketId: deskTicket?.id,
          deskTicketSubject: deskTicket?.subject,
          isBillable: Number(match!.projectId) !== TEMP_TIME_PROJECT_ID && (billingByEvent[ev.id] ?? true),
        }
      })
  const reviewedEntries = stagedEntries.filter(entry => review?.has(entry.eventId))
  const handleSubmitMatched = async () => {
    if (!canAct || !review || !reviewedEntries.length || submitInFlight.current) return
    submitInFlight.current = true
    setSubmitting(true)
    setReview(null)
    setSubmissionIssues([])
    const issues: Array<{ title: string; message: string; notSent: boolean }> = []
    let submitted = 0
    let alreadySubmitted = 0
    let paused = false
    try {
      // Each request gets its own server time budget. Never retry a POST.
      for (const [index, entry] of reviewedEntries.entries()) {
        setActionStatus(`Submitting entry ${index + 1} of ${reviewedEntries.length}… ${submitted + alreadySubmitted} confirmed.`)
        const ev = events.find(event => event.id === entry.eventId)!
        const key = statusKey(ev, loadedEventSource)
        const outcome = await navigator.locks.request(key, { ifAvailable: true }, async lock => {
          if (!lock) return { kind: 'held' as const, message: 'This occurrence is being submitted in another tab.' }
          const previous = localStorage.getItem(key)
          if (previous === 'confirmed') return { kind: 'confirmed' as const }
          if (previous !== null) return { kind: 'held' as const }
          // Write ahead so a tab close, network failure or reload cannot redispatch this row.
          localStorage.setItem(key, 'held')
          setRowStatuses(prev => ({ ...prev, [entry.eventId]: 'held' }))
          let result
          try {
            result = classifyReceipt(entry.eventId, await submitMatchedEntries([entry]))
          } catch { return { kind: 'held' as const } }
          if (result.kind === 'not-sent') {
            localStorage.removeItem(key)
            setRowStatuses(prev => {
              const next = { ...prev }
              delete next[entry.eventId]
              return next
            })
          } else if (result.kind === 'created' || result.kind === 'confirmed') {
            localStorage.setItem(key, 'confirmed')
          }
          return result
        })
        if (outcome.kind === 'created' || outcome.kind === 'confirmed') {
          if (outcome.kind === 'created') submitted++
          else alreadySubmitted++
          setRowStatuses(prev => ({ ...prev, [entry.eventId]: 'confirmed' }))
          continue
        }
        if (outcome.kind === 'held') setRowStatuses(prev => ({ ...prev, [entry.eventId]: 'held' }))
        issues.push({ title: getTitle(ev), notSent: outcome.kind === 'not-sent',
          message: outcome.message || (outcome.kind === 'held' ? 'The result could not be confirmed. Check Teamwork before retrying.' : 'Still staged for review.') })
        paused = true
        break
      }
    } catch {
      paused = true
      issues.push({ title: 'Submission paused', notSent: false, message: 'Browser storage or submission lock is unavailable. Check Teamwork before retrying an entry marked Needs reconciliation.' })
    } finally {
      continuation.current = paused || reviewedEntries.length < stagedEntries.length
      setSubmissionIssues(issues)
      setActionStatus(`Submitted ${submitted}; already submitted ${alreadySubmitted}.${paused ? ' Paused. Remaining eligible entries are still staged.' : ''}`)
      await handleLoad()
      submitInFlight.current = false
      setSubmitting(false)
    }
  }

  const handlePlanTimesheetFiller = async () => {
    if (!canAct) return
    if (runningFillerRef.current) {
      setActionStatus('Time Sheet Filler is already running. Ignoring duplicate click.')
      return
    }
    runningFillerRef.current = true
    setRunningFiller(true)
    setActionStatus('Planning 40h filler entries…')
    try {
      const result = await planTimesheetFiller(start, end)
      setFillerPlan(result)
      setActionStatus(result.message || `Planned ${result.plan.length} filler entries.`)
    } catch (e) {
      setActionStatus((e as Error).message)
    } finally {
      runningFillerRef.current = false
      setRunningFiller(false)
    }
  }

  const handleCreateApprovedFiller = async (items: FillerPlanItem[]) => {
    if (!canAct) return
    if (!fillerPlan?.plan.length || !items.length) {
      setActionStatus('No filler plan to approve. Click Plan 40h Fill first.')
      return
    }
    if (runningFillerRef.current) {
      setActionStatus('Time Sheet Filler is already running. Ignoring duplicate click.')
      return
    }
    runningFillerRef.current = true
    setRunningFiller(true)
    setActionStatus(`Submitting ${items.length} approved filler ${items.length === 1 ? 'entry' : 'entries'}…`)
    try {
      const result = await createTimesheetFiller(start, end, items)
      const summary = `Created ${result.created.length}; skipped ${result.skipped.length}.`
      if (result.status === 'running') {
        setActionStatus(result.message || summary)
        return
      }
      // Replan from live Teamwork data after each individual or bulk submission.
      // Remaining suggestions and the weekly progress must not use stale totals.
      try {
        const [nextPlan, totals] = await Promise.all([
          planTimesheetFiller(start, end),
          fetchTimesheetTotals(start, end),
        ])
        setFillerPlan(nextPlan)
        setWeeklyActualLoggedMinutes(Object.values(totals.dailyTotals).reduce((total, minutes) => total + Number(minutes || 0), 0))
        setWeeklyLoggedMinutes(Object.values(totals.creditedDailyTotals).reduce((total, minutes) => total + Number(minutes || 0), 0))
        setWeeklyUnavailableMinutes(Object.values(totals.unavailableDailyTotals).reduce((total, minutes) => total + Number(minutes || 0), 0))
        setWeeklyPersonalCommitmentMinutes(Object.values(totals.personalCommitmentUnloggedDailyTotals).reduce((total, minutes) => total + Number(minutes || 0), 0))
        setActionStatus(`${summary}${result.skipped.length ? ' Some proposals changed; review the refreshed plan.' : ''}`)
      } catch {
        setFillerPlan(null)
        setLoadedSelection(null)
        setActionStatus(`${summary} Could not refresh totals and recommendations; click Load Events before submitting more.`)
      }
    } catch (e) {
      setFillerPlan(null)
      setActionStatus(`Submission could not be confirmed: ${(e as Error).message}. Click Plan 40h Fill before retrying.`)
    } finally {
      runningFillerRef.current = false
      setRunningFiller(false)
    }
  }

  const handleCancelFillerPlan = () => {
    setFillerPlan(null)
    setActionStatus('Remaining filler proposals dismissed. Any previously submitted entries are unchanged.')
  }

  const isMatched = useCallback((ev: EventItem) => {
    return Boolean(confirmedMatches[ev.id]?.projectId && confirmedMatches[ev.id]?.taskId) || hasMappedTask(ev) || rowStatuses[ev.id] === 'confirmed'
  }, [confirmedMatches, rowStatuses])

  const visibleEvents = selectionReady ? events : []
  const includedEvents = visibleEvents.filter(ev => !isSkipped(ev))
  const matchedCount = includedEvents.filter(isMatched).length
  const skippedCount = visibleEvents.length - includedEvents.length
  const unmatchedCount = includedEvents.length - matchedCount
  const importedEventMinutes = includedEvents.reduce((total, ev) => total + roundToQuarterHour(ev.duration_minutes), 0)
  const weeklyRemainingMinutes = Math.max(WORK_WEEK_TARGET_MINUTES - weeklyLoggedMinutes, 0)
  const weeklyOverageMinutes = Math.max(weeklyLoggedMinutes - WORK_WEEK_TARGET_MINUTES, 0)
  const weeklyProgressPercent = Math.min((weeklyLoggedMinutes / WORK_WEEK_TARGET_MINUTES) * 100, 100)

  const statusFiltered = visibleEvents.filter(e => {
    if (filter === 'skipped') return isSkipped(e)
    if (filter !== 'all' && isSkipped(e)) return false
    if (filter === 'matched') return isMatched(e)
    if (filter === 'unmatched') return !isMatched(e)
    return true
  })

  const dayCounts = DAY_FILTERS.reduce<Record<DayFilter, number>>((counts, day) => {
    counts[day.value] = day.value === 'all'
      ? statusFiltered.length
      : statusFiltered.filter(e => eventDayFilter(e) === day.value).length
    return counts
  }, { all: 0, mon: 0, tue: 0, wed: 0, thu: 0, fri: 0 })

  const filtered = statusFiltered.filter(e => selectedDay === 'all' || eventDayFilter(e) === selectedDay)

  const formatDuration = (minutes?: number) => {
    if (!minutes) return '0h'
    return `${Number((minutes / 60).toFixed(2))}h`
  }

  const formatHours = (minutes: number) => `${Number((minutes / 60).toFixed(2))}h`

  const formatDate = (startStr?: string) => {
    if (!startStr) return ''
    return String(startStr).slice(0, 10)
  }

  const getTitle = (ev: EventItem) => {
    return ev.title || ev.type || ev._calendar_name || 'Untitled event'
  }

  const projectName = (projectId?: number | null) => {
    if (!projectId) return ''
    return projects.find(p => p.id === projectId)?.name || MATCH_RULES.find(s => s.projectId === projectId)?.projectName || Object.values(KNOWN_TASKS).find(s => s.projectId === projectId)?.projectName || ''
  }

  const taskName = (projectId?: number | null, taskId?: number | null) => {
    if (!projectId || !taskId) return ''
    return tasks[projectId]?.find(t => t.id === taskId)?.name || tasks[projectId]?.find(t => t.id === taskId)?.content || KNOWN_TASKS[taskId]?.taskName || MATCH_RULES.find(s => s.taskId === taskId)?.taskName || ''
  }

  const filterTasks = (projectTasks: TeamworkTask[], search: string) => {
    const query = normalizeText(search)
    if (!query) return projectTasks
    const terms = query.split(/\s+/).filter(Boolean)
    return projectTasks.filter(task => {
      const haystack = normalizeText(`${task.id} ${taskDisplayName(task)}`)
      return terms.every(term => haystack.includes(term))
    })
  }

  const deskTicketsForProject = (projectId?: number | null, search = '') => {
    const query = normalizeText(search)
    const terms = query.split(/\s+/).filter(Boolean)
    return deskTickets
      .filter(ticket => !projectId || ticket.projectIds?.includes(projectId))
      .filter(ticket => {
        if (!terms.length) return true
        const haystack = deskTicketText(ticket)
        return terms.every(term => haystack.includes(term))
      })
      .sort((a, b) => String(b.updatedAt || b.createdAt || '').localeCompare(String(a.updatedAt || a.createdAt || '')))
  }

  return (
    <div className="card matching-card">
      <h1 className="card-header">Matching</h1>

      <div className="controls-row matching-controls">
        <div className="field-group week-field">
          <label>Week of Monday</label>
          <input type="date" value={selectedWeekMonday} onChange={e => handleWeekChange(e.target.value)} disabled={editing || runningFiller || loading || submitting} />
          <span className="week-range-hint">Mon–Fri: {formatDate(start)} to {formatDate(end)}</span>
        </div>
        <div className="field-group source-field">
          <label>Calendar source</label>
          <select value={eventSource} disabled={editing || loading || submitting || runningFiller} onChange={e => {
            setLoadedSelection(null)
            setFillerPlan(null)
            setError('')
            setActionStatus('')
            setSubmissionIssues([])
            setReview(null)
            continuation.current = false
            setEventSource(e.target.value as EventSource)
          }}>
            <option value="teamwork">Teamwork Calendar</option>
            <option value="google">Google Calendar</option>
          </select>
          <span className="week-range-hint">{selectionReady ? `Loaded: ${loadedEventSource === 'google' ? 'Google' : 'Teamwork'}` : 'Not loaded'}</span>
        </div>
        <button className="btn btn-primary load-events-btn" onClick={handleLoad} disabled={editing || loading || runningFiller || submitting}>
          {loading ? 'Loading…' : 'Load Events'}
        </button>
        <div className="field-group filter-field">
          <label>View</label>
          <select value={filter} onChange={e => setFilter(e.target.value as typeof filter)}>
            <option value="all">All ({visibleEvents.length})</option>
            <option value="matched">Matched ({matchedCount})</option>
            <option value="unmatched">Unmatched ({unmatchedCount})</option>
            <option value="skipped">Skipped ({skippedCount})</option>
          </select>
        </div>
        <button className="btn btn-warning load-events-btn" onClick={handlePlanTimesheetFiller} disabled={!canAct}>
          {runningFiller ? 'Working…' : 'Plan 40h Fill'}
        </button>
        <button className="btn btn-primary load-events-btn" onClick={() => setReview(new Set(stagedEntries.map(entry => entry.eventId)))} disabled={!canAct || stagedEntries.length === 0}>
          {submitting ? 'Submitting…' : `${continuation.current ? 'Review Remaining' : 'Review & Submit'} (${stagedEntries.length})`}
        </button>
      </div>

      {selectionReady ? <div className="week-progress-card">
        <div className="week-progress-header">
          <div>
            <span className="week-progress-label">Logged + unavailable this week</span>
            <strong>{formatHours(weeklyLoggedMinutes)} / 40.0h</strong>
            <small className="week-progress-detail">{formatHours(weeklyActualLoggedMinutes)} logged + {formatHours(weeklyUnavailableMinutes)} unavailable · {formatHours(importedEventMinutes)} imported calendar time</small>
            {weeklyPersonalCommitmentMinutes > 0 && (
              <small className="week-progress-warning">
                {formatHours(weeklyPersonalCommitmentMinutes)} personal commitment not logged as unavailable yet
              </small>
            )}
          </div>
          <div className={weeklyRemainingMinutes > 0 ? 'week-progress-short' : weeklyOverageMinutes > 0 ? 'week-progress-over' : 'week-progress-complete'}>
            {weeklyRemainingMinutes > 0 ? `${formatHours(weeklyRemainingMinutes)} short` : weeklyOverageMinutes > 0 ? `${formatHours(weeklyOverageMinutes)} over 40h` : '40h met'}
          </div>
        </div>
        <div className="week-progress-track" aria-label="40 hour weekly progress">
          <div className={`week-progress-fill ${weeklyOverageMinutes > 0 ? 'week-progress-fill-over' : ''}`} style={{ width: `${weeklyProgressPercent}%` }} />
        </div>
      </div> : <p className="week-progress-card" role="status">{loading ? 'Loading timesheet totals…' : 'Timesheet totals unavailable. Click Load Events for the selected week.'}</p>}

      {error && <p className="error-text">{error}</p>}
      {selectionReady && <p className="week-range-hint">{draftWarning || 'Drafts save in this browser. Use Review & Submit when you’re ready.'}</p>}
      {review && canAct && (
        <section className="filler-plan-card" aria-label="Review matched entries">
          <strong>{reviewedEntries.length} selected · {formatDuration(reviewedEntries.reduce((minutes, entry) => minutes + entry.duration_minutes, 0))}</strong>
          <ul>
            {stagedEntries.map(entry => {
              const ev = events.find(event => event.id === entry.eventId)!
              return <li key={entry.eventId}><label><input type="checkbox" checked={review.has(entry.eventId)} onChange={e => {
                const next = new Set(review)
                if (e.currentTarget.checked) next.add(entry.eventId)
                else next.delete(entry.eventId)
                setReview(next)
              }} /> {getTitle(ev)} · {formatDate(eventStartValue(ev))} · {formatDuration(entry.duration_minutes)} · {projectName(entry.projectId) || `Project #${entry.projectId}`} / {taskName(entry.projectId, entry.taskId) || `Task #${entry.taskId}`} · {entry.isBillable ? 'Billable' : 'Nonbillable'}{entry.deskTicketId ? ` · Desk #${entry.deskTicketId}` : ''}</label></li>
            })}
          </ul>
          <button className="btn btn-primary btn-small" disabled={!reviewedEntries.length} onClick={() => void handleSubmitMatched()}>Submit {reviewedEntries.length} approved</button>{' '}
          <button className="btn btn-secondary btn-small" onClick={() => setReview(null)}>Cancel Review</button>
        </section>
      )}
      {actionStatus && <p className="action-status-text" role="status">{actionStatus}</p>}
      {submissionIssues.length > 0 && (
        <section className="filler-plan-card" aria-label="Matched submission details">
          <strong>Entries needing review</strong>
          <ul>
            {submissionIssues.map((issue, index) => (
              <li key={index}>
                <strong>{issue.title}</strong> — {issue.notSent ? 'Not sent to Teamwork' : 'Needs reconciliation'}: {issue.message}
              </li>
            ))}
          </ul>
          {submissionIssues.some(issue => !issue.notSent) && <p>Check Teamwork before retrying any entry that needs reconciliation.</p>}
        </section>
      )}

      {selectionReady && fillerPlan && (
        <div className="filler-plan-card">
          <div className="filler-plan-header">
            <div>
              <span className="week-progress-label">Proposed 40h filler plan</span>
              <strong>{formatHours(fillerPlan.plannedMinutes)} planned · projected {formatHours(fillerPlan.projectedWeeklyMinutes)} / 40.0h</strong>
              <small className="week-progress-detail">Task {fillerPlan.fillerTaskId} · {formatHours(fillerPlan.weeklyCurrentMinutes)} credited logged + unavailable · {formatHours(fillerPlan.weeklyRemainingMinutes)} short before filler</small>
            </div>
            <div className="filler-plan-actions">
              <button className="btn btn-primary btn-small" onClick={() => void handleCreateApprovedFiller(fillerPlan.plan)} disabled={!canAct || fillerPlan.plan.length === 0}>
                Submit All Recommended Fillers
              </button>
              <button className="btn btn-secondary btn-small" onClick={handleCancelFillerPlan} disabled={runningFiller}>
                Cancel
              </button>
            </div>
          </div>
          {fillerPlan.plan.length > 0 ? (
            <div className="filler-plan-table-wrap">
              <table className="filler-plan-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Filler</th>
                    <th>Time</th>
                    <th>Task</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {fillerPlan.plan.map((item, index) => (
                    <tr key={`${item.date}-${item.description}-${index}`}>
                      <td>{item.date}</td>
                      <td>{item.description}</td>
                      <td>{formatHours(item.minutes)}</td>
                      <td>{item.taskId}</td>
                      <td>
                        <button type="button" className="btn btn-primary btn-small" onClick={() => void handleCreateApprovedFiller([item])} disabled={!canAct} aria-label={`Submit filler for ${item.date}: ${item.description}`}>
                          {runningFiller ? 'Working…' : 'Submit Entry'}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="week-progress-detail">No filler entries are needed for this week.</p>
          )}
          {fillerPlan.skipped.length > 0 && (
            <small className="week-progress-warning">
              Skipped {fillerPlan.skipped.length} existing filler category/date pair{fillerPlan.skipped.length === 1 ? '' : 's'}.
            </small>
          )}
        </div>
      )}

      <div className="status-text">
        Showing {filtered.length} of {statusFiltered.length} visible events · {visibleEvents.length} total · {matchedCount} matched · {unmatchedCount} unmatched · {skippedCount} skipped
      </div>

      <div className="day-filter-bar" aria-label="Filter events by weekday">
        {DAY_FILTERS.map(day => (
          <button
            key={day.value}
            type="button"
            className={`day-filter-btn ${selectedDay === day.value ? 'day-filter-btn-active' : ''}`}
            aria-pressed={selectedDay === day.value}
            onClick={() => setSelectedDay(day.value)}
          >
            <span>{day.label}</span>
            <small>{dayCounts[day.value]}</small>
          </button>
        ))}
      </div>

      {selectionReady && visibleEvents.length === 0 && !loading && !error && (
        <div className="empty-state">
          <p>Current work week loads automatically. Use the <strong>Week</strong> picker above to switch weeks.</p>
        </div>
      )}

      {loading && visibleEvents.length === 0 && (
        <div className="empty-state">
          <p>Loading events<span className="loading-dots" /></p>
        </div>
      )}

      {visibleEvents.length > 0 && filtered.length === 0 && !loading && !error && (
        <div className="empty-state empty-state-filtered">
          <p>No events found for {selectedDay === 'all' ? 'the current filters' : dayFilterLabel(selectedDay)}.</p>
        </div>
      )}

      <div className="event-list">
        {filtered.map(ev => {
          const delivery = rowStatuses[ev.id]
          const editable = canAct && !review && !delivery && !hasMappedTask(ev)
          const match = matches[ev.id]
          const selectedProject = match?.projectId
          const selectedTask = match?.taskId
          const baseSuggestion = suggestForEvent(ev, projects)
          const suggestion = refineSuggestionWithTasks(
            ev,
            baseSuggestion,
            baseSuggestion ? tasks[baseSuggestion.projectId] || [] : []
          )
          const projectTasks = selectedProject ? tasks[selectedProject] || [] : []
          const taskSearch = taskSearches[ev.id] || ''
          const filteredProjectTasks = filterTasks(projectTasks, taskSearch)
          const isTasksLoading = selectedProject ? loadingTasks[selectedProject] : false
          const skipped = isSkipped(ev)
          const matched = !skipped && isMatched(ev)
          const selectedProjectName = projectName(selectedProject)
          const selectedTaskName = taskName(selectedProject, selectedTask)
          const deskTicketSearch = deskTicketSearches[ev.id] || ''
          const projectDeskTickets = deskTicketsForProject(selectedProject, deskTicketSearch)
          const deskMatches = selectedProject ? projectDeskTickets : relatedDeskTickets(ev, deskTickets).map(({ ticket }) => ticket)
          const selectedDeskTicket = selectedDeskTickets[ev.id]
          const originalDurationMinutes = ev.duration_minutes || 0
          const roundedDurationMinutes = roundToQuarterHour(originalDurationMinutes)
          const deskTicketOptions = selectedDeskTicket && !deskMatches.some(ticket => ticket.id === selectedDeskTicket.id)
            ? [selectedDeskTicket, ...deskMatches]
            : deskMatches
          const isDeskTicketsLoading = selectedProject ? loadingDeskTickets[selectedProject] : false

          return (
            <div key={ev.id} className={`event-card ${matched ? 'event-card-matched' : ''}`}>
              <div className="event-summary">
                <div className="event-title-row">
                  <span className="event-title">{getTitle(ev)}</span>
                  <span className={`badge ${matched ? 'badge-matched' : 'badge-unmatched'}`}>
                    {delivery === 'held' && !hasMappedTask(ev) ? 'Needs reconciliation' : delivery === 'confirmed' || hasMappedTask(ev) ? 'Already logged' : skipped ? 'Skipped' : matched ? 'Staged' : 'Unmatched'}
                  </span>
                </div>
                <div className="event-time">
                  {formatDate(eventStartValue(ev))} · {formatDuration(roundedDurationMinutes)}
                  {roundedDurationMinutes !== originalDurationMinutes ? ` (rounded from ${formatDuration(originalDurationMinutes)})` : ''}
                  {ev._calendar_name ? ` · ${ev._calendar_name}` : ''}
                </div>
                <p className="event-description">{cleanDescription(descriptionWithAttendees(ev, selectedDeskTicket))}</p>
                {!hasMappedTask(ev) && (
                  <div className="billing-control">
                    <label>
                      <input
                        type="checkbox"
                        aria-label={`Skip this event: ${getTitle(ev)}`}
                        checked={skipped}
                        disabled={!editable}
                        onChange={e => {
                          const checked = e.currentTarget.checked
                          const key = skipKey(loadedEventSource, ev)
                          setSkippedOccurrences(previous => {
                            const next = new Set(previous)
                            if (checked) next.add(key)
                            else next.delete(key)
                            return next
                          })
                        }}
                      />{' '}Skip this event
                    </label>
                    {skipped && <small>Excluded from imported calendar time and submission.</small>}
                  </div>
                )}
                {!skipped && !hasMappedTask(ev) && (
                  <div className="billing-control">
                    <label>
                      <input
                        type="checkbox"
                        aria-label={`Billable: ${getTitle(ev)}`}
                        checked={selectedProject !== TEMP_TIME_PROJECT_ID && (billingByEvent[ev.id] ?? true)}
                        disabled={!editable || selectedProject === TEMP_TIME_PROJECT_ID}
                        onChange={e => {
                          const checked = e.currentTarget.checked
                          setBillingByEvent(previous => ({ ...previous, [ev.id]: checked }))
                        }}
                      />{' '}Billable
                    </label>
                    {selectedProject === TEMP_TIME_PROJECT_ID && <small>DG | Temp Time is always nonbillable.</small>}
                  </div>
                )}
                {!skipped && <div className="suggestion-box">
                  <span className="suggestion-label">Suggested match</span>
                  {suggestion ? (
                    <div className="suggestion-copy">
                      <strong>{selectedProjectName || suggestion.projectName}</strong>
                      <span>{selectedTaskName || suggestion.taskName}</span>
                      <small>{suggestion.reason}</small>
                    </div>
                  ) : (
                    <div className="suggestion-copy muted">
                      <strong>No suggestion yet</strong>
                      <span>Select the project and task manually.</span>
                    </div>
                  )}
                </div>}
                {!skipped && (selectedProject || deskTicketOptions.length > 0 || selectedDeskTicket) && (
                  <div className="desk-ticket-box">
                    <span className="suggestion-label">Related Desk ticket</span>
                    <input
                      type="search"
                      value={deskTicketSearch}
                      placeholder={selectedProject ? 'Search Desk tickets by ID or subject…' : 'Select a project to search Desk tickets…'}
                      disabled={!editable || !selectedProject || isDeskTicketsLoading}
                      onChange={e => void handleDeskTicketSearch(ev.id, selectedProject, e.target.value)}
                    />
                    <select
                      value={selectedDeskTicket?.id ?? ''}
                      disabled={!editable || (!selectedProject && deskTicketOptions.length === 0)}
                      onChange={e => {
                        const ticket = deskTicketOptions.find(item => item.id === Number(e.target.value)) || null
                        void handleSelectDeskTicket(ev.id, ticket)
                      }}
                    >
                      <option value="">{isDeskTicketsLoading ? 'Loading Desk tickets…' : deskTicketSearch ? `— ${deskTicketOptions.length} matching Desk tickets —` : '— Select Desk ticket —'}</option>
                      {deskTicketOptions.map(ticket => (
                        <option key={ticket.id} value={ticket.id}>{deskTicketLabel(ticket)}</option>
                      ))}
                    </select>
                    {selectedDeskTicket ? (
                      <small className="desk-ticket-detail">
                        {selectedDeskTicket.companyName || 'Desk'} · {selectedDeskTicket.status || 'status unknown'} · Desk #{selectedDeskTicket.id} will be added to the time description; Teamwork still logs the time to the project task selected below.
                      </small>
                    ) : selectedProject ? (
                      <small className="desk-ticket-detail">Search/select a Desk ticket to pair it with this project/task match.</small>
                    ) : (
                      <small className="desk-ticket-detail">Desk candidates are matched by customer/domain, event text, and ticket subject.</small>
                    )}
                  </div>
                )}
              </div>
              {!skipped && <div className="event-actions">
                <select
                  disabled={!editable}
                  value={selectedProject ?? ''}
                  onChange={e => handleSelectProject(ev.id, e.target.value ? Number(e.target.value) : null)}
                >
                  <option value="">— Select Project —</option>
                  {projects.map(p => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
                <div className="task-picker">
                  <input
                    type="search"
                    value={taskSearch}
                    placeholder="Search tasks…"
                    disabled={!editable || !selectedProject || isTasksLoading}
                    onChange={e => setTaskSearches(prev => ({ ...prev, [ev.id]: e.target.value }))}
                  />
                  <select
                    value={selectedTask ?? ''}
                    onChange={e => handleSelectTask(ev.id, e.target.value ? Number(e.target.value) : null)}
                    disabled={!editable || !selectedProject || isTasksLoading}
                  >
                    <option value="">{isTasksLoading ? 'Loading tasks…' : taskSearch ? `— ${filteredProjectTasks.length} matching tasks —` : '— Select Task —'}</option>
                    {selectedTask && !filteredProjectTasks.some(t => t.id === selectedTask) && selectedTaskName && (
                      <option value={selectedTask}>{selectedTaskName}</option>
                    )}
                    {filteredProjectTasks.map(t => (
                      <option key={t.id} value={t.id}>{t.name || t.content}</option>
                    ))}
                  </select>
                </div>
                <button
                  className="btn btn-primary btn-small"
                  disabled={!editable || !selectedProject || !selectedTask}
                  onClick={() => handleMatch(ev.id)}
                >
                  Match
                </button>
                <button className="btn btn-secondary btn-small" disabled={!editable} onClick={() => handleClear(ev.id)}>
                  Clear
                </button>
              </div>}
            </div>
          )
        })}
      </div>
    </div>
  )
}