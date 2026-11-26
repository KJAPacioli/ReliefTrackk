# ReliefTrack — Localhost mode (walang online database)

Inalis na ang online Firebase (SDK, config, API key). Ang data ay nasa **localStorage ng browser** sa pamamagitan ng `js/local-firebase.js`.

## Patakbuhin
```
cd ReliefTrack-fixed
python3 -m http.server 8000      # o:  npx serve .
```
Buksan: http://localhost:8000

## Unang login
- Username: `admin`   Password: `admin123`  (sysadmin — palitan agad: gumawa ng sariling account via Request Access, i-approve, tapos tanggalin ang `admin`)

## Dapat malaman
- Data ay per-browser at per-origin (`localhost:8000` ≠ `localhost:3000`). Ang mga tab sa iisang browser ay nagsi-sync live.
- Hindi ito multi-device. Para gumana ang QR scanning sa ibang phone, kailangan ng totoong server/database.
- Hindi na-eenforce ang `database.rules.json` dito (para sa online Firebase lang iyon).
- Browser console: `ReliefTrackLocal.exportJson()` = backup, `ReliefTrackLocal.importJson(json)` = restore, `ReliefTrackLocal.reset()` = burahin lahat.
- Ang camera scanner ay gumagana sa `localhost` (secure context), pero hindi sa `http://192.168.x.x`.
