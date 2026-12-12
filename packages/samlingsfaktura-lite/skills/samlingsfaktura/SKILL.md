---
name: samlingsfaktura
description: Bundle one customer's open invoices into a collective invoice or collective reminder in Accounted (samlingsfaktura, samlingspåminnelse), with an own document number and an optional reminder fee booked on 1510/3990. Use when the user asks to remind a customer about several overdue invoices at once.
---

# Samlingsfaktura och samlingspåminnelse

Use this with the Accounted MCP connected. Nothing is booked or sent without the user's explicit yes.

## Steps

1. **Collect.** `accounted_list_invoices` with `status` = `overdue`, `sent` and `partially_paid` (`document_type` = `invoice`), page with `offset`. Keep one customer and ONE currency per document. Skip credit notes and invoices that have a credit note. The amount owed is `remaining_amount` (it already reflects partial payments). `accounted_list_customers` gives name, email, language and `customer_type` (`individual` means consumer).
2. **Number.** Own series, prefix `SF-` unless the user says otherwise. Find the highest existing number with `accounted_query_journal` (search the description text `samlingsfaktura SF-`), add one, pad to four digits. Tell the user this is not guaranteed gap-free: that guarantee needs the Accounted plugin.
3. **Reminder only: overdue invoices.** Demand only the overdue ones. List not-due invoices for information and never ask for them early.
4. **Fee (reminder only).** One per document or one per overdue invoice, as the user chooses. Towards a consumer the fee can never exceed 60 kr (Lag 1981:739). Towards a business it must be agreed or reasonable: ask the user, do not invent an amount. The fee is always in SEK, also when the invoices are in another currency; then keep it out of the foreign amount and say it is paid separately.
5. **Interest.** Do not guess the rate. The late-payment interest rate follows the reference rate and changes twice a year: ask the user for the annual percentage, or leave interest out. Interest = remaining x annual rate x days overdue / 365, rounded to whole ore.
6. **Show the user the figures** (invoice list, overdue total, interest, fee, amount to pay, pay-by date) and ask for a yes before anything else.
7. **Document.** Produce the PDF or a clear text version with the document number as the payment reference. The user sends it to the customer themselves; or create a Gmail draft if that connector is available. Accounted's `send_invoice` only sends ordinary invoices, never a custom document.
8. **Book the fee after the user says yes:** `accounted_create_voucher` with debit `1510` and credit `3990` for the fee, description `Påminnelseavgift samlingsfaktura SF-0007`. This is the same booking Accounted's own reminder fee uses. It is HIGH risk: surface that a posted verifikat cannot be edited, then `accounted_approve_pending_operation` with `confirmed: true` only on the user's yes.
9. **Underlag.** `accounted_create_document_upload` (PDF), PUT the bytes, `accounted_complete_document_upload` with `archive_only: true`, then `accounted_link_document_to_voucher` to the posted verifikat.

## Rules

- Account numbers are strings. Money is rounded to whole ore, never with `toFixed`.
- Do not send the same document twice: check recent `SF-` vouchers for the same customer and amounts first.
- Accounted's own automatic reminders may still go out for the same invoices. This skill cannot register a reminder in Accounted's reminder log; tell the user to turn automatic reminders off in the company settings, or accept the overlap.
- If the user is on a self-hosted Accounted with the collective-invoice extension enabled, use that instead: it does all of this atomically.
