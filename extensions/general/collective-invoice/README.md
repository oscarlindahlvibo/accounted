# Samlingsfaktura (collective invoice)

An Accounted extension that bundles a customer's open invoices into one document: a **samlingsfaktura** (statement of everything open) or a **collective reminder** (påminnelse covering the overdue invoices, with the not-yet-due ones listed for information). The document has its own number, so the customer pays against one reference instead of a pile of invoice numbers.

Opt-in plugin: nothing in core depends on it. Enable it by listing `collective-invoice` in `extensions.config.json` and running `npm run setup:extensions`, then apply the two migrations below.

## What it does

- Collects open invoices per customer and per currency (a document never mixes currencies).
- Pulls the sender's details and logo from the company settings, and the payment instructions from the company's payment accounts (bankgiro, plusgiro, IBAN or bank account, per currency).
- Own gap-free number series with an editable prefix (default `SF-`, giving `SF-0001`). The number is allocated inside the database function that stores the document, so a failed send never leaves a hole.
- Reminders add dröjsmålsränta (same calculation as core) and an optional påminnelseavgift:
  - none, one per document, or one per overdue invoice;
  - a separate fee for consumers (hard-capped at 60 kr, as core does under Lag 1981:739) and for businesses;
  - the fee is booked on **1510 / 3990** through the bookkeeping engine, the same accounts and `reminder_fee` source type as core's own reminder fee.
- A collective reminder counts as each overdue invoice's next reminder: it writes `invoice_reminders` rows (fee 0) so core's reminder cron does not also send a reminder or charge a second fee.
- PDF (Swedish or English per customer language) and e-mail, with the PDF archived as an immutable document and linked to the fee verifikat.
- Foreign currency: one document per (customer, currency). The fee is always SEK, shown separately from the foreign amount to pay, and needs a SEK payment account.
- Bulk send: select several customers, review one table, confirm once. Documents go out one at a time through the same checks as a single send.
- Per-customer exceptions: never send a collective reminder to this customer, never charge the fee to this customer.

## Safety rules built in

- **Preview first, send what was previewed.** Every send carries the preview's fingerprint (a hash of the invoices, amounts, fee, currency and pay-by date). If anything moved since the preview, the send is refused and nothing goes out.
- **Duplicate guard.** An identical document to the same customer within 24 hours is refused.
- **No bookkeeping shortcuts.** The fee goes through `lib/bookkeeping/engine.ts`, so voucher numbers, balance checks and period locks apply. If the period is locked or missing, the document is still sent and the fee can be booked later from the history tab.
- **Honest amounts.** The amount owed per invoice is "att betala": ROT/RUT deduction and partial payments reduce it. Not-due invoices are never demanded early in a reminder.

## Settings (Inställningar tab)

| Setting | Meaning |
| --- | --- |
| Number prefix | Up to 12 characters of letters, digits and `- _ . /` |
| Fee mode | none, per document, or per invoice |
| Fee, consumer | 0 to 60 kr |
| Fee, business | 0 to 1000 kr (a sanity ceiling, not a statutory figure; a fee towards a business must be agreed or reasonable, which the user is responsible for) |
| Pay-by days | Default days from today until the pay-by date |
| Include not-yet-due invoices | Listed on the document for information |
| Include interest | Show and charge dröjsmålsränta on reminders |
| Message | Free text added to the e-mail and the PDF |

## Data model

`supabase/migrations/20260827090000_collective_invoices.sql` and `20260827090100_collective_invoices_currency.sql`:

- `collective_invoice_counters`: next number per company.
- `collective_invoices`: the document (kind, status, totals, fingerprint, snapshot, fee verifikat). No delete policy.
- `collective_invoice_lines`: the invoices on each document.
- RPC `create_collective_invoice(...)`: SECURITY DEFINER, checks company membership, allocates the number and stores document and lines atomically.

All tables are RLS-protected through `user_company_ids()`. pg-real coverage is in `tests/pg/collective-invoice.pg.test.ts`.

## API

Mounted at `/api/extensions/ext/collective-invoice/`:

| Route | Purpose |
| --- | --- |
| `GET /overview` | Customers with open invoices, one row per customer and currency |
| `GET /preview`, `GET /preview-pdf` | Figures and a watermarked PDF for one document |
| `POST /send` | Send one document (needs the preview fingerprint) |
| `POST /bulk-preview`, `POST /bulk-send` | Same for up to 25 documents |
| `GET /history`, `GET /:id/pdf` | Sent documents and their PDF (the archived original when available) |
| `POST /:id/book-fee` | Book a fee that was not booked at send time |
| `GET`/`PUT /settings`, `PUT /customer-override` | Configuration |

Write routes require write permission on the company.

## Known limits

- Lump-sum payments quoting the document number are not auto-matched to invoices; use the existing batch matching.
- The fee is booked as one line against 1510, without allocation per invoice.
- Late-payment interest follows core's calculation in the invoice currency; an agreed rate other than the statutory one is not modelled.
- E-mail delivery needs the e-mail service that core's invoice sending already uses.

## Tests

```bash
npx vitest run extensions/general/collective-invoice
npm run test:pg   # real Postgres: numbering, RLS, concurrency
```
