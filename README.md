# plaiground

Web de matIAs plAIground. Sitio estático servido con Cloudflare Workers.

- `public/`: todo lo que se publica (home en `public/index.html`, cada proyecto en su carpeta).
- `wrangler.jsonc`: le dice a Cloudflare que publique la carpeta `public/`.

Cada push a `main` se despliega automáticamente.

## Entornos

- Producción (rama `main`): https://plaigroundmarketing.com
- Staging (rama `staging`): https://staging-plaiground.matiasjulianolivero.workers.dev

## Prototipos de clientes

- VAEM Aberturas: `public/vaem/` → https://plaigroundmarketing.com/vaem/ (fuera de Google con `noindex`).

## Data plaiground (servidor)

`src/index.js` es un Worker que solo atiende `/api/*`; el resto de la web se sirve tal cual desde `public/`.

- **Acceso con enlace mágico**: `POST /api/auth/request` envía el email (Resend) y `POST /api/auth/verify` abre la sesión (cookie `plg_session`, 30 días).
- **Dashboards por usuario**: `GET/POST /api/dashboards`, `DELETE /api/dashboards/:id`.
- **Cuenta**: `GET /api/me`, `DELETE /api/me` (borra la cuenta y todos sus datos).
- **Base de datos**: D1 `plaiground-data` (binding `DB`), creada automáticamente en el primer despliegue. Las tablas se crean solas.
- **Secreto necesario**: `RESEND_API_KEY` en Cloudflare → Workers → plaiground → Settings → Variables and Secrets.
- Sin el secreto o sin la base de datos, `/data/app/` funciona en **modo demo** (todo en el navegador).

## Mi Agenda, sin excusas (`/miagendafit/`)

App personal de entreno y dieta, fuera del menú y con `noindex`. Sin sesión guarda en el navegador; con sesión (el mismo enlace mágico de Data, con `next: '/miagendafit/'`) sincroniza en la nube:

- `GET /api/agenda?since=` y `POST /api/agenda { items: [{ k, data, ts }] }`. Un registro por día (`day|AAAA-MM-DD`), entreno (`ses|…`) o ajuste (`cfg|…`) en la tabla D1 `agenda_items`; gana la versión editada más tarde, así dos dispositivos no se pisan.
- Al borrar la cuenta (`DELETE /api/me`) se borran también estos datos.

## Career Radar (servidor)

`src/radar.js` atiende `/api/radar/*`; la página está en `public/career-radar/`.

- **Perfil**: `POST /api/radar/profile` lee el CV o el PDF de LinkedIn con Gemini y devuelve un perfil estructurado. El CV no se guarda; el perfil, las preferencias y la lista de empresas viven en el navegador (`localStorage`, clave `plg-radar`).
- **Escaneo**: `POST /api/radar/scan` busca la página de empleo de cada empresa (hasta 12) en las APIs públicas de Greenhouse, Lever, Ashby y Workable, filtra por área y ubicación y puntúa la afinidad con Gemini. LinkedIn, InfoJobs y Google se devuelven como enlaces de búsqueda (no se leen).
- **Empresas parecidas**: `POST /api/radar/similar` pide a Gemini 24 empresas parecidas a las escaneadas (con su ATS si lo conoce), comprueba sus páginas de empleo y devuelve hasta 10 que hoy tienen puestos de tu área y tu zona, ya puntuadas. 6 al día por IP; `RADAR_SIMILAR_BUDGET` (por defecto 38) limita las comprobaciones.
- **Caché**: tabla D1 `radar_boards` (qué ATS usa cada empresa; las no encontradas se vuelven a probar a los 7 días).
- **Límites**: 10 perfiles y 8 escaneos por IP y día (`radar_usage`, IP cifrada) y el tope global diario de llamadas a la IA que comparte con el AI Brand Barometer (`aibb_usage`, `AIBB_DAILY_CALLS`). `RADAR_PROBE_BUDGET` (por defecto 40) limita las peticiones para descubrir páginas de empleo en cada escaneo.
- **Sin `GEMINI_API_KEY`**: modo demo (perfil y afinidad por reglas; el PDF necesita la IA, el texto pegado no).


## Boda de Cris & Iván (`/bodacrisivan/`)

Web de la boda (fuera del menú, con `noindex`). El árbol de los deseos y la lista de canciones se guardan sin cuenta en D1 (`src/boda.js`):

- `GET/POST /api/boda/deseos` (`{ nombre, texto }`) y `GET/POST /api/boda/canciones` (`{ nombre, temas: [{ t, a }] }`, hasta 6; quien reenvía cambia su lista con la clave que guarda su navegador).
- Confirmaciones: `POST /api/boda/rsvp` (nombre, viene, personas, menú, mensaje y correo opcional con permiso para novedades). Cada una avisa al dueño por email.
- Panel de los novios en `/bodacrisivan/admin/` (solo el dueño, con la sesión de Mi Agenda): confirmaciones, deseos y canciones, CSV y envío de novedades por correo (`POST /api/boda/novedad`, con prueba y enlace de baja `/api/boda/baja`).
- Límite de 8 envíos por hora y por IP. El dueño puede borrar una entrada con `DELETE /api/boda/deseos/:id` o `/api/boda/canciones/:id` (con sesión iniciada).
