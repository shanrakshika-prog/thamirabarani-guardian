# VS Code-ல ஓட்டுவது எப்படி (Windows / Mac / Linux)

## 0. தேவையானவை (ஒரு முறை மட்டும்)
- Node.js 20 அல்லது 22 (https://nodejs.org)
- PostgreSQL — இரண்டில் ஏதாவது ஒன்று:
  - **A (எளிது):** Docker Desktop இருந்தா → `npm run db:up`
  - **B:** PostgreSQL நேரடியாக install செய்தா → `backend/.env` ல் `DATABASE_URL` ஐ உங்க password க்கு மாத்துங்க,
    `tguardian` என்ற database ஐ உருவாக்குங்க.

## 1. ZIP ஐ extract செய்து VS Code-ல் `tg` folder ஐ Open Folder செய்யுங்க
Terminal → New Terminal (Ctrl + `). **எல்லா கமாண்டும் `tg` (root) folder-லேயே ஓட்டணும்.**

## 2. முதல் முறை setup
```
npm run db:up        (Docker பயன்படுத்தினா மட்டும்)
npm run setup        (install + tables உருவாக்கம் + admin user)
```
## 3. ஓட்ட
```
npm run dev
```
Browser: http://localhost:4000

Admin login: `admin@example.org` / `ChangeMe#12345` (backend/.env ல் மாத்தலாம்)

## 4. Mobile-ல் camera + GPS + map வேலை செய்ய
Browser camera/GPS **HTTPS அல்லது localhost** ல் மட்டுமே வேலை செய்யும். `http://192.168.x.x:4000` ல் வேலை செய்யாது.
VS Code → bottom panel **PORTS** tab → Forward a Port → `4000` → Visibility: **Public** → கிடைக்கும் `https://...devtunnels.ms` link ஐ phone-ல் திறங்க.

## பிரச்சனை வந்தா
| பிழை | தீர்வு |
|---|---|
| `Missing env JWT_SECRET` | `backend/.env` இருக்கான்னு பாருங்க (`.env.example` ஐ copy செய்யுங்க) |
| `Can't reach database server` | DB ஓடுதா? `npm run db:up` அல்லது Postgres service start |
| Map சாம்பல் நிறம் | Internet இருக்கா, Ctrl+F5 |
| `prisma generate` fail | `cd backend` → `npx prisma generate` |
| Port 4000 busy | `backend/.env` ல் `PORT=4001` |
