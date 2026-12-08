import React from 'react'
import { Document, Image, Page, StyleSheet, Text, View } from '@react-pdf/renderer'
import { formatDate } from '@/lib/utils'
import { money } from './format'
import type { CompanySettings, Customer, InvoicePaymentAccount } from '@/types'
import type { Statement } from '../types'

export type PdfLanguage = 'sv' | 'en'

const TEXT = {
  sv: {
    titleInvoice: 'Samlingsfaktura',
    titleReminder: 'Samlingspåminnelse',
    number: 'Nummer',
    date: 'Datum',
    payBy: 'Betala senast',
    customer: 'Kund',
    orgNumber: 'Org.nr',
    customerNumber: 'Kundnr',
    invoiceNo: 'Fakturanr',
    invoiceDate: 'Fakturadatum',
    dueDate: 'Förfallodatum',
    daysOverdue: 'Dagar förfallen',
    remaining: 'Kvar att betala',
    interest: 'Ränta',
    overdue: 'Förfallet belopp',
    notDue: 'Ej förfallet (förfaller senare)',
    interestTotal: 'Dröjsmålsränta',
    fee: 'Påminnelseavgift',
    feePerInvoice: 'Påminnelseavgift (per förfallen faktura)',
    allOpen: 'Summa öppna fakturor',
    payNow: 'Att betala nu',
    payAll: 'Att betala',
    feeSekExtra: 'Påminnelseavgift, betalas i SEK',
    feeAccount: 'Avgiften betalas i SEK till',
    payment: 'Betalning',
    reference: 'Ange som referens',
    bankgiro: 'Bankgiro',
    plusgiro: 'Plusgiro',
    iban: 'IBAN',
    bank: 'Bank',
    swish: 'Swish',
    account: 'Konto',
    reminderNote:
      'Fakturor som ännu inte förfallit ingår endast som information och ska betalas senast på respektive förfallodatum. Dröjsmålsränta enligt räntelagen.',
    invoiceNote:
      'Respektive fakturas förfallodatum gäller. Du kan betala hela summan samlat med referensen ovan.',
    preview: 'FÖRHANDSVISNING',
    fSkatt: 'Godkänd för F-skatt',
    vatNumber: 'Momsreg.nr',
    page: 'Sida',
  },
  en: {
    titleInvoice: 'Combined invoice',
    titleReminder: 'Combined payment reminder',
    number: 'Number',
    date: 'Date',
    payBy: 'Pay by',
    customer: 'Customer',
    orgNumber: 'Org. no.',
    customerNumber: 'Customer no.',
    invoiceNo: 'Invoice no.',
    invoiceDate: 'Invoice date',
    dueDate: 'Due date',
    daysOverdue: 'Days overdue',
    remaining: 'Amount due',
    interest: 'Interest',
    overdue: 'Overdue amount',
    notDue: 'Not yet due (falls due later)',
    interestTotal: 'Late payment interest',
    fee: 'Reminder fee',
    feePerInvoice: 'Reminder fee (per overdue invoice)',
    allOpen: 'Total open invoices',
    payNow: 'Amount to pay now',
    payAll: 'Amount to pay',
    feeSekExtra: 'Reminder fee, payable in SEK',
    feeAccount: 'The fee is paid in SEK to',
    payment: 'Payment',
    reference: 'Use as reference',
    bankgiro: 'Bankgiro',
    plusgiro: 'Plusgiro',
    iban: 'IBAN',
    bank: 'Bank',
    swish: 'Swish',
    account: 'Account',
    reminderNote:
      'Invoices that are not yet due are listed for information only and are payable by their own due dates. Late payment interest under the Swedish Interest Act.',
    invoiceNote: 'Each invoice keeps its own due date. You may pay the full amount in one payment using the reference above.',
    preview: 'PREVIEW',
    fSkatt: 'Approved for F-tax',
    vatNumber: 'VAT no.',
    page: 'Page',
  },
} as const

