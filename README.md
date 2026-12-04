# AxionLab App

Ubuntu kompyuter va iPhone telefonda **100% offline** ishlaydigan harbiy/taktik HUD dizaynidagi **PWA** (Progressive Web App).

## Asosiy Imkoniyatlar
- **3-darajali papka tuzilmasi:** `Tumanlar` → `Harbiy postlar` (joylashuv + 1-klik koordinata `COPY`) → `Qurilmalar` (raqamsiz va yashil/qizil statussiz toza ro'yxat).
- **Har bir qurilma qatorida:** Qurilma nomi, IP addresi (`COPY` tugmasi + IP ga bosib nusxalash), inline **Muammo / Izoh** maydoni (darhol offline saqlanadi) va to'liq **`EDIT`** tugmasi (nom, IP, muammo maydonini tahrirlash / o'chirish).
- **Yangi post qo'shishda 8 ta qurilma komplekti** va `[ STANDART 8 TA NOMNI TO'LDIRISH ]` yordamchi tugmasi.
- **`UPDATE` tugmasi (OneDrive Sync — AES-256-GCM Shifrlangan):** Internet mavjud bo'lganda barcha ma'lumotlar brauzerning o'zida **`AES-256-GCM` (`PBKDF2-SHA256`)** bilan shifrlanib, **Microsoft OneDrive `AppFolder`** (`Apps/<Ilova nomi>/tactical-field-data.json`) ichiga LWW (Last-Write-Wins) birlashtirish orqali sinxronlanadi. Shifrlash kaliti GitHub'ga ham, OneDrive'ga ham yuborilmaydi.
- **Bir martalik `.md` import:** Sozlamalar (`⚙`) ichida mavjud Markdown ro'yxatingizni bir marta bazaga yuklash imkoniyati.

---

## 1. Bepul Azure Client ID olish (5 qadamda)

Ilova hech qanday backend serversiz, to'g'ridan-to'g'ri brauzerdan **OAuth 2.0 + PKCE** orqali sizning shaxsiy OneDrive hisobingizga ulanadi.

1. [Azure Portal — App registrations](https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade) sahifasiga Microsoft hisobingiz bilan kiring (bepul, bank kartasi shart emas).
2. **`+ New registration`** tugmasini bosing:
   - **Name:** `Tactical Field Command`
   - **Supported account types:** **`Accounts in any organizational directory (Any Microsoft Entra ID tenant - Multitenant) and personal Microsoft accounts (e.g. Skype, Xbox)`** ni tanlang *(bu shaxsiy `@outlook.com` / `@hotmail.com` / `@live.com` hisoblar ishlashi uchun muhim!)*.
   - **Redirect URI:** Platformadan **`Single-page application (SPA)`** ni tanlang va URL kiriting:
     - GitHub Pages manzilingiz, masalan: `https://<username>.github.io/axionlab-app/`
     - Agar lokal kompyuterda ham sinamoqchi bo'lsangiz, keyin yana qo'shing: `http://localhost:8765/`
3. **`Register`** bosing va ochilgan sahifadan **`Application (client) ID`** ni nusxalab oling (UUID ko'rinishida).
4. Chap menyudan **`Authentication`** bo'limiga kiring va kerak bo'lsa ikkinchi Redirect URI (`http://localhost:8765/` yoki GitHub Pages URL) ni `Single-page application` ro'yxatiga qo'shib **`Save`** qiling. *(Ilova ichidagi `⚙` Sozlamalar oynasida aniq Redirect URI avtomatik ko'rsatiladi va `COPY` qilish mumkin).*
5. Chap menyudan **`API permissions`** → **`+ Add a permission`** → **`Microsoft Graph`** → **`Delegated permissions`**:
   - `Files.ReadWrite.AppFolder`
   - `offline_access`
   tugmalarini belgilab **`Add permissions`** bosing. *(Admin roziligi shart emas — ilova faqat o'zining yopiq `AppFolder` papkasiga kira oladi).*

---

## 2. GitHub Pages'ga yuklash (Ma'lumotlarsiz!)

> **Diqqat:** GitHub repozitoriyiga faqat ilova kodini (`index.html`, `styles.css`, `app.js`, `db.js`, `md-parser.js`, `onedrive.js`, `sw.js`, `manifest.webmanifest`, `icons/`) yuklang. **Postlar, IP manzillar va koordinatalar hech qachon GitHub'ga yuklanmaydi** — ular faqat qurilmangizdagi `IndexedDB` va shaxsiy OneDrive `AppFolder` ichida saqlanadi.

1. GitHub'da yangi repozitoriy yarating (masalan, `axionlab-app`).
2. Shu papkadagi fayllarni (`tests/` dan tashqari yoki hammasi) push qiling.
3. Repo → **Settings** → **Pages** → **Source: Deploy from a branch** → `main` / `/ (root)` ni tanlang.
4. Tayyor bo'lgan HTTPS manzilni (`https://<username>.github.io/<repo>/`) Azure Portal'dagi SPA Redirect URI ga qo'shing.

---

## 3. Ubuntu va iPhone'da Offline PWA sifatida o'rnatish

### Ubuntu (Lokal yoki GitHub Pages)
- Lokal test uchun:
  ```bash
  python3 -m http.server 8765
  ```
  Chrome / Chromium da `http://localhost:8765/` ni oching va manzil satridagi **Install (O'rnatish)** belgisini bosing.

### iPhone (iOS Safari)
1. Safari'da GitHub Pages HTTPS manzilingizni oching.
2. Pastdagi **Share** (ulashish) tugmasini bosing → **`Add to Home Screen`** ni tanlang.
3. Ilovani oching, `⚙` Sozlamalarga kirib **Azure Client ID** ni saqlang va **`ONEDRIVE ULANISH`** tugmasini bosing. *(Eslatma: ba'zi iOS versiyalarida Home Screen `standalone` rejimidan Microsoft login sahifasiga o'tish alohida `SFSafariViewController` oynasida ochilib `sessionStorage` ni ajratib qo'yishi mumkin; agar Home Screen ilovasida OneDrive ulanish xatosi bersa, ilovani bevosita Safari tabida ochib ishlating).*
4. Shundan so'ng telefonni **Airplane Mode** (internetsiz rejim) ga o'tkazsangiz ham ilova to'liq ishlaydi; internetga chiqqanda **`UPDATE`** tugmasini bossangiz barcha o'zgarishlar OneDrive bilan birlashadi.
