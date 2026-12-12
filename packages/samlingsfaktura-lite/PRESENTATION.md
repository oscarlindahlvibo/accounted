# Samlingsfaktura och samlingspåminnelse för Accounted (två alternativ)

Samla en kunds alla öppna fakturor i ETT dokument i stället för en påminnelse per faktura. Kunden får en tydlig sammanställning med eget löpnummer, och påminnelseavgiften bokförs rätt.

Bidraget finns i två former, eftersom hostade Accounted inte kan installera tillägg:

## Alternativ 1: Plugin (för självhostade och för Accounted att slå på)

Ett riktigt tillägg i `extensions/general/collective-invoice/` med egen arbetsyta i Accounted.

- Samlingsfaktura (alla öppna) eller samlingspåminnelse (förfallna, ej förfallna listas men krävs inte i förtid), per kund och valuta.
- Påminnelseavgift per dokument ELLER per faktura, separat avgift för företag och konsument. Konsumentavgiften är begränsad till 60 kr.
- Avgiften bokförs 1510 debet / 3990 kredit via bokföringsmotorn, som Accounteds egen påminnelseavgift.
- Eget löpnummer utan hål (redigerbart prefix), allokerat i databasen med en RPC.
- Samlingspåminnelsen räknas som påminnelse: den skriver `invoice_reminders` så att kärnans cron inte skickar en dubbel.
- Utländsk valuta, avgiften alltid i SEK.
- Skyddar mot inaktuella utskick (fingeravtryck) och dubbletter inom 24 timmar.
- Skickar PDF per mejl och arkiverar den skickade PDF:en (WORM), länkad till avgiftsverifikatet.
- Bulkutskick (förhandsgranskning, sedan sekventiellt utskick, högst 25), undantag per kund, sista betaldag.
- Tester: 104 enhetstester i plugin, 9 pg-real-tester skrivna för migrationerna, sv/en-texter.

## Alternativ 2: Lite-appen (fungerar mot hostade Accounted och självhostade, idag)

En liten lokal app i `packages/samlingsfaktura-lite/`: noll npm-beroenden, bara Node 22. Pratar med Accounted via MCP och en API-nyckel (nyckeln lever bara i minnet, aldrig på disk).

- Hämtar öppna fakturor och kunder, bygger samlingsdokumentet som PDF.
- Bokför påminnelseavgiften (1510/3990, stage sedan godkännande), arkiverar PDF:en som underlag och länkar den till verifikatet.
- Egen nummerserie, avgiftsregler, bolagsväljare (varje bolag får egen serie och egna uppgifter).
- PDF med logotyp (PNG/JPEG), accentfärg och OCR-referens (längdsiffra och Luhn).
- Demoläge utan konto eller nyckel: `npm start`, tryck "Prova demoläge".
- Följer med en skill (`skills/samlingsfaktura/SKILL.md`) för den som hellre kör det via en agent.
- 28 tester mot en låtsas-Accounted.

## Vad som är verifierat och vad som inte är det

Verifierat mot ett riktigt hostat Accounted-konto (anropen gjorda för hand i ett testbolag och stornerade):
läsning av fakturor, kunder och bolag; bokföring av avgiften; uppladdningsplats och länkning av underlag; storno.

Inte verifierat ännu:
- Pluginets migrationer är inte körda mot en riktig databas och `test:pg` är inte körd mot Supabase-avbilden.
- Själva lite-appen är inte körd mot en riktig instans (bara dess anrop), och PUT av PDF:en till uppladdningsadressen är inte testad.

## Begränsningar i lite-appen (jämfört med pluginet)

- Skickar inget mejl: den skapar ett mejlutkast (mailto) med PDF:en att bifoga.
- Kan inte registrera påminnelser i `invoice_reminders`, så kärnans cron kan skicka egna påminnelser parallellt.
- Löpnumret är en lokal räknare, inte garanterat hålfritt.
- Räntesatsen anges av användaren (den lagstadgade satsen ändras och är inte hårdkodad).

## Kom igång

Lite-appen (kräver Node 22, inga paket):

```
git clone <publik repo-länk> && cd <repo>/packages/samlingsfaktura-lite
npm start
```

Öppna http://localhost:5174. Prova "Demoläge", eller klistra in adress och API-nyckel (Inställningar, API i Accounted) för att koppla mot ditt bolag.

Pluginet: aktivera `collective-invoice` i `extensions.config.json`, kör `npm run setup:extensions` och applicera de två migrationerna (`20260827090000_collective_invoices.sql`, `20260827090100_collective_invoices_currency.sql`).

Repo: <publik repo-länk>

Licens: AGPL-3.0.
