# Grepolis Alerts

Standalone userscript met drie read-only alert-modules voor Grepolis, gesplitst uit **Grepolis Manager**.

| Bestand | Beschrijving |
|---|---|
| `GM-Alerts.user.js` | Het script zelf (~2260 regels) |

## Modules

### 🌾 Farm Alert
- Scant eigen steden → `island_info/index` → boerendorpen uit `FarmTownPlayerRelation.lootable_at`
- Toont klaarstaande dorpen + cooldown-teller in alarm-balk linksonder
- Opties: alarm-balk aan/uit, geluid, desktopmelding
- **Vereist: Kapitein (captain)** — zonder premium wordt de module uitgeschakeld

### 💰 Gold Alert
- Per stad: grondstof-voorraad, vrije transportcapaciteit, marktvraag (`PremiumExchange` read)
- Toont verkoopbare overschotten per hout/steen/zilver met drempel-filters
- **Geen offered-aanvragen, geen verkopen** — `requestOffer`-POSTs zijn verwijderd
- **Vereist: Curator (curator)** — zonder premium wordt de module uitgeschakeld

### 🎉 Culture Alert
- Toont eigen steden waar **Stadsfeest** of **Theater** geactiveerd kan worden
- Data uit lokale game-modellen (MM) — geen serverrequests
- Klik op stadnaam = stad-wissel; kop = Agora openen
- **Vereist: Curator (curator)** — zonder premium wordt de module uitgeschakeld

## Werking

- Launcher-knop 🔔 rechtsonder opent het paneel met 3 tabs
- **Alle scans zijn handmatig** ("🔍 Nu scannen") — er is géén timer-gestuurde server-polling
- Overgebleven intervals (1s alarm-update, 20s lokale refresh) lezen alleen client-side game-modellen
- Instellingen opgeslagen via `GM_setValue` + `localStorage`-mirror (`gm_`-prefix)

## Privacy & regels

- Geen externe uploads: geen Discord, geen Supabase, geen GrepoData
- Alleen `GET`-requests naar `*.grepolis.com` (read-only), alleen bij gebruikersinitiatief
- Geen secrets in export; `@match` beperkt tot `https://zz34.grepolis.com/*`
- `@privacy`-metadata in de header

## Bekende beperkingen

- Scan-interval-velden in Farm/Gold Alert zijn overbodig geworden (scans zijn handmatig)
- Gold Alert toont geen "≈goud"-offerte-schatting (vereiste `requestOffer`-POST is verwijderd)
- Werkt alleen op wereld **zz34**
