# Samlingsfaktura lite (for the hosted Accounted)

The same idea as the `collective-invoice` extension, for people who run the **hosted** Accounted and therefore cannot install an extension. It talks to Accounted over MCP with an API key.

Two ways to use it:

1. **Local app.** `npm start`, open http://localhost:5174, enter your Accounted address and API key. Node 18 or newer, no dependencies.
2. **Skill.** `skills/samlingsfaktura/SKILL.md`: put it in Claude with the Accounted MCP connected and ask "skicka en samlingspåminnelse till kunden X".

## What the app does

- Lists open invoices per customer and currency; pick a customer, review, create the document.
- Own number series with an editable prefix (kept in `data/data.json` next to the app).
- PDF in Swedish or English per customer language, built without any library.
- Reminder fee: none, per document or per overdue invoice; consumer fee capped at 60 kr; the fee is always SEK.
- Fee booking on 1510/3990 only when you press the button and confirm. The PDF is archived as underlag and linked to the verifikat.
- A fingerprint check refuses to create a document if the invoices changed since the preview, and an identical document within 24 hours is refused.

## Honest limits compared with the extension

| | Extension (self-hosted or merged into Accounted) | This app (hosted) |
| --- | --- | --- |
| Number series | gap-free, allocated in the database | local counter, one user |
| Send the document | built in | you attach the PDF in your own mail |
| Core reminder log | writes `invoice_reminders`, no double dunning | cannot: turn automatic reminders off or accept overlap |
| Interest | same calculation as core | you enter the annual percentage |
| Company details and logo | read from company settings | typed in once under Inställningar, no logo |
| Tests against the real system | unit tests, pg tests pending | fake Accounted only |

## Security

- The server listens on 127.0.0.1 only.
- The API key stays in memory, is never written to disk and is only sent to the Accounted address you entered.
- State-changing requests need a custom header and a same-origin check, so other websites cannot drive the local server.
- Accounted's MCP endpoint refuses cross-site browser requests on purpose, which is why the calls go through this local server and not from the page.

## What is verified and what is not

Checked against a real hosted Accounted account (the exact tool calls the app makes, done by hand
in one test company and reversed with storno afterwards):

- Reading: company, invoice and customer lists (including the missing `customer_id`).
- Booking the fee: staging answers with `operation_id`, approving with `confirmed: true` answers
  with `data.journal_entry_id` and the voucher number, and a storno of the entry works.
- Archiving: creating an upload slot answers with `upload_id`, `upload_url` and `upload_headers`;
  linking a document to the verifikat answers with a staged `operation_id` that approves normally.

Not verified:

- The raw PUT of the PDF to `upload_url` and the answer of `accounted_complete_document_upload`
  (the test sandbox could not reach the storage host; the legacy base64 upload was used to get a document id).
- Any run of the app itself against a real instance (only its calls were reproduced by hand).
- The `accounted_get_customer` fallback for customers without address.

If a field is missing in an answer, the app says so and stops instead of guessing.

## Tests

```bash
npm test
```


## Try it without an account (demo mode)

Run `npm start`, open the page and press "Prova demoläge". The app then uses built-in sample
customers and invoices, nothing leaves your computer and nothing is written to your real data
folder. Preview, create a document, open the PDF and try "Bokför avgift" (simulated).

## OCR reference

When "Skriv ut OCR-referens" is on (default), each document carries an OCR reference built
from its own sequence number: five digits, a length digit and a mod 10 (Luhn) check digit.
It is unique per document. It only helps if your bank or Bankgiro handles OCR payments; turn
it off in settings otherwise. This is not a full payment slip line and there is no bank app QR code.

## Accent color and logo

In settings you can pick an accent color (used for the top bar, the title, the table rule, the
total and the payment box) and upload a logo (PNG or JPEG, max 400 KB). PNG transparency is
kept. The logo is stored as part of your company details in the local data folder, never sent
anywhere except into your own PDFs. Limits: 8-bit non-interlaced PNG, RGB or grayscale JPEG
(not CMYK).

## Several companies, hosted and self-hosted

If your key reaches several companies, a company picker appears above the tabs. Every call to
Accounted is then aimed at the chosen company, and each company has its own number series,
company details, settings, history and PDF folder in the data folder (`data-<company id>.json`).
Document numbers are therefore per company.

The app was checked read-only against both the hosted Accounted and a self-hosted version.
They differ slightly (the self-hosted customer list takes no paging parameters and has no
address fields, the invoice list carries `customer_name` but no `customer_id`); the app handles both.
