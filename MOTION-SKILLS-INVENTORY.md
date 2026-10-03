# Inventario de Skills para Auditoría de Motion y UX

En preparación para la auditoría de animaciones, motion design, microinteracciones y fluidez del proyecto Cotizador Travel One, se investigó el ecosistema de Vercel Labs y se instalaron las skills más pertinentes.

## Skills Instaladas

| Skill | Fuente | Para qué sirve | Relevancia para Cotizador |
| ----- | ------ | -------------- | ------------------------- |
| `web-design-guidelines` | Vercel | Audita el código contra las Web Interface Guidelines de Vercel (accesibilidad, diseño UI, UX). | Garantizará que la base de la interfaz cumpla estándares premium de accesibilidad y diseño antes de animar. |
| `vercel-react-view-transitions` | Vercel | Guía para implementar animaciones fluidas tipo nativas usando la API de View Transition en React. | El cotizador tiene múltiples "superficies" (Copiloto, Workspace, Cotización). Esta skill guiará las transiciones espaciales entre ellas. |
| `vercel-react-best-practices` | Vercel | Reglas de performance, renderizado y data fetching para React y Next.js. | Las animaciones fluidas requieren un hilo principal liberado. Esta skill asegurará que la arquitectura soporte 60fps constantes. |
| `review-animations` | Emil Kowalski | Revisa código de animaciones y motion contra un estándar altísimo de ingeniería de diseño. | Proveerá la "vara de calidad" estilo Apple/Airbnb: curvas de aceleración (easing), duraciones, springs, y sensación general. |
| `find-animation-opportunities` | Emil Kowalski | Detecta oportunidades donde la interfaz debería animarse (y rechaza donde NO debería). | Evitará la sobre-animación ("animar por animar") sugiriendo intervenciones precisas, funcionales y de alto impacto. |

## Skills Descartadas

- **`improve-animations` y `animation-vocabulary` (Emil Kowalski)**: Se descartaron por redundancia. `review-animations` y `find-animation-opportunities` ya cubren la auditoría y detección con el mismo estándar de calidad.
- **Skills de GSAP, Lottie, Framer Scroll, ThreeJS, Flutter, iOS**: Descartadas porque el stack del cotizador está basado en Next.js, React, `motion` (Motion for React) y View Transitions nativas.
- **Skills de Remotion (ej. `remotion-best-practices`)**: Descartadas porque son para renderizado de video programático, no para UI en la web.
- **Skills genéricas de UI (`micro-interactions`, `interaction-design` no oficiales)**: Descartadas en favor de las guías de Vercel y Emil Kowalski, que proveen estándares industriales comprobables y alineados con interfaces modernas premium.

---

## Criterios que utilizaremos

A partir de las directrices extraídas de estas skills, la futura auditoría evaluará el Cotizador basándose en:

### Principios de Movimiento y Continuidad
- **View Transitions (Orden de prioridad)**: Se evaluarán en este orden estricto: 1. Elementos compartidos (profundidad), 2. Revelado de Suspense (datos cargados), 3. Identidad de listas (reordenamiento), 4. Cambios de estado (enter/exit), 5. Cambios de ruta.
- **Continuidad espacial**: Cada animación debe comunicar *qué* está pasando (ej. "el elemento se expande para mostrar más detalles"). Si la animación no cuenta una historia espacial, se debe descartar.

### Física y Sensación (Emil Kowalski Standards)
- **Durations & Easing**: Se buscarán tiempos de respuesta inmediatos y curvas naturales (salida rápida, llegada suave).
- **Springs**: Uso de físicas de resorte paramétricas (damping, stiffness) en lugar de curvas bézier estáticas para elementos interactivos, logrando el "Apple feel".
- **Transform / Opacity**: Asegurar que las animaciones de layout y estado usen propiedades aceleradas por GPU (`transform`, `opacity`) para evitar reflows.

### Microinteracciones
- **Hover & Press**: Feedback inmediato (<50ms) en botones, tarjetas y elementos clickeables.
- **Loading & Skeletons**: Transiciones suaves desde los estados de "pensando" (orbes) y esqueletos hacia los datos reales, evitando parpadeos bruscos (FOUC).

### Performance y Accesibilidad
- **Performance de Renderizado**: Eliminación de cascadas (waterfalls), optimización de bundles, e hidratación eficiente (Vercel React Best Practices) para mantener la interfaz fluida durante las transiciones.
- **Reduced Motion**: Respeto estricto por `prefers-reduced-motion`. Las animaciones deben degradar a cambios de estado instantáneos o fundidos cruzados simples (crossfade) si el usuario lo prefiere. 
- **Layout Animation**: Evitar animaciones costosas de `width`/`height` en el hilo principal sin compensación adecuada.