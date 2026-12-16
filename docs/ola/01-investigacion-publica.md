# Investigación pública: OLA Mayorista de Turismo (Argentina)

- **Fecha de relevamiento:** 16/12/2026
- **Contexto:** Evaluación de OLA Mayorista (`ola.com.ar`) como proveedor de aéreos, hoteles y paquetes para el cotizador interno de **Travel One** (Next.js, actualmente integrado con Ignav para vuelos y LiteAPI/Nuitée para hoteles).
- **Alcance actual:** Sin API oficial de OLA por el momento; la evaluación contempla integración vía ingeniería inversa del tráfico web del portal de agencias, automatización con Chromium, o ingesta de tarifarios/material offline.
- **Criterio epistémico:** Cada afirmación se clasifica explícitamente como **`[HECHO]`** (observado directamente en fuente pública o resultado de búsqueda verificable), **`[INFERENCIA]`** (deducción razonada a partir de hechos observados) o **`[DESCONOCIDO]`** (no disponible públicamente o detrás de login).

---

## 1. Qué vende OLA Mayorista y destinos fuertes

### 1.1 Identidad corporativa
- **`[HECHO]`** **OLA S.A.** (*OLA Mayorista de Turismo*) es un operador mayorista B2B exclusivo para agencias de viajes con más de 30 años de trayectoria, casa central en Rosario (Maipú 1050) y sucursales en Buenos Aires (Correa 2442, Piso 2) y Córdoba (Santa Rosa 320, Piso 5). Fuentes: [`ola.com.ar/ola/quienes-somos`](https://www.ola.com.ar/ola/quienes-somos).
- **`[HECHO]`** Pertenece a **CVC Corp / CVC Argentina** (junto con Almundo, Biblos y Avantrip), dato explicitado en su propio formulario de alta de agencias. Fuentes: [`ola.com.ar/usuario/alta`](https://www.ola.com.ar/usuario/alta), prensa sectorial (`Ladevi`, `iProfesional`).
- **`[HECHO]`** Razón social y datos fiscales públicos: **OLA S.A.**, **CUIT 33-68050456-9**, históricamente habilitada bajo **Legajo EVT N° 8987** (Res. 86/00). Fuentes: búsqueda web sobre registros de `ola.com.ar` y footer AFIP de portada [`ola.com.ar`](https://www.ola.com.ar/).

### 1.2 Verticales y productos comercializados
Observado directamente en el menú y buscadores de [`ola.com.ar`](https://www.ola.com.ar/):

| Vertical | URL pública observada | Detalle verificado |
|---|---|---|
| **Aéreos** | [`/svs/aereos`](https://www.ola.com.ar/svs/aereos) | Buscador Ida y vuelta / Sólo ida / Multidestino; cabinas *Economy, Premium Economy, Business, First*; opción `Emitir en USD`. Opera con sistema **FlyOla** sobre **Amadeus** (`Amadeus/FlyOla` citado en `/usuario/alta`), conexiones **NDC** (reportado en prensa sectorial `Ladevi`) y herramienta **Fly Connect** (integración en Amadeus para aplicar comisiones, *overs*, tarifas privadas o BT/netas según `ola.com.ar`). **`[HECHO]`** |
| **Bloqueos / Cupos / Chárters** | [`/svs/paquetes`](https://www.ola.com.ar/svs/paquetes) y portada | Paquetes con **"Cupos confirmados"** y salidas **`CHÁRTER`** dedicadas desde Buenos Aires (`BUE`), Córdoba (`COR`), Rosario (`ROS`), Mendoza (`MDZ`), Salta (`SLA`) y Tucumán (`TUC`). Medios sectoriales (`Report News`, `Ladevi`) reportan operaciones chárter con aerolíneas como LATAM, Aerolíneas Argentinas y Flybondi. **`[HECHO]`** |
| **Hoteles** | [`/svs/hoteles`](https://www.ola.com.ar/svs/hoteles) | Buscador por destino, hotel opcional y múltiples habitaciones. Ecosistema **Ola Click** (multiproveedor hotelero que agrupa brokers y sistemas externos, incluyendo integración XML con Expedia de >321.000 hoteles según [`ellecktra.com/casos/integracion-xml-expedia-ola`](https://www.ellecktra.com/casos/integracion-xml-expedia-ola)). Destaca convenios/campañas con cadenas All-Inclusive: **Viva Wyndham, Ocean Signature Hotels, Oasis, Palladium (Grand, Family Selection, TRS), Iberostar y Riu**. **`[HECHO]`** |
| **Paquetes** | [`/svs/paquetes`](https://www.ola.com.ar/svs/paquetes) | Paquetes dinámicos (vuelo + hotel + traslados + asistencia en carrito múltiple) y cupos confirmados. **`[HECHO]`** |
| **Salidas Grupales** | [`/svs/grupales`](https://www.ola.com.ar/svs/grupales) | Salidas grupales acompañadas/preventa (ej. Turquía y Egipto, Corea y Japón, Encantos del Perú, Andalucía/Portugal/Marruecos, Ola Europea, Puglia & Sicilia, Turquía e Islas Griegas). **`[HECHO]`** |
| **Circuitos** | [`/svs/circuitos`](https://www.ola.com.ar/svs/circuitos) | Búsqueda avanzada con foco explícito en **Europamundo** (España, Italia, Francia, Reino Unido, Grecia). **`[HECHO]`** |
| **Cruceros** | [`/svs/cruceros`](https://www.ola.com.ar/svs/cruceros) | Promociones visibles de **MSC** (salidas desde Buenos Aires en *MSC Splendida*), **Princess**, **Regent Seven Seas** y **Disney Cruise Line** (en `/svs/disney`). **`[HECHO]`** |
| **Asistencia al viajero** | [`/svs/assist_card`](https://www.ola.com.ar/svs/assist_card) | Integración directa con **Assist Card** (*"ahora podés cotizar, reservar y emitir 100% online"*): planes *Infinit*, *Platinum*, *Anual Multiviajes*, *Plus*. **`[HECHO]`** |
| **Otros servicios** | [`/svs/autos`](https://www.ola.com.ar/svs/autos), `/svs/traslados`, `/svs/actividades`, `/svs/disney`, `/svs/universal`, `/svs/enjoy` | Alquiler de autos, traslados, excursiones/actividades, parques temáticos **Disney** y **Universal** (tickets promocionales), y producto de quinceañeras **Enjoy 15** (`enjoy15.com.ar`). **`[HECHO]`** |

### 1.3 Destinos fuertes
- **`[HECHO]`** **Brasil (fuerte en chárters y cupos federales desde ROS, COR, BUE, SLA):** Cabo Frío, Florianópolis / Bombinhas, Búzios, Camboriú, Natal (Camurupim, Gostoso, João Pessoa, Pipa, Touros), Maceió (Ipioca, Maragogi, Praia do Francês, Pratagy), Río de Janeiro, Recife / Porto de Galinhas y Salvador de Bahía. Fuente: enlaces de portada y [`/svs/paquetes`](https://www.ola.com.ar/svs/paquetes).
- **`[HECHO]`** **Caribe y México:** Punta Cana, La Romana, Miches, Cancún, Riviera Maya / Playa del Carmen / Costa Mujeres / Akumal, Aruba, Curazao, Cartagena + Barú, Montego Bay (Jamaica), Isla de Margarita (Venezuela) y Panamá. Fuentes: [`/svs/hoteles`](https://www.ola.com.ar/svs/hoteles), [`/svs/paquetes`](https://www.ola.com.ar/svs/paquetes) y portada [`ola.com.ar`](https://www.ola.com.ar/).
- **`[HECHO]`** **Estados Unidos (Parques y Enjoy 15):** Orlando (Disney World y Universal Orlando Resort) y Nueva York. Fuentes: [`/svs/disney`](https://www.ola.com.ar/svs/disney), [`/svs/universal`](https://www.ola.com.ar/svs/universal), portada.
- **`[HECHO]`** **Europa, Medio Oriente y Exóticos:** España, Italia, Francia, Reino Unido, Grecia, Turquía, Egipto, Dubái, Corea y Japón (vía Europamundo y Salidas Grupales). Fuentes: [`/svs/circuitos`](https://www.ola.com.ar/svs/circuitos), [`/svs/grupales`](https://www.ola.com.ar/svs/grupales).
- **`[HECHO]`** **Argentina (turismo interno):** Bariloche (`BRC`), El Calafate (`FTE`), Iguazú (`IGR`), Mendoza (`MDZ`), Salta (`SLA`) y Ushuaia (`USH`), además del lanzamiento de *Ola Argentina* reportado por `Report News`. Fuentes: enlaces de portada [`ola.com.ar`](https://www.ola.com.ar/), `Report News`.

---

## 2. Cómo operan las agencias con OLA (Portal B2B, alta, tecnología y operativa)

### 2.1 Portales y acceso
- **`[HECHO]`** **Portal comercial y de reservas:** [`https://www.ola.com.ar/`](https://www.ola.com.ar/). Es exclusivo para profesionales del turismo; al consultar búsquedas sin sesión (ej. `/buscar/paquetes?...`), el sistema bloquea los resultados con el mensaje: *"¡Atención! La siguiente sección posee contenido privado para agencias de turismo. Deberás ingresar tus credenciales en el formulario de login para continuar."*
- **`[HECHO]`** **Portal administrativo / Cuenta Corriente Online:** [`https://agencias.ola.com.ar/account/login/`](https://agencias.ola.com.ar/account/login/) (*"OLA Agencias: Iniciar sesión - Cuenta corriente online"*), utilizado para gestionar cuenta corriente, pagos, comprobantes y facturación.
- **`[HECHO]`** **Autenticación con 2FA obligatorio y expiración de contraseña:** En el HTML/JS público de `www.ola.com.ar` (`WebFront.js`), el acceso exige activar un **segundo factor de seguridad con Google Authenticator** (código TOTP de 6 dígitos con ventana de 60 segundos; endpoints XHR `xhr:action=code-check` y `code-verify`) y contempla expiración periódica de contraseñas. Esto impacta directamente en cualquier flujo automatizado con Chromium, ya que requerirá semilla TOTP o gestión de sesiones persistentes.

### 2.2 Registro de agencia y requisitos de legajo
- **`[HECHO]`** El alta online se solicita en [`https://www.ola.com.ar/usuario/alta`](https://www.ola.com.ar/usuario/alta). Campos obligatorios observados en el formulario:
  - **Datos fiscales y comerciales:** Razón Social, CUIT/DNI, Domicilio Legal, Localidad/Provincia, Código Postal, Teléfono, Email, Región (`Regional Buenos Aires`, `Regional Cordoba`, `Regional Rosario`), Redes Sociales/Web, Condición IVA (`Resp. Inscripto`, `No Resp.`, `Gran Contribuyente`), N° II.BB. y declaración de vínculo con empresas de **CVC Argentina** (`Almundo, Biblos, Avantrip, Ola`).
  - **Nómina y roles:** Autoridades de la empresa, Contactos Administrativos, Referencias Comerciales y/o Bancarias, y **Personas autorizadas a solicitar viajes** con tres roles posibles: `Administrador`, `Vendedor` y `Consultas`.
  - **Documentación adjunta (máx. 10 MB):** Constancia de CUIT, Habilitación Municipal del comercio, Certificado de domicilio particular del titular/representante emitido por policía o autoridad competente. Para Personas Jurídicas se suma: copia autenticada del Contrato/Estatuto Social inscripto en IGJ/Registro Público, última designación de autoridades, Registro de Acciones actualizado (S.A.) y copia autenticada de Poderes.
- **`[HECHO]`** **Situación del Legajo EVT:** Aunque OLA exhibe históricamente su Legajo N° 8987, el formulario público `/usuario/alta` **no solicita actualmente un campo obligatorio de "N° de Legajo"**.
- **`[INFERENCIA]`** La ausencia del campo de legajo en el formulario actual responde probablemente a la desregulación del Registro Nacional de Agencias de Viajes en Argentina (DNU 70/2023), manteniéndose la verificación comercial mediante CUIT, habilitación municipal, estatutos societarios y referencias comerciales/bancarias.

---

## 3. ¿Es el portal marca blanca de un proveedor conocido? (Evidencia técnica)

- **`[HECHO]`** **NO es marca blanca** de Juniper, TravelCompositor, Dingus, Netactica ni OTA Insight. Es una **plataforma desarrollada a medida (propia)** inicialmente junto con la agencia rosarina **Ellecktra** y evolucionada con equipo de desarrollo propio (*in-house*).
- **Evidencia directa verificada:**
  1. **Casos de éxito públicos de Ellecktra:** Documentan el desarrollo a medida de la plataforma web transaccional de OLA ([`web-transaccional-ola-mayorista-turismo`](https://www.ellecktra.com/casos/web-transaccional-ola-mayorista-turismo/)), el módulo de marca blanca para minoristas `Ola+` ([`ola-desarrollo-marca-blanca`](https://www.ellecktra.com/casos/ola-desarrollo-marca-blanca)), la certificación PCI DSS ([`ola-certificacion-pci`](https://www.ellecktra.com/casos/ola-certificacion-pci)) y conectores XML propios ([`integracion-xml-expedia-ola`](https://www.ellecktra.com/casos/integracion-xml-expedia-ola)). Según reportes en `Ladevi`, OLA complementa esto con un equipo interno de más de 40 profesionales en tecnología, infraestructura en la nube e IA.
  2. **Inspección del frontend público de `www.ola.com.ar`:**
     - Scripts propietarios bajo `/assets/app/Ola/Web/` (`WebFront.js`, `WebFrontBuscador.js`, `WebFrontCalculator.js`, `WebPage.js`).
     - Framework JavaScript propio **`JBX`** (`/assets/jbx.js`, `JBX.base.Object.Globalize('app.front')`, atributos DOM `jbx-component-name`, `jbx-event-target`).
     - Señales explícitas de backend **PHP** custom en eventos internos (`php-header-message`, `php-panel-change` en `WebFront.js`).
     - Comunicación cliente-servidor mediante protocolo XHR propio (`app.xhrRequest` en `WebPage.js` con `POST` a la misma URL enviando `ws:id`, `xhr:id`, `xhr:request=1`, `xhr:target=ola-panel-*`, devolviendo JSON + bloques `<!-- { #TEMPLATE::... } -->`).
     - Chatbot integrado vía **Aivo / Agentbot** (`cdn.agentbot.net`, asistente *"OLI - En línea"*).
     - Protección perimetral con **Cloudflare** (`/cdn-cgi/...`).
     - Sin trazas de motores white-label conocidos (a diferencia de competidores inspeccionados en esta misma investigación, donde sí aparecen explícitamente `cdn.travelconline.com` en Delfos o `prodfront.ns.*` en Tower Travel).
  3. **Portal administrativo separado (`agencias.ola.com.ar`):** Sirve la plantilla **CleanUI** (`Bootstrap` + `DataTables` + `/static/js/csrf-cookie.js`), patrón característico de una aplicación **Django/Python** independiente dedicada a Cuenta Corriente Online (`[INFERENCIA]` sobre el framework Django por las rutas `/account/login/` y `/static/js/csrf-cookie.js`).
  4. **Proveedores internos del motor:** En aéreos se apoya en **Amadeus** (`Amadeus/FlyOla` y `Fly Connect`) y conexiones **NDC**; en hoteles utiliza su propio agregador/"mezclador" (**Ola Click**), que integra proveedores vía XML como **Expedia**. **`[HECHO]`**

---

## 4. API / XML / Web Services propios y distribución vía agregadores

### 4.1 API / Web Service directo de OLA
- **`[HECHO]`** **Existencia histórica de XML B2B:** Entre 2014 y años posteriores, OLA desarrolló junto a Ellecktra un módulo de **integración XML / Web Service** para conectar su servidor de paquetes, hoteles y aéreos con grandes OTAs argentinas: **Despegar.com**, **Turismo City**, **Garbarino Viajes** y **TTS Viajes** (+10.000 ventas vía web service reportadas). Fuentes: [`ellecktra.com/casos/integracion-xml-despegar-ola`](https://www.ellecktra.com/casos/integracion-xml-despegar-ola), [`ellecktra.com/casos/integracion-xml-ola-agencias`](https://www.ellecktra.com/casos/integracion-xml-ola-agencias).
- **`[HECHO]`** **Documentación pública:** **No existe** documentación técnica pública en GitHub, Postman, Swagger/OpenAPI, WSDL ni un portal `developers.ola.com.ar`.
- **`[DESCONOCIDO]`** Si OLA mantiene hoy operativo ese Web Service XML para nuevas agencias minoristas medianas/OTAs, qué protocolo exacto expone (SOAP/XML vs REST) y cuál sería el volumen mínimo exigido para habilitarlo. *(Nota: fuera de alcance por decisión actual de integrar sin API oficial).*

### 4.2 Contactos públicos de OLA (para consultas comerciales o técnicas)
Extraídos de [`ola.com.ar/ola/staff`](https://www.ola.com.ar/ola/staff), [`ola.com.ar/ola/quienes-somos`](https://www.ola.com.ar/ola/quienes-somos) y [`ola.com.ar/usuario/alta`](https://www.ola.com.ar/usuario/alta):
- **Central telefónica:** `0810-3456-652` / Rosario `+54 (0341) 5304000`
- **Dirección Comercial:** Andrés de Rossi (Director Comercial, tel. `+54 341 5304000` int. 454); Rosana Debonis (Responsable Comercial, int. 430); Agustina Lanza (Líder Ventas Terrestres, int. 417).
- **Emails públicos:** `usuariosweb@ola.com.ar` (gestión y roles de usuarios web), `correo@ola.com.ar` / `contacto@ola.com.ar`, `asistencia@ola.com.ar` (guardia operativa).
- **Sector Sistemas / API:** **`[DESCONOCIDO]`** — el directorio público `/ola/staff` lista sectores comerciales y operativos (`Gerencia`, `Ventas`, `Ventas Aéreos`, `Ventas Terrestres`, `Grupos`, `Operación regional`, `Ejecutivo de Ventas`, `Enjoy Disney`, `Representación`, `Recepción`), sin publicar un contacto directo de Sistemas/IT.

### 4.3 ¿Distribuye OLA vía channel managers o agregadores (TravelgateX, Juniper, Hotelbeds, Dingus)?
- **`[HECHO]`** No existe evidencia pública en los sitios de **TravelgateX**, **Juniper**, **Hotelbeds** ni **Dingus** de que OLA actúe como *supplier/seller* distribuyendo inventario allí.
- **`[INFERENCIA]`** OLA opera tecnológicamente como **agregador comprador** (conectándose vía XML hacia GDS como Amadeus y bedbanks/OTAs como Expedia para abastecer `Ola Click` y `Flyola` hacia sus >4.500 agencias clientes), no como proveedor listado en marketplaces B2B globales abiertos. La existencia de conectores privados bilaterales en hubs regionales (ej. Travel Compositor o Netactica) es **`[DESCONOCIDO]`**.

---

## 5. Cómo muestra el portal el precio a la agencia (Neto vs Comisionable, Moneda, Impuestos y Percepciones)

- **`[HECHO]`** **Moneda (ARS y USD) y tipos de cambio públicos:** En el panel público `ola-panel-cotizacion` de [`ola.com.ar`](https://www.ola.com.ar/) (verificado el 15/12/2026 a las 19:08 hs), OLA publica diariamente sus tipos de cambio internos de referencia:
  - **Dólar BSP:** `1.655,00`
  - **USD (referencia terrestre/general):** `1.650,00`
  - **EUR:** `1.825,00`
  Además incluye un gráfico histórico (`ola-panel-cotizacion-historico`).
- **`[HECHO]`** **Opción explícita de emisión en USD:** En el buscador de [`/svs/aereos`](https://www.ola.com.ar/svs/aereos) y en `WebFrontBuscador.js` existe el checkbox **`Emitir en USD`** (envía el parámetro `usd=1`), permitiendo cotizar y emitir en dólares además de pesos argentinos.
- **`[HECHO]`** **Financiación en ARS:** La calculadora pública (`WebFrontCalculator.js`) cotiza financiación con tarjeta en `$` (ARS) con dos tablas separadas: productos `OLA` y aerolíneas (`AIR`, ej. Aerolíneas Argentinas).
- **`[HECHO]`** **Discriminación de comisión vs tarifa final:** En una nota de `Ladevi` sobre la renovación del carrito de compras online de OLA (marzo de 2021), se informa explícitamente que la herramienta **"discrimina la comisión de compras junto con la tarifa final"** para mayor transparencia del agente. Asimismo, `Fly Connect` declara operar con **"comisiones, overs, tarifas privadas o BT/netas"**.
- **`[DESCONOCIDO]`** **Detalle exacto de la grilla post-login (neto vs comisionable por vertical):** Al estar todas las pantallas de resultados detrás del login con 2FA, no es observable públicamente si `Ola Click` (hoteles) muestra tarifa neta o PVP comisionable con selector de markup, ni cómo se desglosan las tasas aéreas (`YQ/YR/DNT/TQ/IVA`).
- **`[DESCONOCIDO]`** **Desglose de Impuesto PAIS / RG 5617 (ARCA) en el portal:** En Argentina, tras la finalización del Impuesto PAIS en diciembre de 2024, rige la **RG 5617/2024** de ARCA (percepción del 30% a cuenta de Ganancias/Bienes Personales sobre servicios turísticos en el exterior y transporte internacional abonados en ARS). No se hallaron documentos o capturas públicas de OLA que muestren cómo la interfaz discrimina exactamente la RG 5617 en las cotizaciones (por ejemplo, si exhibe una línea separada *"Percepción RG 5617"* al cotizar en ARS y cómo la excluye cuando la agencia opta por emisión/pago en USD). Esto deberá validarse en vivo una vez habilitada la cuenta de Travel One.

---

## 6. Términos y condiciones de uso sobre scraping, automatización, robots y cesión de credenciales (Riesgo legal y comercial)

### 6.1 Documentos legales públicos relevados
1. **`robots.txt` (`https://www.ola.com.ar/robots.txt`):** **`[HECHO]`** Devuelve **HTTP 404 Not Found** (no hay directivas `Disallow` publicadas).
2. **"Términos y Condiciones de Uso del Sitio Web":** **`[HECHO]`** Las *Políticas de Privacidad* afirman que *"son parte de los Términos y Condiciones de Uso del Sitio Web"*, pero en el footer público de `www.ola.com.ar` solo están enlazadas la **Política de privacidad** (última actualización `24/05/2023`) y la **Política de seguridad**. No hay un enlace público separado a Términos y Condiciones generales.
3. **Acuerdo Comercial post-login (`/agencia/perfil?convenio=1`):** **`[HECHO]`** Al intentar acceder sin sesión, muestra *"Contenido privado"*. En el modal de login figura el aviso: *"Hemos actualizado nuestro Acuerdo Comercial. Para continuar operando en la plataforma, es necesario que revises y aceptes los nuevos términos."* El texto completo de esta versión actualizada es **`[DESCONOCIDO]`** hasta iniciar sesión.
4. **Condiciones Comerciales en el formulario de alta ([`/usuario/alta`](https://www.ola.com.ar/usuario/alta)):** **`[HECHO]`** Texto íntegro disponible públicamente.

### 6.2 Citas textuales relevantes
De **`CONDICIONES COMERCIALES`** en [`https://www.ola.com.ar/usuario/alta`](https://www.ola.com.ar/usuario/alta):
- **Alcance de uso de la web y cancelaciones/bloqueos:**
  > *"El presente convenio tiene como finalidad prestar conformidad sobre el correcto uso de la web www.ola.com.ar, de los usuarios en el sistema y sus funciones."*
  > *"Todos los usuarios, se deben comprometer al uso responsable y oportuno del sistema. La posibilidad de reserva debe aprovecharse como una oportunidad de concreción de negocios y no como un mecanismo de bloqueo de disponibilidad. En caso de detectar bloqueos y/o un porcentaje de cancelaciones mayor al de confirmaciones en un usuario, se analizará la continuidad de la habilitación de esta herramienta para la agencia."*
- **Responsabilidad sobre credenciales/usuarios y penalidades de FlyOla/Amadeus:**
  > *"La clave de administrador de la agencia, permite al titular de la misma administrar los usuarios dados de alta, estableciendo desde la misma web qué permisos otorga a cada uno y cuáles no. Es de vital importancia y responsabilidad absoluta de la agencia, los usuarios autorizados a reservar y/o emitir y/o voidear en su nombre a OLA S.A."*
  > *"El mal uso de los Sistemas de reservas Amadeus/FlyOla genera cobros de penalidades por los Segmentos considerados como Improductivos que deben ser asumidos por las agencias de viajes que incurran en estas malas prácticas."*
  *(Incluye prohibición expresa de `SEGMENTOS PENDIENTES DE CANCELACIÓN`, `DUPLICIDADES / RESERVAS MÚLTIPLES`, `CHURNING` y `NOMBRES FICTICIOS` como `AAA/BBB`, `TEST/TEST`, `PRUEBA/NAME`).*

De **`Políticas de Privacidad del Sitio Web`** y **`Políticas de Seguridad`** en [`https://www.ola.com.ar/`](https://www.ola.com.ar/):
- **Monitoreo automático de IP, navegador, búsquedas y cumplimiento:**
  > *"Cuando visita el Sitio Web, se recopila automáticamente cierta información de su computadora o dispositivo. Por ejemplo, recabaremos datos sobre la sesión, incluida su dirección IP, el software del explorador web y el sitio Web de derivación. Es posible que también recopilemos información sobre su actividad en línea, como el contenido que visualiza, las páginas que visita y las búsquedas o las reservaciones que facilita o realiza."*
  > *"Ola usa la información que recabamos sobre usted con los siguientes fines generales: (...) (ix) para evitar actividades potencialmente prohibidas o ilegales; (x) para hacer cumplir nuestros Términos y Condiciones de Uso del Sitio Web, entre otros usos."*
- **Restricción de acceso a personas autorizadas:**
  > *"Con nuestro sistema garantizamos que no haya terceros de por medio, que los datos viajen en forma encriptada y segura, y que además se genere un muro impenetrable para personas no autorizadas."*

### 6.3 Evaluación de riesgo para Travel One (Ingeniería inversa XHR / Chromium)
- **`[HECHO]`** **No aparece una prohibición literal de la palabra "scraping" o "robots"** en los textos públicos analizados (`/usuario/alta`, Privacidad, Seguridad).
- **`[INFERENCIA]`** **Riesgo comercial y contractual ALTO si se hace scraping/automatización sin aviso:**
  1. **Acuerdo Comercial oculto tras login:** El convenio actualizado (`/agencia/perfil?convenio=1`) puede contener prohibiciones expresas contra extracción automatizada o cesión de credenciales a sistemas externos. Debe leerse antes de automatizar.
  2. **Trazabilidad y 2FA:** Cada usuario es nominal, requiere **Google Authenticator (TOTP 60s)** y registra IP, User-Agent y volumen de búsquedas/reservas. Un pico anómalo de consultas XHR (ej. desde una IP de servidor cloud como AWS/Vercel vs IP de oficina de Travel One) puede disparar bloqueos de **Cloudflare** o revisión comercial y **suspensión de la cuenta** de toda la agencia.
  3. **Riesgo económico en FlyOla/Amadeus:** Si una automatización llega a crear reservas o probar flujos con datos de prueba (`TEST/TEST`) o generar reservas sin emisión, OLA traslada a la agencia las **penalidades (ADM) por segmentos improductivos de Amadeus**. Por ello, cualquier automatización o ingeniería inversa debe limitarse estrictamente a **consulta/cotización read-only**, con tasa de consultas humana/cacheada y jamás ejecutar reservas automatizadas de prueba.
  4. **Credenciales y terceros:** Si Travel One es la propia agencia titular de la cuenta y el cotizador es de **uso interno** para sus propios vendedores autorizados, no habría cesión a un tercero ajeno; no obstante, usar un único usuario compartido por múltiples vendedores en simultáneo desde un backend puede contravenir el control nominal de roles (`Administrador`/`Vendedor`/`Consultas`).

---

## 7. Material "offline" que distribuye OLA a agencias (Vía alternativa sin API ni scraping)

- **`[HECHO]`** **Tarifarios y folletos en PDF:** En `ola.com.ar` los productos turísticos (paquetes, cupos, circuitos, traslados, excursiones) cuentan con la opción **"Descargar en PDF"** dentro de las fichas del portal (requiere sesión de agencia) y folletería electrónica (ej. Disney en `/svs/disney`). Históricamente, antes de su portal transaccional, OLA operaba íntegramente con un catálogo descargable ([`ellecktra.com/casos/web-transaccional-ola-mayorista-turismo`](https://www.ellecktra.com/casos/web-transaccional-ola-mayorista-turismo/)).
- **`[HECHO]`** **Newsletter integrado y suscripción por email:**
  - El formulario [`/usuario/alta`](https://www.ola.com.ar/usuario/alta) incluye la casilla **`Inscribirse a nuestra newsletter`**.
  - El frontend (`WebFront.js`) consulta dinámicamente el panel `ola-panel-newsletter` al cambiar el estado de sesión (en visitantes anónimos se oculta vacío, activándose al autenticar).
  - Las *Políticas de Privacidad* confirman el envío periódico de *"mensajes de correo electrónico con información sobre sus intereses aparentes relacionados con viajes"* y ofertas especiales.
  - En [`ellecktra.com/casos/ola-boton`](https://www.ellecktra.com/casos/ola-boton) se documentan explícitamente campañas masivas de **Newsletter** hacia agencias.
- **`[HECHO]`** **Kits de comunicación, flyers y campañas (OLA SALE / Chárters):** Según cobertura de prensa sectorial (`Report News`, agosto 2025 y 2026), en campañas como **OLA SALE** y lanzamientos de **chárters a Brasil** o **Ola Argentina**, OLA distribuye a agencias **flyers, piezas gráficas editables y kits de medios** para difusión comercial.
- **`[DESCONOCIDO]`** **Planillas Excel / CSV y frecuencia exacta:** No hay evidencia pública de que OLA envíe tarifarios estructurados en **Excel/CSV** ni feeds automáticos por correo, ni se conoce públicamente la frecuencia exacta (diaria/semanal/por campaña) de sus envíos. *(Nota técnica: `agencias.ola.com.ar` carga plugins de `DataTables` con `jszip`/`pdfmake`/`buttons.html5`, lo que indica exportación a Excel/PDF de listados internos de cuenta corriente/reservas, no necesariamente de tarifarios de producto).*
- **`[INFERENCIA]`** **Viabilidad para el cotizador de Travel One:** El canal offline (PDFs de portal + newsletters/flyers por email) es **viable y de riesgo legal cero** para nutrir un catálogo curado de **paquetes con cupo confirmado, chárters y salidas grupales** (cuyos precios cambian por lote o campaña). Sin embargo, **no sirve** para cotizar en tiempo real **aéreos regulares/NDC (FlyOla)** ni **hotelería suelta multiprovedor (`Ola Click`)**, donde la disponibilidad y tarifa fluctúan minuto a minuto.

---

## 8. Competidores mayoristas argentinos con API documentada (Comparación breve)

| Competidor / Plataforma | Vertical principal | Tipo de API / Tecnología | Documentación pública | Observación vs. OLA |
|---|---|---|---|---|
| **Despegar (B2B Partners)** | Hoteles, Vuelos, Actividades, Asistencia | **REST / OpenAPI** por vertical | **Sí** ([`api-docs.despegar.com`](https://api-docs.despegar.com/), índice [`llms.txt`](https://api-docs.despegar.com/llms.txt)) **`[HECHO]`** | Estándar moderno, onboarding formal de partners; OLA no tiene portal dev público. |
| **Travelgate (HotelX)** *(conecta DMCs arg. como All Seasons y bancos como HotelDO)* | Hotelería B2B (marketplace) | **GraphQL** (`HotelX`) | **Sí** ([`docs.travelgate.com/hotelx/quickstart/`](https://docs.travelgate.com/hotelx/quickstart/)) **`[HECHO]`** | Una sola integración da acceso a múltiples proveedores Latam/Arg; OLA no figura públicamente como seller. |
| **HotelDO** *(Grupo Despegar)* | Hoteles, traslados, actividades | **SOAP / XML** (y vía switches como Travelgate) | **Privada B2B** (solicitud comercial en `hoteldo.com`) **`[HECHO]`** | Protocolo XML clásico documentado para integradores y hubs; OLA solo hizo XML a medida para grandes OTAs. |
| **Tucano Tours** *(Tucano API - Vuelos)* | Consolidador aéreo (GDS + NDC) | **API propia** (GDS/NDC, emisión 24/7) | **Privada B2B** (cobertura en `Ladevi` / `El Enviador`; portal `tucanotours.com.ar`) **`[HECHO]`** | Producto API explícito y activo para agencias minoristas argentinas en aéreos, a diferencia de FlyOla (solo web/Fly Connect). |
| **Delfos Tour** | Paquetes, hoteles, vuelos, cupos | Motor **TravelCompositor** (`cdn.travelconline.com` verificado en [`delfos.tur.ar`](https://www.delfos.tur.ar/)) | **Privada B2B** (bajo ecosistema TravelCompositor/clientes) **`[HECHO]`** | Al usar TravelCompositor hereda capacidades estándar del motor; OLA usa stack PHP/JBX propio. |
| **Eurovips** | Europa, Caribe, hoteles, aéreos | Portal **Smart+** ([`eurovips.com/pages/smart.html`](https://eurovips.com/pages/smart.html)), reportado sobre **Juniper** | **Privada B2B** (bajo habilitación comercial) **`[HECHO]`** | Juniper dispone de API XML estandarizada en la industria; OLA es desarrollo propietario sin conector Juniper público. |
| **Tower Travel / All Seasons** | Turoperación integral / receptivo y emisivo | Portales propios / regionales (`prodfront.ns.towertravel.com.ar`, `allseasons.tur.ar/ws/apps_new/`; All Seasons citado en Travelgate) | **Privada B2B** / No pública **`[HECHO]`** | Situación similar a OLA en opacidad de docs abiertas, salvo presencia de All Seasons en ecosistema Travelgate. |

---

## 9. Preguntas para hacerle a OLA (Comerciales y Técnicas)

### 9.1 Preguntas comerciales y administrativas
1. **Alta pos-desregulación:** ¿Cuál es el tiempo estimado de aprobación desde `/usuario/alta` y, tras la derogación del registro nacional de legajos, qué documentación reemplaza al legajo para agencias nuevas?
2. **Acuerdo Comercial completo:** Antes de firmar/aceptar, ¿pueden enviarnos por mail el texto completo del *"Acuerdo Comercial"* actualizado (`/agencia/perfil?convenio=1`) para revisión legal interna?
3. **Esquema de precios (Neto vs Comisionable):** ¿Cómo cotizan y facturan por vertical —aéreos (`FlyOla`/`Fly Connect`), hoteles (`Ola Click`), cupos/chárters y paquetes—? ¿Los valores mostrados en el portal son netos para aplicar markup o PVP con comisión discriminada (y de qué % base)?
4. **Moneda y RG 5617:** Para servicios en el exterior, ¿se puede liquidar y pagar en **USD billete / transferencia USD** para evitar la percepción del 30% (RG 5617 ARCA), y cómo discrimina el portal (y la factura electrónica) los impuestos, tasas y percepciones cuando se paga en ARS?
5. **Material offline de cupos y chárters:** ¿Envían por email tarifarios en **PDF o Excel** (o feeds) de salidas grupales, bloqueos aéreos y chárters? ¿Con qué frecuencia semanal/mensual y a qué casilla debemos suscribirnos?
6. **Usuarios adicionales y 2FA:** Dado que los roles (`Administrador`, `Vendedor`, `Consultas`) son nominales y tienen Google Authenticator obligatorio, ¿cuántos usuarios sin costo podemos habilitar para nuestro equipo de ventas?

### 9.2 Preguntas técnicas (para evaluar alternativas al scraping / Chromium)
1. **Estado del Web Service XML histórico:** Vimos que OLA integró su inventario vía XML con OTAs argentinas. ¿Siguen otorgando acceso a ese Web Service XML a agencias minoristas con desarrollo propio (Travel One), o está cerrado / sujeto a volumen mínimo mensual?
2. **Herramientas embed / marca blanca (`Ola+`):** ¿El buscador embebible o marca blanca `Ola+` sigue vigente y permite parametrizar resultados o links profundos hacia nuestro cotizador interno sin exponer credenciales?
3. **Fly Connect en Amadeus:** Si Travel One opera o llegara a operar con Amadeus, ¿cómo se habilita `Fly Connect` para ver sus tarifas negociadas/overs directamente en GDS?
4. **Política sobre consultas frecuentes y acceso programático:** Si nuestros vendedores consultan tarifas frecuentemente desde nuestra oficina (o si evaluamos pre-cargar cupos de paquetes en un cotizador interno), ¿existen límites de frecuencia de búsquedas por usuario, restricciones de IP o listas blancas para evitar bloqueos de seguridad/Cloudflare?
5. **Feed o exportación de tarifarios de cupos/paquetes:** En caso de no habilitar API XML, ¿disponen de algún archivo descargable estructurado (CSV/Excel/JSON/XML estático) de sus paquetes con cupos confirmados y salidas grupales para actualizar catálogos internos sin automatizar el portal web?
