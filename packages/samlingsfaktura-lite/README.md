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

## Not verified

The app was built against the tool descriptions of Accounted's MCP server and tested against a fake server that follows them. It has **not** been run against a real Accounted account. Answer shapes (for example where the operation id and verifikat id sit) are read defensively; if a field is missing, the app says so and stops instead of guessing.

## Tests

```bash
npm test
```
