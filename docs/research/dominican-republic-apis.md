# Dominican Republic: external APIs, data sources and local rules for UFE

Research only. No code, git state or accounts were touched. Every claim has a source and an access date. **All sources were accessed on 2026-11-17** unless a line says otherwise, so the date is not repeated on each link.

How sure each claim is:

- **[OFFICIAL]**: read on a government or company page, or in a document from that body.
- **[SECONDARY]**: from press, consultancies or calculator sites. This is not confirmed officially and needs checking before it ships.
- **[UNVERIFIED]**: searched for and not found, or the page could not be read.

Endpoints are given only where a primary document shows them. None are guessed.

---

## 1. Executive summary

1. **Most of what UFE is missing is rules, not APIs.** ISR withholding, the TSS contributions (SFS, AFP and SRL), the Regalía Pascual, ITBIS, NCF/RNC checks and 606/607 layouts all come from published law and DGII/TSS resolutions. UFE can compute them itself. No Dominican authority publishes these figures through an API.
2. **The 2026 ISR scale is confirmed officially.** DGII Resolution DDG-AR1-2026-00001 (Quinto) freezes the exemption at **RD$416,220** a year. The brackets are 15%, 20% and 25% (§4). The TSS caps and rates are corroborated only by press reports quoting TSS. The CNSS resolution site returned HTTP 403.
3. **The payslip page computes nothing today, by design.** The spec forbids it. EDS FR-038 makes the payslip record what the paper says. **EDS FR-215** says *"No payroll figure is produced by any source other than a licensed or validated rule set,"* and E20/E21 are held by blockers B-01 (reviewer) and B-03 (payroll rule source). Auto-calculating ISR, SFS and AFP is therefore a spec decision before it is an engineering task (open question Q1).
4. **Real APIs that exist today:**
   - Banco Popular's **API Portal**: exchange rates, loan and CD rates, locations; sandbox, free basic plan.
   - The **Superintendencia de Bancos** API: financial-system statistics; registration required.
   - **BCRD** has an "API BCRD" site, which could not be read because it renders with JavaScript.
   - The **DGII e-CF** web services: certified issuers or providers only.
   - The **Azul** and **CardNET** developer portals: merchant contract required.
5. **What does not exist:**
   - No open-banking regulation, and no aggregator with Dominican bank coverage (B-04 stays open).
   - No TSS, SIPEN or AFP API.
   - No public credit-bureau API.
   - No utility-biller API.
6. **e-CF is now mandatory for nearly every business:**
   - Large local and medium taxpayers have issued only e-CF since **1 Nov 2026**.
   - Small, micro and unclassified taxpayers had until **~15 Nov 2026**.
   - DGII lists 40 authorised e-CF providers and a free invoicing tool (Facturador Gratuito).

   B-02 (an e-CF partner) is now the most commercially urgent blocker for UFE's business spaces.
7. **Ley 30-26 (promulgated 18 Jun 2026) changes the rules from 2027.** Secondary sources report:
   - the ISR exemption rises to RD$480,000;
   - a new 27% bracket is added;
   - the Regalía Pascual becomes fully exempt from ISR.

   Its text was not read (a 15.7 MB PDF). Any rule set UFE ships must be versioned by effective date.

---

## 2. Group 1: government and regulatory

