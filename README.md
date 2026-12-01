# Grepolis Alerts

Standalone userscript met drie alert-modules voor Grepolis.
A standalone userscript with three alert modules for Grepolis.

| Bestand / File | Inhoud / Contents |
|---|---|
| `GM-Alerts.user.js` | Het script zelf / The script itself |

---

## 🇳🇱 Nederlands

### Modules

**🌾 Farm Alert**
- Scant eigen steden → `island_info/index` → boerendorpen uit `FarmTownPlayerRelation.lootable_at`
- Toont klaarstaande dorpen + cooldown-teller in alarm-balk linksonder
- Opties: alarm-balk aan/uit, geluid, desktopmelding
- **Vereist: Kapitein** — zonder premium wordt de module uitgeschakeld

**💰 Gold Alert**
- Per stad: grondstof-voorraad, vrije transportcapaciteit, marktvraag (`PremiumExchange` read)
- Toont verkoopbare overschotten per hout/steen/zilver met drempel-filters
- Gold-waarden (`≈Xg`) via `requestOffer` — **uitsluitend na een expliciete klik op de 💰-knop** (exact één request per klik), nooit `confirmOffer` (er wordt nooit verkocht)
- Scan-knop 🔍 zit in de alarm-header (rechtsboven) én in de tab
- **Vereist: Curator** — zonder premium wordt de module uitgeschakeld

**🎉 Culture Alert**
- Toont eigen steden waar **Stadsfeest** of **Theater** geactiveerd kan worden
- Data uit lokale game-modellen — geen serverrequests
- Klik op stadnaam = stad-wissel; kop = Agora openen
- **Vereist: Curator** — zonder premium wordt de module uitgeschakeld

### Werking

- Vierkante 🔔-launcher linksboven, op `top:1px; left:480px`
- **Scans zijn user-initiated**: toggle aanzetten, pageload (als module al aan staat), "🔍 Nu scannen" of de 🔍 in de alarm-header
- Geen timer-gestuurde server-polling; overgebleven intervals (1s alarm-update, 20s lokale refresh) lezen alleen client-side game-modellen
- Instellingen opgeslagen via `GM_setValue` + `localStorage`-mirror (`gm_`-prefix)

### Privacy & regels

- Geen externe uploads: geen Discord, geen Supabase, geen GrepoData
- Geen externe resources van derden; resource-iconen gebruiken de sprite van Grepolis' eigen CDN (gpzz.innogamescdn.com)
- Game-requests alleen bij gebruikersinitiatief; `requestOffer` is dezelfde call als het openen van de Goudwissel (read-only voor gamestate)
- Geen secrets in export; `@match` beperkt tot `https://zz34.grepolis.com/*`
- `@privacy`-metadata in de header

### Bekende beperkingen

- Scan-interval-velden in Farm/Gold Alert zijn overbodig (scans zijn handmatig)
- Werkt alleen op wereld **zz34**
- Gold-waarden zijn alleen beschikbaar na een expliciete 💰-klik (bewuste keuze voor compliance)

---

## 🇬🇧 English

### Modules

**🌾 Farm Alert**
- Scans your own towns → `island_info/index` → farm villages from `FarmTownPlayerRelation.lootable_at`
- Shows ready villages + cooldown timer in the bottom-left alarm bar
- Options: alarm bar on/off, sound, desktop notification
- **Requires: Captain** — the module is disabled without premium

**💰 Gold Alert**
- Per town: resource stock, free transport capacity, market demand (`PremiumExchange` read)
- Shows sellable surpluses per wood/stone/iron with threshold filters
- Gold values (`≈Xg`) via `requestOffer` — **only after an explicit click on the 💰 button** (exactly one request per click), never `confirmOffer` (nothing is ever sold)
- Scan button 🔍 is in the alarm header (top-right) and in the tab
- **Requires: Curator** — the module is disabled without premium

**🎉 Culture Alert**
- Shows your towns where **City Festival** or **Theater** can be activated
- Data comes from local game models — no server requests
- Click town name = switch town; header = open Agora
- **Requires: Curator** — the module is disabled without premium

### How it works

- Square 🔔 launcher top-left, at `top:1px; left:480px`
- **Scans are user-initiated**: enabling the toggle, page load (if the module is already enabled), "🔍 Scan now" or the 🔍 in the alarm header
- No timer-driven server polling; remaining intervals (1s alarm update, 20s local refresh) only read client-side game models
- Settings stored via `GM_setValue` + `localStorage` mirror (`gm_` prefix)

### Privacy & rules

- No external uploads: no Discord, no Supabase, no GrepoData
- No third-party resources; resource icons use the sprite from Grepolis' own CDN (gpzz.innogamescdn.com)
- Game requests only on user initiative; `requestOffer` is the same call as opening the Gold Exchange (read-only for game state)
- No secrets in export; `@match` restricted to `https://zz34.grepolis.com/*`
- `@privacy` metadata in the header

### Known limitations

- Scan interval fields in Farm/Gold Alert are obsolete (scans are manual)
- Only works on world **zz34**
- Gold values are only available after an explicit 💰 click (a deliberate compliance choice)