const styles = StyleSheet.create({
  page: { padding: 40, fontSize: 9, fontFamily: 'Helvetica', color: '#1a1a1a' },
  header: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 24 },
  logo: { maxWidth: 160, maxHeight: 56, objectFit: 'contain', marginBottom: 6 },
  companyName: { fontSize: 12, fontFamily: 'Helvetica-Bold' },
  muted: { color: '#666666' },
  titleBlock: { alignItems: 'flex-end' },
  title: { fontSize: 18, fontFamily: 'Helvetica-Bold', marginBottom: 6 },
  metaRow: { flexDirection: 'row', justifyContent: 'flex-end', marginBottom: 2 },
  metaLabel: { color: '#666666', marginRight: 6 },
  metaValue: { fontFamily: 'Helvetica-Bold' },
  customerBox: { marginBottom: 20 },
  sectionLabel: { fontSize: 8, color: '#666666', marginBottom: 3 },
  table: { marginBottom: 14 },
  trHead: { flexDirection: 'row', borderBottomWidth: 1, borderBottomColor: '#1a1a1a', paddingBottom: 4, marginBottom: 2 },
  tr: { flexDirection: 'row', paddingVertical: 3, borderBottomWidth: 0.5, borderBottomColor: '#dddddd' },
  th: { fontSize: 8, fontFamily: 'Helvetica-Bold' },
  cInv: { width: '20%' },
  cDate: { width: '16%' },
  cDue: { width: '16%' },
  cDays: { width: '14%', textAlign: 'right' },
  cInterest: { width: '14%', textAlign: 'right' },
  cAmount: { width: '20%', textAlign: 'right' },
  totals: { alignSelf: 'flex-end', width: '58%', marginBottom: 16 },
  totalRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 2 },
  grand: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: '#1a1a1a',
    marginTop: 4,
    paddingTop: 5,
    fontSize: 11,
    fontFamily: 'Helvetica-Bold',
  },
  paymentBox: { borderWidth: 0.5, borderColor: '#999999', padding: 10, marginBottom: 12 },
  note: { fontSize: 8, color: '#666666', marginBottom: 8 },
  message: { marginBottom: 10 },
  footer: { position: 'absolute', bottom: 26, left: 40, right: 40, fontSize: 7.5, color: '#666666', textAlign: 'center' },
  watermark: { position: 'absolute', top: 360, left: 40, width: 480, textAlign: 'center', fontSize: 48, color: '#eeeeee', transform: 'rotate(-30deg)' },
})

export interface CollectivePdfProps {
  /** Document number, or a placeholder for a preview. */
  number: string
  statement: Statement
  customer: Pick<
    Customer,
    'name' | 'address_line1' | 'postal_code' | 'city' | 'org_number' | 'customer_number' | 'language'
  >
  /** company_settings, with logo_url already resolved to a data URL when possible. */
  company: CompanySettings
  /** SEK payment instructions (resolveInvoicePaymentAccount). */
  account: InvoicePaymentAccount | null
  /** SEK account the fee is paid to when the document currency is not SEK. */
  feeAccount?: InvoicePaymentAccount | null
  issueDate: string
  payBy: string
  message: string
  preview?: boolean
}

