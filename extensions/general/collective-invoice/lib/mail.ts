import { formatCurrency, formatDate } from '@/lib/utils'
import type { Statement } from '../types'

export interface CollectiveMailInput {
  number: string
  customerName: string
  companyName: string
  statement: Statement
  payBy: string
  message: string
  language: 'sv' | 'en'
}

const escapeHtml = (s: string) =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')

interface Copy {
  subjectInvoice: (company: string, number: string) => string
  subjectReminder: (company: string, number: string) => string
  greeting: (name: string) => string
  introInvoice: (count: number) => string
  introReminder: (overdue: number, total: number) => string
  payLine: (amount: string, date: string) => string
  notDue: (amount: string) => string
  feeSek: (amount: string) => string
  reference: (number: string) => string
  attachment: string
  closing: string
}

const COPY: Record<'sv' | 'en', Copy> = {
  sv: {
    subjectInvoice: (c, n) => `Samlingsfaktura ${n} från ${c}`,
    subjectReminder: (c, n) => `Samlingspåminnelse ${n} från ${c}`,
    greeting: (name) => `Hej ${name},`,
    introInvoice: (count) => `Här kommer en samlad sammanställning över dina ${count} öppna fakturor.`,
    introReminder: (overdue, total) =>
      `Enligt våra uppgifter har ${overdue} av dina ${total} öppna fakturor förfallit till betalning. Se bifogad sammanställning.`,
    payLine: (amount, date) => `Att betala: ${amount} senast ${date}.`,
    feeSek: (amount) => `Dessutom tillkommer en påminnelseavgift på ${amount}, som betalas i svenska kronor.`,
    notDue: (amount) => `Ytterligare ${amount} avser fakturor som ännu inte förfallit och betalas senast på respektive förfallodatum.`,
    reference: (n) => `Ange ${n} som referens vid betalning.`,
    attachment: 'Sammanställningen finns som PDF i bilagan.',
    closing: 'Har du redan betalat kan du bortse från detta meddelande.',
  },
  en: {
    subjectInvoice: (c, n) => `Combined invoice ${n} from ${c}`,
    subjectReminder: (c, n) => `Combined payment reminder ${n} from ${c}`,
    greeting: (name) => `Hello ${name},`,
    introInvoice: (count) => `Here is a combined statement of your ${count} open invoices.`,
    introReminder: (overdue, total) =>
      `According to our records ${overdue} of your ${total} open invoices are overdue. Please see the attached statement.`,
    payLine: (amount, date) => `Amount to pay: ${amount} by ${date}.`,
    feeSek: (amount) => `In addition, a reminder fee of ${amount} applies, payable in Swedish kronor.`,
    notDue: (amount) => `A further ${amount} relates to invoices that are not yet due and is payable by their own due dates.`,
    reference: (n) => `Please use ${n} as the payment reference.`,
    attachment: 'The statement is attached as a PDF.',
    closing: 'If you have already paid, please disregard this message.',
  },
}

export function buildSubject(input: CollectiveMailInput): string {
  const c = COPY[input.language]
  return input.statement.kind === 'reminder'
    ? c.subjectReminder(input.companyName, input.number)
    : c.subjectInvoice(input.companyName, input.number)
}

function paragraphs(input: CollectiveMailInput): string[] {
  const c = COPY[input.language]
  const { statement } = input
  const out: string[] = [c.greeting(input.customerName)]
  if (statement.kind === 'reminder') {
    out.push(c.introReminder(statement.totals.overdue_count, statement.lines.length))
  } else {
    out.push(c.introInvoice(statement.lines.length))
  }
  out.push(c.payLine(formatCurrency(statement.totals.pay_amount, statement.currency), formatDate(input.payBy)))
  if (statement.currency !== 'SEK' && statement.totals.fee_total > 0) {
    out.push(c.feeSek(formatCurrency(statement.totals.fee_total, 'SEK')))
  }
  if (statement.kind === 'reminder' && statement.totals.not_due_total > 0) {
    out.push(c.notDue(formatCurrency(statement.totals.not_due_total, statement.currency)))
  }
  out.push(c.reference(input.number))
  if (input.message.trim()) out.push(input.message.trim())
  out.push(c.attachment)
  out.push(c.closing)
  out.push(input.companyName)
  return out
}

export function buildText(input: CollectiveMailInput): string {
  return paragraphs(input).join('\n\n')
}

export function buildHtml(input: CollectiveMailInput): string {
  const body = paragraphs(input)
    .map((p) => `<p style="margin:0 0 14px 0;">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('')
  return `<div style="font-family:Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5;color:#1a1a1a;max-width:560px;">${body}</div>`
}
