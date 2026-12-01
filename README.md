# Grepolis Alerts

Standalone userscript met drie alert-modules voor Grepolis, gesplitst uit **Grepolis Manager**.

| Bestand | Beschrijving |
|---|---|
| `GM-Alerts.user.js` | Het script zelf (~2300 regels) |

## Modules

### 🌾 Farm Alert
- Scant eigen steden → `island_info/index` → boerendorpen uit `FarmTownPlayerRelation.lootable_at`
- Toont klaarstaande dorpen + cooldown-teller in alarm-balk linksonder
- Opties: alarm-balk aan/uit, geluid, desktopmelding
- **Vereist: Kapitein (captain)** — zonder premium wordt de module uitgeschakeld

### 💰 Gold Alert
- Per stad: grondstof-voorraad, vrije transportcapaciteit, marktvraag (`PremiumExchange` read)
- Toont verkoopbare overschotten per hout/steen/zilver met drempel-filters
- Gold-schattingen (`≈Xg`) via `requestOffer` — **alleen bij handmatige scan**, nooit `confirmOffer` (er wordt nooit verkocht)
- Scan-knop 🔍 zit in de alarm-header (rechtsboven) én in de tab
- **Vereist: Curator (curator)** — zonder premium wordt de module uitgeschakeld

### 🎉 Culture Alert
- Toont eigen steden waar **Stadsfeest** of **Theater** geactiveerd kan worden
- Data uit lokale game-modellen (MM) — geen serverrequests
- Klik op stadnaam = stad-wissel; kop = Agora openen
- **Vereist: Curator (curator)** — zonder premium wordt de module uitgeschakeld

## Werking

- Vierkante 🔔-launcher (zelfde stijl als de GM-knop) linksboven, op `top:1px; left:480px`
- **Scans zijn user-initiated**: toggle aanzetten, pageload (als module al aan staat), "🔍 Nu scannen" of de 🔍 in de alarm-header
- Geen timer-gestuurde server-polling; overgebleven intervals (1s alarm-update, 20s lokale refresh) lezen alleen client-side game-modellen
- Instellingen opgeslagen via `GM_setValue` + `localStorage`-mirror (`gm_`-prefix)

## Privacy & regels

- Geen externe uploads: geen Discord, geen Supabase, geen GrepoData
- Game-requests alleen bij gebruikersinitiatief; `requestOffer` is dezelfde call als het openen van de Goudwissel (read-only voor gamestate)
- Geen secrets in export; `@match` beperkt tot `https://zz34.grepolis.com/*`
- `@privacy`-metadata in de header

## Bekende beperkingen

- Scan-interval-velden in Farm/Gold Alert zijn overbodig (scans zijn handmatig)
- Werkt alleen op wereld **zz34**