| Source | Run by | Real API? | URL / docs | Access | Data or actions | UFE feature | Compute it ourselves? |
|---|---|---|---|---|---|---|---|
| **ISR scale and withholding** | DGII | **None** (published resolution; DGII's online calculator renders with script) | [DDG-AR1-2026-00001 (PDF)](https://dgii.gov.do/legislacion/resoluciones/Documents/DDG-%20AR1-2026-00001.pdf) [OFFICIAL]; [retentions calculator](https://dgii.gov.do/herramientas/calculadoras/Paginas/retenciones-.aspx) | Free | Yearly scale and inflation-adjusted amounts | `/ingresos` payslip, `/ano` tax view, E17 estimator | **Yes**: a versioned rule set (§4). |
| **RNC / cédula lookup** | DGII | **Partial, none documented.** The web lookup is free. Community projects report a bulk file `DGII_RNC.zip` and a `ventanillaunica.asmx` SOAP service. The bulk file was **not linked from any official page read**. The old `WSMovilDGII` service is reported blocked since Jan 2025. | [RNC lookup](https://dgii.gov.do/herramientas/consultas/Paginas/RNC.aspx) [OFFICIAL]; [python-stdnum notes](https://arthurdejong.org/git/python-stdnum/tree/stdnum/do/rnc.py?h=1.11) [SECONDARY] | Free (web) | Name, status, activity per RNC | `/clientes`, `/proveedores`, sales and purchases `taxId` | Do the **check-digit validation** locally (public algorithm, as in python-stdnum). Use the name lookup only if DGII confirms the bulk file may be used. |
| **e-CF (electronic invoicing)** | DGII | **Yes, for certified issuers.** These are web services the issuer runs and calls:<br>• **authentication**: a *semilla* signed with the certificate returns a token;<br>• **reception** of e-CF;<br>• **commercial approval or rejection**;<br>• **query of the result by TrackId**.<br>Certification environment example: `https://eCF.dgii.gov.do/CerteCF/Recepción`, `…/CerteCF/ConsultaResultado` (as printed in the DGII process document). | [e-CF page](https://dgii.gov.do/cicloContribuyente/facturacion/comprobantesFiscalesElectronicosE-CF/Paginas/default.aspx); [Certification process (PDF)](https://dgii.gov.do/cicloContribuyente/facturacion/comprobantesFiscalesElectronicosE-CF/Documentacin%20sobre%20eCF/Documentaciones%20Proceso%20de%20Certificaci%C3%B3n%20FE/Proceso%20de%20Certificacion%20para%20ser%20Emisor%20Electronico.pdf) [OFFICIAL] | **Certification** with DGII. Needs an RNC, OFV access, NCF authorisation and a digital certificate from a trust-service provider. Then a test set, simulation, printed-copy validation and communication tests. A software **provider** must certify at least 3 issuers. | Issue, receive and approve e-CF types 31, 32, 33, 34, 41, 43, 44, 45, 46, 47 | E19 (held, B-02) and `/ventas` | No. Signing and transmitting need a certified partner. UFE owns the document model and state machine (FR-197–208). |
| **Authorised e-CF providers** | DGII | List (HTML table) | [Proveedores autorizados](https://dgii.gov.do/cicloContribuyente/facturacion/comprobantesFiscalesElectronicosE-CF/Paginas/Proveedores-servicios-FE-autorizados.aspx) [OFFICIAL] | Contract with the provider | 40 providers, e.g. Voxel Caribe, Alanube, Gurusoft, Indexa, Dynasoft (all types 31–47) | Choosing the B-02 partner | n/a |
| **Facturador Gratuito** | DGII | Web tool, no API | [Page](https://dgii.gov.do/cicloContribuyente/facturacion/comprobantesFiscalesElectronicosE-CF/Paginas/facturador-gratuito.aspx), [portal](https://fg.dgii.gov.do/ecf/portalfg/) [OFFICIAL] | Free, requested through OFV; free certificate | Small taxpayers issue e-CF by hand | Fallback for UFE users: record the e-CF number in `/ventas` | n/a |
| **e-CF obligation dates** | DGII | n/a | [Ley 32-23 calendar](https://dgii.gov.do/cicloContribuyente/facturacion/comprobantesFiscalesElectronicosE-CF/Paginas/Listados-contribuyentes-obligados-implementar-facturacion-electronica.aspx); [Aviso 06-26](https://dgii.gov.do/publicacionesOficiales/avisosInformativos/Documents/2026/06-26.pdf); [Aviso 17-26](https://dgii.gov.do/publicacionesOficiales/avisosInformativos/Documents/2026/17-26.pdf) [OFFICIAL] | — | **Large national:** 2024. **Large local and medium:** e-CF only from **1 Nov 2026**; "B" sequences valid until 31 Oct 2026. **Small, micro, unclassified:** 15 May 2026 + a 6-month automatic extension, so ~**15 Nov 2026**. The DGII home page headline (16 Nov 2026) says no fines for those still onboarding (headline only). | `/ventas` reference type | — |
| **606 / 607 / 608 / 609 data formats** | DGII | **None.** Downloadable formats (ZIP); uploaded through the Oficina Virtual | [Formatos de envío](https://dgii.gov.do/herramientas/formularios/formatoEnvioDatos/Paginas/default.aspx) [OFFICIAL] | Free | Layouts under Normas Generales 07-2018 and 05-2019. 606 updated 28/10/2025. | `/compras` (606), `/ventas` (607), voids (608), foreign payments (609) | **Yes**: generate the file from the ledger. ZIP contents not inspected. |
| **IR-17, IT-1, IR-3 / IR-4** | DGII | None (OFV forms) | [Guía 11 Retenciones ISR (PDF)](https://dgii.gov.do/publicacionesOficiales/bibliotecaVirtual/GuiasContribuyente/Impuestos%20y%20Contribuciones/2-Guia-11-Retenciones%20del%20Impuesto%20Sobre%20la%20Renta.pdf) (not read); [IR-3 (PDF)](https://dgii.gov.do/publicacionesOficiales/bibliotecaVirtual/contribuyentes/retencionesRetribucionesComplementarias/Documents/4-IR-3.pdf) (not read) | — | Withholding and ITBIS returns | E17/E18 drafts (held) | Yes, as drafts only (FR-189). **Due dates [UNVERIFIED]**: the 2026 *Calendario del contribuyente* PDF is over 10 MB and was not read. DGII moves deadlines by notice, e.g. Aviso 05-26. |
| **ITBIS rate** | DGII / Código Tributario | n/a | [Título III, Art. 341/345 (PDF)](https://dgii.gov.do/legislacion/codigoTributario/Cdigo%20Tributario/Titulo3.pdf) [OFFICIAL] | — | The code text says 18% for 2013–14 and **16% from 2015, conditional** on a tax-pressure target (Art. 345 ¶I). That target was never met, so the general rate applied is **18%**, with a reduced **16%** for listed goods ([DGII Tasas ITBIS](https://www.dgii.gov.do/et/Documents/Tasas-ITBIS.pdf), not opened; [elDinero](https://eldinero.com.do/171831/la-trampa-del-indicador-3-25-tras-el-aumento-del-itbis/)) [SECONDARY for 18%] | `/ventas`, `/compras` (no tax lines today) | **Yes**: rate table plus exempt list. Ley 30-26 reportedly changes the exempt lists, not the rates [SECONDARY]. |
| **2026 inflation-adjusted thresholds** | DGII | Resolution | DDG-AR1-2026-00001 (above) [OFFICIAL] | — | **RST ceilings:** RD$12,068,181.09 (income), RD$55,485,890.09 (purchases).<br>**Transfer pricing:** RD$16,025,436.<br>**Real-estate exemptions:** RD$2,383,491. | E16 tax profile (RST eligibility) | Yes |
| **Exchange rates (tax)** | DGII, citing BCRD | **None.** One PDF a year | [Tasa de cambio](https://dgii.gov.do/estadisticas/tasaCambio/Paginas/default.aspx), e.g. [Dolar2026.pdf](https://dgii.gov.do/estadisticas/tasaCambio/1Dlar/Dolar2026.pdf) [OFFICIAL] | Free | Daily USD and EUR used for tax purposes | `/moneda-extranjera` | — |
| **Exchange rates, inflation, interest rates** | **Banco Central (BCRD)** | **"API BCRD" exists** at [apibcrd.bancentral.gov.do](https://apibcrd.bancentral.gov.do/), linked from the BCRD footer. It renders with JavaScript, so its offering, authentication and terms are [UNVERIFIED]. Files: USD rate **PDF** only ([tasaus_mc.pdf](https://cdn.bancentral.gov.do/documents/estadisticas/mercado-cambiario/documents/tasaus_mc.pdf)). The CPI is **XLS** ([ipc_base_2019-2020.xls](https://cdn.bancentral.gov.do/documents/estadisticas/precios/documents/ipc_base_2019-2020.xls)). Lending and deposit rates and the policy rate are XLSX. | [bancentral.gov.do](https://www.bancentral.gov.do/) [OFFICIAL] | Free (files); API unknown | Official USD and EUR rates (the homepage showed 16 Nov 2026: buy 60.2714 / sell 60.6503), CPI, policy rate | `/moneda-extranjera` (FR-277 rate source), `/pronostico` and `/escenarios` (inflation), `/pension` projections | No. Fetch it: a rate is a fact, not a calculation. A third-party wrapper exists ([allratestoday](https://allratestoday.com/central-bank-rates-api/bcrd/)) [SECONDARY], but go to BCRD first. |
| **TSS / SUIRPLUS** | TSS | **None found.** Login portals ([SUIR](https://suir.gob.do/Login.aspx?log=r), [OFV](https://ofv.tss.gob.do/seguridad/login)) and **file-based** submissions ("Construcción de archivo de Autodeterminación y Novedades v6") | [tss.gob.do instructivos](https://tss.gob.do/documentos/instructivos/) [OFFICIAL] | Employer login | Payroll filing, invoices, payment | E20 (held); a payroll export file later | **Yes**: rates and caps (§4). |
| **TSS caps and rates** | CNSS sets them, TSS applies them | None | CNSS [resolution library](https://servicios.cnss.gob.do/consulta_resolucion/) returned **HTTP 403**; not on tss.gob.do news. [Acento](https://acento.com.do/economia/la-tss-presenta-los-nuevos-topes-para-la-cotizacion-de-seguridad-social-cuanto-es-como-se-calcula-y-cuanto-se-descuenta-9616330.html); [@Comunicaciondo on X](https://x.com/Comunicaciondo/status/2019118079385767974) [SECONDARY, quoting TSS] | — | National minimum wage for caps: **RD$23,223 from 1 Feb 2026**. Caps: SFS 10×, SVDS 20×, SRL 4× (§4). | `/ingresos` | Yes |
| **Pension balances** | SIPEN (regulator); AFP Popular, Reservas, Crecer, Siembra, etc. | **None.** SIPEN offers a service catalogue (affiliation lookup, statement claims). The AFPs offer login portals and apps ([Reservas](https://clientes.afpreservas.com/login), [Crecer](http://afpcrecer.com.do/ofv/login), [Siembra](https://portalbe.afpsiembra.com/login)). | [sipen.gob.do/servicios](https://sipen.gob.do/servicios) [OFFICIAL] | — | Balance and statements, by hand | `/pension` | Import the AFP statement as a document or manual entry. Project from the contribution rates (§4). |
| **Superintendencia de Bancos** | SB | **Yes, public statistics.** "Estadísticas del Sistema Financiero v2" (JSON); register and subscribe. Endpoints render client-side and were not read. | [desarrollador.sb.gob.do](https://desarrollador.sb.gob.do/), [/apis](https://desarrollador.sb.gob.do/apis) [OFFICIAL] | Free signup; plans page not read | Financial-system statistics. Whether it includes per-entity rates or the supervised-entity list is [UNVERIFIED]. | `/deudas` and `/credito` (compare a loan's rate to the market), `/conexiones` (list of real banks) | — |
| **Open-banking rules** | SB / Junta Monetaria | **No regulation published.** IFC/World Bank pilot (2022); forums | [SB press](https://sb.gob.do/prensa/superintendencia-de-bancos-adofintech-y-el-hub-de-innovacion-financiera-promueven-las-finanzas-abiertas-para-aumentar-la-inclusion-y-la-innovacion/); [Diario Financiero opinion, ~Sep 2026](https://diariofinanciero.do/opinion/republica-dominicana-arranco-a-tiempo-pero-se-quedo-en-al-anden-del-open-banking/) [SECONDARY] | — | — | E22/E24 | — |
| **Credit reports** | Credit-information companies (SIC) regulated under **Ley 172-13**: TransUnion RD, DataCrédito | **No public API found** | [elDinero on bureaus](https://eldinero.com.do/197370/los-buros-de-credito-y-el-peso-de-su-informacion/); [Bolsillo Práctico](https://bolsillopractico.com/tu-dinero/dataCredito-rd-guia-completa/) [SECONDARY] | B2B subscriber contract; the person's signed authorisation | Report and score. The consumer gets free reports (reported as 4 a year). | `/credito` (E25 credit record, FR on expiry) | Let the user **upload** their own report (already supported by E25 records). Whether the two bureaus are one company is unclear in the sources [UNVERIFIED]. |
| **Insurers** | Superintendencia de Seguros (Ley 146-02) | **None found** | [Ley 146-02 (PDF)](https://phlaw.com/wp-content/uploads/2025/02/ley-146-02-sobre-Seguros-y-Fianzas.pdf) [SECONDARY host]; ~33 insurers per [elDinero](https://eldinero.com.do/?p=369617) | — | — | `/seguros` | Manual. A static insurer list could be seeded once the official list is obtained. |
| **SIMV (securities)** | SIMV | Not researched in depth; no API found | — [UNVERIFIED] | — | Fund NAVs and the issuer registry | `/bienes`, `/patrimonio` (investment valuation) | Manual price entry for now |
| **JCE (cédula)** | JCE | **No official public API found.** Paid third-party KYC wrappers claim JCE validation: [Didit](https://docs.didit.me/api-reference/database-validation/dominican-republic) (US$0.05/check, per its blog), [Verifik](https://docs.verifik.co/identity-validation/dominican-republic) [SECONDARY] | — | Contract with the KYC vendor | Name/photo match for a cédula | Not needed. UFE never needs to prove identity against JCE; the cédula **check digit** (Luhn-style) is enough to catch typing errors. | Yes (checksum) |
| **ProConsumidor** | ProConsumidor | None found | [UNVERIFIED] | — | Complaints | `/credito` disputes (refer to the official channel) | n/a. Link to the official channel only. |
| **Minimum wages** | Comité Nacional de Salarios (Ministerio de Trabajo) | None | Res. CNS-01-2025: +12% from 1 Apr 2025 and +8% from **1 Feb 2026**. Non-sectorised private sector: large companies **RD$29,988**, small RD$18,421.20, micro RD$16,993 ([Diario Libre](https://www.diariolibre.com/economia/empleo/2026/01/08/aumento-salarial-habra-un-ultimo-ajuste-del-8--en-febrero/3397380); [Acento](https://acento.com.do/economia/entra-en-vigor-ajuste-del-8-al-salario-minimo-del-sector-privado-no-sectorizado-9613563.html)) [SECONDARY]. The medium-company figure was not found. mt.gob.do returned HTTP 473. | — | Sector minimum wages (different from the TSS "salario mínimo nacional") | Dependents, E20 payroll | Yes, as a table. **Do not confuse** with the RD$23,223 cap basis. |
| **Holiday calendar** | Ministerio de Trabajo (Ley 139-97 moves holidays to Monday) | None (published PDF) | 2027 calendar published 1 Nov 2026: 12 holidays; Reyes moves to Mon 4 Jan and Duarte to Mon 25 Jan ([Revista Mercado](https://revistamercado.do/money-invest/daily-news/feriados-2027-calendario-oficial-ministerio-de-trabajo/)) [SECONDARY]. The ministry site could not be read. | Free | Dates | `/compromisos`, reminders, `/pronostico` (business-day shifts), `/cuadre` | **Yes**: seed a yearly table (Ley 139-97 rules plus the official PDF), reviewed each November. |

---

## 3. Group 2: private banking and payments

| Source | Real API? | URL / docs | Access | Data or actions | UFE feature |
|---|---|---|---|---|---|
| **Banco Popular – API Portal** | **Yes (public catalogue).**<br>• `BPDConsultaTasa`: USD/EUR rates.<br>• `BPDConsultaTasasInteres`: loan rates by type and CD rates.<br>• ATM, branch and sub-agent locations.<br>The portal claims 11 APIs. **No account-data or account-validation API was seen** (press mentioned account validation). | [apiportal.popularenlinea.com](https://www.apiportal.popularenlinea.com/), [/about](https://www.apiportal.popularenlinea.com/about), [launch press PDF (Jun 2025)](https://popularenlinea.com/Personas/sala-de-prensa/Documents/2025/junio/NP-Banco-popular-lanza-API/NP-Banco-Popular-lanza-API-Portal-plataforma-pionera-open-banking-pais.pdf) [OFFICIAL] | Register → app → client ID and secret. **Basic** plan free with rate limits; **Premium** needs approval. Production needs a ticket (RNC, use case) and an **API licence agreement**. Sandbox has fictitious data. | Market rates; no customer data | `/moneda-extranjera` (second rate source), `/deudas` (benchmark rates). **Not** a `ConnectionProviders` bank feed. |
| **BHD** | No developer portal found; "OPEN" is a portal for small businesses ([open.bhd.com.do](https://open.bhd.com.do/), not read) | [bhd.com.do](https://www.bhd.com.do/) | — | — | — |
| **Banreservas** | None found; the site returned HTTP 403 to the fetcher. Open Banking Tracker lists no APIs. | [Open Banking Tracker](https://openbankingtracker.com/provider/banco-de-reservas-de-la-republica-dominicana/apis) [SECONDARY] | — | — | — |
| **Scotiabank RD, APAP, Santa Cruz, Promerica, Caribe, Banesco, cooperatives** | **Not found / not checked in depth** [UNVERIFIED]. No search result showed a developer portal. | — | Bilateral talks | — | B-04 |
| **Aggregators (Belvo, Prometeo, Finerio)** | **None with confirmed Dominican coverage.** Open Banking Tracker shows **0 aggregators** for DO. Prometeo says it is "strengthening presence" in DO (2025 interview). Finerio ran bank workshops with Visa and Ozone. | [OBT aggregators DO](https://www.openbankingtracker.com/api-aggregators?country=DO); [Prometeo interview](https://www.leadersleague.com/en/news/rodrigo-tumaian-prometeo-we-will-strengthen-our-presence-in-brazil-the-dominican-republic-and-the-wider-caribbean); [Finerio](https://www.latamfintech.co/articles/finerio-connect-impulsa-el-open-banking-en-republica-dominicana-de-la-mano-de-visa-y-aba-para-dar-a-conocer-la-capacidad-de-creacion-de-banca-abierta) [SECONDARY] | Commercial contract | — | Best B-04 lead: ask Prometeo and Belvo for their DO bank roster. |
| **Azul** (Banco Popular group, acquirer and gateway) | **Developer portal exists.** "Integración vía API" page; documents section not read. | [dev.azul.com.do](https://dev.azul.com.do/); [integración vía API](https://www.azul.com.do/Pages/es/integracionViaAPI/integracion-api.aspx) [OFFICIAL, partly read] | Merchant affiliation contract | Card charging; tokenisation details [UNVERIFIED] | `PaymentProvider` (plans billing, DOP cards) |
| **CardNET** | **Developer portal exists** ([developers.cardnet.com.do](https://developers.cardnet.com.do), empty to the fetcher). A third-party integrator describes a hosted card form, a token, stored cards held at CardNET, and test and production key pairs. | [cardnet.com.do](https://cardnet.com.do/) [OFFICIAL]; [Golfmanager guide](https://intercom.help/golfmanager/en/articles/15562727-v3-cardnet-integration) [SECONDARY] | Merchant contract | Tokenised charging in DOP | `PaymentProvider`: the model (token from their form, then a mandate, then charges) matches UFE's seam |
| **VisaNet Dominicana** | Not found [UNVERIFIED] | — | — | — | — |
| **Stripe** | DO appears as a **payout destination** (`do_bank_account`) in a Feb 2026 **preview** changelog. DO is **not confirmed** as a country where a Dominican entity can open an account. | [Stripe changelog](https://docs.stripe.com/changelog/clover/2026-02-25/cross-border-payouts-new-countries) [OFFICIAL, preview] | Depends on where the selling entity is incorporated | Card subscriptions | `PaymentProvider`, **if** UFE sells through a non-Dominican entity (Q5) |
| **PayPal** | Not researched successfully [UNVERIFIED] | — | — | — | — |
| **Remittance providers** (Remesas Caribe Express, Vimenca/Western Union, Banreservas Remesas) | **No API found.** Only BCRD aggregate statistics: US$8,432.7M Jan–Aug 2026 ([elDinero](https://eldinero.com.do/384940/el-flujo-de-remesas-desafia-la-incertidumbre-global/)) [SECONDARY] | — | — | — | `/ingresos` irregular income: let the user tag "remesa" as an income source (no API) |

---

## 4. Group 3: public and other

| Source | Real API? | Notes | UFE feature |
|---|---|---|---|
| **Utilities** (Edesur, Edenorte, Edeeste, CAASD, Claro, Altice) | **None found.** Each has a customer portal or app; CAASD has 7,000+ cash points ([presidencia.gob.do](https://presidencia.gob.do/noticias/caasd-eleva-sus-puntos-de-pago-mas-de-7000-recuerda-canales-de-atencion-al-usuario)); [Edesur virtual office manual (2020)](https://www.edesur.com.do/media/bjjdldbx/instructivo-uso-oficina-virtual.pdf) | `/compromisos`: recurring obligations with payee presets (EDESUR, CAASD, CLARO, ALTICE already appear in the fake payments provider). Payment confirmations would arrive only through a bank or wallet provider, never from the biller. |
| **Exchange-rate feeds** | BCRD (official; API unread), Popular API (bank rates), DGII PDFs (tax), and the commercial [allratestoday BCRD wrapper](https://allratestoday.com/central-bank-rates-api/bcrd/) [SECONDARY] | — | `/moneda-extranjera`; personal multi-currency accounts |
| **Anthropic (Claude)** | Yes | Already implemented in `apps/api/src/assistant/claude.model.ts` (model `claude-opus-5-5`). Active when `ANTHROPIC_API_KEY` is set. | `/asistente` |

---

## 5. Payslip rules ("tus ingresos")

### 5.1 What the code does today

- [`apps/api/src/income/payslips.service.ts`](../../apps/api/src/income/payslips.service.ts) records a payslip as typed: gross, deduction lines typed `income_tax | health | pension | other` ([schema.ts:545](../../apps/api/src/db/schema.ts)), and net = gross − deductions. It posts one balanced entry. Deductions go to the expense accounts `income_tax`, `health_contribution` and `pension_contribution`.
- [`apps/web/components/PayslipForm.tsx`](../../apps/web/components/PayslipForm.tsx) pre-fills the deduction rows ("The deductions most Dominican payslips carry") with **empty amounts**. Only the net is computed (`payslipNet` in `apps/web/lib/income.ts`).
- **No rate, cap or scale exists anywhere in the codebase.** This matches the spec:
  - **FR-038**: the payslip records gross, each deduction as a named line, and net.
  - **FR-215**: no payroll figure may come from any source other than a licensed or validated rule set.
  - **FR-219/220**: a rule set has a source, a reviewer and a review-due date; once stale it refuses to calculate.
  - **E20/E21** are held by **B-01/B-03**.

### 5.2 Rules UFE would need (2026)

**Inputs.** `G` = ordinary monthly salary for the month (gross, before deductions), in DOP. The Regalía and other exempt items are excluded.

**(a) TSS employee contributions.** Base: Ley 87-01; caps and minimum wage from the CNSS/TSS notice, [SECONDARY], quoting TSS.

| Branch | Employee | Employer | Monthly cap on salary | 2026 cap (SM = RD$23,223, from 1 Feb 2026) |
|---|---|---|---|---|
| SFS (health) | **3.04%** | 7.09% | 10 × SM | **RD$232,230** |
| SVDS / AFP (pension) | **2.87%** | 7.10% | 20 × SM | **RD$464,460** |
| SRL (work risk) | — | ~1.10%+ (varies by risk class; sources disagree) | 4 × SM | RD$92,892 |
| INFOTEP | — | 1% (sources) | — | — |

```
SFS_emp = round2(0.0304 × min(G, 232,230))
AFP_emp = round2(0.0287 × min(G, 464,460))
```

Sources:

- [Acento (TSS caps)](https://acento.com.do/economia/la-tss-presenta-los-nuevos-topes-para-la-cotizacion-de-seguridad-social-cuanto-es-como-se-calcula-y-cuanto-se-descuenta-9616330.html)
- [Siempre al Día, topes 2026](https://siemprealdia.co/republica-dominicana/derecho-laboral/topes-cotizables-para-seguridad-social/)
- [El Jaya](https://www.eljaya.com/248067/tss-oficializa-nuevos-topes-de-cotizacion-tras-incremento-del-salario-minimo-nacional/)

All are [SECONDARY]. The rates (3.04 / 2.87 and 7.09 / 7.10) are consistent across every source; the totals are 10.13% and 9.97%. The official CNSS resolution could not be read (HTTP 403). **January 2026 used the previous SM**, whose value was not verified. The cap is effective-dated, so the rule set must be too.

**(b) ISR withholding (asalariados).** Source: DGII DDG-AR1-2026-00001, Quinto [OFFICIAL]. The 2026 scale applies from 1 Jan to 31 Dec 2026; the inflation indexing in Código Tributario Art. 327 is suspended for 2026 by Art. 45 of Ley 99-25 (Budget 2026).

| Annual taxable income (RD$) | Tax |
|---|---|
| up to 416,220.00 | Exempt |
| 416,220.01 – 624,329.00 | 15% of the excess over 416,220.01 |
| 624,329.01 – 867,123.00 | RD$31,216.00 + 20% of the excess over 624,329.01 |
| 867,123.01 and above | RD$79,776.00 + 25% of the excess over 867,123.01 |

Monthly method:

```
T_month   = G − SFS_emp − AFP_emp        // TSS contributions come off before ISR
A         = T_month × 12                 // projected annual
ISR_year  = scale(A)
ISR_month = round2(ISR_year / 12)
Net       = G − SFS_emp − AFP_emp − ISR_month − other deductions
```

Sources for the method:

- **[SECONDARY]**: annualise, apply the scale, divide by 12; contributions excluded first. [Siempre al Día](https://siemprealdia.co/republica-dominicana/derecho-laboral/como-calcular-el-isr-de-un-empleado/), [Alegra](https://blog.alegra.com/republica-dominicana/retenciones-isr-de-nomina/).
- **Official**: the DGII IR-4 helper form and Guía 11 cover the method but were **not read** [UNVERIFIED official text].

**Fortnightly pay (quincena).** Common practice is to compute on the month's total salary and withhold half in each fortnight, or all of it in the second. TSS is assessed monthly on the month's total salary. No official DGII text on fortnightly mechanics was read [UNVERIFIED]. UFE should take the payslip's pay frequency and compute on the **month's** combined salary, so that two fortnightly payslips do not each get the monthly exemption.

**Several employers.** Each employer withholds as if it were the only one. The annual reconciliation (IR-1) is the person's own [SECONDARY]. UFE's year view (`PayslipYear.totals`) could flag "two employers: your withholding may fall short".

**Worked examples** (computed with the formulas above; RD$):

| G | SFS | AFP | Taxable / month | Annual | ISR / month | Net |
|---|---|---|---|---|---|---|
| 30,000 | 912.00 | 861.00 | 28,227.00 | 338,724 | 0.00 | 28,227.00 |
| 50,000 | 1,520.00 | 1,435.00 | 47,045.00 | 564,540 | 1,854.00 | 45,191.00 |
| 85,000 | 2,584.00 | 2,439.50 | 79,976.50 | 959,718 | 8,577.06 | 71,399.44 |
| 300,000 | 7,059.79 (capped) | 8,610.00 | 284,330.21 | 3,411,962.52 | 59,665.49 | 224,664.72 |

**(c) Regalía Pascual (salario de Navidad).**

- **Amount:** 1/12 of the ordinary salary earned in the calendar year, paid by **20 December**. Source: Código de Trabajo Art. 219 [SECONDARY citation]: [Revista Mercado](https://revistamercado.do/money-invest/daily-news/calculadora-doble-sueldo/), [Siempre al Día](https://siemprealdia.co/republica-dominicana/derecho-laboral/salario-de-navidad-en-republica-dominicana/).
- **ISR:** exempt. Until Ley 30-26 the exemption was capped at 5 monthly minimum wages. Secondary sources report that **Ley 30-26 Art. 33** makes it exempt with no cap: [Siempre al Día](https://siemprealdia.co/republica-dominicana/impuestos/exencion-de-isr-sobre-la-regalia-pascual/), [Revista Mercado](https://revistamercado.do/money-invest/daily-news/salario-de-navidad-cesantia-y-el-nuevo-tope-del-isr-los-3-cambios-laborales-clave-de-la-ley-30-26-en-rd/) [SECONDARY]. Whether the change applies to December 2026 is not confirmed.
- **TSS:** commonly treated as not subject to contributions [UNVERIFIED].
- **In UFE:** a December payslip line type "regalía" that is excluded from the ISR and TSS base. A bonus or year-end gratification beyond the legal 1/12 is taxable [SECONDARY].

**(d) Other items (all need the reviewer, B-01):** severance (*preaviso, cesantía*), vacation pay, profit-sharing bonus (*bonificación*, Código de Trabajo Art. 223), commissions and overtime. These were not verified, so no figures are given.

**(e) 2027 (Ley 30-26) [SECONDARY]**

- **Exemption:** RD$480,000 a year (RD$40,000 a month).
- **Brackets:** 15% to 685,000; 20% to 910,000; 25% to 4,800,000; **27%** above, indexed to inflation.
- **Fixed amounts (derived, unverified):** 30,750 at 685,000; 75,750 at 910,000; 1,048,250 at 4,800,000.
- **Sources:** [nompli](https://www.nompli.com/blog/escala-isr-personas-fisicas-2027-ley-30-26), [Revista Mercado](https://revistamercado.do/money-invest/daily-news/abinader-promulga-la-reforma-fiscal-estas-son-las-principales-medidas-de-la-ley-30-26/).
- **Official text:** [DGII PDF](https://dgii.gov.do/legislacion/leyesTributarias/Documents/Codigo%20Tributario%20y%20Leyes%20que%20lo%20modifican%20y%20complementan/30-26.pdf), 15.7 MB, not read. DGII Aviso 10-26 sets the law's implementation calendar (title only).

### 5.3 How it could fit the spec

This is only an option; Q1 is the decision. Seed a `rule_set` (FR-219) named `DO-ISR-TSS-2026` containing:

- source rows (DGII resolution, CNSS/TSS notice);
- effective dates (SM split at 1 Feb 2026);
- a review-due date.

The payslip form would then **offer** a suggested split. It would be labelled *estimate*, with the rule-set version attached, and the user confirms or overwrites it with what the paper slip says. What is posted stays user-stated (FR-038 and FR-174 hold). Until B-01 signs the rule set, the feature stays behind the same gate as E20/E21.

---

## 6. Gaps across the app (pages in `apps/web/lib/nav.ts`)

| Page | Gap | Fix | Needs |
|---|---|---|---|
| `/ingresos` | No ISR/TSS suggestion; no Regalía line type; no pay frequency | §5 | Rules (B-01) |
| `/ventas`, `/compras` | **No ITBIS on sale or purchase lines** (`SaleLineInput` has no tax). NCF is free text. RNC is checked for length only (9 or 11 digits, [sales.controller.ts:17](../../apps/api/src/business/sales.controller.ts)). | ITBIS rate per line (18% / 16% / exempt / 0% export), posting to ITBIS payable or receivable; NCF/e-CF type and format check (e.g. `B01…`, `E31…`); RNC and cédula check digit | Rules; ITBIS posting recipe (spec) |
| `/ventas` | No e-CF issuance | E19 behind a certified provider | **B-02 contract** |
| `/compras` | No 606; no ITBIS/ISR withheld from suppliers (e.g. a person billing services) | 606 file from purchases; withholding lines → IR-17 draft | Rules (B-01); retention percentages **not verified here** |
| `/ventas` | No 607 or 608 | 607 file from sales; 608 from voids | Rules |
| `/clientes`, `/proveedores` | No name lookup by RNC | Check digit now; DGII bulk file later if its use is permitted | DGII terms (Q4) |
| `/moneda-extranjera` | Rates typed by hand (`rates` in [fx.controller.ts:22](../../apps/api/src/fx/fx.controller.ts)); `rateSource` is free text | A `RateSource` seam: BCRD (via API BCRD once its terms are read), Popular API second, manual fallback; store rate, source and retrieval date | Reading API BCRD terms |
| `/pension` | No AFP balance feed; projection assumptions are user-typed | Seed the contribution rates (2.87% + 7.10% = 9.97% of capped salary) as a stated assumption; import the AFP statement as a document | Rules |
| `/credito` | No bureau feed | Upload the user's own TransUnion/DataCrédito report (E25) | Contract (not recommended now) |
| `/deudas`, `/credito` | No market-rate benchmark | SB statistics API or Popular rate API | SB/Popular signup |
| `/compromisos`, `/pronostico`, reminders | Due dates ignore Dominican holidays and DGII deadlines | Holiday table (Ley 139-97) and a DGII calendar table, both effective-dated | Yearly maintenance |
| `/activos-fijos` | Book depreciation only; no tax categories (Código Tributario Art. 287) | Tax-depreciation view | Rules (B-01) |
| `/costos-de-importacion` | Customs duties and import ITBIS are typed by hand | DGA tariff lookup: **not researched** | — |
| `/pronostico`, `/escenarios` | No inflation default | BCRD CPI series (XLS) | — |
| `/dependientes` | TSS additional dependents (a file-based TSS process exists) | Informational only | — |
| `/planes` | No real `PaymentProvider` | §7 | Merchant contract |

---

## 7. Seams that already exist and what plugs into each

| Seam | File | Today | Real provider candidates | Status |
|---|---|---|---|---|
| `ConnectionProviders` (bank / payments facts) | `apps/api/src/connections/connection-provider.ts` | `Fake…` in development, `No…` in production (B-04) | **No viable provider exists yet.** No aggregator covers DO; no bank offers customer-data APIs. Popular's portal has market data only. Candidates to approach: Prometeo, Belvo, and Popular (ask about account-data APIs beyond the public catalogue). The `payments` kind could later read wallet or biller confirmations, but none was found. | Blocked (B-04). Statement import (`/importar`, `statement-parser.ts`) stays the path. |
| `PaymentProvider` (UFE charges its subscribers) | `apps/api/src/commercial/payment-provider.ts` | `Fake` / `None` | DOP cards in DR: **CardNET** or **Azul**. Both have developer portals and hosted card forms with tokens, which fits `attach(token)` → `Mandate` → `charge`. Outside DR: **Stripe**, if the selling entity is in a Stripe country (Q5). | Needs a merchant contract (+ PCI SAQ-A scope with hosted fields) |
| `AssistantModel` | `apps/api/src/assistant/model.ts`, `claude.model.ts` | **Claude adapter already built**; active with `ANTHROPIC_API_KEY` | Anthropic API | Ready. The rule that "AI never computes a number" stays. |
| *(new, suggested)* `RateSource` | `apps/api/src/fx/` | Manual rates | BCRD API BCRD; Popular `BPDConsultaTasa`; DGII PDFs as the tax reference | Free; needs the terms read |
| *(new, suggested)* `EcfPartner` | E19 (FR-201 already requires an adapter) | — | One of the 40 DGII-authorised providers | **B-02 contract** |
| *(new, suggested)* `RuleSet` store | E21 | — | Internal data, signed by the reviewer | **B-01** |

---

## 8. Prioritised list

### A. Build first: no external API, no contract

1. **RNC and cédula check-digit validation** for customers, suppliers and the tax profile. This is a pure algorithm.
2. **A versioned rule-set table** (E21 data model only) holding the 2026 figures in §5: ISR scale, TSS rates and caps, SM split dates, ITBIS rates. Each value carries a source row and a retrieval date. It powers nothing user-facing until Q1 is answered.
3. **A holiday table** for 2026 and 2027 (Ley 139-97), used by reminders and obligations.
4. **ITBIS lines on sales and purchases**, as a recorded fact: the user picks the rate and UFE does the arithmetic. This is closer to FR-038's "record what the document says" than to a compliance claim. Confirm with the reviewer.
5. **606/607 file export** from the ledger, labelled as a draft (FR-189), following the DGII layouts.
6. **Regalía Pascual line type** on the payslip, kept out of the taxable totals in the year view.

### B. Free, but needs signup or terms read

7. **BCRD API BCRD**, or the Popular `BPDConsultaTasa` API, as a rate source for `/moneda-extranjera`.
8. **SB "Estadísticas del Sistema Financiero" API**, to benchmark loan rates.
9. **BCRD CPI series** for forecasting defaults (an XLS download).

### C. Needs a contract, certification or a professional

| What | Blocker | Note |
|---|---|---|
| Payslip ISR/TSS suggestion, payroll (E20), tax estimates (E17), declaration drafts (E18) | **B-01** reviewer; B-03 for payroll | Figures are ready in §5 |
| e-CF issuance (E19) | **B-02**: one of 40 DGII providers | Now urgent: e-CF has been mandatory for all taxpayer sizes since ~15 Nov 2026 |
| Bank feeds (E24) | **B-04**: no aggregator covers DO | Approach Prometeo, Belvo, and Popular directly |
| Card billing | Merchant contract (Azul or CardNET), or Stripe if non-DR entity | — |
| Credit-bureau feed | B2B contract + Ley 172-13 consent | Not recommended; uploads cover it |
| Public claims of tax correctness | **B-05** counsel | — |

---

## 9. Open questions for the user

1. **Payslip auto-calculation vs. FR-215.** Should UFE offer a *suggested* ISR/SFS/AFP split, labelled an estimate and confirmed by the user, before B-01 closes? Or should it wait for the signed rule set? The spec currently says wait.
2. **Ley 30-26 timing.** Should the December 2026 Regalía use the new uncapped exemption? This needs the law text or Aviso 10-26 read by the reviewer.
3. **ITBIS on sales and purchases.** Is it a "recorded fact" (build now) or a compliance figure (wait for B-01)?
4. **DGII RNC bulk file.** Is using it for name lookup acceptable? No official page links it, and its terms are unknown.
5. **Selling entity.** Is UFE sold through a Dominican company (then Azul or CardNET) or a foreign one (then Stripe is possible)?
6. **e-CF partner shortlist.** Should we approach 2–3 of the 40 authorised providers now (e.g. Alanube, Gurusoft, Voxel) to close B-02?
7. **Bank data.** Should we contact Prometeo, Belvo and Banco Popular about DO coverage, or keep statement import as the only bank path for this release?
8. **Fortnightly pay.** Do your target users get paid by quincena? This decides whether the payslip needs a pay-frequency field before any calculation.

---

## 10. What could not be verified

- **CNSS resolution with the 2026 SM and caps:** HTTP 403. TSS news has no item about it.
- **The official SRL and INFOTEP employer rates.**
- **Ley 30-26 text:** the 15.7 MB PDF exceeded the fetch limit. Aviso 10-26 was not read.
- **The DGII 2026 taxpayer calendar** (>10 MB) and the IR-17, IT-1 and 606/607 due dates.
- **The official text of the monthly ISR method** (IR-4, Guía 11).
- **API BCRD:** rendered with JavaScript. The SB API endpoints and plans were not read.
- **Developer portals for BHD, Banreservas, Scotiabank, APAP, Santa Cruz, Promerica, VisaNet and the cooperatives.**
- **PayPal availability; Stripe account eligibility for DR entities.**
- **The official holiday PDF from the Ministerio de Trabajo:** mt.gob.do returned HTTP 473.
- **SIMV, ProConsumidor, JCE official interfaces; the DGA (customs) tariff API.**