export function CollectiveInvoicePDF(props: CollectivePdfProps) {
  const { statement, customer, company, account } = props
  const lang: PdfLanguage = customer.language === 'en' ? 'en' : 'sv'
  const t = TEXT[lang]
  const isReminder = statement.kind === 'reminder'
  const totals = statement.totals
  const companyName = company.company_name ?? ''
  const showInterest = totals.interest_total > 0
  // Without the interest column the amount column takes its width, so it still ends at the right edge.
  const amountWidth = showInterest ? {} : { width: '34%' as const }
  const feeLabel = statement.fee_mode === 'per_invoice' ? t.feePerInvoice : t.fee

  return (
    <Document title={`${isReminder ? t.titleReminder : t.titleInvoice} ${props.number}`}>
      <Page size="A4" style={styles.page}>
        {props.preview ? (
          <Text style={styles.watermark} fixed>
            {t.preview}
          </Text>
        ) : null}

        <View style={styles.header}>
          <View>
            {/* @react-pdf Image has no alt prop; the logo is decorative next to the company name. */}
            {/* eslint-disable-next-line jsx-a11y/alt-text */}
            {company.logo_url ? <Image src={company.logo_url} style={styles.logo} /> : null}
            <Text style={styles.companyName}>{companyName}</Text>
            {company.address_line1 ? <Text>{company.address_line1}</Text> : null}
            {company.postal_code || company.city ? (
              <Text>{[company.postal_code, company.city].filter(Boolean).join(' ')}</Text>
            ) : null}
            {company.org_number ? (
              <Text style={styles.muted}>
                {t.orgNumber} {company.org_number}
              </Text>
            ) : null}
            {company.email ? <Text style={styles.muted}>{company.email}</Text> : null}
          </View>
          <View style={styles.titleBlock}>
            <Text style={styles.title}>{isReminder ? t.titleReminder : t.titleInvoice}</Text>
            <View style={styles.metaRow}>
              <Text style={styles.metaLabel}>{t.number}</Text>
              <Text style={styles.metaValue}>{props.number}</Text>
            </View>
            <View style={styles.metaRow}>
              <Text style={styles.metaLabel}>{t.date}</Text>
              <Text style={styles.metaValue}>{formatDate(props.issueDate)}</Text>
            </View>
            <View style={styles.metaRow}>
              <Text style={styles.metaLabel}>{t.payBy}</Text>
              <Text style={styles.metaValue}>{formatDate(props.payBy)}</Text>
            </View>
          </View>
        </View>

        <View style={styles.customerBox}>
          <Text style={styles.sectionLabel}>{t.customer}</Text>
          <Text style={{ fontFamily: 'Helvetica-Bold' }}>{customer.name}</Text>
          {customer.address_line1 ? <Text>{customer.address_line1}</Text> : null}
          {customer.postal_code || customer.city ? (
            <Text>{[customer.postal_code, customer.city].filter(Boolean).join(' ')}</Text>
          ) : null}
          {customer.org_number ? (
            <Text style={styles.muted}>
              {t.orgNumber} {customer.org_number}
            </Text>
          ) : null}
          {customer.customer_number ? (
            <Text style={styles.muted}>
              {t.customerNumber} {customer.customer_number}
            </Text>
          ) : null}
        </View>

        <View style={styles.table}>
          <View style={styles.trHead}>
            <Text style={[styles.th, styles.cInv]}>{t.invoiceNo}</Text>
            <Text style={[styles.th, styles.cDate]}>{t.invoiceDate}</Text>
            <Text style={[styles.th, styles.cDue]}>{t.dueDate}</Text>
            <Text style={[styles.th, styles.cDays]}>{t.daysOverdue}</Text>
            {showInterest ? <Text style={[styles.th, styles.cInterest]}>{t.interest}</Text> : null}
            <Text style={[styles.th, styles.cAmount, amountWidth]}>{t.remaining}</Text>
          </View>
          {statement.lines.map((line) => (
            <View key={line.invoice_id} style={styles.tr} wrap={false}>
              <Text style={styles.cInv}>{line.invoice_number}</Text>
              <Text style={styles.cDate}>{line.invoice_date ? formatDate(line.invoice_date) : ''}</Text>
              <Text style={styles.cDue}>{formatDate(line.due_date)}</Text>
              <Text style={styles.cDays}>{line.days_overdue > 0 ? String(line.days_overdue) : ''}</Text>
              {showInterest ? (
                <Text style={styles.cInterest}>{line.interest > 0 ? money(line.interest, statement.currency) : ''}</Text>
              ) : null}
              <Text style={[styles.cAmount, amountWidth]}>{money(line.remaining, statement.currency)}</Text>
            </View>
          ))}
        </View>

        <View style={styles.totals} wrap={false}>
          {isReminder ? (
            <>
              <View style={styles.totalRow}>
                <Text>{t.overdue}</Text>
                <Text>{money(totals.overdue_total, statement.currency)}</Text>
              </View>
              {totals.interest_total > 0 ? (
                <View style={styles.totalRow}>
                  <Text>{t.interestTotal}</Text>
                  <Text>{money(totals.interest_total, statement.currency)}</Text>
                </View>
              ) : null}
              {totals.fee_total > 0 && statement.currency === 'SEK' ? (
                <View style={styles.totalRow}>
                  <Text>{feeLabel}</Text>
                  <Text>{money(totals.fee_total, 'SEK')}</Text>
                </View>
              ) : null}
              {totals.not_due_total > 0 ? (
                <View style={styles.totalRow}>
                  <Text style={styles.muted}>{t.notDue}</Text>
                  <Text style={styles.muted}>{money(totals.not_due_total, statement.currency)}</Text>
                </View>
              ) : null}
            </>
          ) : (
            <View style={styles.totalRow}>
              <Text>{t.allOpen}</Text>
              <Text>{money(totals.invoices_total, statement.currency)}</Text>
            </View>
          )}
          <View style={styles.grand}>
            <Text>{isReminder ? t.payNow : t.payAll}</Text>
            <Text>{money(totals.pay_amount, statement.currency)}</Text>
          </View>
          {statement.currency !== 'SEK' && totals.fee_total > 0 ? (
            <View style={styles.totalRow}>
              <Text>{t.feeSekExtra}</Text>
              <Text>{money(totals.fee_total, 'SEK')}</Text>
            </View>
          ) : null}
        </View>

        <View style={styles.paymentBox} wrap={false}>
          <Text style={styles.sectionLabel}>{t.payment}</Text>
          <Text>
            {t.reference}: <Text style={styles.metaValue}>{props.number}</Text>
          </Text>
          {account?.bankgiro ? (
            <Text>
              {t.bankgiro}: {account.bankgiro}
            </Text>
          ) : null}
          {account?.plusgiro ? (
            <Text>
              {t.plusgiro}: {account.plusgiro}
            </Text>
          ) : null}
          {account?.iban ? (
            <Text>
              {t.iban}: {account.iban}
              {account.bic ? `  BIC: ${account.bic}` : ''}
            </Text>
          ) : null}
          {account?.clearing_number && account.account_number ? (
            <Text>
              {account.bank_name ?? t.bank} {t.account}: {account.clearing_number}-{account.account_number}
            </Text>
          ) : null}
          {statement.currency !== 'SEK' && totals.fee_total > 0 && props.feeAccount ? (
            <Text style={styles.muted}>
              {t.feeAccount}: {props.feeAccount.bankgiro ? `${t.bankgiro} ${props.feeAccount.bankgiro}` : props.feeAccount.plusgiro ? `${t.plusgiro} ${props.feeAccount.plusgiro}` : props.feeAccount.iban ? `${t.iban} ${props.feeAccount.iban}` : ''}
            </Text>
          ) : null}
          {account?.swish ? (
            <Text>
              {t.swish}: {account.swish}
            </Text>
          ) : null}
        </View>

        {props.message ? <Text style={styles.message}>{props.message}</Text> : null}
        <Text style={styles.note}>{isReminder ? t.reminderNote : t.invoiceNote}</Text>

        <Text style={styles.footer} fixed>
          {[
            companyName,
            company.org_number ? `${t.orgNumber} ${company.org_number}` : null,
            company.vat_number ? `${t.vatNumber} ${company.vat_number}` : null,
            company.f_skatt ? t.fSkatt : null,
          ]
            .filter(Boolean)
            .join('  |  ')}
        </Text>
      </Page>
    </Document>
  )
}
