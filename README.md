# Here

Diario de viajes: globo 3D y mapa plano, países y ciudades con fechas, sin límite de historial.
Funciona sin servidor ni cuentas: los datos se guardan en el navegador de cada persona (exporta/importa copia en JSON).

## Publicar en GitHub Pages
1. Sube todo el contenido de esta carpeta a un repositorio (rama `main`).
2. En GitHub: Settings → Pages → Source: *Deploy from a branch* → `main` / `(root)` → Save.
3. En 1-2 minutos estará en `https://TU_USUARIO.github.io/NOMBRE_REPO/`.
4. En el móvil: abrir el enlace → «Añadir a pantalla de inicio».

Datos: mapa de Natural Earth (dominio público) vía world-atlas, ciudades de GeoNames (CC BY 4.0, vía all-the-cities).

## Publicar una versión nueva
Subir `V` en `sw.js` y los `?v=` de `index.html` al mismo número. Si no coinciden, la app no funciona sin conexión.

## Datos y licencias
- Imágenes de la Tierra: NASA Blue Marble y Black Marble (dominio público), vía three-globe (MIT).
- Países, regiones y nombres en español: Natural Earth (dominio público), world-atlas.
- Ciudades: GeoNames (CC BY 4.0), modificado. Aeropuertos: OurAirports (dominio público).
- Continentes y países soberanos: mledoze/countries (ODbL).
- Tipografía: IBM Plex (SIL OFL). Librerías: D3 y topojson-client (ISC).
- Regiones: primer nivel de gobierno de cada país. Las provincias de Natural Earth se unieron en su región (Italia, España, Francia, Reino Unido y otros 15 países).
